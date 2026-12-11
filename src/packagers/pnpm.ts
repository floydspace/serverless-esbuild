import * as Predicate from 'effect/Predicate';
import { loadAll } from 'js-yaml';
import { isEmpty, reduce, replace, split, startsWith } from 'ramda';

import { uniqueByNameAndVersion } from '../manifest';
import type { BundledPackage } from '../manifest';
import type { DependencyMap, JSONObject } from '../types';
import { SpawnError, spawnProcess } from '../utils';
import type { Packager } from './packager';

// A flat `node_modules` folder, like npm creates. pnpm links the dependencies of a package inside its `.pnpm` store and
// only the direct dependencies into `node_modules`, which neither Lambda (no symlinks in a zip) nor the plugin's
// path filter can use for transitive dependencies.
const HOISTED_LINKER = '--config.node-linker=hoisted';

/**
 * `pnpm ls` returns a nested tree. The plugin expects the dependencies of a flat `node_modules` folder, so every
 * package is listed once at the root, with its own dependencies, like the npm and yarn packagers do.
 */
export const flattenDependencies = (tree: DependencyMap | undefined): DependencyMap => {
  const flat: DependencyMap = {};

  const visit = (dependencies: DependencyMap | undefined) => {
    for (const [name, dependency] of Object.entries(dependencies ?? {})) {
      const children = Object.fromEntries(
        Object.entries(dependency.dependencies ?? {}).map(([childName, child]) => [
          childName,
          { version: child.version, isRootDep: true },
        ])
      );

      // the same package can be nested with different versions, the first one wins and all dependencies are kept
      flat[name] = {
        version: flat[name]?.version ?? dependency.version,
        isRootDep: true,
        dependencies: { ...flat[name]?.dependencies, ...children },
      };

      visit(dependency.dependencies);
    }
  };

  visit(tree);

  return flat;
};

/**
 * pnpm packager.
 */
export class Pnpm implements Packager {
  get lockfileName() {
    return 'pnpm-lock.yaml';
  }

  async assertLockfileSupported(_cwd?: string) {
    // every pnpm version can read the lockfile
  }

  get copyPackageSectionNames() {
    return [];
  }

  get mustCopyModules() {
    return false;
  }

  async getProdDependencies(cwd: string, depth?: number) {
    // Get first level dependency graph
    const command = /^win/.test(process.platform) ? 'pnpm.cmd' : 'pnpm';
    const args = [
      '--ignore-workspace',
      'ls',
      '--prod', // Only prod dependencies
      '--json',
      `--depth=${depth ?? 'Infinity'}`, // the default only lists the direct dependencies
    ].filter(Predicate.isString);

    // If we need to ignore some errors add them here
    const ignoredPnpmErrors: Array<{
      npmError: string;
      log: boolean;
    }> = [];

    try {
      const processOutput = await spawnProcess(command, args, { cwd });
      const depJson = processOutput.stdout;

      const [project] = JSON.parse(depJson);

      return { ...project, dependencies: flattenDependencies(project?.dependencies) };
    } catch (err) {
      if (err instanceof SpawnError) {
        // Only exit with an error if we have critical npm errors for 2nd level inside
        const errors = split('\n', err.stderr);
        const failed = reduce(
          (acc, error) => {
            if (acc) {
              return true;
            }

            return (
              !isEmpty(error) &&
              !ignoredPnpmErrors.some((ignoredError) => startsWith(`npm ERR! ${ignoredError.npmError}`, error))
            );
          },
          false,
          errors
        );

        if (!failed && !isEmpty(err.stdout)) {
          return { stdout: err.stdout };
        }
      }

      throw err;
    }
  }

  /**
   * `pnpm-lock.yaml` can hold two YAML documents: pnpm writes a first one for config dependencies and, since pnpm 12,
   * for the pnpm version the project pins. The project's own lockfile is always the last document.
   */
  parseLockfile(contents: string) {
    const documents = loadAll(contents);
    const lockfile = documents[documents.length - 1];

    if (!Predicate.isObject(lockfile)) {
      throw new Error(`${this.lockfileName} holds no lockfile document`);
    }

    return lockfile;
  }

  /**
   * We should not be modifying 'pnpm-lock.yaml'
   * because this file should be treated as internal to pnpm.
   */
  rebaseLockfile(pathToPackageRoot: string, lockfile: JSONObject) {
    if (lockfile.version) {
      // eslint-disable-next-line no-param-reassign
      lockfile.version = this._rebaseFileReferences(pathToPackageRoot, lockfile.version);
    }

    if (lockfile.dependencies) {
      for (const lockedDependency in lockfile.dependencies) {
        this.rebaseLockfile(pathToPackageRoot, lockedDependency);
      }
    }

    return lockfile;
  }

  async install(cwd: string, extraArgs: Array<string>) {
    const command = /^win/.test(process.platform) ? 'pnpm.cmd' : 'pnpm';

    // the install folder is generated inside the service, which may be part of a pnpm workspace. pnpm ignores such a
    // folder or attaches it to the workspace (rewriting its lockfile) unless it is installed on its own
    const args = ['install', HOISTED_LINKER, '--ignore-workspace', '--no-frozen-lockfile', ...extraArgs];

    await spawnProcess(command, args, { cwd });
  }

  async prune(cwd: string) {
    const command = /^win/.test(process.platform) ? 'pnpm.cmd' : 'pnpm';
    // like install, prune must not see the workspace (e.g. its overrides, which make a frozen CI prune fail)
    const args = ['prune', HOISTED_LINKER, '--ignore-workspace'];

    await spawnProcess(command, args, { cwd });
  }

  async runScripts(cwd: string, scriptNames: string[]) {
    const command = /^win/.test(process.platform) ? 'pnpm.cmd' : 'pnpm';

    await Promise.all(
      scriptNames.map((scriptName) => {
        const args = ['run', scriptName];

        return spawnProcess(command, args, { cwd });
      })
    );
  }

  private _rebaseFileReferences(pathToPackageRoot: string, moduleVersion: string) {
    if (/^file:[^/]{2}/.test(moduleVersion)) {
      const filePath = replace(/^file:/, '', moduleVersion);

      return replace(/\\/g, '/', `file:${pathToPackageRoot}/${filePath}`);
    }

    return moduleVersion;
  }

  renderLockfile(packages: BundledPackage[]) {
    const unique = uniqueByNameAndVersion(packages);

    if (unique.length === 0) {
      return "lockfileVersion: '9.0'\n\npackages: {}\n";
    }

    return `${[
      "lockfileVersion: '9.0'",
      '',
      'packages:',
      ...unique.map((pkg) => `  "${pkg.name}@${pkg.version}":`),
    ].join('\n')}\n`;
  }
}

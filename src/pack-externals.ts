import assert from 'assert';
import * as Arr from 'effect/Array';
import * as Option from 'effect/Option';
import * as Predicate from 'effect/Predicate';
import * as Rec from 'effect/Record';
import * as Struct from 'effect/Struct';
import path from 'path';
import fse from 'fs-extra';
import type {
  createAllowPredicate as CreateAllowPredicateFn,
  findDependencies as FindDependenciesFn,
  findPackagePaths as FindPackagePathsFn,
} from 'esbuild-node-externals/dist/utils';

import { getPackager } from './packagers';
import { findProjectRoot, findUp } from './utils';
import type EsbuildServerlessPlugin from './index';
import { assertIsString } from './helper';
import { getRequiredPeers, readPackageJsonFileSync } from './utils/package-json';
import { expandPatterns, matchesAnyPattern } from './utils/pattern';
import { formatPackageSpec, isWorkspaceProtocol, toDependencyMap } from './utils/version';
import type { PackageJson } from './utils/package-json';

// npm can't install a version that only a workspace resolves outside that workspace, so use the installed version
export function getModuleVersion(
  dependencyVersion: string | undefined,
  installedVersion: string | undefined
): string | undefined {
  if (isWorkspaceProtocol(dependencyVersion)) {
    return installedVersion;
  }

  return dependencyVersion || installedVersion;
}

/**
 * Resolve the needed versions of production dependencies for external modules.
 * @this - The active plugin instance
 */
export function getProdModules(
  this: EsbuildServerlessPlugin,
  externalModules: { external: string }[],
  packageJsonPath: string,
  rootPackageJsonPath: string
) {
  const packageJson = Option.getOrThrowWith(
    readPackageJsonFileSync(packageJsonPath),
    () => new Error(`Cannot find ${packageJsonPath}`)
  );

  // only process the module stated in dependencies section
  if (!packageJson.dependencies) {
    return [];
  }

  const prodModules: string[] = [];

  // Get versions of all transient modules
  // eslint-disable-next-line max-statements
  externalModules.forEach((externalModule) => {
    // (1) If not present in Dev Dependencies or Dependencies
    if (
      !packageJson.dependencies?.[externalModule.external] &&
      !packageJson.devDependencies?.[externalModule.external]
    ) {
      this.log.debug(
        `INFO: Runtime dependency '${externalModule.external}' not found in dependencies or devDependencies. It has been excluded automatically.`
      );

      return;
    }

    // (2) If present in Dev Dependencies
    if (
      !packageJson.dependencies?.[externalModule.external] &&
      packageJson.devDependencies?.[externalModule.external]
    ) {
      // To minimize the chance of breaking setups we whitelist packages available on AWS here. These are due to the previously missing check
      // most likely set in devDependencies and should not lead to an error now.
      const ignoredDevDependencies = ['aws-sdk'];

      if (!ignoredDevDependencies.includes(externalModule.external)) {
        // Runtime dependency found in devDependencies but not forcefully excluded
        this.log.error(`ERROR: Runtime dependency '${externalModule.external}' found in devDependencies.`);

        // eslint-disable-next-line @typescript-eslint/ban-ts-comment
        // @ts-ignore Serverless typings (as of v3.0.2) are incorrect
        throw new this.serverless.classes.Error(`Serverless-webpack dependency error: ${externalModule.external}.`);
      }

      this.log.debug(
        `INFO: Runtime dependency '${externalModule.external}' found in devDependencies. It has been excluded automatically.`
      );

      return;
    }

    // (3) otherwise let's get the version

    // get module package - either from root or local node_modules - will be used for version and peer deps
    const rootModulePackagePath = path.join(
      path.dirname(rootPackageJsonPath),
      'node_modules',
      externalModule.external,
      'package.json'
    );

    const localModulePackagePath = path.join(
      process.cwd(),
      path.dirname(packageJsonPath),
      'node_modules',
      externalModule.external,
      'package.json'
    );

    // eslint-disable-next-line no-nested-ternary
    const modulePackagePath = fse.pathExistsSync(localModulePackagePath)
      ? localModulePackagePath
      : fse.pathExistsSync(rootModulePackagePath)
      ? rootModulePackagePath
      : null;

    const modulePackage: PackageJson = modulePackagePath ? require(modulePackagePath) : {};

    // Get version
    const dependencyVersion = packageJson.dependencies?.[externalModule.external];
    const moduleVersion = getModuleVersion(dependencyVersion, modulePackage.version);

    if (isWorkspaceProtocol(dependencyVersion) && !moduleVersion) {
      this.log.warning(
        `WARNING: Could not resolve '${dependencyVersion}' for '${externalModule.external}' because the module is not installed. The latest version will be packed instead.`
      );
    }

    // add dep with version if we have it - versionless otherwise
    prodModules.push(
      moduleVersion ? formatPackageSpec(externalModule.external, moduleVersion) : externalModule.external
    );

    // Check if the module has any peer dependencies and include them too
    try {
      // find peer dependencies but remove optional ones and excluded ones
      assert(this.buildOptions, 'buildOptions not defined');

      const requiredPeers = getRequiredPeers(modulePackage, this.buildOptions.exclude);

      if (requiredPeers.length > 0) {
        this.log.debug(`Adding explicit non-optionals peers for dependency ${externalModule.external}`);
        const peerModules = getProdModules.call(
          this,
          requiredPeers.map((external) => ({ external })),
          packageJsonPath,
          rootPackageJsonPath
        );

        Array.prototype.push.apply(prodModules, peerModules);
      }
    } catch (error) {
      this.log.warning(`WARNING: Could not check for peer dependencies of ${externalModule.external}`);
    }
  });

  return prodModules;
}

/**
 * The external modules to pack: the names in `external`, with each pattern replaced by the dependencies of the service
 * it matches, without the ones that `exclude` leaves out.
 * @this - The active plugin instance
 */
export function resolveExternalModules(
  this: EsbuildServerlessPlugin,
  externals: string[],
  packageJsonPath: string
): { external: string }[] {
  const packageJson = Option.getOrThrowWith(
    readPackageJsonFileSync(packageJsonPath),
    () => new Error(`Cannot find ${packageJsonPath}`)
  );

  const { names, unmatched } = expandPatterns(externals, Rec.keys(packageJson.dependencies ?? {}));

  unmatched.forEach((pattern) => {
    this.log.warning(
      `WARNING: The external pattern '${pattern}' matches none of the dependencies in ${packageJsonPath}.`
    );
  });

  return names
    .filter((external) => !matchesAnyPattern(external, this.buildOptions?.exclude ?? []))
    .map((external) => ({ external }));
}

export function nodeExternalsPluginUtilsPath(): string | undefined {
  try {
    const resolvedPackage = require.resolve('esbuild-node-externals/dist/utils', {
      paths: [process.cwd()],
    });

    return resolvedPackage;
  } catch {
    // No-op
  }
}

/**
 * We need a performant algorithm to install the packages for each single
 * function (in case we package individually).
 * (1) We fetch ALL packages needed by ALL functions in a first step
 * and use this as a base npm checkout. The checkout will be done to a
 * separate temporary directory with a package.json that contains everything.
 * (2) For each single compile we copy the whole node_modules to the compile
 * directory and create a (function) compile specific package.json and store
 * it in the compile directory. Now we start npm again there, and npm will just
 * remove the superfluous packages and optimize the remaining dependencies.
 * This will utilize the npm cache at its best and give us the needed results
 * and performance.
 */
// eslint-disable-next-line max-statements
export async function packExternalModules(this: EsbuildServerlessPlugin) {
  assert(this.buildOptions, 'buildOptions not defined');

  const upperPackageJson = findUp('package.json');

  const { plugins } = this;

  if (plugins && plugins.map((plugin) => plugin.name).includes('node-externals')) {
    const utilsPath = nodeExternalsPluginUtilsPath();

    if (utilsPath) {
      const {
        findDependencies,
        findPackagePaths,
        createAllowPredicate,
      }: {
        findDependencies: typeof FindDependenciesFn;
        findPackagePaths: typeof FindPackagePathsFn;
        createAllowPredicate: typeof CreateAllowPredicateFn;
      } = require(utilsPath);

      this.buildOptions.external = findDependencies({
        packagePaths: findPackagePaths(),
        dependencies: true,
        devDependencies: false,
        peerDependencies: false,
        optionalDependencies: false,
        allowWorkspaces: false,
        allowPredicate: createAllowPredicate(this.buildOptions.nodeExternals?.allowList ?? []),
      });
    }
  }

  const externals: string[] =
    Array.isArray(this.buildOptions.external) &&
    this.buildOptions.exclude !== '*' &&
    !this.buildOptions.exclude.includes('*')
      ? this.buildOptions.external.filter(Predicate.not(matchesAnyPattern(this.buildOptions.exclude)))
      : [];

  if (!externals.length) {
    return;
  }

  // Read plugin configuration
  // get the root package.json by looking up until we hit a lockfile
  // if this is a yarn workspace, it will be the monorepo package.json
  const rootPackageJsonPath = path.join(findProjectRoot() || '', './package.json');
  // get the local package.json by looking up until we hit a package.json file
  // if this is *not* a yarn workspace, it will be the same as rootPackageJsonPath
  const packageJsonPath =
    this.buildOptions.packagePath ||
    (upperPackageJson && path.relative(process.cwd(), path.join(upperPackageJson, './package.json')));

  assert(packageJsonPath, 'packageJsonPath is not defined');

  // Determine and create packager
  const packager = await getPackager.call(this, this.buildOptions.packager, this.buildOptions.packagerOptions);

  // Fetch needed original package.json sections
  const sectionNames = packager.copyPackageSectionNames;

  type ScriptsRecord = Record<`script${number}`, string>;

  // Get scripts from packager options
  const packagerScripts: ScriptsRecord =
    typeof this.buildOptions.packagerOptions?.scripts !== 'undefined'
      ? (Array.isArray(this.buildOptions.packagerOptions.scripts)
          ? this.buildOptions.packagerOptions.scripts
          : [this.buildOptions.packagerOptions.scripts]
        ).reduce<ScriptsRecord>((scripts, script, index) => {
          // eslint-disable-next-line no-param-reassign
          scripts[`script${index}`] = script;

          return scripts;
        }, {})
      : {};

  const rootPackageJson: Record<string, unknown> = this.serverless.utils.readFileSync(rootPackageJsonPath);

  const isWorkspace = !!rootPackageJson.workspaces;

  const packageJson: Record<string, unknown> = isWorkspace
    ? (packageJsonPath && this.serverless.utils.readFileSync(packageJsonPath)) || {}
    : rootPackageJson;

  const packageSections = Struct.pick(packageJson, sectionNames);

  if (!Rec.isEmptyRecord(packageSections)) {
    this.log.debug(`Using package.json sections ${Rec.keys(packageSections).join(', ')}`);
  }

  // Get first level dependency graph
  this.log.debug(`Fetch dependency graph from ${packageJson}`);

  // (1) Generate dependency composition
  const externalModules = resolveExternalModules.call(this, externals, packageJsonPath);
  const compositeModules = Arr.dedupe(getProdModules.call(this, externalModules, packageJsonPath, rootPackageJsonPath));

  if (Arr.isArrayEmpty(compositeModules)) {
    // The compiled code does not reference any external modules at all
    this.log.warning('No external modules needed');

    return;
  }

  // (1.a) Install all needed modules
  const compositeModulePath = this.buildDirPath;

  assertIsString(compositeModulePath, 'compositeModulePath is not a string');

  const compositePackageJson = path.join(compositeModulePath, 'package.json');

  // (1.a.1) Create a package.json
  const relativePath = path.relative(compositeModulePath, path.dirname(packageJsonPath));
  const compositePackage = {
    name: this.serverless.service.service,
    version: '1.0.0',
    description: `Packaged externals for ${this.serverless.service.service}`,
    private: true,
    scripts: packagerScripts,
    ...packageSections,
    dependencies: {
      ...(packageSections.dependencies as Record<string, string> | undefined),
      // We have to rebase file references to the target package.json
      ...toDependencyMap(compositeModules, relativePath),
    },
  };
  this.serverless.utils.writeFileSync(compositePackageJson, JSON.stringify(compositePackage, null, 2));

  // (1.a.2) Copy package-lock.json if it exists, to prevent unwanted upgrades
  const packageLockPath = path.join(process.cwd(), path.dirname(packageJsonPath), packager.lockfileName);
  const exists = await fse.pathExists(packageLockPath);

  if (exists) {
    this.log.verbose('Package lock found - Using locked versions');
    try {
      let packageLockFile = packager.parseLockfile(await fse.readFile(packageLockPath, 'utf8'));

      packageLockFile = packager.rebaseLockfile(relativePath, packageLockFile);
      if (Predicate.isObject(packageLockFile)) {
        packageLockFile = JSON.stringify(packageLockFile, null, 2);
      }

      this.serverless.utils.writeFileSync(
        path.join(compositeModulePath, packager.lockfileName),
        packageLockFile as string
      );
    } catch (error) {
      this.log.warning(`Warning: Could not read lock file${error instanceof Error ? `: ${error.message}` : ''}`);
    }
  }

  // GOOGLE: Copy modules only if not google-cloud-functions
  // GCF Auto installs the package json
  if (this.serverless?.service?.provider?.name === 'google') {
    return;
  }

  const start = Date.now();

  this.log.verbose(`Packing external modules: ${compositeModules.join(', ')}`);
  const { installExtraArgs } = this.buildOptions;

  await packager.install(compositeModulePath, installExtraArgs, exists);
  this.log.debug(`Package took [${Date.now() - start} ms]`);

  // Prune extraneous packages - removes not needed ones
  const startPrune = Date.now();

  await packager.prune(compositeModulePath);

  this.log.debug(`Prune: ${compositeModulePath} [${Date.now() - startPrune} ms]`);

  assertIsString(this.buildDirPath, 'buildDirPath is not a string');

  // Run packager scripts
  if (Object.keys(packagerScripts).length > 0) {
    const startScripts = Date.now();

    await packager.runScripts(this.buildDirPath, Object.keys(packagerScripts));

    this.log.debug(
      `Packager scripts took [${Date.now() - startScripts} ms].\nExecuted scripts: ${Object.values(packagerScripts).map(
        (script) => `\n  ${script}`
      )}`
    );
  }
}

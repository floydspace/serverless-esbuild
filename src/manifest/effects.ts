import * as Effect from 'effect/Effect';
import * as Option from 'effect/Option';
import type * as PlatformError from 'effect/PlatformError';
import * as Schema from 'effect/Schema';
import path from 'path';

import { FsUtils } from '../utils/effect-fs';
import type { InvalidJsonError } from '../utils/effect-fs';
import { PACKAGE_JSON, readPackageJson } from '../utils/package-json';
import { bundledInputs, parseNodeModulesInput } from './core';
import type { BundledPackage, MetafileLike, PackageLocation } from './core';

export class MetafileMissingError extends Schema.TaggedError<MetafileMissingError>()('MetafileMissingError', {
  message: Schema.String,
}) {}

export class PackageVersionUnreadableError extends Schema.TaggedError<PackageVersionUnreadableError>()(
  'PackageVersionUnreadableError',
  { packageName: Schema.String, manifestPath: Schema.String, message: Schema.String }
) {}

export interface ManifestFile {
  localPath: string;
  rootPath: string;
}

const unreadableVersion = (packageName: string, manifestPath: string) =>
  new PackageVersionUnreadableError({
    packageName,
    manifestPath,
    message: `bundledManifest: could not read the version of "${packageName}" from ${manifestPath}`,
  });

/** Reads the name and version of a package from its own package.json */
const readPackage = Effect.fnUntraced(function* (location: PackageLocation, cwd: string) {
  const manifest = yield* readPackageJson(path.resolve(cwd, location.packageDirectory));
  const manifestPath = path.join(location.packageDirectory, PACKAGE_JSON);
  const { name, version } = yield* Option.match(manifest, {
    onNone: () => Effect.fail(unreadableVersion(location.directoryName, manifestPath)),
    onSome: Effect.succeed,
  });

  if (!version) {
    return yield* unreadableVersion(location.directoryName, manifestPath);
  }

  return { version, name: name ?? location.directoryName, path: location.installPath };
});

/**
 * Lists the packages whose files were bundled, based on the inputs of an esbuild metafile.
 * The version of each package is read from its own package.json, which works for every `node_modules` layout
 * (npm, yarn and pnpm's `.pnpm` store) and does not depend on the configured packager.
 */
export const extractBundledPackages = Effect.fnUntraced(function* (metafile: MetafileLike | undefined, cwd: string) {
  if (!metafile) {
    return yield* new MetafileMissingError({ message: 'bundledManifest: esbuild did not return a metafile' });
  }

  // many files of a package are bundled, but it only needs to be read once
  const locations = new Map<string, PackageLocation>();

  for (const input of bundledInputs(metafile)) {
    const location = parseNodeModulesInput(input);

    if (location && !locations.has(location.installPath)) {
      locations.set(location.installPath, location);
    }
  }

  return yield* Effect.forEach([...locations.values()], (location) => readPackage(location, cwd));
});

const SKIPPED_ENTRIES = new Set(['.bin', '.cache']);

/** Lists the packages installed in a node_modules folder (npm, yarn and pnpm layouts) */
export const collectInstalledPackages: (
  nodeModulesDir: string,
  relativePath?: string
) => Effect.Effect<BundledPackage[], PlatformError.PlatformError | InvalidJsonError, FsUtils> = Effect.fnUntraced(
  function* (nodeModulesDir: string, relativePath = 'node_modules') {
    const fsUtils = yield* FsUtils;

    if (!(yield* fsUtils.exists(nodeModulesDir))) {
      return [];
    }

    const visitPackage = Effect.fnUntraced(function* (directory: string, installPath: string, directoryName: string) {
      const manifest = yield* readPackageJson(directory);
      const nested = yield* collectInstalledPackages(
        path.join(directory, 'node_modules'),
        `${installPath}/node_modules`
      );

      return Option.match(manifest, {
        onNone: () => nested,
        onSome: ({ name, version }) =>
          version ? [{ version, name: name ?? directoryName, path: installPath }, ...nested] : nested,
      });
    });

    // symlinks (pnpm) point into `.pnpm`, which is visited itself
    const directories = (yield* fsUtils.readDirectoryEntries(nodeModulesDir)).filter(
      ({ name, type }) => type === 'Directory' && !SKIPPED_ENTRIES.has(name)
    );

    const found = yield* Effect.forEach(directories, ({ name }) => {
      const directory = path.join(nodeModulesDir, name);

      if (name === '.pnpm') {
        return Effect.gen(function* () {
          const stores = (yield* fsUtils.readDirectoryEntries(directory)).filter(({ type }) => type === 'Directory');
          const packages = yield* Effect.forEach(stores, (store) =>
            collectInstalledPackages(
              path.join(directory, store.name, 'node_modules'),
              `${relativePath}/.pnpm/${store.name}/node_modules`
            )
          );

          return packages.flat();
        });
      }

      if (name.startsWith('@')) {
        return Effect.gen(function* () {
          const scoped = (yield* fsUtils.readDirectoryEntries(directory)).filter(({ type }) => type === 'Directory');
          const packages = yield* Effect.forEach(scoped, (child) =>
            visitPackage(
              path.join(directory, child.name),
              `${relativePath}/${name}/${child.name}`,
              `${name}/${child.name}`
            )
          );

          return packages.flat();
        });
      }

      return visitPackage(directory, `${relativePath}/${name}`, name);
    });

    return found.flat();
  }
);

/** Writes a lockfile into `directory` and returns the file entry that places it at the root of a zip */
export const writeManifest = Effect.fnUntraced(function* (directory: string, lockfileName: string, contents: string) {
  const fsUtils = yield* FsUtils;
  const rootPath = path.join(directory, lockfileName);

  yield* fsUtils.writeFile(rootPath, contents);

  return { rootPath, localPath: lockfileName } satisfies ManifestFile;
});

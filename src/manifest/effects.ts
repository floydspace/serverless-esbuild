import * as Effect from 'effect/Effect';
import * as Option from 'effect/Option';
import type * as PlatformError from 'effect/PlatformError';
import * as Predicate from 'effect/Predicate';
import * as Schema from 'effect/Schema';
import path from 'path';

import { FsUtils } from '../utils/effect-fs';
import type { InvalidJsonError } from '../utils/effect-fs';
import { LOCKFILE_NAMES, parseInput, renderLockfile } from './core';
import type { BundledPackage, InputReference, LockfileFormat, ProjectInfo } from './core';

export class MetafileMissingError extends Schema.TaggedError<MetafileMissingError>()('MetafileMissingError', {
  message: Schema.String,
}) {}

export class InvalidPnpmDirectoryError extends Schema.TaggedError<InvalidPnpmDirectoryError>()(
  'InvalidPnpmDirectoryError',
  { directory: Schema.String, message: Schema.String }
) {}

export class PackageVersionUnreadableError extends Schema.TaggedError<PackageVersionUnreadableError>()(
  'PackageVersionUnreadableError',
  { packageName: Schema.String, manifestPath: Schema.String, message: Schema.String }
) {}

export interface MetafileLike {
  inputs: Record<string, unknown>;
}

export interface ManifestFile {
  localPath: string;
  rootPath: string;
}

interface PackageJson {
  name?: string;
  version?: string;
}

const readPackageJson = Effect.fn('Manifest.readPackageJson')(function* (directory: string) {
  const fsUtils = yield* FsUtils;
  const file = path.join(directory, 'package.json');

  if (!(yield* fsUtils.exists(file))) {
    return Option.none<PackageJson>();
  }

  const contents = yield* fsUtils.readJson(file);

  if (!Predicate.isObject(contents)) {
    return Option.none<PackageJson>();
  }

  const { name, version } = contents as Record<string, unknown>;

  return Option.some<PackageJson>({
    ...(Predicate.isString(name) && { name }),
    ...(Predicate.isString(version) && { version }),
  });
});

const unreadableVersion = (packageName: string, manifestPath: string) =>
  new PackageVersionUnreadableError({
    packageName,
    manifestPath,
    message: `bundledManifest: could not read the version of "${packageName}" from ${manifestPath}`,
  });

const resolveReference = Effect.fn('Manifest.resolveReference')(function* (reference: InputReference, cwd: string) {
  switch (reference._tag) {
    case 'resolved':
      return reference.pkg;
    case 'invalidPnpm':
      return yield* new InvalidPnpmDirectoryError({
        directory: reference.directory,
        message: `bundledManifest: could not parse the pnpm package directory "${reference.directory}"`,
      });
    case 'hoisted': {
      const manifest = yield* readPackageJson(path.resolve(cwd, reference.packageDirectory));
      const manifestPath = path.join(reference.packageDirectory, 'package.json');

      return yield* Option.match(manifest, {
        onNone: () => Effect.fail(unreadableVersion(reference.directoryName, manifestPath)),
        onSome: ({ name, version }) =>
          version
            ? Effect.succeed<BundledPackage>({
                version,
                name: name ?? reference.directoryName,
                path: reference.installPath,
              })
            : Effect.fail(unreadableVersion(reference.directoryName, manifestPath)),
      });
    }
  }
});

/**
 * Lists the npm packages whose files were bundled, based on the inputs of an esbuild metafile.
 * pnpm layouts carry the version in the path, for others it is read from the package's package.json.
 */
export const extractBundledPackages = Effect.fn('Manifest.extractBundledPackages')(function* (
  metafile: MetafileLike | undefined,
  cwd: string
) {
  if (!metafile) {
    return yield* new MetafileMissingError({ message: 'bundledManifest: esbuild did not return a metafile' });
  }

  const references = new Map<string, InputReference>();

  for (const input of Object.keys(metafile.inputs)) {
    const reference = parseInput(input);

    if (reference) {
      const installPath = reference._tag === 'resolved' ? reference.pkg.path : reference.installPath;

      references.set(installPath, references.get(installPath) ?? reference);
    }
  }

  return yield* Effect.forEach([...references.values()], (reference) => resolveReference(reference, cwd));
});

const SKIPPED_ENTRIES = new Set(['.bin', '.cache']);

/** Lists the packages installed in a node_modules folder (npm, yarn and pnpm layouts) */
export const collectInstalledPackages: (
  nodeModulesDir: string,
  relativePath?: string
) => Effect.Effect<BundledPackage[], PlatformError.PlatformError | InvalidJsonError, FsUtils> = Effect.fn(
  'Manifest.collectInstalledPackages'
)(function* (nodeModulesDir: string, relativePath = 'node_modules') {
  const fsUtils = yield* FsUtils;

  if (!(yield* fsUtils.exists(nodeModulesDir))) {
    return [];
  }

  const visitPackage = Effect.fn('Manifest.visitPackage')(function* (
    directory: string,
    installPath: string,
    directoryName: string
  ) {
    const manifest = yield* readPackageJson(directory);
    const nested = yield* collectInstalledPackages(path.join(directory, 'node_modules'), `${installPath}/node_modules`);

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
});

/** Writes the lockfile into `directory` and returns the file entry that places it at the root of a zip */
export const writeManifest = Effect.fn('Manifest.writeManifest')(function* (
  directory: string,
  format: LockfileFormat,
  packages: BundledPackage[],
  project: ProjectInfo
) {
  const fsUtils = yield* FsUtils;
  const localPath = LOCKFILE_NAMES[format];
  const rootPath = path.join(directory, localPath);

  yield* fsUtils.writeFile(rootPath, renderLockfile(format, packages, project));

  return { rootPath, localPath } satisfies ManifestFile;
});

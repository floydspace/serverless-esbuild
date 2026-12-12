import * as Effect from 'effect/Effect';
import * as Option from 'effect/Option';
import * as Rec from 'effect/Record';
import * as Schema from 'effect/Schema';
import path from 'path';

import { FsUtils } from './effect-fs';
import { matchesAnyPattern } from './pattern';

export const PACKAGE_JSON = 'package.json';

// third party packages sometimes have malformed fields (e.g. a `main` that is null or an object), which are treated
// as missing so they never fail a read
const Text = Schema.String.pipe(Schema.catchDecoding(() => Effect.succeedNone));
const DependencyMap = Schema.Record(Schema.String, Schema.String).pipe(Schema.catchDecoding(() => Effect.succeedNone));
const PeerMeta = Schema.Record(Schema.String, Schema.Struct({ optional: Schema.optional(Schema.Boolean) })).pipe(
  Schema.catchDecoding(() => Effect.succeedNone)
);

/** The fields of a package.json that this plugin reads, which all are optional. Other fields are ignored. */
export const PackageJson = Schema.Struct({
  name: Schema.optional(Text),
  version: Schema.optional(Text),
  main: Schema.optional(Text),
  dependencies: Schema.optional(DependencyMap),
  devDependencies: Schema.optional(DependencyMap),
  peerDependencies: Schema.optional(DependencyMap),
  peerDependenciesMeta: Schema.optional(PeerMeta),
});

export type PackageJson = typeof PackageJson.Type;

/**
 * Reads a package.json file, which is `none` when the file does not exist.
 * Fails when the file is not valid JSON. Fields with an unexpected type are treated as missing.
 */
export const readPackageJsonFile = (file: string) =>
  Effect.gen(function* () {
    const fsUtils = yield* FsUtils;

    if (!(yield* fsUtils.exists(file))) {
      return Option.none<PackageJson>();
    }

    return Option.some(yield* fsUtils.readJson(PackageJson, file));
  });

/** Reads the package.json of a directory, see `readPackageJsonFile` */
export const readPackageJson = (directory: string) => readPackageJsonFile(path.join(directory, PACKAGE_JSON));

/** Synchronous `readPackageJsonFile`, for code that is not asynchronous yet. Throws on failure. */
export const readPackageJsonFileSync = (file: string) =>
  readPackageJsonFile(file).pipe(Effect.provide(FsUtils.layerSync), Effect.runSync);

/** Synchronous `readPackageJson`, for code that is not asynchronous yet. Throws on failure. */
export const readPackageJsonSync = (directory: string) => readPackageJsonFileSync(path.join(directory, PACKAGE_JSON));

/**
 * The names of the peer dependencies of a package that have to be installed along with it: all of them, except the
 * ones that `peerDependenciesMeta` marks as optional and the ones that are excluded.
 * @param pkg - The package.json of the package.
 * @param exclude - The names to leave out, which may contain a `*`. A string is taken for the list of its characters.
 *
 * Known edge cases, kept as they were: the fields are not checked, so peer dependencies that are a string or an array
 * give the name `0`, and a meta that is `null` for a peer dependency throws a `TypeError`.
 */
export const getRequiredPeers = (
  pkg: Pick<PackageJson, 'peerDependencies' | 'peerDependenciesMeta'>,
  exclude: Iterable<string> = []
): string[] => {
  const optionalPeers = Rec.keys(Rec.filter(pkg.peerDependenciesMeta ?? {}, (meta) => !!meta.optional));

  const excluded = [...exclude];

  return Rec.keys(pkg.peerDependencies ?? {}).filter(
    (name) => !optionalPeers.includes(name) && !matchesAnyPattern(excluded, name)
  );
};

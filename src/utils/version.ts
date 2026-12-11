import { dual, pipe } from 'effect/Function';

import { rebasePath } from './path';

// Helpers for the version of a dependency, which is the string in the `dependencies` of a package.json or a lockfile:
// a semver range, a tag, or a reference to a file such as `file:../lib`. And for the package specifier `name@version`,
// which can have a scope: `@scope/name@1.2.3`. They do not compare or parse semver versions.

// What counts as a path in a version follows npm (`isFileSpec` of npm-package-arg): a version is a path when it starts
// with `file:` or with a dot. Any other version, such as `lib` or `latest`, is a version name, a tag or an alias.
const FILE_PROTOCOL = 'file:';

/**
 * Applies a function to the path of a version that uses the `file:` protocol and keeps the protocol, so `file:lib` and
 * a function that adds `../` give `file:../lib`. Any other version is returned as it is, without calling the function.
 *
 * It can be used as data first, `mapFilePath(version, f)`, and as data last, `pipe(version, mapFilePath(f))`.
 */
export const mapFilePath: {
  (f: (filePath: string) => string): (version: string) => string;
  (version: string, f: (filePath: string) => string): string;
} = dual(2, (version: string, f: (filePath: string) => string) =>
  version.startsWith(FILE_PROTOCOL) ? `${FILE_PROTOCOL}${f(version.slice(FILE_PROTOCOL.length))}` : version
);

// a path that starts with a slash or, on Windows, with a drive letter, is absolute
const isAbsolutePath = (filePath: string) => filePath.startsWith('/') || /^[A-Za-z]:/.test(filePath);

// `file:lib`, `file:./lib` and `file:../lib` are relative, `file:/abs/lib` and `file:C:\lib` are not
const isRelativeFileProtocol = (version: string) => {
  if (!version.startsWith(FILE_PROTOCOL)) {
    return false;
  }

  const filePath = version.slice(FILE_PROTOCOL.length);

  return filePath !== '' && !isAbsolutePath(filePath);
};

// the shorthand of a relative file dependency in a package.json: `./lib` and `../lib`
const isRelativePath = (version: string) => version.startsWith('.');

// without the `file:` protocol, only a path that starts with a dot is a path: `lib` is a tag and `packages/lib` is a git
// shorthand. So a normalized path, which can lose its dot, gets it back.
const asPlainPath = (filePath: string) => (isRelativePath(filePath) ? filePath : `./${filePath}`);

/**
 * Rebases a version that uses the `file:` protocol with a relative path, such as `file:lib`, `file:./lib` or
 * `file:../lib`, so it is relative to `pathToPackageRoot`. Any other version is returned as it is, which includes an
 * absolute path such as `file:/abs/lib` and the plain paths `./lib` and `../lib`. These are the file versions that a
 * lockfile contains.
 */
export const rebaseFileProtocol = (pathToPackageRoot: string, version: string): string =>
  isRelativeFileProtocol(version) ? mapFilePath(version, rebasePath(pathToPackageRoot)) : version;

/**
 * Rebases a dependency of a package.json that points to a file, so it is relative to `pathToPackageRoot`. That is the
 * `file:` protocol, see `rebaseFileProtocol`, and a plain path that starts with a dot, such as `./lib` and `../lib`.
 * A plain path is rebased without a `file:` prefix and still starts with a dot, so it stays a path. Any other version,
 * such as a semver range, a tag or an absolute path, is returned as it is.
 */
export const rebaseFileReferences = (pathToPackageRoot: string, version: string): string =>
  isRelativePath(version)
    ? pipe(version, rebasePath(pathToPackageRoot), asPlainPath)
    : rebaseFileProtocol(pathToPackageRoot, version);

/**
 * Splits a package specifier into the name and the version. The name can have a scope.
 * The version is an empty string when the specifier has none, so a missing version (`lodash`) and an empty one
 * (`lodash@`) cannot be told apart, and `formatPackageSpec` gives `lodash@` for both.
 */
export const parsePackageSpec = (spec: string): { name: string; version: string } => {
  /*
   * This regex supports these cases:
   * - package@version (single '@' is the separator) => returns 'package'
   * - @org/package@version ('@' for org name and version separator) => returns '@org/package'
   * - @org/package@git+ssh://git@github.com/org/package (last '@' is not a name / version separator) => returns '@org/package'
   */
  const packageNameMatch = spec.match(/^(@[^@]+|[^@]+)/);

  if (!packageNameMatch) {
    return {
      name: spec,
      version: '',
    };
  }

  // Everything after the name is the version (separated by a single '@'):
  const versionStartIndex = packageNameMatch[0].length + 1;

  return {
    name: packageNameMatch[0],
    version: spec.slice(versionStartIndex),
  };
};

/** Puts the name and the version of a package together as a package specifier, the opposite of `parsePackageSpec` */
export const formatPackageSpec = (name: string, version: string) => `${name}@${version}`;

// `workspace:` and `catalog:` versions are defined by a workspace, so only that workspace can resolve them
const WORKSPACE_PROTOCOLS = ['catalog:', 'workspace:'];

/** A version that uses the `workspace:` or the `catalog:` protocol */
export const isWorkspaceProtocol = (version: string | undefined): version is string =>
  !!version && WORKSPACE_PROTOCOLS.some((protocol) => version.startsWith(protocol));

/**
 * Maps the name of each package specifier to its version, which is the `dependencies` of a package.json. The file
 * references are rebased onto `pathToPackageRoot`, see `rebaseFileReferences`. A specifier without a version gives an
 * empty version, and a specifier without a name is skipped. A package that is in the list more than once keeps its
 * last version, at its first position.
 * @param specs - The package specifiers, like `lodash@^4.17.0` and `@scope/package@1.2.3`.
 * @param pathToPackageRoot - The path from the package.json that gets the dependencies to the package of the project.
 */
export const toDependencyMap = (specs: string[], pathToPackageRoot: string): Record<string, string> =>
  Object.fromEntries(
    specs.flatMap((spec) => {
      const { name, version } = parsePackageSpec(spec);

      return name ? [[name, rebaseFileReferences(pathToPackageRoot, version)]] : [];
    })
  );

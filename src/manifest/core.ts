/**
 * Pure, dependency free logic of the dependency manifest: it turns the inputs of an esbuild metafile into package
 * references. It has no file system or plugin dependencies, so it can be reused or extracted on its own.
 * Rendering the lockfiles is up to the packagers.
 */

export interface BundledPackage {
  name: string;
  version: string;
  /** Install path relative to the project root, e.g. `node_modules/a/node_modules/b` */
  path: string;
}

export interface ProjectInfo {
  name: string;
  version?: string;
}

/** A package whose version is part of the path, so it is already resolved (pnpm) */
interface ResolvedReference {
  _tag: 'resolved';
  pkg: BundledPackage;
}

/** A pnpm package directory that does not follow the `<name>@<version>` pattern */
interface InvalidPnpmReference {
  _tag: 'invalidPnpm';
  installPath: string;
  directory: string;
}

/** A package whose version has to be read from its own package.json (npm, yarn) */
interface HoistedReference {
  _tag: 'hoisted';
  installPath: string;
  /** Directory of the package as seen from the esbuild working directory, may start with `../` */
  packageDirectory: string;
  /** Name as found in node_modules, which differs from the package name for aliases */
  directoryName: string;
}

export type InputReference = ResolvedReference | InvalidPnpmReference | HoistedReference;

const PNPM_PACKAGE = /(?:^|\/)node_modules\/\.pnpm\/([^/]+)\/node_modules\//;
const NODE_MODULES = /(?:^|\/)node_modules\//g;

/** Parses `@scope+name@1.0.0_peer@2.0.0`, where the scope separator is encoded as `+` */
const parsePnpmDirectory = (directory: string) => {
  const versionSeparator = directory.indexOf('@', 1);

  if (versionSeparator === -1) {
    return undefined;
  }

  const rawName = directory.slice(0, versionSeparator);
  const version = directory.slice(versionSeparator + 1).split(/[_(]/)[0];

  return version ? { version, name: rawName.startsWith('@') ? rawName.replace('+', '/') : rawName } : undefined;
};

/**
 * Describes the package an esbuild metafile input belongs to.
 * Returns `undefined` for inputs outside of node_modules.
 */
export const parseInput = (input: string): InputReference | undefined => {
  const normalized = input.replace(/\\/g, '/');
  const matches = [...normalized.matchAll(NODE_MODULES)];
  const first = matches[0];
  const last = matches[matches.length - 1];

  if (!first || !last) {
    return undefined;
  }

  const pnpm = PNPM_PACKAGE.exec(normalized);

  if (pnpm) {
    const directory = pnpm[1] as string;
    const parsed = parsePnpmDirectory(directory);

    if (!parsed) {
      return { directory, _tag: 'invalidPnpm', installPath: `node_modules/.pnpm/${directory}` };
    }

    const installPath = `node_modules/.pnpm/${directory}/node_modules/${parsed.name}`;

    return { _tag: 'resolved', pkg: { ...parsed, path: installPath } };
  }

  const lastEnd = (last.index as number) + last[0].length;
  const afterLast = normalized.slice(lastEnd).split('/');
  const directoryName = afterLast.slice(0, afterLast[0]?.startsWith('@') ? 2 : 1).join('/');
  const packageDirectory = normalized.slice(0, lastEnd) + directoryName;

  return {
    directoryName,
    packageDirectory,
    _tag: 'hoisted',
    installPath: packageDirectory.slice(first.index === 0 ? 0 : (first.index as number) + 1),
  };
};

/** Removes duplicates by name and version, sorted by name and then version */
export const uniqueByNameAndVersion = (packages: BundledPackage[]) =>
  [...new Map(packages.map((pkg) => [`${pkg.name}@${pkg.version}`, pkg])).values()].sort(
    (a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version)
  );

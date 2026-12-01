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

/** The inputs of an esbuild metafile, which are the files that were bundled */
export interface MetafileLike {
  outputs: Record<string, { inputs: Record<string, { bytesInOutput: number }> }>;
}

/**
 * The files that contribute code to the outputs of a metafile. `metafile.inputs` is not used because it also lists
 * files that were parsed but dropped by tree shaking, which are not part of the artifact.
 */
export const bundledInputs = (metafile: MetafileLike): string[] => [
  ...new Set(
    Object.values(metafile.outputs).flatMap(({ inputs }) =>
      Object.entries(inputs)
        .filter(([, { bytesInOutput }]) => bytesInOutput > 0)
        .map(([input]) => input)
    )
  ),
];

/** A package found in a node_modules folder, whose version is not known yet */
export interface PackageLocation {
  installPath: string;
  /** Directory of the package as seen from the esbuild working directory, may start with `../` */
  packageDirectory: string;
  /** Name as found in node_modules, which differs from the package name for aliases */
  directoryName: string;
}

const NODE_MODULES = /(?:^|\/)node_modules\//g;

const normalizeSeparators = (input: string) => input.replace(/\\/g, '/');

/**
 * Locates the package a file belongs to, which is the one of the last `node_modules` segment of its path. Works for
 * any layout, including nested duplicates and pnpm's `.pnpm` store.
 * Returns `undefined` for inputs outside of node_modules.
 */
export const parseNodeModulesInput = (input: string): PackageLocation | undefined => {
  const normalized = normalizeSeparators(input);
  const matches = [...normalized.matchAll(NODE_MODULES)];
  const first = matches[0];
  const last = matches[matches.length - 1];

  if (!first || !last) {
    return undefined;
  }

  const lastEnd = (last.index as number) + last[0].length;
  const afterLast = normalized.slice(lastEnd).split('/');
  const directoryName = afterLast.slice(0, afterLast[0]?.startsWith('@') ? 2 : 1).join('/');
  const packageDirectory = normalized.slice(0, lastEnd) + directoryName;

  return {
    directoryName,
    packageDirectory,
    installPath: packageDirectory.slice(first.index === 0 ? 0 : (first.index as number) + 1),
  };
};

/** Removes duplicates by name and version, sorted by name and then version */
export const uniqueByNameAndVersion = (packages: BundledPackage[]) =>
  [...new Map(packages.map((pkg) => [`${pkg.name}@${pkg.version}`, pkg])).values()].sort(
    (a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version)
  );

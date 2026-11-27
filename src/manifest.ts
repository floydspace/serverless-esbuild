import path from 'path';

import fs from 'fs-extra';
import type { Metafile } from 'esbuild';

import type { BundledPackage, IFile, PackagerId } from './types';

export const LOCKFILE_NAMES: Record<PackagerId, string> = {
  npm: 'package-lock.json',
  pnpm: 'pnpm-lock.yaml',
  yarn: 'yarn.lock',
};

const PNPM_PACKAGE = /(?:^|\/)node_modules\/\.pnpm\/([^/]+)\/node_modules\//;
const NODE_MODULES = /(?:^|\/)node_modules\//g;

const readPackageJson = (dir: string): { name?: string; version?: string } | undefined => {
  const file = path.join(dir, 'package.json');

  if (!fs.existsSync(file)) {
    return undefined;
  }

  return JSON.parse(fs.readFileSync(file, 'utf8'));
};

const parsePnpmDirectory = (directory: string) => {
  // `@scope+name@1.0.0_peer@2.0.0`, the scope separator is encoded as `+`
  const versionSeparator = directory.indexOf('@', 1);

  if (versionSeparator === -1) {
    return undefined;
  }

  const rawName = directory.slice(0, versionSeparator);

  return {
    name: rawName.startsWith('@') ? rawName.replace('+', '/') : rawName,
    version: directory.slice(versionSeparator + 1).split(/[_(]/)[0] ?? '',
  };
};

const resolvePnpmPackage = (pnpmDirectory: string): BundledPackage => {
  const parsed = parsePnpmDirectory(pnpmDirectory);

  if (!parsed?.version) {
    throw new Error(`bundledManifest: could not parse the pnpm package directory "${pnpmDirectory}"`);
  }

  return { ...parsed, path: `node_modules/.pnpm/${pnpmDirectory}/node_modules/${parsed.name}` };
};

const resolveHoistedPackage = (normalized: string, matches: RegExpMatchArray[], cwd: string): BundledPackage => {
  const first = matches[0] as RegExpMatchArray;
  const last = matches[matches.length - 1] as RegExpMatchArray;
  const lastEnd = (last.index as number) + last[0].length;
  const afterLast = normalized.slice(lastEnd).split('/');
  const directoryName = afterLast.slice(0, afterLast[0]?.startsWith('@') ? 2 : 1).join('/');
  const packageDirectory = normalized.slice(0, lastEnd) + directoryName;
  const manifest = readPackageJson(path.resolve(cwd, packageDirectory));

  if (!manifest?.version) {
    throw new Error(
      `bundledManifest: could not read the version of "${directoryName}" from ${path.join(
        packageDirectory,
        'package.json'
      )}`
    );
  }

  return {
    name: manifest.name ?? directoryName,
    version: manifest.version,
    path: packageDirectory.slice(first.index === 0 ? 0 : (first.index as number) + 1),
  };
};

/**
 * Lists the npm packages whose files were bundled, based on the inputs of an esbuild metafile.
 * pnpm layouts carry the version in the path, for others it is read from the package's package.json.
 */
export const extractBundledPackages = (metafile: Metafile | undefined, cwd: string): BundledPackage[] => {
  if (!metafile) {
    throw new Error('bundledManifest: esbuild did not return a metafile');
  }

  const packages = new Map<string, BundledPackage>();

  for (const input of Object.keys(metafile.inputs)) {
    const normalized = input.replace(/\\/g, '/');
    const matches = [...normalized.matchAll(NODE_MODULES)];
    const pnpm = PNPM_PACKAGE.exec(normalized);

    if (matches.length === 0) {
      continue;
    }

    const pkg = pnpm ? resolvePnpmPackage(pnpm[1] as string) : resolveHoistedPackage(normalized, matches, cwd);

    if (!packages.has(pkg.path)) {
      packages.set(pkg.path, pkg);
    }
  }

  return [...packages.values()];
};

/** Lists the packages installed in a node_modules folder (npm, yarn and pnpm layouts) */
export const collectInstalledPackages = (nodeModulesDir: string, relativePath = 'node_modules'): BundledPackage[] => {
  if (!fs.existsSync(nodeModulesDir)) {
    return [];
  }

  const packages: BundledPackage[] = [];

  const visitPackage = (dir: string, installPath: string, directoryName: string) => {
    const manifest = readPackageJson(dir);

    if (manifest?.version) {
      packages.push({ name: manifest.name ?? directoryName, version: manifest.version, path: installPath });
    }

    packages.push(...collectInstalledPackages(path.join(dir, 'node_modules'), `${installPath}/node_modules`));
  };

  for (const entry of fs.readdirSync(nodeModulesDir)) {
    if (entry === '.bin' || entry === '.cache') {
      continue;
    }

    const entryPath = path.join(nodeModulesDir, entry);
    const stat = fs.lstatSync(entryPath);

    // pnpm symlinks point into `.pnpm`, which is visited below
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      continue;
    }

    if (entry === '.pnpm') {
      for (const store of fs.readdirSync(entryPath)) {
        packages.push(
          ...collectInstalledPackages(
            path.join(entryPath, store, 'node_modules'),
            `${relativePath}/.pnpm/${store}/node_modules`
          )
        );
      }

      continue;
    }

    if (entry.startsWith('@')) {
      for (const scoped of fs.readdirSync(entryPath)) {
        const scopedPath = path.join(entryPath, scoped);

        if (!fs.lstatSync(scopedPath).isSymbolicLink()) {
          visitPackage(scopedPath, `${relativePath}/${entry}/${scoped}`, `${entry}/${scoped}`);
        }
      }

      continue;
    }

    visitPackage(entryPath, `${relativePath}/${entry}`, entry);
  }

  return packages;
};

const uniqueByNameAndVersion = (packages: BundledPackage[]) =>
  [...new Map(packages.map((pkg) => [`${pkg.name}@${pkg.version}`, pkg])).values()].sort(
    (a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version)
  );

const quoteYarnKey = (key: string) => (/^[\w.-]+@[\w.-]+$/.test(key) ? key : JSON.stringify(key));

export const renderLockfile = (
  packager: PackagerId,
  packages: BundledPackage[],
  project: { name: string; version?: string }
): string => {
  if (packager === 'npm') {
    const entries = [...new Map(packages.map((pkg) => [pkg.path, pkg])).values()].sort((a, b) =>
      a.path.localeCompare(b.path)
    );

    return `${JSON.stringify(
      {
        name: project.name,
        version: project.version ?? '1.0.0',
        lockfileVersion: 3,
        requires: true,
        packages: {
          '': { name: project.name, version: project.version ?? '1.0.0' },
          ...Object.fromEntries(
            entries.map((pkg) => [
              pkg.path,
              {
                version: pkg.version,
                ...(pkg.path.endsWith(`node_modules/${pkg.name}`) ? {} : { name: pkg.name }),
              },
            ])
          ),
        },
      },
      null,
      2
    )}\n`;
  }

  const unique = uniqueByNameAndVersion(packages);

  if (packager === 'yarn') {
    return [
      '# THIS IS AN AUTOGENERATED FILE. DO NOT EDIT THIS FILE DIRECTLY.',
      '# yarn lockfile v1',
      '',
      '',
      ...unique.map((pkg) => `${quoteYarnKey(`${pkg.name}@${pkg.version}`)}:\n  version "${pkg.version}"\n`),
    ]
      .join('\n')
      .replace(/\n+$/, '\n');
  }

  if (unique.length === 0) {
    return "lockfileVersion: '9.0'\n\npackages: {}\n";
  }

  return `${["lockfileVersion: '9.0'", '', 'packages:', ...unique.map((pkg) => `  "${pkg.name}@${pkg.version}":`)].join(
    '\n'
  )}\n`;
};

/** Writes the lockfile of a zip into `dir` and returns the file entry that places it at the root of the zip */
export const writeManifest = (
  dir: string,
  packager: PackagerId,
  packages: BundledPackage[],
  project: { name: string; version?: string }
): IFile => {
  const lockfileName = LOCKFILE_NAMES[packager];
  const rootPath = path.join(dir, lockfileName);

  fs.ensureDirSync(dir);
  fs.writeFileSync(rootPath, renderLockfile(packager, packages, project));

  return { rootPath, localPath: lockfileName };
};

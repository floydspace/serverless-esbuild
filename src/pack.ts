import assert from 'assert';
import * as Arr from 'effect/Array';
import * as Predicate from 'effect/Predicate';
import path from 'path';

import pMap from 'p-map';
import fs from 'fs-extra';
import globby from 'globby';
import semver from 'semver';
import type Serverless from 'serverless';

import { LOCAL_BUILD_FOLDER, ONLY_PREFIX, SERVERLESS_FOLDER } from './constants';
import { assertIsString, doSharePath, flatDep, getDepsFromBundle, isESM, stripEntryResolveExtensions } from './helper';
import { writeManifest, collectInstalledPackages } from './manifest';
import { getPackager } from './packagers';
import { humanSize, zip } from './utils';
import { trimExtension } from './utils/path';
import { matchesAnyPattern } from './utils/pattern';

import type EsbuildServerlessPlugin from './index';
import type {
  BundledPackage,
  EsbuildFunctionDefinitionHandler,
  FunctionBuildResult,
  FunctionReference,
  IFile,
  IFiles,
} from './types';

function setFunctionArtifactPath(
  this: EsbuildServerlessPlugin,
  func: Serverless.FunctionDefinitionHandler,
  artifactPath: string
) {
  const version = this.serverless.getVersion();

  // Serverless changed the artifact path location in version 1.18
  if (semver.lt(version, '1.18.0')) {
    // eslint-disable-next-line no-param-reassign
    (func as any).artifact = artifactPath;
    // eslint-disable-next-line no-param-reassign, prefer-object-spread
    func.package = Object.assign({}, func.package, { disable: true });
    this.log.verbose(`${func.name} is packaged by the esbuild plugin. Ignore messages from SLS.`);
  } else {
    // eslint-disable-next-line no-param-reassign
    func.package = {
      artifact: artifactPath,
    };
  }
}

const excludedFilesDefault = ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'package.json'];

/**
 * The bundles of the other functions, as paths without their extension, which are left out of the zip of the function
 * with the bundle `bundlePath`. A file that starts with one of them and a dot, like a sourcemap, is derived from the
 * bundle, so it is left out too.
 *
 * Known edge cases, kept as they were: a path is taken for the bundle of the function itself when the bundle path
 * starts with it, and the path of a bundle without an extension gives an empty string, see `trimExtension`.
 *
 * @param bundlePaths - The bundle paths of all the functions.
 * @param bundlePath - The bundle path of the function that is zipped.
 * @param withMetafile - Whether a metafile is written for each bundle, which is excluded for the other functions too.
 */
export const getOtherBundleFiles = (bundlePaths: string[], bundlePath: string, withMetafile: boolean): string[] =>
  bundlePaths
    .filter((item) => !bundlePath.startsWith(item))
    .map(trimExtension)
    // Metafiles use a -meta suffix, unlike sourcemaps, so exclude them explicitly
    // for other functions while retaining this function's own deployment metadata.
    .flatMap((file) => (withMetafile ? [file, `${file}-meta`] : [file]));

export const filterFilesForZipPackage = ({
  files,
  functionAlias,
  includedFiles,
  excludedFiles,
  hasExternals,
  isGoogleProvider,
  depWhiteList,
}: {
  files: IFiles;
  functionAlias: string;
  includedFiles: string[];
  excludedFiles: string[];
  hasExternals: boolean;
  isGoogleProvider: boolean;
  depWhiteList: string[];
}) => {
  return files.filter(({ localPath }) => {
    // if file is present in patterns it must be included
    if (includedFiles.find((file) => file === localPath)) {
      return true;
    }

    // exclude non individual files based on file path (and things that look derived, e.g. foo.js => foo.js.map)
    if (excludedFiles.find((file) => localPath.startsWith(`${file}.`))) {
      return false;
    }

    // exclude files that belong to individual functions
    if (localPath.startsWith(ONLY_PREFIX) && !localPath.startsWith(`${ONLY_PREFIX}${functionAlias}/`)) return false;

    // exclude non whitelisted dependencies
    if (localPath.startsWith('node_modules')) {
      // if no externals is set or if the provider is google, we do not need any files from node_modules
      if (!hasExternals || isGoogleProvider) return false;
      if (
        // this is needed for dependencies that maps to a path (like scoped ones)
        !depWhiteList.find((dep) => doSharePath(localPath, `node_modules/${dep}`))
      )
        return false;
    }

    return true;
  });
};

/** Generates the dependency manifest for the bundled and installed packages of a zip */
async function createManifest(
  this: EsbuildServerlessPlugin,
  manifestKey: string,
  bundledPackages: BundledPackage[],
  installedPackageNames?: string[]
): Promise<IFile> {
  const { buildOptions, buildDirPath, workDirPath } = this;

  assert(buildOptions, 'buildOptions is not defined');
  assertIsString(buildDirPath, 'buildDirPath is not a string');
  assertIsString(workDirPath, 'workDirPath is not a string');

  const packager = await getPackager.call(this, buildOptions.packager, buildOptions.packagerOptions);

  await packager.assertLockfileSupported(buildDirPath);

  const installedPackages = (await collectInstalledPackages(path.join(buildDirPath, 'node_modules'))).filter(
    ({ name }) => !installedPackageNames || installedPackageNames.includes(name)
  );

  return writeManifest(
    path.join(workDirPath, '.manifests', manifestKey),
    packager.lockfileName,
    packager.renderLockfile([...bundledPackages, ...installedPackages], {
      name: this.serverless.service.service ?? 'service',
    })
  );
}

// eslint-disable-next-line max-statements
export async function pack(this: EsbuildServerlessPlugin) {
  // GOOGLE Provider requires a package.json and NO node_modules

  const providerName = this.serverless?.service?.provider?.name;
  const isGoogleProvider = this.serverless?.service?.provider?.name === 'google';
  const isScalewayProvider = this.serverless?.service?.provider?.name === 'scaleway'; // Scaleway can not have package: individually
  const excludedFiles = isGoogleProvider ? [] : excludedFilesDefault;

  // Google and Scaleway providers cannot use individual packaging for now - this could be built in a future release
  const isPackageIndividuallyNotSupported = isGoogleProvider || isScalewayProvider || false;
  if (isPackageIndividuallyNotSupported && this.serverless?.service?.package?.individually) {
    throw new Error(`Packaging failed: cannot package function individually when using ${providerName} provider`);
  }

  const { buildDirPath, workDirPath } = this;

  assertIsString(buildDirPath, 'buildDirPath is not a string');
  assertIsString(workDirPath, 'workDirPath is not a string');

  // files explicitly requested via `package.patterns` win over the default exclusions
  const packageFiles = await globby(this.serverless.service.package?.patterns ?? []);

  // get a list of all path in build
  const files: IFiles = globby
    .sync('**', {
      cwd: buildDirPath,
      ignore: [`${LOCAL_BUILD_FOLDER}/**`],
      dot: true,
      onlyFiles: true,
    })
    .filter((file) => !excludedFiles.includes(file) || packageFiles.includes(file))
    .map((localPath) => ({ localPath, rootPath: path.join(buildDirPath, localPath) }))
    .map((file) => {
      if (this.buildOptions?.resolveExtensions && this.buildOptions.resolveExtensions.length > 0) {
        if (this.buildOptions.stripEntryResolveExtensions) {
          return stripEntryResolveExtensions(file, this.buildOptions.resolveExtensions);
        }
      }

      return file;
    });

  if (Arr.isReadonlyArrayEmpty(files)) {
    this.log.verbose('Packaging: No files found. Skipping esbuild.');
    return;
  }

  // 1) If individually is not set, just zip the all build dir and return
  if (!this.serverless?.service?.package?.individually) {
    const zipName = `${this.serverless.service.service}.zip`;
    const artifactPath = path.join(workDirPath, SERVERLESS_FOLDER, zipName);

    // remove prefixes from individual extra files
    let filesPathList: IFiles = files.map((file) => ({
      ...file,
      localPath: file.localPath.replace(/^__only_[^/]+\//, ''),
    }));

    if (this.buildOptions?.bundledManifest) {
      const manifest = await createManifest.call(
        this,
        '__service__',
        (this.buildResults ?? []).flatMap(({ bundledPackages }) => bundledPackages ?? [])
      );

      filesPathList = [...filesPathList.filter(({ localPath }) => localPath !== manifest.localPath), manifest];
    }

    const startZip = Date.now();

    await zip(artifactPath, filesPathList, this.buildOptions?.nativeZip);
    const { size } = fs.statSync(artifactPath);

    this.log.verbose(
      `Zip service ${this.serverless.service.service} - ${humanSize(size)} [${Date.now() - startZip} ms]`
    );
    // defined present zip as output artifact
    this.serverless.service.package.artifact = artifactPath;

    return;
  }

  assertIsString(this.buildOptions?.packager, 'packager is not a string');

  // 2) If individually is set, we'll optimize files and zip per-function
  const packager = await getPackager.call(this, this.buildOptions.packager, this.buildOptions.packagerOptions);

  // get a list of every function bundle
  const { buildResults } = this;

  assert(buildResults, 'buildResults is not an array');

  const bundlePathList = buildResults.map((results) => results.bundlePath);

  let externals: string[] = [];
  let excludedDeps: string[] = [];

  // get the list of externals to include only if exclude is not set to *
  if (this.buildOptions.exclude !== '*' && !this.buildOptions.exclude.includes('*')) {
    excludedDeps = this.buildOptions.exclude;
    externals = (this.buildOptions.external ?? []).filter(Predicate.not(matchesAnyPattern(excludedDeps)));
  }

  const hasExternals = !!externals?.length;

  const { buildOptions } = this;

  // get a tree of all production dependencies
  const packagerDependenciesList = hasExternals ? await packager.getProdDependencies(buildDirPath) : {};

  const zipMapper = async (buildResult: FunctionBuildResult) => {
    const { func, functionAlias, bundlePath } = buildResult;

    const bundleExcludedFiles = getOtherBundleFiles(bundlePathList, bundlePath, !!buildOptions.metafile);

    const functionPackagePatterns = func.package?.patterns || [];

    const functionExclusionPatterns = functionPackagePatterns
      .filter((pattern) => pattern.charAt(0) === '!')
      .map((pattern) => pattern.slice(1));

    const functionFiles = await globby(functionPackagePatterns, { cwd: buildDirPath });
    const functionExcludedFiles = (await globby(functionExclusionPatterns, { cwd: buildDirPath })).map(trimExtension);

    const includedFiles = [...packageFiles, ...functionFiles];
    const excludedPackageFiles = [...bundleExcludedFiles, ...functionExcludedFiles];

    // allowed external dependencies in the final zip
    let depWhiteList: string[] = [];

    if (hasExternals && packagerDependenciesList.dependencies) {
      const bundleDeps = getDepsFromBundle(path.join(buildDirPath, bundlePath), isESM(buildOptions));
      const bundleExternals = bundleDeps.filter(matchesAnyPattern(externals));

      depWhiteList = flatDep(packagerDependenciesList.dependencies, bundleExternals, excludedDeps);
    }

    const zipName = `${functionAlias}.zip`;
    const artifactPath = path.join(workDirPath, SERVERLESS_FOLDER, zipName);

    // filter files
    let filesPathList: IFiles = filterFilesForZipPackage({
      files,
      functionAlias,
      includedFiles,
      hasExternals,
      isGoogleProvider,
      depWhiteList,
      excludedFiles: excludedPackageFiles,
    })
      // remove prefix from individual function extra files
      .map(({ localPath, ...rest }) => ({
        localPath: localPath.replace(`${ONLY_PREFIX}${functionAlias}/`, ''),
        ...rest,
      }));

    if (buildOptions.bundledManifest) {
      const manifest = await createManifest.call(this, functionAlias, buildResult.bundledPackages ?? [], depWhiteList);

      filesPathList = [...filesPathList.filter(({ localPath }) => localPath !== manifest.localPath), manifest];
    }

    const startZip = Date.now();
    await zip(artifactPath, filesPathList, buildOptions.nativeZip);
    const { size } = fs.statSync(artifactPath);
    this.log.verbose(`Function zipped: ${functionAlias} - ${humanSize(size)} [${Date.now() - startZip} ms]`);

    // defined present zip as output artifact
    setFunctionArtifactPath.call(this, func, path.relative(this.serviceDirPath, artifactPath));
  };

  this.log.verbose(`Zipping with concurrency: ${buildOptions.zipConcurrency}`);
  await pMap(buildResults, zipMapper, { concurrency: buildOptions.zipConcurrency });
  this.log.verbose('All functions zipped.');
}

export async function copyPreBuiltResources(this: EsbuildServerlessPlugin) {
  this.log.verbose('Copying Prebuilt resources');

  const { workDirPath, packageOutputPath } = this;

  assertIsString(workDirPath, 'workDirPath is not a string');
  assertIsString(packageOutputPath, 'packageOutputPath is not a string');

  // 1) If individually is not set, just zip the all build dir and return
  if (!this.serverless?.service?.package?.individually) {
    const zipName = `${this.serverless.service.service}.zip`;
    await fs.copy(path.join(packageOutputPath, zipName), path.join(workDirPath, SERVERLESS_FOLDER, zipName));
    // defined present zip as output artifact
    this.serverless.service.package.artifact = path.join(workDirPath, SERVERLESS_FOLDER, zipName);

    return;
  }

  // get a list of every function bundle
  const buildResults = Object.entries(this.functions)
    .filter(([functionAlias, func]) => func && functionAlias)
    .map(([functionAlias, func]) => ({ func, functionAlias })) as FunctionReference[];

  assert(buildResults, 'buildResults is not an array');
  const zipMapper = async (buildResult: FunctionReference) => {
    const { func, functionAlias } = buildResult;

    if ((func as EsbuildFunctionDefinitionHandler).skipEsbuild) {
      const zipName = `${functionAlias}.zip`;
      const artifactPath = path.join(workDirPath, SERVERLESS_FOLDER, zipName);

      // defined present zip as output artifact
      await fs.copy(path.join(packageOutputPath, zipName), artifactPath);
      setFunctionArtifactPath.call(this, func, path.relative(this.serviceDirPath, artifactPath));
    }
  };

  await pMap(buildResults, zipMapper, {});
  this.log.verbose('All functions copied.');
}

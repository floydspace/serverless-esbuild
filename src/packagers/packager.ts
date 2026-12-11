import type { BundledPackage, ProjectInfo } from '../manifest';
import type { DependenciesResult, JSONObject } from '../types';

export interface Packager {
  lockfileName: string;
  copyPackageSectionNames: Array<string>;
  mustCopyModules: boolean;
  getProdDependencies(cwd: string, depth?: number): Promise<DependenciesResult>;
  /**
   * Parses the contents of the service's lockfile.
   */
  parseLockfile(contents: string): JSONObject | string;
  rebaseLockfile(pathToPackageRoot: string, lockfile: JSONObject): JSONObject;
  install(cwd: string, extraArgs: Array<string>, useLockfile?: boolean): Promise<void>;
  prune(cwd: string): Promise<void>;
  runScripts(cwd: string, scriptNames: string[]): Promise<void>;
  /** Renders a minimal lockfile (names and versions only) for the packages, e.g. for the `bundledManifest` option */
  renderLockfile(packages: BundledPackage[], project: ProjectInfo): string;
  /** Rejects when the installed packager version cannot be used for the lockfile returned by `renderLockfile` */
  assertLockfileSupported(cwd: string): Promise<void>;
}

import * as Cause from 'effect/Cause';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';

import { FsUtils } from '../utils/effect-fs';
import * as effects from './effects';

export { LOCKFILE_NAMES, parseInput, renderLockfile } from './core';
export type { BundledPackage, LockfileFormat, ProjectInfo } from './core';
export type { ManifestFile, MetafileLike } from './effects';

/** Runs an effect against the real file system and rejects with the failure itself instead of a wrapper */
const run = async <A, E>(effect: Effect.Effect<A, E, FsUtils>): Promise<A> => {
  const exit = await Effect.runPromiseExit(effect.pipe(Effect.provide(FsUtils.layer)));

  if (Exit.isFailure(exit)) {
    throw Cause.squash(exit.cause);
  }

  return exit.value;
};

export const extractBundledPackages = (...args: Parameters<typeof effects.extractBundledPackages>) =>
  run(effects.extractBundledPackages(...args));

export const collectInstalledPackages = (...args: Parameters<typeof effects.collectInstalledPackages>) =>
  run(effects.collectInstalledPackages(...args));

export const writeManifest = (...args: Parameters<typeof effects.writeManifest>) => run(effects.writeManifest(...args));

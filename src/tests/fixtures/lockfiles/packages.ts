import type { BundledPackage } from '../../../manifest/core';

/** Packages with duplicate versions, a scope and an alias (`mocha-like` is `debug@2.6.9`) for the lockfile tests */
export const packages: BundledPackage[] = [
  { name: 'ms', version: '2.1.3', path: 'node_modules/ms' },
  { name: 'ms', version: '2.1.2', path: 'node_modules/debug/node_modules/ms' },
  { name: '@smithy/util-utf8', version: '2.0.0', path: 'node_modules/@smithy/util-utf8' },
  { name: 'debug', version: '2.6.9', path: 'node_modules/mocha-like' },
  { name: 'ms', version: '2.1.3', path: 'node_modules/other/node_modules/ms' },
];

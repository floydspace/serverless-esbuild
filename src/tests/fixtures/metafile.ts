import path from 'path';

import fs from 'fs-extra';
import type { Metafile } from 'esbuild';

/** Builds a metafile whose output contains the given input paths, optionally with the number of bytes they add */
export const metafile = (...inputs: Array<string | [string, number]>) => {
  const entries = inputs.map((input) => (typeof input === 'string' ? ([input, 1] as const) : input));

  return {
    inputs: Object.fromEntries(entries.map(([input]) => [input, { bytes: 1, imports: [] }])),
    outputs: {
      'out/index.js': {
        bytes: 1,
        imports: [],
        exports: [],
        inputs: Object.fromEntries(entries.map(([input, bytesInOutput]) => [input, { bytesInOutput }])),
      },
    },
  } as Metafile;
};

/** Writes the package.json of a package installed at `installPath` below `root` */
export const writePackage = (root: string, installPath: string, manifest: { name: string; version: string }) => {
  fs.outputJsonSync(path.join(root, installPath, 'package.json'), manifest);
};

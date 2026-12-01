import path from 'path';

import fs from 'fs-extra';
import type { Metafile } from 'esbuild';

/** Builds a metafile with the given input paths */
export const metafile = (...inputs: string[]) =>
  ({ inputs: Object.fromEntries(inputs.map((input) => [input, { bytes: 1, imports: [] }])), outputs: {} } as Metafile);

/** Writes the package.json of a package installed at `installPath` below `root` */
export const writePackage = (root: string, installPath: string, manifest: { name: string; version: string }) => {
  fs.outputJsonSync(path.join(root, installPath, 'package.json'), manifest);
};

import os from 'os';
import path from 'path';

import fs from 'fs-extra';

import { collectInstalledPackages, extractBundledPackages, parseNodeModulesInput } from '../manifest';
import { metafile, writePackage } from './fixtures/metafile';

describe('manifest', () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'serverless-esbuild-manifest-'));
  });

  afterEach(() => {
    fs.removeSync(root);
  });

  describe('parseNodeModulesInput', () => {
    it('ignores inputs outside of node_modules', () => {
      expect(parseNodeModulesInput('src/handler.ts')).toBeUndefined();
      expect(parseNodeModulesInput('some_node_modules/ms/index.js')).toBeUndefined();
    });

    it('describes the package of the last node_modules, which is how nested packages are installed', () => {
      expect(parseNodeModulesInput('../../node_modules/a/node_modules/@scope/b/dist/index.js')).toEqual({
        directoryName: '@scope/b',
        packageDirectory: '../../node_modules/a/node_modules/@scope/b',
        installPath: 'node_modules/a/node_modules/@scope/b',
      });
    });

    it('describes packages of the pnpm store by their own directory', () => {
      expect(parseNodeModulesInput('node_modules/.pnpm/ms@2.1.3/node_modules/ms/index.js')).toEqual({
        directoryName: 'ms',
        packageDirectory: 'node_modules/.pnpm/ms@2.1.3/node_modules/ms',
        installPath: 'node_modules/.pnpm/ms@2.1.3/node_modules/ms',
      });
    });

    it('normalizes windows separators', () => {
      expect(parseNodeModulesInput('node_modules\\ms\\index.js')).toMatchObject({ directoryName: 'ms' });
    });
  });

  describe('extractBundledPackages', () => {
    it('only lists packages that contribute code, not the ones that were parsed and tree shaken', async () => {
      writePackage(root, 'node_modules/used', { name: 'used', version: '1.0.0' });
      writePackage(root, 'node_modules/dropped', { name: 'dropped', version: '2.0.0' });

      expect(
        await extractBundledPackages(
          metafile(['node_modules/used/index.js', 12], ['node_modules/dropped/index.js', 0]),
          root
        )
      ).toEqual([{ name: 'used', version: '1.0.0', path: 'node_modules/used' }]);
    });

    it('merges the outputs of a build, such as a bundle and its chunks', async () => {
      writePackage(root, 'node_modules/a', { name: 'a', version: '1.0.0' });
      writePackage(root, 'node_modules/b', { name: 'b', version: '1.0.0' });
      const result = metafile('node_modules/a/index.js');
      result.outputs['out/chunk.js'] = {
        bytes: 1,
        imports: [],
        exports: [],
        inputs: { 'node_modules/b/index.js': { bytesInOutput: 5 }, 'node_modules/a/index.js': { bytesInOutput: 3 } },
      };

      expect((await extractBundledPackages(result, root)).map(({ name }) => name)).toEqual(['a', 'b']);
    });

    it('reads versions from the package.json of each package, once per package', async () => {
      writePackage(root, 'node_modules/ms', { name: 'ms', version: '2.1.3' });
      writePackage(root, 'node_modules/debug/node_modules/ms', { name: 'ms', version: '2.1.2' });
      writePackage(root, 'node_modules/@smithy/util-utf8', { name: '@smithy/util-utf8', version: '2.0.0' });
      // alias: `"mocha-like": "npm:debug@2.6.9"`
      writePackage(root, 'node_modules/mocha-like', { name: 'debug', version: '2.6.9' });

      expect(
        await extractBundledPackages(
          metafile(
            'src/handler.ts',
            'node_modules/ms/index.js',
            'node_modules/ms/lib/other.js',
            'node_modules/debug/node_modules/ms/index.js',
            'node_modules/@smithy/util-utf8/dist-cjs/index.js',
            'node_modules/mocha-like/src/index.js'
          ),
          root
        )
      ).toEqual([
        { name: 'ms', version: '2.1.3', path: 'node_modules/ms' },
        { name: 'ms', version: '2.1.2', path: 'node_modules/debug/node_modules/ms' },
        { name: '@smithy/util-utf8', version: '2.0.0', path: 'node_modules/@smithy/util-utf8' },
        { name: 'debug', version: '2.6.9', path: 'node_modules/mocha-like' },
      ]);
    });

    it('resolves packages above the working directory in a monorepo', async () => {
      writePackage(root, 'node_modules/ms', { name: 'ms', version: '2.1.3' });
      const cwd = path.join(root, 'services', 'api');
      fs.ensureDirSync(cwd);

      expect(await extractBundledPackages(metafile('../../node_modules/ms/index.js'), cwd)).toEqual([
        { name: 'ms', version: '2.1.3', path: 'node_modules/ms' },
      ]);
    });

    it('reads the versions of packages in the pnpm store, which has a directory per version', async () => {
      writePackage(root, 'node_modules/.pnpm/ms@2.1.3/node_modules/ms', { name: 'ms', version: '2.1.3' });
      writePackage(root, 'node_modules/.pnpm/ms@2.0.0/node_modules/ms', { name: 'ms', version: '2.0.0' });
      writePackage(root, 'node_modules/.pnpm/@babel+core@7.25.2_@babel+types@7.26.0/node_modules/@babel/core', {
        name: '@babel/core',
        version: '7.25.2',
      });

      expect(
        await extractBundledPackages(
          metafile(
            'node_modules/.pnpm/ms@2.1.3/node_modules/ms/index.js',
            'node_modules/.pnpm/ms@2.0.0/node_modules/ms/index.js',
            'node_modules/.pnpm/@babel+core@7.25.2_@babel+types@7.26.0/node_modules/@babel/core/lib/index.js'
          ),
          root
        )
      ).toEqual([
        { name: 'ms', version: '2.1.3', path: 'node_modules/.pnpm/ms@2.1.3/node_modules/ms' },
        { name: 'ms', version: '2.0.0', path: 'node_modules/.pnpm/ms@2.0.0/node_modules/ms' },
        {
          name: '@babel/core',
          version: '7.25.2',
          path: 'node_modules/.pnpm/@babel+core@7.25.2_@babel+types@7.26.0/node_modules/@babel/core',
        },
      ]);
    });

    it('fails when the version cannot be read', async () => {
      await expect(extractBundledPackages(metafile('node_modules/missing/index.js'), root)).rejects.toThrow(
        /could not read the version of "missing"/
      );
    });

    it('fails without a metafile', async () => {
      await expect(extractBundledPackages(undefined, root)).rejects.toThrow(/did not return a metafile/);
    });
  });

  describe('collectInstalledPackages', () => {
    it('collects hoisted, scoped and nested packages', async () => {
      writePackage(root, 'node_modules/ms', { name: 'ms', version: '2.1.3' });
      writePackage(root, 'node_modules/@smithy/util-utf8', { name: '@smithy/util-utf8', version: '2.0.0' });
      writePackage(root, 'node_modules/debug', { name: 'debug', version: '4.3.4' });
      writePackage(root, 'node_modules/debug/node_modules/ms', { name: 'ms', version: '2.1.2' });
      fs.ensureDirSync(path.join(root, 'node_modules/.bin'));

      expect(await collectInstalledPackages(path.join(root, 'node_modules'))).toEqual(
        expect.arrayContaining([
          { name: 'ms', version: '2.1.3', path: 'node_modules/ms' },
          { name: '@smithy/util-utf8', version: '2.0.0', path: 'node_modules/@smithy/util-utf8' },
          { name: 'debug', version: '4.3.4', path: 'node_modules/debug' },
          { name: 'ms', version: '2.1.2', path: 'node_modules/debug/node_modules/ms' },
        ])
      );
      expect(await collectInstalledPackages(path.join(root, 'node_modules'))).toHaveLength(4);
    });

    it('collects pnpm packages once, ignoring the symlinks into .pnpm', async () => {
      writePackage(root, 'node_modules/.pnpm/ms@2.1.3/node_modules/ms', { name: 'ms', version: '2.1.3' });
      fs.symlinkSync(
        path.join(root, 'node_modules/.pnpm/ms@2.1.3/node_modules/ms'),
        path.join(root, 'node_modules/ms')
      );

      expect(await collectInstalledPackages(path.join(root, 'node_modules'))).toEqual([
        { name: 'ms', version: '2.1.3', path: 'node_modules/.pnpm/ms@2.1.3/node_modules/ms' },
      ]);
    });

    it('returns nothing without node_modules', async () => {
      expect(await collectInstalledPackages(path.join(root, 'node_modules'))).toEqual([]);
    });
  });
});

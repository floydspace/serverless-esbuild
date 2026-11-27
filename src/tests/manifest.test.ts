import os from 'os';
import path from 'path';

import fs from 'fs-extra';
import type { Metafile } from 'esbuild';

import { collectInstalledPackages, extractBundledPackages, parseInput, renderLockfile } from '../manifest';

const metafile = (...inputs: string[]) =>
  ({ inputs: Object.fromEntries(inputs.map((input) => [input, { bytes: 1, imports: [] }])), outputs: {} } as Metafile);

const writePackage = (root: string, installPath: string, manifest: { name: string; version: string }) => {
  fs.outputJsonSync(path.join(root, installPath, 'package.json'), manifest);
};

describe('manifest', () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'serverless-esbuild-manifest-'));
  });

  afterEach(() => {
    fs.removeSync(root);
  });

  describe('parseInput', () => {
    it('ignores inputs outside of node_modules', () => {
      expect(parseInput('src/handler.ts')).toBeUndefined();
      expect(parseInput('some_node_modules/ms/index.js')).toBeUndefined();
    });

    it('resolves pnpm packages from the path, including scopes and peer suffixes', () => {
      expect(
        parseInput('node_modules/.pnpm/@babel+core@7.25.2_@babel+types@7.26.0/node_modules/@babel/core/lib/a.js')
      ).toEqual({
        _tag: 'resolved',
        pkg: {
          name: '@babel/core',
          version: '7.25.2',
          path: 'node_modules/.pnpm/@babel+core@7.25.2_@babel+types@7.26.0/node_modules/@babel/core',
        },
      });
    });

    it('keeps underscores in pnpm package names', () => {
      expect(parseInput('node_modules/.pnpm/some_pkg@1.0.0/node_modules/some_pkg/index.js')).toMatchObject({
        pkg: { name: 'some_pkg', version: '1.0.0' },
      });
    });

    it('reports pnpm directories without a version', () => {
      expect(parseInput('node_modules/.pnpm/broken/node_modules/broken/index.js')).toMatchObject({
        _tag: 'invalidPnpm',
        directory: 'broken',
      });
    });

    it('describes hoisted packages, using the last node_modules for nested ones', () => {
      expect(parseInput('../../node_modules/a/node_modules/@scope/b/dist/index.js')).toEqual({
        _tag: 'hoisted',
        directoryName: '@scope/b',
        packageDirectory: '../../node_modules/a/node_modules/@scope/b',
        installPath: 'node_modules/a/node_modules/@scope/b',
      });
    });

    it('normalizes windows separators', () => {
      expect(parseInput('node_modules\\ms\\index.js')).toMatchObject({ _tag: 'hoisted', directoryName: 'ms' });
    });
  });

  describe('extractBundledPackages', () => {
    it('reads versions of pnpm packages from the path', async () => {
      expect(
        await extractBundledPackages(
          metafile(
            'src/handler.ts',
            'node_modules/.pnpm/ms@2.1.3/node_modules/ms/index.js',
            'node_modules/.pnpm/ms@2.1.3/node_modules/ms/other.js',
            'node_modules/.pnpm/ms@2.0.0/node_modules/ms/index.js',
            'node_modules/.pnpm/@smithy+util-utf8@2.0.0/node_modules/@smithy/util-utf8/dist-cjs/index.js',
            'node_modules/.pnpm/debug@3.2.7_supports-color@7.2.0/node_modules/debug/src/index.js',
            '../../node_modules/.pnpm/@babel+core@7.25.2_@babel+types@7.26.0/node_modules/@babel/core/lib/index.js'
          ),
          root
        )
      ).toEqual([
        { name: 'ms', version: '2.1.3', path: 'node_modules/.pnpm/ms@2.1.3/node_modules/ms' },
        { name: 'ms', version: '2.0.0', path: 'node_modules/.pnpm/ms@2.0.0/node_modules/ms' },
        {
          name: '@smithy/util-utf8',
          version: '2.0.0',
          path: 'node_modules/.pnpm/@smithy+util-utf8@2.0.0/node_modules/@smithy/util-utf8',
        },
        {
          name: 'debug',
          version: '3.2.7',
          path: 'node_modules/.pnpm/debug@3.2.7_supports-color@7.2.0/node_modules/debug',
        },
        {
          name: '@babel/core',
          version: '7.25.2',
          path: 'node_modules/.pnpm/@babel+core@7.25.2_@babel+types@7.26.0/node_modules/@babel/core',
        },
      ]);
    });

    it('reads versions of npm and yarn packages from their package.json', async () => {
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

  describe('renderLockfile', () => {
    const packages = [
      { name: 'ms', version: '2.1.3', path: 'node_modules/ms' },
      { name: 'ms', version: '2.1.2', path: 'node_modules/debug/node_modules/ms' },
      { name: '@smithy/util-utf8', version: '2.0.0', path: 'node_modules/@smithy/util-utf8' },
      { name: 'debug', version: '2.6.9', path: 'node_modules/mocha-like' },
      { name: 'ms', version: '2.1.3', path: 'node_modules/other/node_modules/ms' },
    ];

    it.each([
      ['npm', 'package-lock.json'],
      ['yarn', 'yarn.lock'],
      ['pnpm', 'pnpm-lock.yaml'],
    ] as const)('renders a %s lockfile', async (packager, lockfileName) => {
      await expect(renderLockfile(packager, packages, { name: 'svc' })).toMatchFileSnapshot(
        `./fixtures/lockfiles/${lockfileName}`
      );
    });

    it('renders empty lockfiles', () => {
      expect(renderLockfile('pnpm', [], { name: 'svc' })).toBe("lockfileVersion: '9.0'\n\npackages: {}\n");
      expect(JSON.parse(renderLockfile('npm', [], { name: 'svc' })).packages).toEqual({
        '': { name: 'svc', version: '1.0.0' },
      });
    });
  });
});

import os from 'node:os';
import fs from 'fs-extra';
import globby from 'globby';
import pMap from 'p-map';

import path from 'path';

import { collectInstalledPackages, writeManifest } from '../manifest';
import { filterFilesForZipPackage, getOtherBundleFiles, pack, copyPreBuiltResources } from '../pack';
import * as utils from '../utils';
import type { EsbuildFunctionDefinitionHandler, FunctionBuildResult } from '../types';
import type EsbuildServerlessPlugin from '../index';
import { SERVERLESS_FOLDER } from '../constants';
import { Yarn } from '../packagers/yarn';

vi.mock('globby');
vi.mock('fs-extra');
vi.mock('p-map');
vi.mock('../manifest', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  writeManifest: vi.fn(),
  collectInstalledPackages: vi.fn(),
}));

const mockCli = {
  log: vi.fn(),
};

describe('filterFilesForZipPackage', () => {
  it('should filter out files for another zip package', () => {
    expect(
      filterFilesForZipPackage({
        files: [
          {
            localPath: '__only_service-otherFnName/bin/imagemagick/include/ImageMagick/magick/method-attribute.h',
            rootPath:
              '/home/capaj/repos/google/search/.esbuild/.build/__only_service-otherFnName/bin/imagemagick/include/ImageMagick/magick/method-attribute.h',
          },

          {
            localPath: '__only_fnAlias/bin/imagemagick/include/ImageMagick/magick/method-attribute.h',
            rootPath:
              '/home/capaj/repos/google/search/.esbuild/.build/__only_fnAlias/bin/imagemagick/include/ImageMagick/magick/method-attribute.h',
          },
        ],

        depWhiteList: [],
        functionAlias: 'fnAlias',
        isGoogleProvider: false,
        hasExternals: false,
        includedFiles: [],
        excludedFiles: [],
      })
    ).toMatchInlineSnapshot(`
      [
        {
          "localPath": "__only_fnAlias/bin/imagemagick/include/ImageMagick/magick/method-attribute.h",
          "rootPath": "/home/capaj/repos/google/search/.esbuild/.build/__only_fnAlias/bin/imagemagick/include/ImageMagick/magick/method-attribute.h",
        },
      ]
    `);
  });
});

describe('getOtherBundleFiles', () => {
  it('should return the bundles of the other functions without their extension', () => {
    expect(getOtherBundleFiles(['a.js', 'b.js', 'src/c.mjs', 'src/d.test.js'], 'a.js', false)).toEqual([
      'b',
      'src/c',
      'src/d.test',
    ]);
  });

  it('should keep the order of the bundles', () => {
    expect(getOtherBundleFiles(['c.js', 'a.js', 'b.js'], 'a.js', false)).toEqual(['c', 'b']);
  });

  it('should leave out the bundle of the function itself, also when other functions share it', () => {
    expect(getOtherBundleFiles(['h1.js', 'h2.js', 'h1.js'], 'h1.js', false)).toEqual(['h2']);
  });

  it('should keep a bundle that more than one of the other functions share', () => {
    expect(getOtherBundleFiles(['a.js', 'b.js', 'b.js'], 'a.js', false)).toEqual(['b', 'b']);
  });

  it('should return the metafile of each bundle as well, when the metafiles are written', () => {
    expect(getOtherBundleFiles(['a.js', 'b.js', 'src/c.js'], 'a.js', true)).toEqual([
      'b',
      'b-meta',
      'src/c',
      'src/c-meta',
    ]);
  });

  it.each([false, true])('should return nothing when there are no other bundles, with metafiles as %s', (metafile) => {
    expect(getOtherBundleFiles([], 'a.js', metafile)).toEqual([]);
    expect(getOtherBundleFiles(['a.js'], 'a.js', metafile)).toEqual([]);
  });

  it('should not modify the list of bundles', () => {
    const bundlePaths = ['a.js', 'b.js'];

    getOtherBundleFiles(bundlePaths, 'a.js', true);

    expect(bundlePaths).toEqual(['a.js', 'b.js']);
  });

  // known edge cases, kept as they were: a bundle is another function's when the path of the function does not start
  // with it, see the note on the function
  describe('known edge cases', () => {
    it('should take a path that the bundle path starts with for the bundle itself', () => {
      expect(getOtherBundleFiles(['a', 'b.js'], 'a.js', false)).toEqual(['b']);
    });

    it('should return an empty string for the bundle of another function that has no extension', () => {
      expect(getOtherBundleFiles(['x', 'y.js'], 'y.js', false)).toEqual(['']);
    });
  });
});

describe('pack', () => {
  beforeEach(() => {
    vi.mocked(globby).sync.mockReturnValue(['hello1.js', 'hello2.js']);
    vi.mocked(globby).mockResolvedValue([]);
    vi.mocked(fs).statSync.mockReturnValue({ size: 123 } as fs.Stats);

    vi.mocked(pMap).mockImplementation((entries, mapper) => {
      return Promise.all((entries as string[]).map((entry, index) => mapper(entry, index)));
    });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  describe('metafiles', () => {
    function createPlugin(individually: boolean, metafile = true, extension = '.js'): EsbuildServerlessPlugin {
      return {
        buildResults: ['hello1', 'hello2'].map((name) => ({
          bundlePath: `src/${name}${extension}`,
          functionAlias: name,
          func: { handler: `src/${name}.handler`, events: [], package: {} },
        })),
        serverless: {
          service: { service: 'testApp', package: { individually } },
          cli: mockCli,
          getVersion: vi.fn().mockReturnValue('3.28.1'),
        },
        buildOptions: {
          metafile,
          packager: 'yarn',
          exclude: ['aws-sdk'],
          external: [],
          nativeZip: false,
          zipConcurrency: Infinity,
        },
        buildDirPath: '/workdir/.esbuild/.build',
        workDirPath: '/workdir/.esbuild',
        serviceDirPath: '/workdir',
        log: { debug: vi.fn(), verbose: vi.fn() },
      } as unknown as EsbuildServerlessPlugin;
    }

    it.each(['.js', '.mjs', '.cjs'])(
      'should include only the owning function metafile with %s output',
      async (extension) => {
        vi.mocked(globby).sync.mockReturnValue([
          `src/hello1${extension}`,
          `src/hello1${extension}.map`,
          'src/hello1-meta.json',
          `src/hello2${extension}`,
          `src/hello2${extension}.map`,
          'src/hello2-meta.json',
          'assets/user-meta.json',
        ]);
        const zipSpy = vi.spyOn(utils, 'zip').mockResolvedValue();

        await pack.call(createPlugin(true, true, extension));

        for (const [index, name] of ['hello1', 'hello2'].entries()) {
          expect(zipSpy.mock.calls[index]?.[1].map(({ localPath }) => localPath)).toEqual([
            `src/${name}${extension}`,
            `src/${name}${extension}.map`,
            `src/${name}-meta.json`,
            'assets/user-meta.json',
          ]);
        }
      }
    );

    it('should retain all function metafiles in a shared service archive', async () => {
      const files = ['src/hello1.js', 'src/hello1-meta.json', 'src/hello2.js', 'src/hello2-meta.json'];
      vi.mocked(globby).sync.mockReturnValue(files);
      const zipSpy = vi.spyOn(utils, 'zip').mockResolvedValue();

      await pack.call(createPlugin(false));

      expect(zipSpy).toHaveBeenCalledTimes(1);
      expect(zipSpy.mock.calls[0]?.[1].map(({ localPath }) => localPath)).toEqual(files);
    });

    it('should retain the same metafile for functions sharing an entry point', async () => {
      const files = ['src/hello1.js', 'src/hello1-meta.json'];
      vi.mocked(globby).sync.mockReturnValue(files);
      const plugin = createPlugin(true);
      plugin.buildResults = plugin.buildResults?.map((result) => ({ ...result, bundlePath: 'src/hello1.js' }));
      const zipSpy = vi.spyOn(utils, 'zip').mockResolvedValue();

      await pack.call(plugin);

      expect(zipSpy).toHaveBeenCalledTimes(2);
      for (const [, entries] of zipSpy.mock.calls) {
        expect(entries.map(({ localPath }) => localPath)).toEqual(files);
      }
    });

    it('should not exclude similarly named application assets when metafile generation is disabled', async () => {
      vi.mocked(globby).sync.mockReturnValue([
        'src/hello1.js',
        'src/hello1-meta.json',
        'src/hello2.js',
        'src/hello2-meta.json',
      ]);
      const zipSpy = vi.spyOn(utils, 'zip').mockResolvedValue();

      await pack.call(createPlugin(true, false));

      expect(zipSpy.mock.calls[0]?.[1].map(({ localPath }) => localPath)).toEqual([
        'src/hello1.js',
        'src/hello1-meta.json',
        'src/hello2-meta.json',
      ]);
    });
  });

  describe('default excluded files', () => {
    function createPlugin(individually: boolean, patterns: string[]): EsbuildServerlessPlugin {
      return {
        buildResults: [
          {
            bundlePath: 'hello1.js',
            functionAlias: 'hello1',
            func: { handler: 'hello1.handler', events: [], package: {} },
          },
        ],
        serverless: {
          service: { service: 'testApp', package: { individually, patterns } },
          cli: mockCli,
          getVersion: vi.fn().mockReturnValue('3.28.1'),
        },
        buildOptions: {
          packager: 'yarn',
          exclude: ['aws-sdk'],
          external: [],
          nativeZip: false,
          zipConcurrency: Infinity,
        },
        buildDirPath: '/workdir/.esbuild/.build',
        workDirPath: '/workdir/.esbuild',
        serviceDirPath: '/workdir',
        log: { debug: vi.fn(), verbose: vi.fn() },
      } as unknown as EsbuildServerlessPlugin;
    }

    it.each([true, false])(
      'should keep local invocation files out of zips (individually: %s)',
      async (individually) => {
        const realFs = await vi.importActual<typeof fs>('fs-extra');
        const root = realFs.mkdtempSync(path.join(os.tmpdir(), 'serverless-esbuild-local-'));
        onTestFinished(() => realFs.removeSync(root));
        realFs.ensureFileSync(path.join(root, 'hello1.js'));
        realFs.ensureFileSync(path.join(root, '.serverless-esbuild-local', 'fn-hello1', 'extra.txt'));
        realFs.ensureFileSync(path.join(root, '.serverless-esbuild-local.txt'));
        const realGlobby = await vi.importActual<typeof globby>('globby');
        vi.mocked(globby).sync.mockImplementationOnce(realGlobby.sync);
        const plugin = createPlugin(individually, []);
        plugin.buildDirPath = root;
        const zipSpy = vi.spyOn(utils, 'zip').mockResolvedValue();

        await pack.call(plugin);

        expect(zipSpy.mock.calls[0]?.[1].map(({ localPath }) => localPath).sort()).toEqual([
          '.serverless-esbuild-local.txt',
          'hello1.js',
        ]);
      }
    );

    it.each([true, false])(
      'should exclude lockfiles and package.json by default (individually: %s)',
      async (individually) => {
        vi.mocked(globby).sync.mockReturnValue(['hello1.js', 'package.json', 'yarn.lock']);
        const zipSpy = vi.spyOn(utils, 'zip').mockResolvedValue();

        await pack.call(createPlugin(individually, []));

        expect(zipSpy.mock.calls[0]?.[1].map(({ localPath }) => localPath)).toEqual(['hello1.js']);
      }
    );

    it.each([true, false])(
      'should include files explicitly listed in package.patterns (individually: %s)',
      async (individually) => {
        vi.mocked(globby).sync.mockReturnValue(['hello1.js', 'package.json', 'yarn.lock']);
        vi.mocked(globby).mockResolvedValue(['package.json']);
        const zipSpy = vi.spyOn(utils, 'zip').mockResolvedValue();

        await pack.call(createPlugin(individually, ['package.json']));

        expect(zipSpy.mock.calls[0]?.[1].map(({ localPath }) => localPath)).toEqual(['hello1.js', 'package.json']);
      }
    );
  });

  describe('bundledManifest', () => {
    const bundledPackages = [{ name: 'ms', version: '2.1.3', path: 'node_modules/ms' }];

    function createPlugin(individually: boolean, packager: 'npm' | 'pnpm' | 'yarn' = 'npm'): EsbuildServerlessPlugin {
      return {
        buildResults: ['hello1', 'hello2'].map((name) => ({
          bundlePath: `${name}.js`,
          functionAlias: name,
          func: { handler: `${name}.handler`, events: [], package: {} },
          bundledPackages:
            name === 'hello1' ? bundledPackages : [{ name: 'uuid', version: '9.0.0', path: 'node_modules/uuid' }],
        })),
        serverless: {
          service: { service: 'testApp', package: { individually } },
          cli: mockCli,
          getVersion: vi.fn().mockReturnValue('3.28.1'),
        },
        buildOptions: {
          packager,
          bundledManifest: true,
          exclude: ['aws-sdk'],
          external: [],
          nativeZip: false,
          zipConcurrency: Infinity,
        },
        buildDirPath: '/workdir/.esbuild/.build',
        workDirPath: '/workdir/.esbuild',
        serviceDirPath: '/workdir',
        log: { debug: vi.fn(), verbose: vi.fn() },
      } as unknown as EsbuildServerlessPlugin;
    }

    const manifestOf = (call: unknown[] | undefined) =>
      (call?.[1] as Array<{ localPath: string; rootPath: string }>).filter(({ localPath }) =>
        ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock'].includes(localPath)
      );

    beforeEach(() => {
      vi.mocked(writeManifest).mockImplementation(async (directory, lockfileName) => ({
        localPath: lockfileName,
        rootPath: path.join(directory, lockfileName),
      }));
      vi.mocked(collectInstalledPackages).mockResolvedValue([]);
    });

    it('should add a lockfile with the bundled packages of each function to its zip', async () => {
      vi.mocked(globby).sync.mockReturnValue(['hello1.js', 'hello2.js', 'package-lock.json']);
      const zipSpy = vi.spyOn(utils, 'zip').mockResolvedValue();

      await pack.call(createPlugin(true));

      expect(manifestOf(zipSpy.mock.calls[0])).toEqual([
        {
          localPath: 'package-lock.json',
          rootPath: path.join('/workdir/.esbuild/.manifests/hello1', 'package-lock.json'),
        },
      ]);
      expect(manifestOf(zipSpy.mock.calls[1])).toEqual([
        {
          localPath: 'package-lock.json',
          rootPath: path.join('/workdir/.esbuild/.manifests/hello2', 'package-lock.json'),
        },
      ]);
      expect(writeManifest).toHaveBeenCalledWith(
        path.join('/workdir/.esbuild/.manifests', 'hello1'),
        'package-lock.json',
        expect.stringContaining('"node_modules/ms"')
      );
      expect(writeManifest).toHaveBeenCalledWith(
        path.join('/workdir/.esbuild/.manifests', 'hello2'),
        'package-lock.json',
        expect.stringContaining('"node_modules/uuid"')
      );
    });

    it('should only add installed packages that the function needs', async () => {
      vi.mocked(globby).sync.mockReturnValue(['hello1.js', 'hello2.js']);
      vi.spyOn(utils, 'zip').mockResolvedValue();
      vi.mocked(collectInstalledPackages).mockResolvedValue([
        { name: 'lodash', version: '4.17.21', path: 'node_modules/lodash' },
      ]);

      await pack.call(createPlugin(true));

      // no externals are used by the functions, so installed packages are not part of their zips
      expect(collectInstalledPackages).toHaveBeenCalledWith(path.join('/workdir/.esbuild/.build', 'node_modules'));
      expect(writeManifest).toHaveBeenCalledWith(
        path.join('/workdir/.esbuild/.manifests', 'hello1'),
        'package-lock.json',
        expect.not.stringContaining('lodash')
      );
    });

    it('should add a merged lockfile to the service zip', async () => {
      vi.mocked(globby).sync.mockReturnValue(['hello1.js', 'hello2.js']);
      const zipSpy = vi.spyOn(utils, 'zip').mockResolvedValue();

      await pack.call(createPlugin(false, 'pnpm'));

      expect(manifestOf(zipSpy.mock.calls[0])).toEqual([
        {
          localPath: 'pnpm-lock.yaml',
          rootPath: path.join('/workdir/.esbuild/.manifests/__service__', 'pnpm-lock.yaml'),
        },
      ]);
      expect(writeManifest).toHaveBeenCalledWith(
        path.join('/workdir/.esbuild/.manifests', '__service__'),
        'pnpm-lock.yaml',
        ["lockfileVersion: '9.0'", '', 'packages:', '  "ms@2.1.3":', '  "uuid@9.0.0":', ''].join('\n')
      );
    });

    it.each([
      [true, true],
      [false, false],
    ])('should handle yarn berry=%s (fails: %s)', async (isBerry, fails) => {
      vi.mocked(globby).sync.mockReturnValue(['hello1.js', 'hello2.js']);
      vi.spyOn(utils, 'zip').mockResolvedValue();
      vi.spyOn(Yarn.prototype, 'getVersion').mockResolvedValue({ isBerry, version: isBerry ? '4.1.0' : '1.22.22' });

      const packed = pack.call(createPlugin(false, 'yarn'));

      if (fails) {
        await expect(packed).rejects.toThrow('bundledManifest is not supported with yarn berry');
        expect(writeManifest).not.toHaveBeenCalled();
      } else {
        await expect(packed).resolves.toBeUndefined();
        expect(writeManifest).toHaveBeenCalledWith(
          path.join('/workdir/.esbuild/.manifests', '__service__'),
          'yarn.lock',
          expect.stringContaining('# yarn lockfile v1')
        );
      }
    });

    it('should not add a lockfile when disabled', async () => {
      vi.mocked(globby).sync.mockReturnValue(['hello1.js', 'hello2.js']);
      const zipSpy = vi.spyOn(utils, 'zip').mockResolvedValue();
      const plugin = createPlugin(true);
      (plugin.buildOptions as { bundledManifest?: boolean }).bundledManifest = false;

      await pack.call(plugin);

      expect(manifestOf(zipSpy.mock.calls[0])).toEqual([]);
      expect(writeManifest).not.toHaveBeenCalled();
    });
  });

  describe('individually', () => {
    it('should create zips with the functionAlias as the name', async () => {
      const buildResults: FunctionBuildResult[] = [
        {
          bundlePath: 'hello1.js',
          func: {
            handler: 'hello1.handler',
            events: [{ http: { path: 'hello', method: 'get' } }],
            name: 'serverless-example-dev-hello1',
            package: {},
          },
          functionAlias: 'hello1',
        },
        {
          bundlePath: 'hello2.js',
          func: {
            handler: 'hello2.handler',
            events: [{ http: { path: 'hello', method: 'get' } }],
            name: 'serverless-example-dev-hello2',
            package: {},
          },
          functionAlias: 'hello2',
        },
      ];

      const esbuildPlugin = {
        buildResults,
        serverless: {
          service: {
            package: {
              individually: true,
            },
          },
          cli: mockCli,
          getVersion: vi.fn().mockReturnValue('3.28.1'),
        },
        buildOptions: {
          zipConcurrency: Infinity,
          packager: 'yarn',
          exclude: ['aws-sdk'],
          external: [],
          nativeZip: false,
        },
        buildDirPath: '/workdir/serverless-esbuild/examples/individually/.esbuild/.build',
        workDirPath: '/workdir/serverless-esbuild/examples/individually/.esbuild/',
        serviceDirPath: '/workdir/serverless-esbuild/examples/individually',
        log: {
          error: vi.fn(),
          warning: vi.fn(),
          notice: vi.fn(),
          info: vi.fn(),
          debug: vi.fn(),
          verbose: vi.fn(),
          success: vi.fn(),
        },
      } as unknown as EsbuildServerlessPlugin;

      const zipSpy = vi.spyOn(utils, 'zip').mockResolvedValue();

      await pack.call(esbuildPlugin);

      expect(zipSpy).toHaveBeenCalledWith(
        path.join('/workdir/serverless-esbuild/examples/individually/.esbuild', '.serverless', 'hello1.zip'),
        expect.any(Array),
        expect.any(Boolean)
      );
      expect(zipSpy).toHaveBeenCalledWith(
        path.join('/workdir/serverless-esbuild/examples/individually/.esbuild', '.serverless', 'hello2.zip'),
        expect.any(Array),
        expect.any(Boolean)
      );
    });

    it('should call pMap with the right concurrency', async () => {
      const buildResults: FunctionBuildResult[] = [
        {
          bundlePath: 'hello1.js',
          func: {
            handler: 'hello1.handler',
            events: [{ http: { path: 'hello', method: 'get' } }],
            name: 'serverless-example-dev-hello1',
            package: {},
          },
          functionAlias: 'hello1',
        },
        {
          bundlePath: 'hello2.js',
          func: {
            handler: 'hello2.handler',
            events: [{ http: { path: 'hello', method: 'get' } }],
            name: 'serverless-example-dev-hello2',
            package: {},
          },
          functionAlias: 'hello2',
        },
      ];

      const esbuildPlugin = {
        buildResults,
        serverless: {
          service: {
            package: {
              individually: true,
            },
          },
          cli: mockCli,
          getVersion: vi.fn().mockReturnValue('3.28.1'),
        },
        buildOptions: {
          zipConcurrency: Infinity,
          packager: 'yarn',
          exclude: ['aws-sdk'],
          external: [],
          nativeZip: false,
        },
        buildDirPath: '/workdir/serverless-esbuild/examples/individually/.esbuild/.build',
        workDirPath: '/workdir/serverless-esbuild/examples/individually/.esbuild/',
        serviceDirPath: '/workdir/serverless-esbuild/examples/individually',
        log: {
          error: vi.fn(),
          warning: vi.fn(),
          notice: vi.fn(),
          info: vi.fn(),
          debug: vi.fn(),
          verbose: vi.fn(),
          success: vi.fn(),
        },
      } as unknown as EsbuildServerlessPlugin;

      await pack.call(esbuildPlugin);

      expect(pMap).toHaveBeenCalledWith(expect.any(Array), expect.any(Function), {
        concurrency: Infinity,
      });
    });

    describe('external and exclude wildcards', () => {
      const createPlugin = (external: string[], exclude: string[]): EsbuildServerlessPlugin =>
        ({
          buildResults: [
            {
              bundlePath: 'hello1.js',
              functionAlias: 'hello1',
              func: { handler: 'hello1.handler', events: [], package: {} },
            },
          ],
          serverless: {
            service: { service: 'testApp', package: { individually: true } },
            cli: mockCli,
            getVersion: vi.fn().mockReturnValue('3.28.1'),
          },
          buildOptions: {
            external,
            exclude,
            packager: 'yarn',
            nativeZip: false,
            zipConcurrency: Infinity,
          },
          buildDirPath: '/workdir/.esbuild/.build',
          workDirPath: '/workdir/.esbuild',
          serviceDirPath: '/workdir',
          log: { debug: vi.fn(), verbose: vi.fn() },
        } as unknown as EsbuildServerlessPlugin);

      it('should skip production dependencies lookup when all exact externals match a wildcard exclude', async () => {
        vi.mocked(globby).sync.mockReturnValue(['hello1.js', 'node_modules/@aws-sdk/client-s3/index.js']);
        const zipSpy = vi.spyOn(utils, 'zip').mockResolvedValue();
        const getProdDependenciesSpy = vi.spyOn(Yarn.prototype, 'getProdDependencies').mockResolvedValue({});

        try {
          await pack.call(createPlugin(['@aws-sdk/client-s3', '@aws-sdk/client-dynamodb'], ['@aws-sdk/*']));

          expect(getProdDependenciesSpy).not.toHaveBeenCalled();
          expect(zipSpy.mock.calls[0]?.[1].map(({ localPath }) => localPath)).toEqual(['hello1.js']);
        } finally {
          getProdDependenciesSpy.mockRestore();
        }
      });

      it('should skip production dependencies lookup when a wildcard external is covered by a wildcard exclude', async () => {
        vi.mocked(globby).sync.mockReturnValue(['hello1.js', 'node_modules/@aws-sdk/client-s3/index.js']);
        const zipSpy = vi.spyOn(utils, 'zip').mockResolvedValue();
        const getProdDependenciesSpy = vi.spyOn(Yarn.prototype, 'getProdDependencies').mockResolvedValue({});

        try {
          await pack.call(createPlugin(['@aws-sdk/client-*'], ['@aws-sdk/*']));

          expect(getProdDependenciesSpy).not.toHaveBeenCalled();
          expect(zipSpy.mock.calls[0]?.[1].map(({ localPath }) => localPath)).toEqual(['hello1.js']);
        } finally {
          getProdDependenciesSpy.mockRestore();
        }
      });

      it('should keep unmatched externals while filtering out those matching a wildcard exclude', async () => {
        vi.mocked(globby).sync.mockReturnValue([
          'hello1.js',
          'node_modules/@aws-sdk/client-s3/index.js',
          'node_modules/lodash/index.js',
        ]);
        vi.mocked(fs).readFileSync.mockReturnValue("require('@aws-sdk/client-s3'); require('lodash');");
        const zipSpy = vi.spyOn(utils, 'zip').mockResolvedValue();
        const getProdDependenciesSpy = vi.spyOn(Yarn.prototype, 'getProdDependencies').mockResolvedValue({
          dependencies: {
            '@aws-sdk/client-s3': { version: '3.0.0', isRootDep: true },
            lodash: { version: '4.17.21', isRootDep: true },
          },
        });

        try {
          await pack.call(createPlugin(['@aws-sdk/client-s3', 'lodash'], ['@aws-sdk/*']));

          expect(getProdDependenciesSpy).toHaveBeenCalledTimes(1);
          expect(zipSpy.mock.calls[0]?.[1].map(({ localPath }) => localPath)).toEqual([
            'hello1.js',
            'node_modules/lodash/index.js',
          ]);
        } finally {
          getProdDependenciesSpy.mockRestore();
        }
      });

      it('should keep a wildcard external when exclude only matches a narrower subset', async () => {
        vi.mocked(globby).sync.mockReturnValue([
          'hello1.js',
          'node_modules/@middy/core/index.js',
          'node_modules/@middy/util/index.js',
        ]);
        vi.mocked(fs).readFileSync.mockReturnValue("require('@middy/core'); require('@middy/util');");
        const zipSpy = vi.spyOn(utils, 'zip').mockResolvedValue();
        const getProdDependenciesSpy = vi.spyOn(Yarn.prototype, 'getProdDependencies').mockResolvedValue({
          dependencies: {
            '@middy/core': { version: '5.0.0', isRootDep: true },
            '@middy/util': { version: '5.0.0', isRootDep: true },
          },
        });

        try {
          await pack.call(createPlugin(['@middy/*'], ['@middy/util']));

          expect(getProdDependenciesSpy).toHaveBeenCalledTimes(1);
          expect(zipSpy.mock.calls[0]?.[1].map(({ localPath }) => localPath)).toEqual([
            'hello1.js',
            'node_modules/@middy/core/index.js',
          ]);
        } finally {
          getProdDependenciesSpy.mockRestore();
        }
      });
    });
  });
});

describe('copyPreBuiltResources', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });
  function getMockEsbuildPlugin(bundleIndividually = true): EsbuildServerlessPlugin {
    return {
      functions: {
        hello1: { handler: 'hello1.handler', events: [], package: { artifact: 'hello1' }, skipEsbuild: true },
        hello2: { handler: 'hello2.handler', events: [], package: { artifact: 'hello2' }, skipEsbuild: true },
      },
      serverless: {
        service: {
          service: 'testApp',
          package: {
            individually: bundleIndividually,
          },
        },
        cli: mockCli,
        getVersion: vi.fn().mockReturnValue('3.28.1'),
      },
      buildOptions: {
        zipConcurrency: Infinity,
        packager: 'yarn',
        exclude: ['aws-sdk'],
        external: [],
        nativeZip: false,
      },
      buildDirPath: '/workdir/serverless-esbuild/examples/individually/.esbuild/.build',
      workDirPath: '/workdir/serverless-esbuild/examples/individually/.esbuild/',
      serviceDirPath: '/workdir/serverless-esbuild/examples/individually',
      packageOutputPath: '/workdir/serverless-esbuild/examples/minimal',
      log: {
        error: vi.fn(),
        warning: vi.fn(),
        notice: vi.fn(),
        info: vi.fn(),
        debug: vi.fn(),
        verbose: vi.fn(),
        success: vi.fn(),
      },
    } as unknown as EsbuildServerlessPlugin;
  }

  it('should copy the single artifact if not bundling individually', async () => {
    const mockEsbuildPlugin = getMockEsbuildPlugin(false);

    await copyPreBuiltResources.call(mockEsbuildPlugin);

    expect(mockEsbuildPlugin.serverless.service.package.artifact).toEqual(
      path.join(
        mockEsbuildPlugin.workDirPath as string,
        SERVERLESS_FOLDER,
        `${mockEsbuildPlugin.serverless.service.service}.zip`
      )
    );
    expect(fs.copy).toHaveBeenCalledTimes(1);
  });

  it('should copy the artifacts for all of the functions when bundling individually', async () => {
    const mockEsbuildPlugin = getMockEsbuildPlugin();

    await copyPreBuiltResources.call(mockEsbuildPlugin);

    expect(mockEsbuildPlugin.serverless.service.package.artifact).not.toBeDefined();
    expect(fs.copy).toHaveBeenCalledTimes(2);
    Object.keys(mockEsbuildPlugin.functions).forEach((functionAlias) => {
      const func = mockEsbuildPlugin.functions[functionAlias];
      expect(func?.package?.artifact).toEqual(path.join('.esbuild', SERVERLESS_FOLDER, `${functionAlias}.zip`));
    });
  });

  it('should not copy over artifacts for functions where `skipEsBuild` is false', async () => {
    const mockEsbuildPlugin = getMockEsbuildPlugin();
    mockEsbuildPlugin.functions.hello3 = {
      handler: 'hello3.handler',
      events: [],
      package: { artifact: 'hello3' },
      skipEsbuild: false,
    } as EsbuildFunctionDefinitionHandler;

    await copyPreBuiltResources.call(mockEsbuildPlugin);

    expect(mockEsbuildPlugin.serverless.service.package.artifact).not.toBeDefined();
    expect(fs.copy).toHaveBeenCalledTimes(2);
    Object.keys(mockEsbuildPlugin.functions).forEach((functionAlias) => {
      const func = mockEsbuildPlugin.functions[functionAlias] as EsbuildFunctionDefinitionHandler;
      if (func.skipEsbuild) {
        expect(func?.package?.artifact).toEqual(path.join('.esbuild', SERVERLESS_FOLDER, `${functionAlias}.zip`));
      }
    });
  });
});

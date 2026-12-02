import { build } from 'esbuild';
import fs from 'fs-extra';
import os from 'os';
import path from 'path';
import pMap from 'p-map';
import type { PartialDeep } from 'type-fest';

import { bundle } from '../bundle';
import { writePackage } from './fixtures/metafile';

import type { Configuration, FunctionBuildResult, FunctionEntry } from '../types';
import type EsbuildServerlessPlugin from '../index';

vi.mock('esbuild');
vi.mock('p-map');

const getBuild = async () => {
  return build;
};

const esbuildPlugin = (override?: Partial<EsbuildServerlessPlugin>): EsbuildServerlessPlugin =>
  ({
    prepare: vi.fn(),
    serverless: {
      cli: {
        log: vi.fn(),
      },
      classes: {
        Error,
      },
    },
    buildOptions: {
      concurrency: Infinity,
      bundle: true,
      target: 'node12',
      external: [],
      exclude: ['aws-sdk'],
      nativeZip: false,
      packager: 'npm',
      installExtraArgs: [],
      watch: {},
      keepOutputDirectory: false,
      packagerOptions: {},
      platform: 'node',
      outputFileExtension: '.js',
    },
    plugins: [],
    buildDirPath: '/workdir/.esbuild',
    functionEntries: [],
    log: {
      error: vi.fn(),
      warning: vi.fn(),
      notice: vi.fn(),
      info: vi.fn(),
      debug: vi.fn(),
      verbose: vi.fn(),
      success: vi.fn(),
    },
    ...override,
  } as PartialDeep<EsbuildServerlessPlugin> as EsbuildServerlessPlugin);

beforeEach(() => {
  vi.mocked(pMap).mockImplementation((entries, mapper) => {
    return Promise.all((entries as string[]).map((entry, index) => mapper(entry, index)));
  });
});

afterEach(() => {
  vi.resetAllMocks();
});

it('should call esbuild only once when functions share the same entry', async () => {
  const functionEntries: FunctionEntry[] = [
    {
      entry: 'file1.ts',
      func: {
        events: [],
        handler: 'file1.handler',
      },
      functionAlias: 'func1',
    },
    {
      entry: 'file1.ts',
      func: {
        events: [],
        handler: 'file1.handler2',
      },
      functionAlias: 'func2',
    },
  ];

  await bundle.call(esbuildPlugin({ functionEntries }));

  const proxy = await getBuild();
  expect(proxy).toHaveBeenCalledTimes(1);
});

it('should only call esbuild multiple times when functions have different entries', async () => {
  const functionEntries: FunctionEntry[] = [
    {
      entry: 'file1.ts',
      func: {
        events: [],
        handler: 'file1.handler',
      },
      functionAlias: 'func1',
    },
    {
      entry: 'file2.ts',
      func: {
        events: [],
        handler: 'file2.handler',
      },
      functionAlias: 'func2',
    },
  ];

  await bundle.call(esbuildPlugin({ functionEntries }));

  const proxy = await getBuild();
  expect(proxy).toHaveBeenCalledTimes(2);
});

it('should set buildResults after compilation is complete', async () => {
  const functionEntries: FunctionEntry[] = [
    {
      entry: 'file1.ts',
      func: {
        events: [],
        handler: 'file1.handler',
      },
      functionAlias: 'func1',
    },
    {
      entry: 'file2.ts',
      func: {
        events: [],
        handler: 'file2.handler',
      },
      functionAlias: 'func2',
    },
  ];

  const expectedResults: FunctionBuildResult[] = [
    {
      bundlePath: 'file1.js',
      func: { events: [], handler: 'file1.handler' },
      functionAlias: 'func1',
    },
    {
      bundlePath: 'file2.js',
      func: { events: [], handler: 'file2.handler' },
      functionAlias: 'func2',
    },
  ];

  const plugin = esbuildPlugin({ functionEntries });

  await bundle.call(plugin);

  expect(plugin.buildResults).toStrictEqual(expectedResults);
});

it('should set the concurrency for pMap with the concurrency specified', async () => {
  const functionEntries: FunctionEntry[] = [
    {
      entry: 'file1.ts',
      func: {
        events: [],
        handler: 'file1.handler',
      },
      functionAlias: 'func1',
    },
  ];

  const plugin = esbuildPlugin({ functionEntries });

  await bundle.call(plugin);

  expect(pMap).toHaveBeenCalledWith(expect.any(Array), expect.any(Function), {
    concurrency: Infinity,
  });
});

it('should filter out non esbuild options', async () => {
  const functionEntries: FunctionEntry[] = [
    {
      entry: 'file1.ts',
      func: {
        events: [],
        handler: 'file1.handler',
      },
      functionAlias: 'func1',
    },
  ];

  const plugin = esbuildPlugin({ functionEntries });

  await bundle.call(plugin);

  const config: any = {
    bundle: true,
    entryPoints: ['file1.ts'],
    external: ['aws-sdk'],
    outdir: path.join('/workdir', '.esbuild'),
    platform: 'node',
    plugins: [],
    target: 'node12',
  };

  const proxy = await getBuild();

  expect(proxy).toHaveBeenCalledWith(config);
});

describe('buildOption platform node', () => {
  it('should set buildResults buildPath after compilation is complete with default extension', async () => {
    const functionEntries: FunctionEntry[] = [
      {
        entry: 'file1.ts',
        func: {
          events: [],
          handler: 'file1.handler',
        },
        functionAlias: 'func1',
      },
      {
        entry: 'file2.ts',
        func: {
          events: [],
          handler: 'file2.handler',
        },
        functionAlias: 'func2',
      },
    ];

    const expectedResults: FunctionBuildResult[] = [
      {
        bundlePath: 'file1.js',
        func: { events: [], handler: 'file1.handler' },
        functionAlias: 'func1',
      },
      {
        bundlePath: 'file2.js',
        func: { events: [], handler: 'file2.handler' },
        functionAlias: 'func2',
      },
    ];

    const plugin = esbuildPlugin({ functionEntries });

    await bundle.call(plugin);

    expect(plugin.buildResults).toStrictEqual(expectedResults);
  });

  it('should set buildResults buildPath after compilation is complete with ".cjs" extension', async () => {
    const functionEntries: FunctionEntry[] = [
      {
        entry: 'file1.ts',
        func: {
          events: [],
          handler: 'file1.handler',
        },
        functionAlias: 'func1',
      },
      {
        entry: 'file2.ts',
        func: {
          events: [],
          handler: 'file2.handler',
        },
        functionAlias: 'func2',
      },
    ];

    const buildOptions: Partial<Configuration> = {
      concurrency: Infinity,
      bundle: true,
      target: 'node12',
      external: [],
      exclude: ['aws-sdk'],
      nativeZip: false,
      packager: 'npm',
      installExtraArgs: [],
      watch: {},
      keepOutputDirectory: false,
      packagerOptions: {},
      platform: 'node',
      outputFileExtension: '.cjs',
    };

    const expectedResults: FunctionBuildResult[] = [
      {
        bundlePath: 'file1.cjs',
        func: { events: [], handler: 'file1.handler' },
        functionAlias: 'func1',
      },
      {
        bundlePath: 'file2.cjs',
        func: { events: [], handler: 'file2.handler' },
        functionAlias: 'func2',
      },
    ];

    const plugin = esbuildPlugin({ functionEntries, buildOptions: buildOptions as any });

    await bundle.call(plugin);

    expect(plugin.buildResults).toStrictEqual(expectedResults);
  });

  it('should error when trying to use ".mjs" extension', async () => {
    const functionEntries: FunctionEntry[] = [
      {
        entry: 'file1.ts',
        func: {
          events: [],
          handler: 'file1.handler',
        },
        functionAlias: 'func1',
      },
      {
        entry: 'file2.ts',
        func: {
          events: [],
          handler: 'file2.handler',
        },
        functionAlias: 'func2',
      },
    ];

    const buildOptions: Partial<Configuration> = {
      concurrency: Infinity,
      bundle: true,
      target: 'node12',
      external: [],
      exclude: ['aws-sdk'],
      nativeZip: false,
      packager: 'npm',
      installExtraArgs: [],
      watch: {},
      keepOutputDirectory: false,
      packagerOptions: {},
      platform: 'node',
      outputFileExtension: '.mjs',
    };

    const plugin = esbuildPlugin({ functionEntries, buildOptions: buildOptions as any });

    const expectedError = 'ERROR: Non esm builds should not output a file with extension ".mjs".';

    try {
      await bundle.call(plugin);
    } catch (error) {
      expect(error).toHaveProperty('message', expectedError);
    }
  });
});

describe('buildOption platform neutral', () => {
  it('should set buildResults buildPath after compilation is complete with default extension', async () => {
    const functionEntries: FunctionEntry[] = [
      {
        entry: 'file1.ts',
        func: {
          events: [],
          handler: 'file1.handler',
        },
        functionAlias: 'func1',
      },
      {
        entry: 'file2.ts',
        func: {
          events: [],
          handler: 'file2.handler',
        },
        functionAlias: 'func2',
      },
    ];

    const buildOptions: Partial<Configuration> = {
      concurrency: Infinity,
      bundle: true,
      target: 'node12',
      external: [],
      exclude: ['aws-sdk'],
      nativeZip: false,
      packager: 'npm',
      installExtraArgs: [],
      watch: {},
      keepOutputDirectory: false,
      packagerOptions: {},
      platform: 'neutral',
      outputFileExtension: '.js',
    };

    const expectedResults: FunctionBuildResult[] = [
      {
        bundlePath: 'file1.js',
        func: { events: [], handler: 'file1.handler' },
        functionAlias: 'func1',
      },
      {
        bundlePath: 'file2.js',
        func: { events: [], handler: 'file2.handler' },
        functionAlias: 'func2',
      },
    ];

    const plugin = esbuildPlugin({ functionEntries, buildOptions: buildOptions as any });

    await bundle.call(plugin);

    expect(plugin.buildResults).toStrictEqual(expectedResults);
  });

  it('should set buildResults buildPath after compilation is complete with ".mjs" extension', async () => {
    const functionEntries: FunctionEntry[] = [
      {
        entry: 'file1.ts',
        func: {
          events: [],
          handler: 'file1.handler',
        },
        functionAlias: 'func1',
      },
      {
        entry: 'file2.ts',
        func: {
          events: [],
          handler: 'file2.handler',
        },
        functionAlias: 'func2',
      },
    ];

    const buildOptions: Partial<Configuration> = {
      concurrency: Infinity,
      bundle: true,
      target: 'node12',
      external: [],
      exclude: ['aws-sdk'],
      nativeZip: false,
      packager: 'npm',
      installExtraArgs: [],
      watch: {},
      keepOutputDirectory: false,
      packagerOptions: {},
      platform: 'neutral',
      outputFileExtension: '.mjs',
    };

    const expectedResults: FunctionBuildResult[] = [
      {
        bundlePath: 'file1.mjs',
        func: { events: [], handler: 'file1.handler' },
        functionAlias: 'func1',
      },
      {
        bundlePath: 'file2.mjs',
        func: { events: [], handler: 'file2.handler' },
        functionAlias: 'func2',
      },
    ];

    const plugin = esbuildPlugin({ functionEntries, buildOptions: buildOptions as any });

    await bundle.call(plugin);

    expect(plugin.buildResults).toStrictEqual(expectedResults);
  });

  it('should error when trying to use ".cjs" extension', async () => {
    const functionEntries: FunctionEntry[] = [
      {
        entry: 'file1.ts',
        func: {
          events: [],
          handler: 'file1.handler',
        },
        functionAlias: 'func1',
      },
      {
        entry: 'file2.ts',
        func: {
          events: [],
          handler: 'file2.handler',
        },
        functionAlias: 'func2',
      },
    ];

    const buildOptions: Partial<Configuration> = {
      concurrency: Infinity,
      bundle: true,
      target: 'node12',
      external: [],
      exclude: ['aws-sdk'],
      nativeZip: false,
      packager: 'npm',
      installExtraArgs: [],
      watch: {},
      keepOutputDirectory: false,
      packagerOptions: {},
      platform: 'neutral',
      outputFileExtension: '.cjs',
    };

    const plugin = esbuildPlugin({ functionEntries, buildOptions: buildOptions as any });

    const expectedError = 'ERROR: format "esm" or platform "neutral" should not output a file with extension ".cjs".';

    try {
      await bundle.call(plugin);
    } catch (error) {
      expect(error).toHaveProperty('message', expectedError);
    }
  });
});

describe('bundledManifest', () => {
  const functionEntries: FunctionEntry[] = [
    { entry: 'file1.ts', func: { events: [], handler: 'file1.handler' }, functionAlias: 'func1' },
  ];

  let root: string;

  const bundleWith = (options: Partial<Configuration>) => {
    const plugin = esbuildPlugin({ functionEntries });
    Object.assign(plugin.buildOptions as Configuration, { absWorkingDir: root }, options);

    return bundle.call(plugin).then(() => plugin);
  };

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'serverless-esbuild-bundle-'));
    writePackage(root, 'node_modules/ms', { name: 'ms', version: '2.1.3' });
    vi.mocked(build).mockResolvedValue({
      metafile: { outputs: { 'out.js': { inputs: { 'node_modules/ms/index.js': { bytesInOutput: 10 } } } } },
    } as never);
  });

  afterEach(() => {
    fs.removeSync(root);
  });

  it('should enable the metafile and keep the option away from esbuild', async () => {
    const writeFileSync = vi.spyOn(fs, 'writeFileSync').mockImplementation(() => undefined);

    const plugin = await bundleWith({ bundledManifest: true });

    const options = vi.mocked(build).mock.calls[0]?.[0] as Record<string, unknown>;
    expect(options.metafile).toBe(true);
    expect(options).not.toHaveProperty('bundledManifest');
    expect(plugin.buildResults?.[0]?.bundledPackages).toEqual([
      { name: 'ms', version: '2.1.3', path: 'node_modules/ms' },
    ]);
    // the metafile was only enabled for the manifest, so it is not written to the build folder
    expect(writeFileSync).not.toHaveBeenCalled();
  });

  it('should still write the metafile when it is requested too', async () => {
    const writeFileSync = vi.spyOn(fs, 'writeFileSync').mockImplementation(() => undefined);

    await bundleWith({ bundledManifest: true, metafile: true });

    expect(writeFileSync).toHaveBeenCalledTimes(1);
  });

  it('should not collect packages when disabled', async () => {
    const plugin = await bundleWith({});

    expect(plugin.buildResults?.[0]).not.toHaveProperty('bundledPackages');
    expect(vi.mocked(build).mock.calls[0]?.[0]).not.toHaveProperty('metafile');
  });
});

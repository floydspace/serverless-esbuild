import path from 'node:path';

import fs from 'fs-extra';
import type Serverless from 'serverless';
import type ServerlessPlugin from 'serverless/classes/Plugin';
import type Service from 'serverless/classes/Service';

import EsbuildServerlessPlugin from '../index';
import type { ImprovedServerlessOptions } from '../types';

vi.mock('fs-extra');

const mockProvider: Service['provider'] = {
  name: 'aws',
  region: 'us-east-1',
  stage: 'dev',
  runtime: 'nodejs18.x',
  compiledCloudFormationTemplate: {
    Resources: {},
  },
  versionFunctions: true,
};

const mockGetFunction = vi.fn();

const packageIndividuallyService: Partial<Service> = {
  functions: {
    hello1: { handler: 'hello1.handler', events: [], package: { artifact: 'hello1' } },
    hello2: { handler: 'hello2.handler', events: [], package: { artifact: 'hello2' } },
  },
  package: { individually: true },
  provider: mockProvider,
  getFunction: mockGetFunction,
};

const packageService: Partial<Service> = {
  functions: {
    hello1: { handler: 'hello1.handler', events: [] },
    hello2: { handler: 'hello2.handler', events: [] },
  },
  package: { artifact: 'hello' },
  provider: mockProvider,
  getFunction: mockGetFunction,
};

const patternsService: Partial<Service> = {
  functions: {
    hello1: { handler: 'hello1.handler', events: [] },
    hello2: { handler: 'hello2.handler', events: [], package: {} },
    hello3: { handler: 'hello3.handler', events: [], package: { patterns: ['excluded-by-default.json'] } },
  },
  package: { patterns: ['!excluded-by-default.json'] },
  provider: mockProvider,
  getFunction: mockGetFunction,
};

const workDir = path.join(__dirname, 'fixtures');

const mockServerlessConfig = (serviceOverride?: Partial<Service>): Serverless => {
  const service = {
    ...packageIndividuallyService,
    ...serviceOverride,
  } as Service;

  const mockCli = {
    log: vi.fn(),
  };

  return {
    service,
    config: {
      servicePath: workDir,
      serviceDir: workDir,
    },
    configSchemaHandler: {
      defineCustomProperties: vi.fn(),
      defineFunctionEvent: vi.fn(),
      defineFunctionEventProperties: vi.fn(),
      defineFunctionProperties: vi.fn(),
      defineProvider: vi.fn(),
      defineTopLevelProperty: vi.fn(),
    },
    cli: mockCli,
  } as Partial<Serverless> as Serverless;
};

const mockOptions: ImprovedServerlessOptions = {
  region: 'us-east-1',
  stage: 'dev',
};

afterEach(() => {
  vi.resetAllMocks();
});

/**
 * Wraps a CommonJS module that exports a function in a `vi.fn` spy, so a native `require` of it
 * (which `vi.mock` cannot intercept) returns the spy. The original export is restored after the test.
 */
const spyOnRequire = <T extends (...args: never[]) => unknown>(modulePath: string) => {
  const resolvedPath = require.resolve(modulePath);
  const original = require(resolvedPath) as T;
  const spy = vi.fn(original);

  require.cache[resolvedPath]!.exports = spy;
  onTestFinished(() => {
    require.cache[resolvedPath]!.exports = original;
  });

  return spy;
};

describe('Config file', () => {
  it('should apply options from an async config factory before initialization completes', async () => {
    const config = spyOnRequire(path.join(workDir, 'async-config.js'));
    const serverless = mockServerlessConfig({ custom: { esbuild: { config: './async-config.js' } } });
    const plugin = new EsbuildServerlessPlugin(serverless, mockOptions);

    await plugin.hooks.initialize?.();

    expect(config).toHaveBeenCalledWith(serverless);
    expect(plugin.buildDirPath).toBe(path.join(workDir, '.esbuild', 'custom-build'));
    expect(plugin.buildOptions?.packagerOptions).toEqual({ noInstall: true, ignoreLockfile: false });
  });

  it('should apply options from an ES module config with a default export', async () => {
    const serverless = mockServerlessConfig({ custom: { esbuild: { config: './esm-config.mjs' } } });
    const plugin = new EsbuildServerlessPlugin(serverless, mockOptions);

    await plugin.hooks.initialize?.();

    expect(plugin.buildDirPath).toBe(path.join(workDir, '.esbuild', 'esm-build'));
    expect(plugin.buildOptions?.packagerOptions).toEqual({ noInstall: true, ignoreLockfile: false });
  });

  it('should fail initialization when an async config factory rejects', async () => {
    const serverless = mockServerlessConfig({ custom: { esbuild: { config: './async-config-rejects.js' } } });
    const plugin = new EsbuildServerlessPlugin(serverless, mockOptions);

    await expect(plugin.hooks.initialize?.()).rejects.toThrow('config failed');
  });
});

describe('Function runtimes', () => {
  const node = { handler: 'node.handler', events: [], runtime: 'nodejs22.x' };
  const python = { handler: 'python.handler', events: [], runtime: 'python3.12' };
  const inherits = { handler: 'inherits.handler', events: [] };
  const initialize = (provider: Service['provider'], functions: Service['functions']) => {
    const plugin = new EsbuildServerlessPlugin(mockServerlessConfig({ functions, provider }), mockOptions);

    return plugin.hooks.initialize?.();
  };

  it('should allow an omitted AWS runtime when each handler declares a runtime', async () => {
    await expect(
      initialize({ ...mockProvider, runtime: undefined }, { node, python, image: { image: 'app', events: [] } })
    ).resolves.toBeUndefined();
  });

  it.each<{ label: string; name: string; runtime?: string; functions: Service['functions'] }>([
    { label: 'a handler inherits it', name: 'aws', functions: { node, inherits } },
    { label: 'no handler has a supported Node runtime', name: 'aws', functions: { python } },
    { label: 'the Node runtime is for a different provider', name: 'azure', functions: { node } },
    { label: 'the provider runtime is Python', name: 'aws', runtime: 'python3.12', functions: { node } },
    { label: 'the provider runtime is misspelled', name: 'aws', runtime: 'nodejs22x', functions: { node } },
    { label: 'the provider is Google', name: 'google', functions: { node: { ...node, runtime: 'nodejs22' } } },
  ])('should reject the provider runtime when $label', async ({ name, runtime, functions }) => {
    await expect(initialize({ ...mockProvider, name, runtime }, functions)).rejects.toMatchObject({
      name: 'AssertionError',
      message: 'not a supported runtime',
      actual: runtime,
    });
  });
});

describe('Watch ignore', () => {
  const init = async (esbuild: Record<string, unknown>) => {
    const plugin = new EsbuildServerlessPlugin(mockServerlessConfig({ custom: { esbuild } }), mockOptions);
    await plugin.hooks.initialize?.();
    return plugin;
  };

  it('should ignore the default output folders', async () => {
    const plugin = await init({});

    expect(plugin.buildOptions?.watch.ignore).toEqual(['.esbuild', 'dist', 'node_modules', '.build']);
  });

  it('should ignore custom output folders', async () => {
    const plugin = await init({ outputWorkFolder: 'work', outputBuildFolder: 'build' });

    expect(plugin.buildOptions?.watch.ignore).toEqual(['work', 'dist', 'node_modules', 'build']);
  });

  it('should ignore custom output folders returned by a config file', async () => {
    const plugin = await init({ config: './async-config.js' });

    expect(plugin.buildOptions?.watch.ignore).toEqual(['.esbuild', 'dist', 'node_modules', 'custom-build']);
  });

  it('should use the user provided ignore as is', async () => {
    const plugin = await init({ outputWorkFolder: 'work', watch: { ignore: ['foo'] } });

    expect(plugin.buildOptions?.watch.ignore).toEqual(['foo']);
  });

  it('should respect an explicitly empty ignore', async () => {
    const plugin = await init({ watch: { ignore: [] } });

    expect(plugin.buildOptions?.watch.ignore).toEqual([]);
  });
});

describe('Per-function disposeContext', () => {
  const setup = async (esbuild: Record<string, unknown> = {}) => {
    const warning = vi.fn();
    const logDeprecation = vi.fn();
    const serverless = mockServerlessConfig({
      custom: { esbuild },
      functions: {
        hello1: { handler: 'hello1.handler', events: [], disposeContext: false } as never,
        hello2: { handler: 'hello2.handler', events: [] },
      },
    });
    (serverless as unknown as { logDeprecation: typeof logDeprecation }).logDeprecation = logDeprecation;
    const plugin = new EsbuildServerlessPlugin(serverless, mockOptions, {
      log: { warning },
    } as unknown as ServerlessPlugin.Logging);
    await plugin.hooks.initialize?.();
    return { plugin, warning, logDeprecation };
  };

  it('should report a deprecation through serverless and ignore the per-function value', async () => {
    const { plugin, logDeprecation } = await setup();

    expect(plugin.functions).toBeDefined();

    expect(logDeprecation).toHaveBeenCalledWith(
      'ESBUILD_FUNCTION_DISPOSE_CONTEXT',
      expect.stringContaining('"hello1"')
    );
    expect(plugin.buildOptions?.disposeContext).toBe(true);
  });

  it('should keep the global disposeContext value', async () => {
    const { plugin } = await setup({ disposeContext: false });

    expect(plugin.functions).toBeDefined();

    expect(plugin.buildOptions?.disposeContext).toBe(false);
  });
});

describe('function package patterns', () => {
  it.each([
    ['before:invoke:local:invoke', '.build', path.join('.build', '__local_hello1')],
    ['before:invoke:local:invoke', 'bundle/', path.join('bundle', '__local_hello1')],
    ['before:invoke:local:invoke', '.', '__local_hello1'],
    ['before:deploy:function:packageFunction', '.build', path.join('.build', '__only_hello1')],
  ] as const)('should copy files to the expected location for %s with %s', async (hook, outputBuildFolder, prefix) => {
    const pattern = 'src/tests/fixtures/async-config.js';
    mockGetFunction.mockReturnValue({ handler: 'hello1.handler', package: { patterns: [pattern] } });
    const serverless = mockServerlessConfig({ custom: { esbuild: { outputBuildFolder } } });
    const plugin = new EsbuildServerlessPlugin(serverless, { ...mockOptions, function: 'hello1' });
    plugin.bundle = vi.fn();
    plugin.packExternalModules = vi.fn();
    plugin.preLocal = vi.fn();
    plugin.pack = vi.fn();

    await plugin.hooks.initialize?.();
    await plugin.hooks[hook]?.();

    expect(fs.copySync).toHaveBeenCalledExactlyOnceWith(
      path.resolve(pattern),
      path.join(workDir, '.esbuild', prefix, pattern),
      expect.any(Object)
    );
  });
});

describe('Move Artifacts', () => {
  beforeEach(() => {
    vi.mocked(fs.pathExists).mockImplementation(async () => true);
  });

  it('should copy files from the esbuild folder to the serverless folder', async () => {
    const plugin = new EsbuildServerlessPlugin(mockServerlessConfig(), mockOptions);

    await plugin.hooks.initialize?.();

    await plugin.moveArtifacts();

    expect(fs.copy).toHaveBeenCalledWith(
      path.join(workDir, '.esbuild', '.serverless'),
      path.join(workDir, '.serverless')
    );
  });

  describe('function option', () => {
    it('should update the selected functions base path to the serverless folder', async () => {
      mockGetFunction.mockReturnValue(packageIndividuallyService.functions?.hello1);
      const plugin = new EsbuildServerlessPlugin(mockServerlessConfig(), {
        ...mockOptions,
        function: 'hello1',
      });

      await plugin.hooks.initialize?.();

      await plugin.moveArtifacts();

      expect(plugin.functions).toEqual({
        hello1: {
          events: [],
          handler: 'hello1.handler',
          package: {
            artifact: path.join('.serverless', 'hello1'),
          },
        },
      });
    });
  });

  describe('package individually', () => {
    it('should update function package artifacts base path to the serverless folder', async () => {
      const plugin = new EsbuildServerlessPlugin(mockServerlessConfig(), mockOptions);

      await plugin.hooks.initialize?.();

      await plugin.moveArtifacts();

      expect(plugin.functions).toEqual({
        hello1: {
          events: [],
          handler: 'hello1.handler',
          package: {
            artifact: path.join('.serverless', 'hello1'),
          },
        },
        hello2: {
          events: [],
          handler: 'hello2.handler',
          package: {
            artifact: path.join('.serverless', 'hello2'),
          },
        },
      });
    });

    it('should only update the base path of node functions', async () => {
      const plugin = new EsbuildServerlessPlugin(
        mockServerlessConfig({
          functions: {
            ...packageIndividuallyService.functions,
            hello3: { handler: 'hello3.handler', events: [], runtime: 'python2.7' },
          },
        }),
        mockOptions
      );

      await plugin.hooks.initialize?.();

      await plugin.moveArtifacts();

      expect(plugin.functions).toEqual({
        hello1: {
          events: [],
          handler: 'hello1.handler',
          package: {
            artifact: path.join('.serverless', 'hello1'),
          },
        },
        hello2: {
          events: [],
          handler: 'hello2.handler',
          package: {
            artifact: path.join('.serverless', 'hello2'),
          },
        },
      });
    });

    it('should skip function if skipEsbuild is set to true', async () => {
      vi.mocked(fs.existsSync).mockReturnValue(true);

      const hello3 = { handler: 'hello3.handler', events: [], skipEsbuild: true };
      const plugin = new EsbuildServerlessPlugin(
        mockServerlessConfig({
          functions: {
            ...packageIndividuallyService.functions,
            hello3,
          },
        }),
        mockOptions
      );
      await plugin.hooks.initialize?.();

      await plugin.moveArtifacts();

      expect(plugin.functions).toEqual({
        hello1: {
          events: [],
          handler: 'hello1.handler',
          package: {
            artifact: path.join('.serverless', 'hello1'),
          },
        },
        hello2: {
          events: [],
          handler: 'hello2.handler',
          package: {
            artifact: path.join('.serverless', 'hello2'),
          },
        },
        hello3: {
          events: [],
          handler: 'hello3.handler',
          skipEsbuild: true,
        },
      });

      expect(plugin.functionEntries).toEqual(
        expect.arrayContaining([
          {
            entry: expect.stringContaining('/hello1.ts'),
            func: {
              events: [],
              handler: 'hello1.handler',
              package: {
                artifact: path.join('.serverless', 'hello1'),
              },
            },
            functionAlias: 'hello1',
          },
          {
            entry: expect.stringContaining('/hello2.ts'),
            func: {
              events: [],
              handler: 'hello2.handler',
              package: {
                artifact: path.join('.serverless', 'hello2'),
              },
            },
            functionAlias: 'hello2',
          },
        ])
      );
      expect(plugin.functionEntries).not.toContain(
        expect.objectContaining({
          functionAlias: 'hello3',
        })
      );
    });
  });

  describe('service package', () => {
    it('should update the service package artifact base path to the serverless folder', async () => {
      const plugin = new EsbuildServerlessPlugin(mockServerlessConfig(packageService), mockOptions);

      await plugin.hooks.initialize?.();

      await plugin.moveArtifacts();

      expect(plugin.serverless.service.package.artifact).toBe(path.join('.serverless', 'hello'));
    });
  });
});

describe('Prepare', () => {
  describe('function package', () => {
    it('should set package patterns on functions only if supplied', async () => {
      const plugin = new EsbuildServerlessPlugin(mockServerlessConfig(patternsService), mockOptions);

      await plugin.hooks.initialize?.();

      plugin.prepare();

      expect(plugin.functions).toMatchInlineSnapshot(`
        {
          "hello1": {
            "events": [],
            "handler": "hello1.handler",
            "package": {},
          },
          "hello2": {
            "events": [],
            "handler": "hello2.handler",
            "package": {},
          },
          "hello3": {
            "events": [],
            "handler": "hello3.handler",
            "package": {
              "patterns": [
                "excluded-by-default.json",
              ],
            },
          },
        }
      `);
    });

    it('should copy the previous build resources if skipBuild is true', async () => {
      const skipBuildServerlessConfig = {
        ...patternsService,
        custom: {
          esbuild: {
            skipBuild: true,
          },
        },
      };
      const plugin = new EsbuildServerlessPlugin(mockServerlessConfig(skipBuildServerlessConfig), mockOptions);
      const copyPreBuiltResourcesSpy = vi.spyOn(plugin, 'copyPreBuiltResources');
      const prepareSpy = vi.spyOn(plugin, 'prepare');

      await plugin.hooks.initialize?.();
      expect(copyPreBuiltResourcesSpy).toHaveBeenCalled();
      expect(prepareSpy).toHaveBeenCalled();
    });
  });

  describe('packaging a service without function entries', () => {
    const emptyService = (overrides?: Partial<Service>) =>
      mockServerlessConfig({
        functions: {},
        package: {},
        provider: mockProvider,
        getFunction: mockGetFunction,
        ...overrides,
      });

    it.each([
      ['non-individual', {}],
      ['individual', { individually: true }],
    ])('should not fail when packaging (%s)', async (_, packageConfig) => {
      const plugin = new EsbuildServerlessPlugin(emptyService({ package: packageConfig }), mockOptions);
      vi.mocked(fs.pathExists).mockImplementation(async () => false);

      await plugin.hooks.initialize?.();
      await plugin.hooks['before:package:createDeploymentArtifacts']?.();
      await expect(plugin.hooks['after:package:createDeploymentArtifacts']?.()).resolves.not.toThrow();

      expect(fs.copy).not.toHaveBeenCalled();
    });

    it('should leave a user-provided artifact untouched when nothing was built', async () => {
      const serverless = emptyService({ package: { artifact: 'custom/artifact.zip' } });
      const plugin = new EsbuildServerlessPlugin(serverless, mockOptions);
      vi.mocked(fs.pathExists).mockImplementation(async () => false);

      await plugin.hooks.initialize?.();
      await plugin.hooks['after:package:createDeploymentArtifacts']?.();

      expect(serverless.service.package.artifact).toBe('custom/artifact.zip');
    });

    it('should still move prebuilt artifacts when they exist', async () => {
      const serverless = emptyService({ package: { artifact: '/abs/.esbuild/.serverless/service.zip' } });
      const plugin = new EsbuildServerlessPlugin(serverless, mockOptions);
      vi.mocked(fs.pathExists).mockImplementation(async () => true);

      await plugin.hooks.initialize?.();
      await plugin.hooks['after:package:createDeploymentArtifacts']?.();

      expect(fs.copy).toHaveBeenCalled();
      expect(serverless.service.package.artifact).toBe(path.join('.serverless', 'service.zip'));
    });
  });
});

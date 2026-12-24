import * as esbuild from 'esbuild';
import type Serverless from 'serverless';

import EsbuildServerlessPlugin from '../index';
import type { FunctionEntry } from '../types';

vi.mock('esbuild');
vi.mock('fs-extra');

const entry = (name: string): FunctionEntry => ({
  entry: `${name}.ts`,
  func: { events: [], handler: `${name}.handler` },
  functionAlias: name,
});

const setup = async (options: Record<string, unknown> = {}) => {
  const serverless = {
    service: {
      functions: { ok: entry('ok').func, bad: entry('bad').func },
      package: {},
      provider: { name: 'aws', runtime: 'nodejs22.x' },
      custom: { esbuild: options },
    },
    config: { serviceDir: '/workdir', servicePath: '/workdir' },
    configSchemaHandler: { defineFunctionProperties: vi.fn() },
    cli: { log: vi.fn() },
  } as unknown as Serverless;
  const plugin = new EsbuildServerlessPlugin(serverless, {} as never);

  vi.spyOn(plugin, 'functionEntries', 'get').mockReturnValue([entry('ok'), entry('bad')]);
  await plugin.hooks.initialize?.();

  return plugin;
};

/** The context of `ok` is only created after the build of `bad` has settled */
const mockContexts = () => {
  const contexts = {
    ok: { rebuild: vi.fn().mockResolvedValue({}), dispose: vi.fn() },
    bad: { rebuild: vi.fn().mockRejectedValue(new Error('Build failed')), dispose: vi.fn() },
  };

  vi.mocked(esbuild.context).mockImplementation((async ({ entryPoints }: { entryPoints: string[] }) => {
    if (entryPoints[0] === 'bad.ts') return contexts.bad;

    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });

    return contexts.ok;
  }) as never);

  return contexts;
};

afterEach(() => {
  vi.resetAllMocks();
});

it('should dispose of every context once when a build fails', async () => {
  const contexts = mockContexts();
  const plugin = await setup();

  await expect(plugin.hooks['before:package:createDeploymentArtifacts']?.()).rejects.toThrow('Build failed');
  await plugin.hooks.error?.();
  await plugin.hooks.error?.();

  expect(contexts.bad.dispose).toHaveBeenCalledTimes(1);
  expect(contexts.ok.dispose).toHaveBeenCalledTimes(1);
});

it('should dispose of every context when a step after the build fails', async () => {
  const contexts = mockContexts();
  contexts.bad.rebuild.mockResolvedValue({});
  const plugin = await setup();
  plugin.packExternalModules = vi.fn().mockRejectedValue(new Error('Install failed'));

  await expect(plugin.hooks['before:package:createDeploymentArtifacts']?.()).rejects.toThrow('Install failed');
  await plugin.hooks.error?.();

  expect(contexts.bad.dispose).toHaveBeenCalledTimes(1);
  expect(contexts.ok.dispose).toHaveBeenCalledTimes(1);
});

it('should keep the original error when esbuild cannot create a context', async () => {
  vi.mocked(esbuild.context).mockRejectedValue(new Error('Invalid option'));
  const plugin = await setup();

  await expect(plugin.bundle()).rejects.toThrow('Invalid option');
  await expect(plugin.hooks.error?.()).resolves.toBeUndefined();
});

it('should not dispose of the contexts of a failed build when disposeContext is false', async () => {
  const contexts = mockContexts();
  const plugin = await setup({ disposeContext: false });

  await expect(plugin.hooks['before:package:createDeploymentArtifacts']?.()).rejects.toThrow('Build failed');
  await plugin.hooks.error?.();

  expect(contexts.bad.dispose).not.toHaveBeenCalled();
  expect(contexts.ok.dispose).not.toHaveBeenCalled();
});

it('should reuse the contexts when a rebuild fails in watch mode', async () => {
  const contexts = mockContexts();
  contexts.bad.rebuild.mockReset().mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('Build failed'));
  contexts.bad.rebuild.mockResolvedValue({});
  const plugin = await setup();

  await plugin.bundle();
  await expect(plugin.bundle()).rejects.toThrow('Build failed');
  await plugin.bundle();

  expect(esbuild.context).toHaveBeenCalledTimes(2);
  expect(contexts.bad.dispose).not.toHaveBeenCalled();
  expect(contexts.ok.dispose).not.toHaveBeenCalled();
});

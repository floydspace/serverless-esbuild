import type { MockInstance } from 'vitest';
import { Yarn } from '../../packagers/yarn';
import type { YarnDeps } from '../../packagers/yarn';
import type { DependenciesResult } from '../../types';

import * as utils from '../../utils';
import { packages } from '../fixtures/lockfiles/packages';

vi.mock('process');
describe('Yarn Packager', () => {
  const yarn = new Yarn({});
  const path = './';
  const expectedCommand = /^win/.test(process.platform) ? 'yarn.cmd' : 'yarn';

  let spawnSpy: MockInstance;

  beforeEach(() => {
    spawnSpy = vi.spyOn(utils, 'spawnProcess');
  });

  afterEach(() => {
    vi.resetAllMocks();
    vi.restoreAllMocks();
  });

  it('should call spawnProcess with the correct arguments for listing yarn dependencies', async () => {
    spawnSpy.mockResolvedValueOnce({
      stderr: '',
      stdout: '{"type":"tree","data":{"type":"list","trees":[]}}',
    });

    await yarn.getProdDependencies(path);

    expect(spawnSpy).toHaveBeenCalledTimes(1);
    expect(spawnSpy).toHaveBeenCalledWith(expectedCommand, ['list', '--json', '--production'], { cwd: './' });
  });

  it('should call spawnProcess with the correct arguments for listing yarn dependencies when depth is provided', async () => {
    spawnSpy.mockResolvedValueOnce({
      stderr: '',
      stdout: '{"type":"tree","data":{"type":"list","trees":[]}}',
    });

    await yarn.getProdDependencies(path, 2);

    expect(spawnSpy).toHaveBeenCalledTimes(1);
    expect(spawnSpy).toHaveBeenCalledWith(expectedCommand, ['list', '--depth=2', '--json', '--production'], {
      cwd: './',
    });
  });

  it('should create a dependency tree from yarn output', async () => {
    const yarnOutput: YarnDeps = {
      type: 'tree',
      data: {
        type: 'list',
        trees: [
          {
            name: 'samchungy-a@2.0.0',
            children: [
              {
                name: 'samchungy-dep-a@1.0.0',
                color: 'dim',
                shadow: true,
              },
            ],
            hint: null,
            color: 'bold',
            depth: 0,
          },
          {
            name: 'samchungy-b@2.0.0',
            children: [
              {
                name: 'samchungy-dep-a@2.0.0',
                color: 'dim',
                shadow: true,
              },
              {
                name: 'samchungy-dep-a@2.0.0',
                children: [],
                hint: null,
                color: 'bold',
                depth: 0,
              },
            ],
            hint: null,
            color: 'bold',
            depth: 0,
          },
          {
            name: 'samchungy-dep-a@1.0.0',
            children: [],
            hint: null,
            color: null,
            depth: 0,
          },
        ],
      },
    };
    const expectedResult: DependenciesResult = {
      dependencies: {
        'samchungy-a': {
          dependencies: {
            'samchungy-dep-a': {
              isRootDep: true,
              version: '1.0.0',
            },
          },
          version: '2.0.0',
        },
        'samchungy-b': {
          dependencies: {
            'samchungy-dep-a': {
              version: '2.0.0',
            },
          },
          version: '2.0.0',
        },
        'samchungy-dep-a': {
          version: '1.0.0',
        },
      },
    };

    spawnSpy.mockResolvedValueOnce({
      stderr: '',
      stdout: JSON.stringify(yarnOutput),
    });

    const result = await yarn.getProdDependencies(path, 2);

    expect(result).toStrictEqual(expectedResult);
  });

  it('should create a dependency tree which handles deduping from yarn output', async () => {
    const yarnOutput: YarnDeps = {
      type: 'tree',
      data: {
        type: 'list',
        trees: [
          {
            name: 'samchungy-a@3.0.0',
            children: [{ name: 'samchungy-dep-b@3.0.0', color: 'dim', shadow: true }],
            hint: null,
            color: 'bold',
            depth: 0,
          },
          {
            name: 'samchungy-b@5.0.0',
            children: [{ name: 'samchungy-dep-b@3.0.0', color: 'dim', shadow: true }],
            hint: null,
            color: 'bold',
            depth: 0,
          },
          {
            name: 'samchungy-dep-b@3.0.0',
            children: [
              { name: 'samchungy-dep-c@^1.0.0', color: 'dim', shadow: true },
              { name: 'samchungy-dep-d@^1.0.0', color: 'dim', shadow: true },
            ],
            hint: null,
            color: null,
            depth: 0,
          },
          {
            name: 'samchungy-dep-c@1.0.0',
            children: [{ name: 'samchungy-dep-e@^1.0.0', color: 'dim', shadow: true }],
            hint: null,
            color: null,
            depth: 0,
          },
          {
            name: 'samchungy-dep-d@1.0.0',
            children: [{ name: 'samchungy-dep-e@^1.0.0', color: 'dim', shadow: true }],
            hint: null,
            color: null,
            depth: 0,
          },
          {
            name: 'samchungy-dep-e@1.0.0',
            children: [],
            hint: null,
            color: null,
            depth: 0,
          },
        ],
      },
    };

    const expectedResult: DependenciesResult = {
      dependencies: {
        'samchungy-a': {
          version: '3.0.0',
          dependencies: {
            'samchungy-dep-b': { version: '3.0.0', isRootDep: true },
          },
        },
        'samchungy-b': {
          version: '5.0.0',
          dependencies: {
            'samchungy-dep-b': { version: '3.0.0', isRootDep: true },
          },
        },
        'samchungy-dep-b': {
          version: '3.0.0',
          dependencies: {
            'samchungy-dep-c': { version: '^1.0.0', isRootDep: true },
            'samchungy-dep-d': { version: '^1.0.0', isRootDep: true },
          },
        },
        'samchungy-dep-c': {
          version: '1.0.0',
          dependencies: {
            'samchungy-dep-e': { version: '^1.0.0', isRootDep: true },
          },
        },
        'samchungy-dep-d': {
          version: '1.0.0',
          dependencies: {
            'samchungy-dep-e': { version: '^1.0.0', isRootDep: true },
          },
        },
        'samchungy-dep-e': { version: '1.0.0' },
      },
    };

    spawnSpy.mockResolvedValueOnce({
      stderr: '',
      stdout: JSON.stringify(yarnOutput),
    });

    const result = await yarn.getProdDependencies(path, 2);

    expect(result).toStrictEqual(expectedResult);
  });

  it('should include non-semver references and parse their names from yarn output', async () => {
    const yarnOutput: YarnDeps = {
      type: 'tree',
      data: {
        type: 'list',
        trees: [
          {
            name: 'parent@1.0.0',
            children: [
              {
                name: '@org/kyc@git+ssh://git@github.com/org/kyc.git#0.3.2',
                color: 'dim',
                shadow: true,
              },
            ],
            hint: null,
            color: 'bold',
            depth: 0,
          },
          { name: '@org/kyc@0.3.2', children: [], hint: null, color: null, depth: 0 },
        ],
      },
    };

    spawnSpy.mockResolvedValueOnce({ stderr: '', stdout: JSON.stringify(yarnOutput) });

    const result = await yarn.getProdDependencies(path, 2);

    expect(result).toStrictEqual({
      dependencies: {
        parent: {
          version: '1.0.0',
          dependencies: {
            '@org/kyc': { version: 'git+ssh://git@github.com/org/kyc.git#0.3.2', isRootDep: true },
          },
        },
        '@org/kyc': { version: '0.3.2' },
      },
    });
  });

  it('should ignore shadow entries whose semver range does not match the root version', async () => {
    const yarnOutput: YarnDeps = {
      type: 'tree',
      data: {
        type: 'list',
        trees: [
          {
            name: 'parent@1.0.0',
            children: [{ name: 'lodash@^3.0.0', color: 'dim', shadow: true }],
            hint: null,
            color: 'bold',
            depth: 0,
          },
          { name: 'lodash@4.17.21', children: [], hint: null, color: null, depth: 0 },
        ],
      },
    };

    spawnSpy.mockResolvedValueOnce({ stderr: '', stdout: JSON.stringify(yarnOutput) });

    const result = await yarn.getProdDependencies(path, 2);

    expect(result).toStrictEqual({
      dependencies: {
        parent: { version: '1.0.0', dependencies: {} },
        lodash: { version: '4.17.21' },
      },
    });
  });

  it('parses the lockfile as its trimmed text', () => {
    expect(yarn.parseLockfile('\n# yarn lockfile v1\n\nlodash@^4:\n  version "4.17.21"\n')).toBe(
      '# yarn lockfile v1\n\nlodash@^4:\n  version "4.17.21"'
    );
  });

  it('should skip install if the noInstall option is true', async () => {
    const yarnWithoutInstall = new Yarn({
      noInstall: true,
    });

    await expect(yarnWithoutInstall.install(path, [], false)).resolves.toBeUndefined();
    expect(spawnSpy).toHaveBeenCalledTimes(0);
  });

  // a failed command is not always reported with a string stdout, which must not hide the original result
  describe('a spawn error without a stdout', () => {
    it.each([undefined, null])('should return the stdout %p when nothing critical was reported', async (stdout) => {
      spawnSpy.mockRejectedValueOnce(new utils.SpawnError('a spawn error', stdout as unknown as string, ''));

      await expect(yarn.getProdDependencies(path)).resolves.toStrictEqual({ stdout });
    });

    it('should still throw the error when something critical was reported', async () => {
      const error = new utils.SpawnError('a spawn error', undefined as unknown as string, 'a critical error');

      spawnSpy.mockRejectedValueOnce(error);

      await expect(yarn.getProdDependencies(path)).rejects.toBe(error);
    });
  });

  describe('renderLockfile', () => {
    it('renders a yarn.lock', async () => {
      await expect(yarn.renderLockfile(packages)).toMatchFileSnapshot('../fixtures/lockfiles/yarn.lock');
    });

    it('renders an empty yarn.lock', () => {
      expect(yarn.renderLockfile([])).toBe(
        '# THIS IS AN AUTOGENERATED FILE. DO NOT EDIT THIS FILE DIRECTLY.\n# yarn lockfile v1\n'
      );
    });

    it.each([
      [true, 'rejects'],
      [false, 'resolves'],
    ])('%s berry %s', async (isBerry, outcome) => {
      vi.spyOn(yarn, 'getVersion').mockResolvedValue({ isBerry, version: isBerry ? '4.1.0' : '1.22.22' });

      if (outcome === 'rejects') {
        await expect(yarn.assertLockfileSupported(path)).rejects.toThrow('not supported with yarn berry');
      } else {
        await expect(yarn.assertLockfileSupported(path)).resolves.toBeUndefined();
      }
    });
  });
});

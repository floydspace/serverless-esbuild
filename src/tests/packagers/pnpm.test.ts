import type { MockInstance } from 'vitest';
import { Pnpm, flattenDependencies } from '../../packagers/pnpm';
import { flatDep } from '../../helper';
import * as utils from '../../utils';
import { packages } from '../fixtures/lockfiles/packages';

describe('Pnpm Packager', () => {
  const pnpm = new Pnpm();
  const path = './';
  const expectedCommand = /^win/.test(process.platform) ? 'pnpm.cmd' : 'pnpm';

  let spawnSpy: MockInstance;

  beforeEach(() => {
    spawnSpy = vi.spyOn(utils, 'spawnProcess');
  });

  afterEach(() => {
    vi.resetAllMocks();
    vi.restoreAllMocks();
  });

  it('should install on its own, in a flat node_modules, ignoring the workspace the install folder may be part of', async () => {
    spawnSpy.mockResolvedValueOnce({ stderr: '', stdout: '' });

    await pnpm.install(path, ['--config.foo=bar']);

    expect(spawnSpy).toHaveBeenCalledWith(
      expectedCommand,
      ['install', '--config.node-linker=hoisted', '--ignore-workspace', '--no-frozen-lockfile', '--config.foo=bar'],
      { cwd: path }
    );
  });

  it('should prune on its own, ignoring the workspace the install folder may be part of', async () => {
    spawnSpy.mockResolvedValueOnce({ stderr: '', stdout: '' });

    await pnpm.prune(path);

    expect(spawnSpy).toHaveBeenCalledWith(
      expectedCommand,
      ['prune', '--config.node-linker=hoisted', '--ignore-workspace'],
      { cwd: path }
    );
  });

  it('should call spawnProcess with --ignore-workspace when listing pnpm dependencies', async () => {
    spawnSpy.mockResolvedValueOnce({
      stderr: '',
      stdout: '[{"dependencies":{}}]',
    });

    await pnpm.getProdDependencies(path);

    expect(spawnSpy).toHaveBeenCalledTimes(1);
    expect(spawnSpy).toHaveBeenCalledWith(
      expectedCommand,
      ['--ignore-workspace', 'ls', '--prod', '--json', '--depth=Infinity'],
      { cwd: './' }
    );
  });

  it('should call spawnProcess with --ignore-workspace and depth when depth is provided', async () => {
    spawnSpy.mockResolvedValueOnce({
      stderr: '',
      stdout: '[{"dependencies":{}}]',
    });

    await pnpm.getProdDependencies(path, 2);

    expect(spawnSpy).toHaveBeenCalledTimes(1);
    expect(spawnSpy).toHaveBeenCalledWith(
      expectedCommand,
      ['--ignore-workspace', 'ls', '--prod', '--json', '--depth=2'],
      {
        cwd: './',
      }
    );
  });

  it('should return the first package entry parsed from pnpm ls output', async () => {
    const expectedResult = {
      name: 'serverless-example',
      version: '1.0.0',
      dependencies: {
        lodash: {
          version: '4.17.21',
        },
      },
    };

    spawnSpy.mockResolvedValueOnce({
      stderr: '',
      stdout: JSON.stringify([expectedResult]),
    });

    const result = await pnpm.getProdDependencies(path);

    expect(result).toMatchObject({ name: 'serverless-example', version: '1.0.0' });
    expect(result.dependencies).toStrictEqual({
      lodash: { version: '4.17.21', isRootDep: true, dependencies: {} },
    });
  });

  describe('rebaseLockfile', () => {
    it('should rebase a file: version relative to the package root', () => {
      expect(pnpm.rebaseLockfile('../..', { version: 'file:lib' })).toEqual({ version: 'file:../../lib' });
      expect(pnpm.rebaseLockfile('../..', { version: 'file:../lib' })).toEqual({ version: 'file:../../../lib' });
      expect(pnpm.rebaseLockfile('../..', { version: 'file:./lib' })).toEqual({ version: 'file:../../lib' });
      expect(pnpm.rebaseLockfile('../..', { version: 'file:a' })).toEqual({ version: 'file:../../a' });
    });

    it('should keep a version that is not a relative file reference', () => {
      expect(pnpm.rebaseLockfile('../..', { version: '1.2.3' })).toEqual({ version: '1.2.3' });
      expect(pnpm.rebaseLockfile('../..', { version: '^1.0.0' })).toEqual({ version: '^1.0.0' });
      expect(pnpm.rebaseLockfile('../..', { version: 'file:/abs/lib' })).toEqual({ version: 'file:/abs/lib' });
      expect(pnpm.rebaseLockfile('../..', { version: 'file:C:\\lib' })).toEqual({ version: 'file:C:\\lib' });
      expect(pnpm.rebaseLockfile('../..', { version: './lib' })).toEqual({ version: './lib' });
      expect(pnpm.rebaseLockfile('../..', { version: '../lib' })).toEqual({ version: '../lib' });
    });

    it('should use forward slashes when the package root has Windows separators', () => {
      expect(pnpm.rebaseLockfile('..\\..', { version: 'file:lib' })).toEqual({ version: 'file:../../lib' });
    });

    it('should return a lockfile without a version as it is', () => {
      expect(pnpm.rebaseLockfile('../..', { name: 'lib' })).toEqual({ name: 'lib' });
    });

    // the version of a lockfile that was parsed from a file can be of any type, which has to stay as it is
    it.each([1, 1.5, 0, true, false, null, {}, []])('should keep the non-string version %p as it is', (version) => {
      const lockfile = { version, name: 'x', lockfileVersion: 3 };

      expect(() => pnpm.rebaseLockfile('../..', lockfile)).not.toThrow();
      expect(pnpm.rebaseLockfile('../..', { ...lockfile })).toEqual({ version, name: 'x', lockfileVersion: 3 });
    });
  });

  // a failed command is not always reported with a string stdout, which must not hide the original result
  describe('a spawn error without a stdout', () => {
    it.each([undefined, null])('should return the stdout %p when nothing critical was reported', async (stdout) => {
      spawnSpy.mockRejectedValueOnce(new utils.SpawnError('a spawn error', stdout as unknown as string, ''));

      await expect(pnpm.getProdDependencies(path)).resolves.toStrictEqual({ stdout });
    });

    it('should still throw the error when something critical was reported', async () => {
      const error = new utils.SpawnError('a spawn error', undefined as unknown as string, 'a critical error');

      spawnSpy.mockRejectedValueOnce(error);

      await expect(pnpm.getProdDependencies(path)).rejects.toBe(error);
    });
  });

  describe('renderLockfile', () => {
    it('renders a pnpm-lock.yaml', async () => {
      await expect(pnpm.renderLockfile(packages)).toMatchFileSnapshot('../fixtures/lockfiles/pnpm-lock.yaml');
    });

    it('renders an empty pnpm-lock.yaml', () => {
      expect(pnpm.renderLockfile([])).toBe("lockfileVersion: '9.0'\n\npackages: {}\n");
    });

    it('supports every version', async () => {
      await expect(pnpm.assertLockfileSupported()).resolves.toBeUndefined();
    });
  });

  describe('parseLockfile', () => {
    const projectDocument = [
      "lockfileVersion: '9.0'",
      '',
      'importers:',
      '',
      '  .:',
      '    dependencies:',
      '      lodash:',
      '        specifier: ^4.17.21',
      '        version: 4.17.21',
      '',
    ].join('\n');
    const projectLockfile = {
      lockfileVersion: '9.0',
      importers: { '.': { dependencies: { lodash: { specifier: '^4.17.21', version: '4.17.21' } } } },
    };

    it('returns the project lockfile when pnpm writes a boot document before it', () => {
      const bootDocument = [
        '---',
        "lockfileVersion: '9.0'",
        '',
        'importers:',
        '',
        '  .:',
        '    configDependencies: {}',
        '    packageManagerDependencies:',
        '      pnpm:',
        '        specifier: 12.23.0',
        '        version: 12.23.0',
        '',
      ].join('\n');

      expect(pnpm.parseLockfile(`${bootDocument}\n---\n${projectDocument}`)).toStrictEqual(projectLockfile);
    });

    it('returns the lockfile when it is a single document', () => {
      expect(pnpm.parseLockfile(projectDocument)).toStrictEqual(projectLockfile);
    });

    it('fails when the lockfile holds no document', () => {
      expect(() => pnpm.parseLockfile('')).toThrow('pnpm-lock.yaml holds no lockfile document');
    });
  });
});

describe('Pnpm Packager whitelist', () => {
  it('includes the transitive dependencies of an external dependency', async () => {
    // `pnpm ls --depth=Infinity` is nested and flags nothing, which flatDep alone ignores below the first level
    const pnpm = new Pnpm();
    vi.spyOn(utils, 'spawnProcess').mockResolvedValueOnce({
      stderr: '',
      stdout: JSON.stringify([
        {
          dependencies: {
            '@middy/core': { version: '7.9.2', dependencies: { '@middy/util': { version: '7.9.2' } } },
            lodash: { version: '4.17.21' },
          },
        },
      ]),
    } as never);

    const { dependencies } = await pnpm.getProdDependencies('./');

    expect(flatDep(dependencies ?? {}, ['@middy/core'])).toEqual(['@middy/core', '@middy/util']);
  });
});

describe('flattenDependencies', () => {
  it('lists every package once at the root, with its own dependencies', () => {
    expect(
      flattenDependencies({
        '@middy/core': {
          version: '7.9.2',
          dependencies: { '@middy/util': { version: '7.9.2' }, ms: { version: '2.1.3' } },
        },
        debug: {
          version: '4.3.4',
          dependencies: { ms: { version: '2.1.2', dependencies: { shared: { version: '1.0.0' } } } },
        },
      })
    ).toStrictEqual({
      '@middy/core': {
        version: '7.9.2',
        isRootDep: true,
        dependencies: {
          '@middy/util': { version: '7.9.2', isRootDep: true },
          ms: { version: '2.1.3', isRootDep: true },
        },
      },
      '@middy/util': { version: '7.9.2', isRootDep: true, dependencies: {} },
      // the first version wins, the dependencies of every version are kept
      ms: { version: '2.1.3', isRootDep: true, dependencies: { shared: { version: '1.0.0', isRootDep: true } } },
      debug: { version: '4.3.4', isRootDep: true, dependencies: { ms: { version: '2.1.2', isRootDep: true } } },
      shared: { version: '1.0.0', isRootDep: true, dependencies: {} },
    });
  });

  it('returns an empty tree without dependencies', () => {
    expect(flattenDependencies(undefined)).toStrictEqual({});
  });
});

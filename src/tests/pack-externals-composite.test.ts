import os from 'os';
import path from 'path';

import fs from 'fs-extra';

import { packExternalModules } from '../pack-externals';
import { getPackager } from '../packagers';
import type EsbuildServerlessPlugin from '../index';

vi.mock('../packagers', () => ({ getPackager: vi.fn() }));

/**
 * The package.json that packExternalModules writes for the externals: the fields of the service, the sections that the
 * packager copies from the package.json of the project, and the dependencies of the externals.
 */
describe('pack-externals/packExternalModules composite package.json', () => {
  const cwd = process.cwd();
  let root: string;

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'serverless-esbuild-composite-')));
    process.chdir(root);
  });

  afterEach(() => {
    process.chdir(cwd);
    fs.removeSync(root);
    vi.resetAllMocks();
  });

  const pack = async ({
    copiedSections,
    project,
    externals,
    exclude = [],
    modules,
    packagePath = 'package.json',
    buildDir = '.build',
    rootPackage = { name: 'root' },
  }: {
    copiedSections: string[];
    project: Record<string, unknown>;
    externals: string[];
    exclude?: '*' | string[];
    modules: Record<string, string>;
    packagePath?: string;
    buildDir?: string;
    rootPackage?: Record<string, unknown>;
  }) => {
    // a project in a subfolder has a package.json at the root of the repository as well
    fs.outputJsonSync(path.join(root, 'package.json'), packagePath === 'package.json' ? project : rootPackage);
    fs.outputJsonSync(path.join(root, packagePath), project);
    Object.entries(modules).forEach(([name, version]) =>
      fs.outputJsonSync(path.join(root, path.dirname(packagePath), 'node_modules', name, 'package.json'), { version })
    );

    vi.mocked(getPackager).mockResolvedValue({
      lockfileName: 'package-lock.json',
      copyPackageSectionNames: copiedSections,
      mustCopyModules: false,
      parseLockfile: (contents: string) => JSON.parse(contents),
      rebaseLockfile: (_root: string, lockfile: unknown) => lockfile,
      install: async () => undefined,
      prune: async () => undefined,
      runScripts: async () => undefined,
    } as unknown as Awaited<ReturnType<typeof getPackager>>);

    const written: Record<string, string> = {};
    const warning = vi.fn();
    const plugin = {
      log: { warning, debug: vi.fn(), verbose: vi.fn(), error: vi.fn() },
      plugins: [],
      buildDirPath: path.join(root, buildDir),
      serviceDirPath: root,
      buildOptions: { packagePath, exclude, packager: 'npm', external: externals, packagerOptions: {} },
      serverless: {
        service: { service: 'svc', provider: { name: 'aws' } },
        utils: {
          readFileSync: (file: string) => fs.readJsonSync(file),
          writeFileSync: (file: string, content: string) => {
            written[path.relative(root, file)] = content;
          },
        },
      },
    } as unknown as EsbuildServerlessPlugin;

    await packExternalModules.call(plugin);

    const compositeContent = written[path.join(buildDir, 'package.json')];

    return {
      warning,
      composite: compositeContent ? (JSON.parse(compositeContent) as Record<string, unknown>) : undefined,
    };
  };

  it('should write the fields of the service and then the dependencies of the externals', async () => {
    const { composite } = await pack({
      copiedSections: [],
      project: { name: 'project', dependencies: { m1: '^1.0.0', '@s/m2': '~2.0.0', other: '1.0.0' } },
      externals: ['m1', '@s/m2'],
      modules: { m1: '1.2.3', '@s/m2': '2.3.4' },
    });

    expect(composite).toEqual({
      name: 'svc',
      version: '1.0.0',
      description: 'Packaged externals for svc',
      private: true,
      scripts: {},
      dependencies: { m1: '^1.0.0', '@s/m2': '~2.0.0' },
    });
    expect(Object.keys(composite ?? {})).toEqual([
      'name',
      'version',
      'description',
      'private',
      'scripts',
      'dependencies',
    ]);
  });

  it('should copy the sections that the packager asks for before the dependencies', async () => {
    const { composite } = await pack({
      copiedSections: ['resolutions', 'missing'],
      project: { name: 'project', resolutions: { x: '1.0.0' }, dependencies: { m1: '^1.0.0' } },
      externals: ['m1'],
      modules: { m1: '1.2.3' },
    });

    expect(Object.keys(composite ?? {})).toEqual([
      'name',
      'version',
      'description',
      'private',
      'scripts',
      'resolutions',
      'dependencies',
    ]);
    expect(composite?.resolutions).toEqual({ x: '1.0.0' });
  });

  it('should rebase the file references of the externals onto the package of the project', async () => {
    const { composite } = await pack({
      copiedSections: [],
      project: { dependencies: { m1: 'file:../local', m2: '^1.0.0', m3: './sibling' } },
      externals: ['m1', 'm2', 'm3'],
      modules: { m1: '1.0.0', m2: '1.0.0', m3: '1.0.0' },
      packagePath: 'packages/app/package.json',
      buildDir: 'packages/app/.esbuild/.build',
    });

    expect(composite?.dependencies).toEqual({ m1: 'file:../../../local', m2: '^1.0.0', m3: '../../sibling' });
  });

  describe('when the packager copies the dependencies section as well', () => {
    it('should keep the other dependencies, and use the rebased version of an external over the copied one', async () => {
      const { composite } = await pack({
        copiedSections: ['dependencies'],
        project: { dependencies: { m1: 'file:../local' } },
        // the sections to copy come from the package.json of the root, when it is not a workspace
        rootPackage: { name: 'root', dependencies: { a: '1.0.0', m1: '^0.1.0', z: '9.9.9' } },
        externals: ['m1'],
        modules: { m1: '1.2.3' },
        packagePath: 'packages/app/package.json',
        buildDir: 'packages/app/.esbuild/.build',
      });

      expect(composite?.dependencies).toEqual({ a: '1.0.0', m1: 'file:../../../local', z: '9.9.9' });
      expect(Object.keys(composite?.dependencies as object)).toEqual(['a', 'm1', 'z']);
    });

    it('should not add an external that the project does not depend on', async () => {
      const { composite } = await pack({
        copiedSections: ['dependencies'],
        project: { dependencies: { m1: '^1.0.0' } },
        externals: ['m1', 'm2'],
        modules: { m1: '1.0.0', m2: '2.0.0' },
      });

      expect(composite?.dependencies).toEqual({ m1: '^1.0.0' });
    });
  });

  describe('wildcard exclude filtering', () => {
    it('should return early without invoking the packager when all exact externals match a wildcard exclude', async () => {
      const { composite, warning } = await pack({
        copiedSections: [],
        project: { dependencies: { '@aws-sdk/client-s3': '^3.0.0' } },
        externals: ['@aws-sdk/client-s3'],
        exclude: ['@aws-sdk/*'],
        modules: { '@aws-sdk/client-s3': '3.0.0' },
      });

      expect(getPackager).not.toHaveBeenCalled();
      expect(composite).toBeUndefined();
      expect(warning).not.toHaveBeenCalled();
    });

    it('should return early without warning when a wildcard external is covered by a wildcard exclude', async () => {
      const { composite, warning } = await pack({
        copiedSections: [],
        project: { dependencies: { lodash: '^4.0.0' } },
        externals: ['@aws-sdk/client-*'],
        exclude: ['@aws-sdk/*'],
        modules: { lodash: '4.17.21' },
      });

      expect(getPackager).not.toHaveBeenCalled();
      expect(composite).toBeUndefined();
      expect(warning).not.toHaveBeenCalled();
    });

    it('should pack unmatched externals while filtering out exact externals matching a wildcard exclude', async () => {
      const { composite } = await pack({
        copiedSections: [],
        project: { dependencies: { '@aws-sdk/client-s3': '^3.0.0', lodash: '^4.17.21' } },
        externals: ['@aws-sdk/client-s3', 'lodash'],
        exclude: ['@aws-sdk/*'],
        modules: { '@aws-sdk/client-s3': '3.0.0', lodash: '4.17.21' },
      });

      expect(getPackager).toHaveBeenCalledTimes(1);
      expect(composite?.dependencies).toEqual({ lodash: '^4.17.21' });
    });

    it('should keep a wildcard external and exclude only the matching expanded dependencies', async () => {
      const { composite } = await pack({
        copiedSections: [],
        project: {
          dependencies: {
            '@middy/core': '^5.0.0',
            '@middy/util': '^5.0.0',
            'aws-sdk': '^2.0.0',
          },
        },
        externals: ['@middy/*', 'aws-sdk'],
        exclude: ['aws-*', '@middy/util'],
        modules: { '@middy/core': '5.0.0', '@middy/util': '5.0.0', 'aws-sdk': '2.0.0' },
      });

      expect(getPackager).toHaveBeenCalledTimes(1);
      expect(composite?.dependencies).toEqual({ '@middy/core': '^5.0.0' });
    });
  });
});

import os from 'os';
import path from 'path';

import fs from 'fs-extra';

import { getModuleVersion, getProdModules, resolveExternalModules } from '../pack-externals';

import type EsbuildServerlessPlugin from '../index';

describe('pack-externals/getModuleVersion', () => {
  it('should keep a version range from package.json', () => {
    expect(getModuleVersion('^1.2.0', '1.2.3')).toEqual('^1.2.0');
  });

  it('should use the installed version when package.json has no version', () => {
    expect(getModuleVersion(undefined, '1.2.3')).toEqual('1.2.3');
  });

  it.each(['catalog:', 'catalog:frontend', 'workspace:*', 'workspace:^'])(
    'should use the installed version instead of %s',
    (dependencyVersion) => {
      expect(getModuleVersion(dependencyVersion, '1.2.3')).toEqual('1.2.3');
    }
  );

  it('should return no version for a workspace-only protocol when the module is not installed', () => {
    expect(getModuleVersion('catalog:', undefined)).toBeUndefined();
  });
});

describe('pack-externals/getProdModules', () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'serverless-esbuild-pack-externals-'));
  });

  afterEach(() => {
    fs.removeSync(root);
  });

  const callGetProdModules = (
    dependencies: Record<string, string>,
    packageJsonPath = path.join(root, 'package.json')
  ) => {
    fs.outputJsonSync(path.join(root, 'package.json'), { dependencies });

    const warning = vi.fn();
    const plugin = {
      log: { warning, debug: vi.fn() },
      buildOptions: { exclude: [] },
    } as unknown as EsbuildServerlessPlugin;

    const modules = getProdModules.call(
      plugin,
      [{ external: 'not-installed-module' }],
      packageJsonPath,
      'missing/package.json'
    );

    return { warning, modules };
  };

  it('should warn when a workspace-only protocol cannot be resolved because the module is not installed', () => {
    const { modules, warning } = callGetProdModules({ 'not-installed-module': 'catalog:' });

    expect(modules).toEqual(['not-installed-module']);
    expect(warning).toHaveBeenCalledWith(expect.stringContaining("Could not resolve 'catalog:'"));
  });

  it('should not warn when a version range is used for a module that is not installed', () => {
    const { modules, warning } = callGetProdModules({ 'not-installed-module': '^1.2.0' });

    expect(modules).toEqual(['not-installed-module@^1.2.0']);
    expect(warning).not.toHaveBeenCalled();
  });

  it('should fail when the package.json does not exist', () => {
    expect(() => callGetProdModules({}, path.join(root, 'missing', 'package.json'))).toThrow(
      /Cannot find .*missing.package\.json/
    );
  });
});

describe('pack-externals/getProdModules peers', () => {
  it('should add the non-optional peer dependencies of an installed external module', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'serverless-esbuild-peers-'));

    try {
      fs.outputJsonSync(path.join(root, 'package.json'), { dependencies: { lib: '^1.0.0', peer: '^2.0.0' } });
      fs.outputJsonSync(path.join(root, 'node_modules/lib/package.json'), {
        version: '1.2.3',
        peerDependencies: { peer: '^2.0.0', optional: '^3.0.0' },
        peerDependenciesMeta: { optional: { optional: true } },
      });
      fs.outputJsonSync(path.join(root, 'node_modules/peer/package.json'), { version: '2.1.0' });
      const plugin = {
        log: { warning: vi.fn(), debug: vi.fn() },
        buildOptions: { exclude: [] },
      } as unknown as EsbuildServerlessPlugin;

      const packageJsonPath = path.join(root, 'package.json');
      const modules = getProdModules.call(plugin, [{ external: 'lib' }], packageJsonPath, packageJsonPath);

      expect(modules).toEqual(['lib@^1.0.0', 'peer@^2.0.0']);
    } finally {
      fs.removeSync(root);
    }
  });
});

describe('pack-externals/getProdModules peer edge cases', () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'serverless-esbuild-peer-edges-'));
  });

  afterEach(() => {
    fs.removeSync(root);
  });

  const getModules = (libPackage: Record<string, unknown>, exclude: string[] = []) => {
    fs.outputJsonSync(path.join(root, 'package.json'), {
      dependencies: { lib: '^1.0.0', peer: '^2.0.0', other: '^3.0.0' },
    });
    fs.outputJsonSync(path.join(root, 'node_modules/lib/package.json'), { version: '1.2.3', ...libPackage });
    fs.outputJsonSync(path.join(root, 'node_modules/peer/package.json'), { version: '2.1.0' });
    fs.outputJsonSync(path.join(root, 'node_modules/other/package.json'), { version: '3.1.0' });

    const warning = vi.fn();
    const plugin = {
      log: { warning, debug: vi.fn() },
      buildOptions: { exclude },
    } as unknown as EsbuildServerlessPlugin;
    const packageJsonPath = path.join(root, 'package.json');

    return { warning, modules: getProdModules.call(plugin, [{ external: 'lib' }], packageJsonPath, packageJsonPath) };
  };

  it('should not warn when an installed external module has no peerDependencies', () => {
    const { modules, warning } = getModules({});

    expect(modules).toEqual(['lib@^1.0.0']);
    expect(warning).not.toHaveBeenCalled();
  });

  it('should add no peers when all of them are optional', () => {
    const { modules, warning } = getModules({
      peerDependencies: { peer: '^2.0.0' },
      peerDependenciesMeta: { peer: { optional: true } },
    });

    expect(modules).toEqual(['lib@^1.0.0']);
    expect(warning).not.toHaveBeenCalled();
  });

  it('should leave out the peer dependencies that are excluded', () => {
    const { modules, warning } = getModules({ peerDependencies: { peer: '^2.0.0', other: '^3.0.0' } }, ['other']);

    expect(modules).toEqual(['lib@^1.0.0', 'peer@^2.0.0']);
    expect(warning).not.toHaveBeenCalled();
  });
});

describe('pack-externals/resolveExternalModules', () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'serverless-esbuild-resolve-externals-'));
    fs.outputJsonSync(path.join(root, 'package.json'), {
      dependencies: { '@middy/core': '^5.0.0', '@middy/util': '^5.0.0', 'aws-sdk': '^2.0.0', lodash: '^4.0.0' },
    });
  });

  afterEach(() => {
    fs.removeSync(root);
  });

  const resolve = (externals: string[], exclude: string[] = []) => {
    const warning = vi.fn();
    const plugin = { log: { warning }, buildOptions: { exclude } } as unknown as EsbuildServerlessPlugin;

    const modules = resolveExternalModules.call(plugin, externals, path.join(root, 'package.json'));

    return { warning, modules: modules.map(({ external }) => external) };
  };

  it('should keep the named externals', () => {
    expect(resolve(['lodash', 'aws-sdk']).modules).toEqual(['lodash', 'aws-sdk']);
  });

  it('should replace a pattern by the dependencies it matches', () => {
    expect(resolve(['@middy/*']).modules).toEqual(['@middy/core', '@middy/util']);
  });

  it('should warn about a pattern that matches no dependency', () => {
    const { warning, modules } = resolve(['@nothing/*', 'lodash']);

    expect(modules).toEqual(['lodash']);
    expect(warning).toHaveBeenCalledWith(expect.stringContaining('@nothing/*'));
  });

  it('should leave out the externals that match an exclude pattern', () => {
    expect(resolve(['@middy/*', 'lodash', 'aws-sdk'], ['aws-*', '@middy/util']).modules).toEqual([
      '@middy/core',
      'lodash',
    ]);
  });
});

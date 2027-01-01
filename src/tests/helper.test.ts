import fs from 'fs-extra';
import os from 'os';
import path from 'path';

import {
  extractFunctionEntries,
  flatDep,
  getDepsFromBundle,
  isESM,
  mergePackagePatterns,
  stripEntryResolveExtensions,
} from '../helper';
import type { Configuration, DependencyMap, IFile } from '../types';
import { toPosixPath } from '../utils/path';

vi.mock('fs-extra');

afterAll(() => {
  vi.resetAllMocks();
});

describe('extractFunctionEntries', () => {
  const cwd = process.cwd();

  describe('google', () => {
    it('should use the main field of the package.json as the entry', () => {
      vi.mocked(fs.existsSync).mockReturnValue(true);
      vi.mocked(fs.readFileSync).mockReturnValue('{ "main": "src/server.js" }');

      expect(extractFunctionEntries(cwd, 'google', {})).toStrictEqual([{ entry: 'src/server.ts', func: null }]);
    });

    it('should use index.ts when the package.json has no main field', () => {
      vi.mocked(fs.existsSync).mockReturnValue(true);
      vi.mocked(fs.readFileSync).mockReturnValue('{ "name": "service" }');

      expect(extractFunctionEntries(cwd, 'google', {})).toStrictEqual([{ entry: 'index.ts', func: null }]);
    });

    it('should fail when the entry does not exist', () => {
      vi.mocked(fs.existsSync).mockImplementation((p) => String(p).endsWith('package.json'));
      vi.mocked(fs.readFileSync).mockReturnValue('{ "main": "missing.js" }');

      expect(() => extractFunctionEntries(cwd, 'google', {})).toThrow('Cannot locate entrypoint, missing.ts not found');
    });
  });

  describe('aws', () => {
    it('should return entries for handlers which reference files in the working directory', () => {
      vi.mocked(fs.existsSync).mockReturnValue(true);
      const functionDefinitions = {
        function1: {
          events: [],
          handler: 'file1.handler',
        },
        function2: {
          events: [],
          handler: 'file2.handler',
        },
      };

      const fileNames = extractFunctionEntries(cwd, 'aws', functionDefinitions);

      expect(fileNames).toStrictEqual([
        {
          entry: 'file1.ts',
          func: functionDefinitions.function1,
          functionAlias: 'function1',
        },
        {
          entry: 'file2.ts',
          func: functionDefinitions.function2,
          functionAlias: 'function2',
        },
      ]);
    });

    it('should return entries for handlers which reference directories that contain index files', () => {
      vi.mocked(fs.existsSync).mockImplementation((fPath) => {
        return typeof fPath !== 'string' || toPosixPath(fPath).endsWith('/index.ts');
      });

      const functionDefinitions = {
        function1: {
          events: [],
          handler: 'dir1.handler',
        },
        function2: {
          events: [],
          handler: 'dir2.handler',
        },
      };

      const fileNames = extractFunctionEntries(cwd, 'aws', functionDefinitions);

      expect(fileNames).toStrictEqual([
        {
          entry: 'dir1/index.ts',
          func: functionDefinitions.function1,
          functionAlias: 'function1',
        },
        {
          entry: 'dir2/index.ts',
          func: functionDefinitions.function2,
          functionAlias: 'function2',
        },
      ]);
    });

    it('should return entries for handlers which reference files in folders in the working directory', () => {
      vi.mocked(fs.existsSync).mockReturnValue(true);
      const functionDefinitions = {
        function1: {
          events: [],
          handler: 'folder/file1.handler',
        },
        function2: {
          events: [],
          handler: 'folder/file2.handler',
        },
      };

      const fileNames = extractFunctionEntries(cwd, 'aws', functionDefinitions);

      expect(fileNames).toStrictEqual([
        {
          entry: 'folder/file1.ts',
          func: functionDefinitions.function1,
          functionAlias: 'function1',
        },
        {
          entry: 'folder/file2.ts',
          func: functionDefinitions.function2,
          functionAlias: 'function2',
        },
      ]);
    });

    it('should return entries for handlers which reference files using a relative path in the working directory', () => {
      vi.mocked(fs.existsSync).mockReturnValue(true);
      const functionDefinitions = {
        function1: {
          events: [],
          handler: './file1.handler',
        },
        function2: {
          events: [],
          handler: './file2.handler',
        },
      };

      const fileNames = extractFunctionEntries(cwd, 'aws', functionDefinitions);

      expect(fileNames).toStrictEqual([
        {
          entry: 'file1.ts',
          func: functionDefinitions.function1,
          functionAlias: 'function1',
        },
        {
          entry: 'file2.ts',
          func: functionDefinitions.function2,
          functionAlias: 'function2',
        },
      ]);
    });

    it('should allow resolve extensions custom Esbuild setting', () => {
      vi.mocked(fs.existsSync).mockReturnValue(true);
      const functionDefinitions = {
        function1: {
          events: [],
          handler: './file1.handler',
        },
        function2: {
          events: [],
          handler: './file2.handler',
        },
      };

      const fileNames = extractFunctionEntries(cwd, 'aws', functionDefinitions, ['.custom.ts']);

      expect(fileNames).toStrictEqual([
        {
          entry: 'file1.custom.ts',
          func: functionDefinitions.function1,
          functionAlias: 'function1',
        },
        {
          entry: 'file2.custom.ts',
          func: functionDefinitions.function2,
          functionAlias: 'function2',
        },
      ]);
    });

    it('should not return entries for handlers which have skipEsbuild set to true', async () => {
      vi.mocked(fs.existsSync).mockReturnValue(true);
      const functionDefinitions = {
        function1: {
          events: [],
          handler: 'file1.handler',
        },
        function2: {
          events: [],
          handler: 'file2.handler',
          skipEsbuild: true,
        },
      };

      const fileNames = extractFunctionEntries(cwd, 'aws', functionDefinitions);

      expect(fileNames).toStrictEqual([
        {
          entry: 'file1.ts',
          func: functionDefinitions.function1,
          functionAlias: 'function1',
        },
      ]);
    });

    it('should return entries for handlers on a Windows platform', () => {
      vi.mocked(fs.existsSync).mockReturnValue(true);
      vi.spyOn(path, 'relative').mockReturnValueOnce('src\\file1.ts');
      vi.spyOn(os, 'platform').mockReturnValueOnce('win32');
      const functionDefinitions = {
        function1: {
          events: [],
          handler: 'file1.handler',
        },
      };

      const fileNames = extractFunctionEntries(cwd, 'aws', functionDefinitions);

      expect(fileNames).toStrictEqual([
        {
          entry: 'src/file1.ts',
          func: functionDefinitions.function1,
          functionAlias: 'function1',
        },
      ]);
    });

    it('should use esbuildEntrypoint in priority', () => {
      vi.mocked(fs.existsSync).mockReturnValue(true);
      const functionDefinitions = {
        function1: {
          events: [],
          handler: '/opt/extension/my_custom_handler',
          esbuildEntrypoint: 'file1.handler',
        },
      };

      const fileNames = extractFunctionEntries(cwd, 'aws', functionDefinitions);

      expect(fileNames).toStrictEqual([
        {
          entry: 'file1.ts',
          func: functionDefinitions.function1,
          functionAlias: 'function1',
        },
      ]);
    });

    it('should throw an error if the handlers reference a file which does not exist', () => {
      vi.mocked(fs.existsSync).mockReturnValue(false);
      const functionDefinitions = {
        function1: {
          events: [],
          handler: 'file1.handler',
        },
        function2: {
          events: [],
          handler: 'file2.handler',
        },
      };

      expect(() => extractFunctionEntries(cwd, 'aws', functionDefinitions)).toThrow();
    });
  });

  describe('azure', () => {
    it('should return entries for handlers which reference files in the working directory', () => {
      vi.mocked(fs.existsSync).mockReturnValue(true);
      const functionDefinitions = {
        function1: {
          events: [],
          handler: 'file1.handler',
        },
        function2: {
          events: [],
          handler: 'file2.handler',
        },
      };

      const fileNames = extractFunctionEntries(cwd, 'azure', functionDefinitions);

      expect(fileNames).toStrictEqual([
        {
          entry: 'file1.ts',
          func: functionDefinitions.function1,
          functionAlias: 'function1',
        },
        {
          entry: 'file2.ts',
          func: functionDefinitions.function2,
          functionAlias: 'function2',
        },
      ]);
    });

    it('should return entries for handlers which reference directories that contain index files', () => {
      vi.mocked(fs.existsSync).mockImplementation((fPath) => {
        return typeof fPath !== 'string' || toPosixPath(fPath).endsWith('/index.ts');
      });

      const functionDefinitions = {
        function1: {
          events: [],
          handler: 'dir1.handler',
        },
        function2: {
          events: [],
          handler: 'dir2.handler',
        },
      };

      const fileNames = extractFunctionEntries(cwd, 'azure', functionDefinitions);

      expect(fileNames).toStrictEqual([
        {
          entry: 'dir1/index.ts',
          func: functionDefinitions.function1,
          functionAlias: 'function1',
        },
        {
          entry: 'dir2/index.ts',
          func: functionDefinitions.function2,
          functionAlias: 'function2',
        },
      ]);
    });

    it('should return entries for handlers which reference files in folders in the working directory', () => {
      vi.mocked(fs.existsSync).mockReturnValue(true);
      const functionDefinitions = {
        function1: {
          events: [],
          handler: 'folder/file1.handler',
        },
        function2: {
          events: [],
          handler: 'folder/file2.handler',
        },
      };

      const fileNames = extractFunctionEntries(cwd, 'azure', functionDefinitions);

      expect(fileNames).toStrictEqual([
        {
          entry: 'folder/file1.ts',
          func: functionDefinitions.function1,
          functionAlias: 'function1',
        },
        {
          entry: 'folder/file2.ts',
          func: functionDefinitions.function2,
          functionAlias: 'function2',
        },
      ]);
    });

    it('should return entries for handlers which reference files using a relative path in the working directory', () => {
      vi.mocked(fs.existsSync).mockReturnValue(true);
      const functionDefinitions = {
        function1: {
          events: [],
          handler: './file1.handler',
        },
        function2: {
          events: [],
          handler: './file2.handler',
        },
      };

      const fileNames = extractFunctionEntries(cwd, 'azure', functionDefinitions);

      expect(fileNames).toStrictEqual([
        {
          entry: 'file1.ts',
          func: functionDefinitions.function1,
          functionAlias: 'function1',
        },
        {
          entry: 'file2.ts',
          func: functionDefinitions.function2,
          functionAlias: 'function2',
        },
      ]);
    });

    it('should return entries for handlers on a Windows platform', () => {
      vi.mocked(fs.existsSync).mockReturnValue(true);
      vi.spyOn(path, 'relative').mockReturnValueOnce('src\\file1.ts');
      vi.spyOn(os, 'platform').mockReturnValueOnce('win32');
      const functionDefinitions = {
        function1: {
          events: [],
          handler: 'file1.handler',
        },
      };

      const fileNames = extractFunctionEntries(cwd, 'azure', functionDefinitions);

      expect(fileNames).toStrictEqual([
        {
          entry: 'src/file1.ts',
          func: functionDefinitions.function1,
          functionAlias: 'function1',
        },
      ]);
    });

    it('should throw an error if the handlers reference a file which does not exist', () => {
      vi.mocked(fs.existsSync).mockReturnValue(false);
      const functionDefinitions = {
        function1: {
          events: [],
          handler: 'file1.handler',
        },
        function2: {
          events: [],
          handler: 'file2.handler',
        },
      };

      expect(() => extractFunctionEntries(cwd, 'azure', functionDefinitions)).toThrow();
    });
  });
});

describe('getDepsFromBundle', () => {
  const inputPath = './';

  describe('require statements', () => {
    it('should extract deps from a string', () => {
      vi.mocked(fs).readFileSync.mockReturnValue(`
        require("@scope/package1");
        require("package2");
        function req3() {
          return require('package3');
        }
      `);
      expect(getDepsFromBundle(inputPath, false)).toStrictEqual(['@scope/package1', 'package2', 'package3']);
    });

    it('should extract the base dep from a string', () => {
      vi.mocked(fs).readFileSync.mockReturnValue(
        'require("@scope/package1/subpath");require("package2/subpath");require("@scope/package3/subpath/subpath");require("package4/subpath/subpath")'
      );
      expect(getDepsFromBundle(inputPath, false)).toStrictEqual([
        '@scope/package1',
        'package2',
        '@scope/package3',
        'package4',
      ]);
    });

    it('should remove duplicate package requires', () => {
      vi.mocked(fs).readFileSync.mockReturnValue('require("package1/subpath");require("package1");require("package1")');
      expect(getDepsFromBundle(inputPath, false)).toStrictEqual(['package1']);
    });
  });

  describe('import statements', () => {
    it('should extract deps from a string', () => {
      vi.mocked(fs).readFileSync.mockReturnValue(
        `
        import * as n from "package1";
        import "package2";
        import {hello as r} from "package3";

        function dynamicImport() {
          return import('package4');
        }
        `
      );
      expect(getDepsFromBundle(inputPath, true)).toStrictEqual(['package1', 'package2', 'package3', 'package4']);
    });

    it('should extract deps from a minified string', () => {
      vi.mocked(fs).readFileSync.mockReturnValue(
        'import*as n from"package1";import"package2";import{hello as r}from"package3";'
      );
      expect(getDepsFromBundle(inputPath, true)).toStrictEqual(['package1', 'package2', 'package3']);
    });

    it('should extract deps from the __require shim esbuild emits for CJS code in ESM output', () => {
      vi.mocked(fs).readFileSync.mockReturnValue(
        `
        var __require = (x) => require(x);
        var { Client } = __require("ssh2");
        import "package1";
        `
      );
      expect(getDepsFromBundle(inputPath, true)).toStrictEqual(['ssh2', 'package1']);
    });
  });
});

describe('isESM', () => {
  it('should return true when format is set to esm', () => {
    const config = {
      format: 'esm',
    } as Partial<Configuration> as Configuration;

    expect(isESM(config)).toBe(true);
  });

  it('should return true when platform is set to neutral and format is not set', () => {
    const config = {
      platform: 'neutral',
    } as Partial<Configuration> as Configuration;

    expect(isESM(config)).toBe(true);
  });

  it('should return false when platform is set to node and format is not set', () => {
    const config = {
      platform: 'node',
    } as Partial<Configuration> as Configuration;

    expect(isESM(config)).toBe(false);
  });
});

describe('flatDeps', () => {
  describe('exclude patterns', () => {
    it('should skip the dependencies that match a pattern with a *, together with what only they bring in', () => {
      const depMap: DependencyMap = {
        'aws-sdk-core': { dependencies: { 'aws-sdk-dep': { version: '1.0.0' } }, version: '1.0.0' },
        'aws-sdk-dep': { version: '1.0.0' },
        lodash: { version: '4.0.0' },
      };

      expect(flatDep(depMap, ['aws-sdk-core', 'lodash'], ['aws-*'])).toStrictEqual(['lodash']);
    });
  });

  describe('basic', () => {
    it('should pull all the dependencies from samchungy-a and samchungy-b', () => {
      const depMap: DependencyMap = {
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
      };

      const expectedResult: string[] = ['samchungy-a', 'samchungy-dep-a', 'samchungy-b'];

      const result = flatDep(depMap, ['samchungy-a', 'samchungy-b']);

      expect(result).toStrictEqual(expectedResult);
    });

    it('should pull only the dependencies of samchungy-b', () => {
      const depMap: DependencyMap = {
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
      };

      const expectedResult: string[] = ['samchungy-b'];

      const result = flatDep(depMap, ['samchungy-b']);

      expect(result).toStrictEqual(expectedResult);
    });
  });

  describe('deduped', () => {
    it('should pull all the dependencies from samchungy-a and samchungy-b', () => {
      const depMap: DependencyMap = {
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
      };

      const expectedResult: string[] = [
        'samchungy-a',
        'samchungy-dep-b',
        'samchungy-dep-c',
        'samchungy-dep-e',
        'samchungy-dep-d',
        'samchungy-b',
      ];

      const result = flatDep(depMap, ['samchungy-a', 'samchungy-b']);

      expect(result).toStrictEqual(expectedResult);
    });

    it('should pull only the dependencies from samchungy-a', () => {
      const depMap: DependencyMap = {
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
      };

      const expectedResult: string[] = [
        'samchungy-a',
        'samchungy-dep-b',
        'samchungy-dep-c',
        'samchungy-dep-e',
        'samchungy-dep-d',
        'samchungy-b',
      ];

      const result = flatDep(depMap, ['samchungy-a', 'samchungy-b']);

      expect(result).toStrictEqual(expectedResult);
    });
  });

  describe('excludes', () => {
    const depMap: DependencyMap = {
      a: {
        version: '1.0.0',
        dependencies: { b: { version: '1.0.0', isRootDep: true } },
      },
      b: {
        version: '1.0.0',
        dependencies: { c: { version: '1.0.0', isRootDep: true } },
      },
      c: { version: '1.0.0', isRootDep: true },
      d: {
        version: '1.0.0',
        dependencies: { c: { version: '1.0.0', isRootDep: true } },
      },
    };

    it('should include everything when nothing is excluded', () => {
      expect(flatDep(depMap, ['a'])).toStrictEqual(['a', 'b', 'c']);
      expect(flatDep(depMap, ['a'], [])).toStrictEqual(['a', 'b', 'c']);
    });

    it('should drop an excluded top level dependency', () => {
      expect(flatDep(depMap, ['a', 'd'], ['a'])).toStrictEqual(['d', 'c']);
    });

    it('should drop an excluded transitive dependency and its children', () => {
      expect(flatDep(depMap, ['a'], ['b'])).toStrictEqual(['a']);
    });

    it('should keep a child that is still reachable through a non excluded dependency', () => {
      expect(flatDep(depMap, ['a', 'd'], ['b'])).toStrictEqual(['a', 'd', 'c']);
    });

    it('should keep a child that is also a direct dependency', () => {
      expect(flatDep(depMap, ['a', 'c'], ['b'])).toStrictEqual(['a', 'c']);
    });
  });
});

describe('stripEntryResolveExtensions', () => {
  it('should remove custom extension prefixes', () => {
    const result = stripEntryResolveExtensions({ localPath: 'test.custom.js' } as IFile, ['.custom.js']);
    expect(result.localPath).toEqual('test.js');
  });

  it('should ignore prefixes not inside the resolve extensions list', () => {
    const result = stripEntryResolveExtensions({ localPath: 'test.other.js' } as IFile, ['.custom.js']);
    expect(result.localPath).toEqual('test.other.js');
  });

  it.each([
    ['src/artists.js', 'src/artists.js'],
    ['src/my-custom.js', 'src/my-custom.js'],
    ['node_modules/pkg/js/main.js', 'node_modules/pkg/js/main.js'],
    ['src/artists.custom.js', 'src/artists.js'],
  ])('should match resolve extensions literally in %s', (localPath, expectedPath) => {
    const result = stripEntryResolveExtensions({ localPath } as IFile, ['.custom.js', '.ts', '.js']);
    expect(result.localPath).toEqual(expectedPath);
  });
});

describe('mergePackagePatterns', () => {
  it('should merge the include, the negated exclude and the patterns, in this order', () => {
    expect(mergePackagePatterns({ patterns: ['p1', '!p2'], exclude: ['e1', 'e2'], include: ['i1', 'i2'] })).toEqual([
      'i1',
      'i2',
      '!e1',
      '!e2',
      'p1',
      '!p2',
    ]);
  });

  it('should put the extra patterns last', () => {
    expect(mergePackagePatterns({ include: ['i1'], exclude: ['e1'], patterns: ['p1'] }, ['!extra'])).toEqual([
      'i1',
      '!e1',
      'p1',
      '!extra',
    ]);
  });

  it('should keep only the first of the duplicates, also across the sections and the extra patterns', () => {
    expect(
      mergePackagePatterns({ include: ['a', 'a', '!b'], exclude: ['b', 'c'], patterns: ['c', '!c', 'a'] }, ['!c', 'z'])
    ).toEqual(['a', '!b', '!c', 'c', 'z']);
  });

  it('should negate every exclude pattern as it is, also when it is negated already', () => {
    expect(mergePackagePatterns({ exclude: ['!a'] })).toEqual(['!!a']);
  });

  it.each([
    ['a package without sections', {}],
    ['sections without patterns', { include: [], exclude: [], patterns: [] }],
    ['no package at all', undefined],
  ])('should return only the extra patterns for %s', (_name, servicePackage) => {
    expect(mergePackagePatterns(servicePackage)).toEqual([]);
    expect(mergePackagePatterns(servicePackage, ['x'])).toEqual(['x']);
  });

  it('should handle a package with only one of the sections', () => {
    expect(mergePackagePatterns({ include: ['i'] })).toEqual(['i']);
    expect(mergePackagePatterns({ exclude: ['e'] })).toEqual(['!e']);
    expect(mergePackagePatterns({ patterns: ['p'] })).toEqual(['p']);
  });

  it('should not modify the package or the extra patterns', () => {
    const servicePackage = { include: ['i'], exclude: ['e'], patterns: ['p'] };
    const extra = ['x'];

    mergePackagePatterns(servicePackage, extra);

    expect(servicePackage).toEqual({ include: ['i'], exclude: ['e'], patterns: ['p'] });
    expect(extra).toEqual(['x']);
  });
});

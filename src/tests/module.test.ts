import { extractImportedModules, getPackageName } from '../utils/module';

describe('getPackageName', () => {
  it.each([
    ['package', 'package'],
    ['package/subpath', 'package'],
    ['package/sub/path', 'package'],
    ['@scope/package', '@scope/package'],
    ['@scope/package/subpath', '@scope/package'],
    ['@scope/package/sub/path', '@scope/package'],
    ['node:fs', 'node:fs'],
    ['a b/c', 'a b'],
  ])('should return the package of the module %s', (specifier, expected) => {
    expect(getPackageName(specifier)).toEqual(expected);
  });

  // known edge cases, kept as they were: only specifiers of packages are handled, see the note on the function
  it.each([
    ['./local', '.'],
    ['../up/module', '..'],
    ['@scope', '@scope'],
    ['@/module', '@'],
  ])('should return %s for the module %s, which is not a package', (specifier, expected) => {
    expect(getPackageName(specifier)).toEqual(expected);
  });

  it.each(['', '/absolute/path'])('should return nothing for %p', (specifier) => {
    expect(getPackageName(specifier)).toBeUndefined();
  });
});

describe('extractImportedModules', () => {
  describe('require calls', () => {
    it('should extract the packages from a source', () => {
      expect(
        extractImportedModules(
          `
          require("@scope/package1");
          require("package2");
          function req3() {
            return require('package3');
          }
          `,
          false
        )
      ).toStrictEqual(['@scope/package1', 'package2', 'package3']);
    });

    it('should extract the package of a module with a subpath', () => {
      expect(
        extractImportedModules(
          'require("@scope/package1/subpath");require("package2/subpath");require("package3/sub/path")',
          false
        )
      ).toStrictEqual(['@scope/package1', 'package2', 'package3']);
    });

    it('should extract the packages from the __require shim of esbuild', () => {
      expect(
        extractImportedModules('var __require=(x)=>require(x);__require("ssh2");__require("@scope/p/sub")', false)
      ).toStrictEqual(['ssh2', '@scope/p']);
    });

    it('should keep the first of the duplicates, in the order of the source', () => {
      expect(
        extractImportedModules('require("b");require("a/subpath");require("b/x");require("a");require("c")', false)
      ).toStrictEqual(['b', 'a', 'c']);
    });

    it('should ignore a require that has no string as its first argument', () => {
      expect(
        extractImportedModules('require(variable);require();require(`template`);__require();require("real")', false)
      ).toStrictEqual(['real']);
    });

    it('should ignore other calls, comments and text that only looks like a require', () => {
      expect(
        extractImportedModules(
          'require.resolve("a");module.require("b");// require("c")\n/* require("d") */var e=`require("f")`;var g="require(\'h\')";require("real")',
          false
        )
      ).toStrictEqual(['real']);
    });

    it('should return an empty list for a source without requires', () => {
      expect(extractImportedModules('', false)).toStrictEqual([]);
      expect(extractImportedModules('const a = 1;', false)).toStrictEqual([]);
    });
  });

  describe('import statements', () => {
    it('should extract the packages from imports and dynamic imports', () => {
      expect(
        extractImportedModules(
          `
          import * as n from "package1";
          import "package2";
          import {hello as r} from "package3";
          function dynamicImport() {
            return import('package4/sub');
          }
          `,
          true
        )
      ).toStrictEqual(['package1', 'package2', 'package3', 'package4']);
    });

    it('should extract the packages from a minified source', () => {
      expect(
        extractImportedModules('import*as n from"package1";import"package2";import{hello as r}from"package3";', true)
      ).toStrictEqual(['package1', 'package2', 'package3']);
    });

    it('should extract requires and imports together', () => {
      expect(extractImportedModules('require("a");import b from "b";import("c")', true)).toStrictEqual(['a', 'b', 'c']);
    });

    it('should not see the modules of an export from, which is not an import', () => {
      expect(
        extractImportedModules('import a from "x";export * from "y/z";export {q} from "w";import("v")', true)
      ).toStrictEqual(['x', 'v']);
    });
  });

  describe('syntax', () => {
    it('should fail on an import statement when the source is not a module', () => {
      expect(() => extractImportedModules('import x from "a"', false)).toThrow(SyntaxError);
    });

    it.each([true, false])('should fail on a source that is not valid, as a module is %s', (useESM) => {
      expect(() => extractImportedModules('function(', useESM)).toThrow(SyntaxError);
    });
  });

  // known edge cases, kept as they were: the specifiers are not checked, see the note on the function
  describe('specifiers that are not packages', () => {
    it('should return the string "undefined" for a dynamic import that has no string', () => {
      expect(extractImportedModules('import(variable);import(`template`);import("a")', false)).toStrictEqual([
        'undefined',
        'a',
      ]);
    });

    it('should return a dot for a relative require, and drop an absolute one', () => {
      expect(
        extractImportedModules(
          'require("./local");require("../up/x");require("/abs/p");require("@scope");require("@/x")',
          false
        )
      ).toStrictEqual(['.', '..', '@scope', '@']);
    });
  });
});

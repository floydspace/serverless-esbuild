import { parse } from 'acorn';
import { simple as simpleWalk } from 'acorn-walk';
import * as Arr from 'effect/Array';
import * as Predicate from 'effect/Predicate';

/**
 * Extracts the base package from a module specifier, taking the scope into consideration.
 * @example getPackageName('@scope/package/register') returns '@scope/package'
 * @example getPackageName('package/register') returns 'package'
 * @example getPackageName('package') returns 'package'
 *
 * It returns nothing for an empty specifier and for a specifier that starts with a slash.
 *
 * Known edge cases, kept as they were: it does not check that the specifier is a package, so a relative specifier like
 * `./local` gives `.` and `@/module` gives `@`.
 */
export const getPackageName = (specifier: string): string | undefined => {
  const result = /^@[^/]+\/[^/\n]+|^[^/\n]+/.exec(specifier);

  if (Array.isArray(result) && result[0]) {
    return result[0];
  }
};

/**
 * The packages that a JavaScript source requires or imports, without duplicates and in the order of the source.
 * These are the calls of `require` and of the `__require` shim that esbuild emits, the dynamic imports and the import
 * declarations. Only the package of a module is returned, so `@scope/package/subpath` gives `@scope/package`.
 * It throws a `SyntaxError` when the source is not valid, or when it has imports and is not a module.
 *
 * Known edge cases, kept as they were: the specifiers are not checked, so a dynamic import that has no string, like
 * `import(variable)`, gives the string `undefined`, and a relative `require("./local")` gives `.`.
 *
 * @param source - The JavaScript source.
 * @param useESM - Whether the source is a module, which is needed to parse imports.
 */
export const extractImportedModules = (source: string, useESM: boolean): string[] => {
  const deps: string[] = [];

  const ast = parse(source, {
    ecmaVersion: 'latest',
    sourceType: useESM ? 'module' : 'script',
  });

  // I'm using `node: any` since the type definition is not accurate.
  // There are properties at runtime that do not exist in the `acorn.Node` type.
  simpleWalk(ast, {
    CallExpression(node: any) {
      // esbuild rewrites `require` to `__require` when bundling CJS code into an ESM output
      if (node.callee.name === 'require' || node.callee.name === '__require') {
        const [arg] = node.arguments;

        if (typeof arg?.value === 'string') {
          deps.push(arg.value);
        }
      }
    },
    ImportExpression(node: any) {
      deps.push(node.source.value);
    },
    ImportDeclaration(node: any) {
      deps.push(node.source.value);
    },
  });

  return Arr.dedupe(deps.map(getPackageName).filter(Predicate.isString));
};

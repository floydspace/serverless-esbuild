import os from 'os';
import path from 'path';

import * as Effect from 'effect/Effect';
import * as Option from 'effect/Option';
import fs from 'fs-extra';

import { FsUtils } from '../utils/effect-fs';
import { getRequiredPeers, readPackageJson, readPackageJsonFileSync, readPackageJsonSync } from '../utils/package-json';

const read = (directory: string) => readPackageJson(directory).pipe(Effect.provide(FsUtils.layer), Effect.runPromise);

describe('readPackageJson', () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'serverless-esbuild-package-json-'));
  });

  afterEach(() => {
    fs.removeSync(root);
  });

  it('reads the name and version', async () => {
    fs.outputJsonSync(path.join(root, 'package.json'), { name: 'ms', version: '2.1.3' });

    expect(await read(root)).toEqual(Option.some({ name: 'ms', version: '2.1.3' }));
  });

  it('ignores the other fields and allows missing ones', async () => {
    fs.outputJsonSync(path.join(root, 'package.json'), { name: 'ms', scripts: { test: 'jest' }, dependencies: [] });

    expect(await read(root)).toEqual(Option.some({ name: 'ms' }));
  });

  it('returns none without a package.json', async () => {
    expect(await read(root)).toEqual(Option.none());
  });

  it('fails when the file is not valid JSON', async () => {
    fs.outputFileSync(path.join(root, 'package.json'), '{ nope');

    await expect(read(root)).rejects.toThrow(`Invalid JSON in ${path.join(root, 'package.json')}`);
  });

  it.each([null, 2, true, ['a.js'], { browser: 'a.js' }])('treats %j as a missing field', async (value) => {
    fs.outputJsonSync(path.join(root, 'package.json'), { name: 'ms', version: '1.0.0', main: value });
    expect(await read(root)).toEqual(Option.some({ name: 'ms', version: '1.0.0' }));

    fs.outputJsonSync(path.join(root, 'package.json'), { name: value, version: value, main: 'a.js' });
    expect(await read(root)).toEqual(Option.some({ main: 'a.js' }));
  });

  it('reads all fields that the plugin uses', async () => {
    fs.outputJsonSync(path.join(root, 'package.json'), {
      name: 'svc',
      version: '1.0.0',
      main: 'src/a.js',
      dependencies: { ms: '^2.0.0' },
      devDependencies: { jest: '^29.0.0' },
    });

    expect(await read(root)).toEqual(
      Option.some({
        name: 'svc',
        version: '1.0.0',
        main: 'src/a.js',
        dependencies: { ms: '^2.0.0' },
        devDependencies: { jest: '^29.0.0' },
      })
    );
  });

  it('reads a file synchronously', () => {
    const file = path.join(root, 'package.json');
    fs.outputJsonSync(file, { name: 'svc', main: 'src/a.js' });

    expect(readPackageJsonFileSync(file)).toEqual(Option.some({ name: 'svc', main: 'src/a.js' }));
    expect(readPackageJsonFileSync(path.join(root, 'missing.json'))).toEqual(Option.none());
    expect(readPackageJsonSync(root)).toEqual(Option.some({ name: 'svc', main: 'src/a.js' }));
  });

  it('treats a malformed dependencies field as missing', async () => {
    fs.outputJsonSync(path.join(root, 'package.json'), {
      name: 'ms',
      version: '1.0.0',
      dependencies: [],
      devDependencies: 'nope',
    });

    expect(await read(root)).toEqual(Option.some({ name: 'ms', version: '1.0.0' }));
  });
});

describe('getRequiredPeers', () => {
  it('should return the names of the peer dependencies, in the order of the package', () => {
    expect(getRequiredPeers({ peerDependencies: { z: '1', a: '^2.0.0', m: '*' } })).toEqual(['z', 'a', 'm']);
  });

  it.each([
    ['a package without peer dependencies', {}],
    ['empty peer dependencies', { peerDependencies: {} }],
    ['only the meta of peer dependencies', { peerDependenciesMeta: { a: { optional: true } } }],
  ])('should return no names for %s', (_name, pkg) => {
    expect(getRequiredPeers(pkg)).toEqual([]);
  });

  it('should leave out the peer dependencies that are optional', () => {
    expect(
      getRequiredPeers({
        peerDependencies: { a: '1', b: '2', c: '3', d: '4' },
        peerDependenciesMeta: { b: { optional: true }, c: { optional: false }, d: {} },
      })
    ).toEqual(['a', 'c', 'd']);
  });

  it('should ignore the meta of a peer dependency that the package does not have', () => {
    expect(
      getRequiredPeers({ peerDependencies: { a: '1' }, peerDependenciesMeta: { missing: { optional: true } } })
    ).toEqual(['a']);
  });

  it('should leave out the peer dependencies that are excluded', () => {
    expect(getRequiredPeers({ peerDependencies: { a: '1', b: '2', c: '3' } }, ['b', 'unknown'])).toEqual(['a', 'c']);
  });

  it('should leave out the optional and the excluded peer dependencies together', () => {
    expect(
      getRequiredPeers(
        { peerDependencies: { a: '1', b: '2', c: '3' }, peerDependenciesMeta: { b: { optional: true } } },
        ['c']
      )
    ).toEqual(['a']);
  });

  it('should keep everything when nothing is excluded', () => {
    expect(getRequiredPeers({ peerDependencies: { a: '1' } })).toEqual(['a']);
    expect(getRequiredPeers({ peerDependencies: { a: '1' } }, [])).toEqual(['a']);
  });

  it('should not modify the package or the excluded names', () => {
    const pkg = { peerDependencies: { a: '1', b: '2' }, peerDependenciesMeta: { b: { optional: true } } };
    const exclude = ['a'];

    getRequiredPeers(pkg, exclude);

    expect(pkg).toEqual({ peerDependencies: { a: '1', b: '2' }, peerDependenciesMeta: { b: { optional: true } } });
    expect(exclude).toEqual(['a']);
  });

  // the package.json of a module is read with `require`, so these fields are not always what the types say
  describe('fields of a package.json that are not objects', () => {
    it.each([null, 5, true])('should return no names for the peer dependencies %p', (peerDependencies) => {
      expect(getRequiredPeers({ peerDependencies } as never)).toEqual([]);
    });

    it.each([null, 'x', [], true])(
      'should not see an optional peer dependency in the meta %p',
      (peerDependenciesMeta) => {
        expect(getRequiredPeers({ peerDependenciesMeta, peerDependencies: { a: '1' } } as never)).toEqual(['a']);
      }
    );

    it.each([5, 'x'])('should not see an optional peer dependency in a meta entry %p', (meta) => {
      expect(getRequiredPeers({ peerDependencies: { a: '1' }, peerDependenciesMeta: { a: meta } } as never)).toEqual([
        'a',
      ]);
    });
  });

  // known edge cases, kept as they were: the fields are not checked, see the note on the function
  describe('known edge cases', () => {
    it('should throw when the meta of a peer dependency is null', () => {
      expect(() =>
        getRequiredPeers({ peerDependencies: { a: '1' }, peerDependenciesMeta: { a: null } } as never)
      ).toThrow(TypeError);
    });

    it.each([['a'], 'x'])(
      'should return the name "0" for the peer dependencies %p, which are not an object',
      (peerDependencies) => {
        expect(getRequiredPeers({ peerDependencies } as never)).toEqual(['0']);
      }
    );

    it('should take an exclude that is a string for the list of its characters', () => {
      expect(getRequiredPeers({ peerDependencies: { a: '1', b: '2', c: '3' } }, 'ab')).toEqual(['c']);
    });
  });

  describe('exclude patterns', () => {
    it('should leave out the peer dependencies that match a pattern with a *', () => {
      const peerDependencies = { '@aws-sdk/client-s3': '1', '@aws-sdk/types': '1', zod: '3' };

      expect(getRequiredPeers({ peerDependencies }, ['@aws-sdk/*'])).toEqual(['zod']);
    });
  });
});

import os from 'os';
import path from 'path';

import * as Effect from 'effect/Effect';
import * as Option from 'effect/Option';
import fs from 'fs-extra';

import { FsUtils } from '../utils/effect-fs';
import { readPackageJson, readPackageJsonFileSync, readPackageJsonSync } from '../utils/package-json';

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

import { pipe } from 'effect/Function';

import { rebasePath, replaceExtension, toPosixPath, trimExtension } from '../utils/path';

describe('toPosixPath', () => {
  it('should replace every backslash with a forward slash', () => {
    expect(toPosixPath('..\\packages\\lib\\index.js')).toEqual('../packages/lib/index.js');
  });

  it('should keep a prefix such as file:', () => {
    expect(toPosixPath('file:..\\lib')).toEqual('file:../lib');
  });

  it('should not change a path that has no backslash', () => {
    expect(toPosixPath('../packages/lib')).toEqual('../packages/lib');
    expect(toPosixPath('')).toEqual('');
  });

  it('should handle mixed separators', () => {
    expect(toPosixPath('a/b\\c/d\\e')).toEqual('a/b/c/d/e');
  });
});

describe('rebasePath', () => {
  it('should put the path to the root in front of the relative path', () => {
    expect(rebasePath('lib', '../..')).toEqual('../../lib');
    expect(rebasePath('lib/index.js', 'packages/app')).toEqual('packages/app/lib/index.js');
  });

  it('should normalize the result', () => {
    expect(rebasePath('./lib', '../..')).toEqual('../../lib');
    expect(rebasePath('../lib', 'packages/app')).toEqual('packages/lib');
    expect(rebasePath('.', '..')).toEqual('..');
    expect(rebasePath('c', 'a//b')).toEqual('a/b/c');
  });

  it('should keep the result relative, whatever the working folder is', () => {
    expect(rebasePath('lib', '../..').startsWith('/')).toBe(false);
    expect(rebasePath('lib', '')).toEqual('lib');
    expect(rebasePath('lib', '.')).toEqual('lib');
  });

  it('should keep a trailing slash', () => {
    expect(rebasePath('lib/', '../..')).toEqual('../../lib/');
  });

  it('should use forward slashes when the paths have Windows separators', () => {
    expect(rebasePath('lib\\index.js', '..\\..')).toEqual('../../lib/index.js');
  });

  it('should give the same result as data first and as data last', () => {
    expect(rebasePath('../..')('./lib')).toEqual(rebasePath('./lib', '../..'));
    expect(pipe('./lib', rebasePath('../..'))).toEqual('../../lib');
  });
});

describe('trimExtension', () => {
  it.each([
    ['handler.js', 'handler'],
    ['src/handler.ts', 'src/handler'],
    ['src/handler.test.js', 'src/handler.test'],
    ['a.b/handler.js', 'a.b/handler'],
    ['handler.js.map', 'handler.js'],
  ])('should remove the extension of %s', (file, expected) => {
    expect(trimExtension(file)).toEqual(expected);
  });

  // known edge cases, kept as they were: a path without an extension is not handled, see the note on the function
  it.each(['LICENSE', 'src/LICENSE', '.env', 'src/.env'])(
    'should return an empty string for %s, which has no extension',
    (file) => {
      expect(trimExtension(file)).toEqual('');
    }
  );
});

describe('replaceExtension', () => {
  it.each([
    ['handler.js', '.mjs', 'handler.mjs'],
    ['handler.ts', '.js', 'handler.js'],
    ['src/handler.js', '.cjs', 'src/handler.cjs'],
    ['a.b/handler.js', '.mjs', 'a.b/handler.mjs'],
    ['handler.test.js', '.cjs', 'handler.test.cjs'],
    ['handler.js', '', 'handler'],
  ])('should replace the extension of %s with %s', (file, extension, expected) => {
    expect(replaceExtension(file, extension)).toEqual(expected);
  });

  it('should give the same result as data first and as data last', () => {
    expect(replaceExtension('.mjs')('src/handler.js')).toEqual(replaceExtension('src/handler.js', '.mjs'));
    expect(pipe('src/handler.js', replaceExtension('.mjs'))).toEqual('src/handler.mjs');
  });

  // known edge cases, kept as they were: the file is expected to have an extension, see the note on the function
  it('should cut the last character of a file without a dot', () => {
    expect(replaceExtension('handler', '.js')).toEqual('handle.js');
  });

  it('should cut the path at the last dot of the path, also when the dot is in a folder name', () => {
    expect(replaceExtension('a.b/handler', '.js')).toEqual('a.js');
  });
});

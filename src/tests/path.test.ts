import { pipe } from 'effect/Function';

import { rebasePath, toPosixPath } from '../utils/path';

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

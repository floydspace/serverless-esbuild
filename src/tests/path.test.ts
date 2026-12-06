import { toPosixPath } from '../utils/path';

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

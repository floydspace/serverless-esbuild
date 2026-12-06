import { pipe } from 'effect/Function';

import { rebasePath } from '../utils/path';
import { mapFilePath, rebaseFileProtocol, rebaseFileReferences } from '../utils/version';

describe('mapFilePath', () => {
  const addParent = (filePath: string) => `../${filePath}`;

  it('should apply the function to the path of a file: version and keep the protocol', () => {
    expect(mapFilePath('file:lib', addParent)).toEqual('file:../lib');
    expect(mapFilePath('file:./lib', addParent)).toEqual('file:.././lib');
  });

  it('should pass the path without the protocol to the function', () => {
    const f = vi.fn((filePath: string) => filePath);

    mapFilePath('file:../lib', f);

    expect(f).toHaveBeenCalledTimes(1);
    expect(f).toHaveBeenCalledWith('../lib');
  });

  it.each(['1.2.3', './lib', '../lib', 'lib', 'latest', 'github:user/repo', ''])(
    'should return the version %p as it is, without calling the function',
    (version) => {
      const f = vi.fn(addParent);

      expect(mapFilePath(version, f)).toEqual(version);
      expect(f).not.toHaveBeenCalled();
    }
  );

  it('should give the same result as data first and as data last', () => {
    expect(mapFilePath(addParent)('file:lib')).toEqual(mapFilePath('file:lib', addParent));
    expect(pipe('file:lib', mapFilePath(addParent))).toEqual('file:../lib');
  });

  it('should compose with rebasePath', () => {
    expect(pipe('file:./lib', mapFilePath(rebasePath('../..')))).toEqual('file:../../lib');
  });
});

// the paths of a version follow npm: `file:` followed by a path, or a path that starts with a dot
const relativeFileVersions: Array<[string, string]> = [
  ['file:lib', 'file:../../lib'],
  ['file:a', 'file:../../a'],
  ['file:./lib', 'file:../../lib'],
  ['file:../lib', 'file:../../../lib'],
  ['file:.shared/lib', 'file:../../.shared/lib'],
  ['file:.', 'file:../..'],
];

// absolute paths, and versions that are not a path, such as a semver range, a tag or an alias
const otherVersions = [
  'file:/abs/lib',
  'file:///abs/lib',
  'file:',
  'file:C:\\lib',
  'file:c:/lib',
  '/abs/lib',
  '~/lib',
  'C:\\lib',
  'lib',
  'lib/x',
  '1.2.3',
  '^1.0.0',
  'latest',
  'workspace:*',
  'catalog:',
  'github:user/repo',
  'npm:alias@1',
  '',
];

describe('rebaseFileProtocol', () => {
  it.each(relativeFileVersions)('should rebase the file: version %s', (version, expected) => {
    expect(rebaseFileProtocol('../..', version)).toEqual(expected);
  });

  it.each(['./lib', '../lib', '..', '.hidden/lib', ...otherVersions])(
    'should keep the version %p as it is, only the file: protocol is rebased',
    (version) => {
      expect(rebaseFileProtocol('../..', version)).toEqual(version);
    }
  );

  it('should use forward slashes when the package root has Windows separators', () => {
    expect(rebaseFileProtocol('..\\..', 'file:lib')).toEqual('file:../../lib');
    expect(rebaseFileProtocol('..\\..', 'file:..\\lib')).toEqual('file:../../../lib');
  });
});

describe('rebaseFileReferences', () => {
  it.each(relativeFileVersions)('should rebase the file: version %s', (version, expected) => {
    expect(rebaseFileReferences('../..', version)).toEqual(expected);
  });

  it.each([
    ['./lib', '../../lib'],
    ['../lib', '../../../lib'],
    ['..', '../../..'],
    ['.', '../..'],
    ['.hidden/lib', '../../.hidden/lib'],
    ['.\\lib', '../../lib'],
  ])('should rebase the path %s that starts with a dot, without adding a file: prefix', (version, expected) => {
    expect(rebaseFileReferences('../..', version)).toEqual(expected);
  });

  it.each(otherVersions)('should keep the version %p as it is', (version) => {
    expect(rebaseFileReferences('../..', version)).toEqual(version);
  });

  it('should use forward slashes when the package root has Windows separators', () => {
    expect(rebaseFileReferences('..\\..', 'file:lib')).toEqual('file:../../lib');
    expect(rebaseFileReferences('..\\..', 'lib/x')).toEqual('lib/x');
    expect(rebaseFileReferences('..\\..', '.\\lib')).toEqual('../../lib');
  });
});

describe('rebaseFileReferences keeps a path a path', () => {
  // `lib` is a tag and `packages/lib` is a git shorthand for npm, only a path that starts with a dot, or with `file:`,
  // is a path. So a plain path that loses its dot while it is normalized gets it back.
  it.each([
    ['.', './lib', './lib'],
    ['', './lib', './lib'],
    ['x', '.', './x'],
    ['packages/app', '../lib', './packages/lib'],
    ['.', '.hidden/x', '.hidden/x'],
    ['.', '.', '.'],
  ])('should rebase %p onto the root %p as a path that starts with a dot', (root, version, expected) => {
    expect(rebaseFileReferences(root, version)).toEqual(expected);
  });

  it.each([
    ['.', 'file:lib', 'file:lib'],
    ['', 'file:./lib', 'file:lib'],
    ['packages/app', 'file:../lib', 'file:packages/lib'],
  ])('should not add a dot to a file: version, rebasing %p onto the root %p', (root, version, expected) => {
    expect(rebaseFileReferences(root, version)).toEqual(expected);
  });
});

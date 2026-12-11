import { pipe } from 'effect/Function';

import { rebasePath } from '../utils/path';
import {
  formatPackageSpec,
  isWorkspaceProtocol,
  mapFilePath,
  parsePackageSpec,
  rebaseFileProtocol,
  rebaseFileReferences,
  toDependencyMap,
} from '../utils/version';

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

describe('isWorkspaceProtocol', () => {
  it.each(['catalog:', 'catalog:frontend', 'workspace:*', 'workspace:^', 'workspace:../lib'])(
    'should be true for %s',
    (version) => {
      expect(isWorkspaceProtocol(version)).toBe(true);
    }
  );

  it.each(['^1.2.0', '1.2.3', 'latest', 'file:../lib', 'npm:alias@1', 'catalog', 'workspace', '', undefined])(
    'should be false for %p',
    (version) => {
      expect(isWorkspaceProtocol(version)).toBe(false);
    }
  );
});

describe('parsePackageSpec', () => {
  it.each([
    ['lodash@4.17.21', 'lodash', '4.17.21'],
    ['lodash@^1.0.0', 'lodash', '^1.0.0'],
    ['lodash@file:../lib', 'lodash', 'file:../lib'],
    ['lodash@npm:other@1.0.0', 'lodash', 'npm:other@1.0.0'],
    ['@org/package@1.2.3', '@org/package', '1.2.3'],
    ['@org/package@^1.0.0 || ^2.0.0', '@org/package', '^1.0.0 || ^2.0.0'],
  ])('should split %s into the name and the version', (spec, name, version) => {
    expect(parsePackageSpec(spec)).toEqual({ name, version });
  });

  it('should not take the @ of a git url for the separator of the version', () => {
    expect(parsePackageSpec('package@git+ssh://git@github.com/org/package')).toEqual({
      name: 'package',
      version: 'git+ssh://git@github.com/org/package',
    });
    expect(parsePackageSpec('@org/package@git+ssh://git@github.com/org/package')).toEqual({
      name: '@org/package',
      version: 'git+ssh://git@github.com/org/package',
    });
  });

  it.each([
    ['lodash', 'lodash'],
    ['@org/package', '@org/package'],
    ['lodash@', 'lodash'],
    ['@org/package@', '@org/package'],
  ])('should return an empty version for %s, which has none', (spec, name) => {
    expect(parsePackageSpec(spec)).toEqual({ name, version: '' });
  });

  it.each(['', '@'])('should return the specifier %p as the name, because it has no name to split', (spec) => {
    expect(parsePackageSpec(spec)).toEqual({ name: spec, version: '' });
  });
});

describe('formatPackageSpec', () => {
  it('should put the name and the version together', () => {
    expect(formatPackageSpec('lodash', '4.17.21')).toEqual('lodash@4.17.21');
    expect(formatPackageSpec('@org/package', '1.2.3')).toEqual('@org/package@1.2.3');
  });

  it.each([
    ['lodash', '4.17.21'],
    ['@org/package', '1.2.3'],
    ['@org/package', 'git+ssh://git@github.com/org/package'],
    ['lodash', 'file:../lib'],
  ])('should be the opposite of parsePackageSpec for %s and %s', (name, version) => {
    expect(parsePackageSpec(formatPackageSpec(name, version))).toEqual({ name, version });
  });

  // a missing and an empty version both parse to an empty version, so formatting cannot bring `lodash` back
  it.each([
    ['lodash', 'lodash@'],
    ['@org/package', '@org/package@'],
    ['lodash@', 'lodash@'],
  ])('should format the parsed specifier %s as %s', (spec, expected) => {
    const { name, version } = parsePackageSpec(spec);

    expect(formatPackageSpec(name, version)).toEqual(expected);
  });
});

describe('toDependencyMap', () => {
  it('should map the name of each package specifier to its version', () => {
    expect(
      toDependencyMap(['lodash@^4.17.0', '@scope/package@1.2.3', 'semver@git+ssh://git@github.com/o/semver'], '..')
    ).toEqual({
      lodash: '^4.17.0',
      '@scope/package': '1.2.3',
      semver: 'git+ssh://git@github.com/o/semver',
    });
  });

  it('should rebase the file references onto the package root', () => {
    expect(toDependencyMap(['a@file:../a', 'b@file:b', 'c@./c', 'd@../d', 'e@^1.0.0'], '../..')).toEqual({
      a: 'file:../../../a',
      b: 'file:../../b',
      c: '../../c',
      d: '../../../d',
      e: '^1.0.0',
    });
  });

  it('should give an empty version to a package specifier without a version', () => {
    expect(toDependencyMap(['lodash', '@scope/package', 'semver@'], '..')).toEqual({
      lodash: '',
      '@scope/package': '',
      semver: '',
    });
  });

  it('should keep the last version of a package that is in the list more than once, at its first position', () => {
    const dependencies = toDependencyMap(['a@1.0.0', 'b@1.0.0', 'a@2.0.0'], '..');

    expect(dependencies).toEqual({ a: '2.0.0', b: '1.0.0' });
    expect(Object.keys(dependencies)).toEqual(['a', 'b']);
  });

  it('should keep the order of the list', () => {
    expect(Object.keys(toDependencyMap(['c@1', 'a@1', '@s/b@1'], '..'))).toEqual(['c', 'a', '@s/b']);
  });

  it('should skip a package specifier that has no name', () => {
    expect(toDependencyMap(['', 'a@1.0.0'], '..')).toEqual({ a: '1.0.0' });
  });

  it('should return an empty object for an empty list', () => {
    expect(toDependencyMap([], '..')).toEqual({});
  });

  it('should not modify the list', () => {
    const specs = ['a@file:../a', 'b@1.0.0'];

    toDependencyMap(specs, '..');

    expect(specs).toEqual(['a@file:../a', 'b@1.0.0']);
  });
});

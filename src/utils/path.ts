import { dual } from 'effect/Function';
import { posix } from 'path';

/**
 * Converts a Windows-style path to a POSIX-style path.
 * @param path - The input path string.
 * @returns The converted POSIX-style path string.
 */
export const toPosixPath = (path: string) => path.replace(/\\/g, '/');

/**
 * Compares two paths regardless of separator style. A missing path never matches.
 * @param actual - The path to check, possibly undefined.
 * @param expected - The path to compare against.
 */
export const isSamePath = (actual: string | undefined, expected: string) =>
  actual !== undefined && toPosixPath(actual) === toPosixPath(expected);

/**
 * Rebases a relative path onto a root: puts the path to the root in front of it, with forward slashes, and normalizes
 * the result. `.` and `..` segments are resolved where they can be and empty segments are removed, so `./lib` rebased
 * onto `../..` gives `../../lib`. The result stays relative, unlike `path.resolve`, which returns an absolute path that
 * depends on the working folder. The result can lose a leading dot: `lib` and `.` give `lib`.
 *
 * It can be used as data first, `rebasePath(relativePath, pathToRoot)`, and as data last,
 * `pipe(relativePath, rebasePath(pathToRoot))`.
 */
export const rebasePath: {
  (pathToRoot: string): (relativePath: string) => string;
  (relativePath: string, pathToRoot: string): string;
} = dual(2, (relativePath: string, pathToRoot: string) =>
  posix.join(toPosixPath(pathToRoot), toPosixPath(relativePath))
);

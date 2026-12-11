import { dual } from 'effect/Function';
import { extname, posix } from 'path';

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

/**
 * Removes the extension of a file path, so `src/handler.test.js` gives `src/handler.test`.
 *
 * Known edge case, kept as it was: a path without an extension, like `LICENSE` or `.env`, gives an empty string.
 */
export const trimExtension = (file: string) => file.slice(0, -extname(file).length);

/**
 * Replaces the extension of a file path, so `src/handler.js` and `.mjs` give `src/handler.mjs`.
 * It cuts the path at its last dot, so the file is expected to have an extension.
 *
 * It can be used as data first, `replaceExtension(file, extension)`, and as data last,
 * `pipe(file, replaceExtension(extension))`.
 *
 * Known edge cases, kept as they were: a path without a dot loses its last character, and a dot in a folder name is
 * taken for the extension when the file has none.
 */
export const replaceExtension: {
  (extension: string): (file: string) => string;
  (file: string, extension: string): string;
} = dual(2, (file: string, extension: string) => file.slice(0, file.lastIndexOf('.')) + extension);

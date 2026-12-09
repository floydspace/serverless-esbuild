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

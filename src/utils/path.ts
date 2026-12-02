/**
 * Converts a Windows-style path to a POSIX-style path.
 * @param path - The input path string.
 * @returns The converted POSIX-style path string.
 */
export const toPosixPath = (path: string) => path.replace(/\\/g, '/');

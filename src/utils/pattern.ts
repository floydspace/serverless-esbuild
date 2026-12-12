/**
 * Whether a package name matches a name pattern. A `*` stands for any run of characters, as in the esbuild `external`
 * option, and every other character stands for itself, so a plain name matches only that package.
 */
export const matchesPattern = (pattern: string, name: string): boolean => {
  if (!pattern.includes('*')) {
    return pattern === name;
  }

  const source = pattern
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');

  return new RegExp(`^${source}$`).test(name);
};

/** Whether a package name matches at least one of the name patterns. */
export const matchesAnyPattern = (patterns: Iterable<string>, name: string): boolean => {
  for (const pattern of patterns) {
    if (matchesPattern(pattern, name)) {
      return true;
    }
  }

  return false;
};

/**
 * Replaces each name pattern by the names it matches, in the order of `names`. A plain name is kept as it is, whether
 * it is in `names` or not.
 * @param patterns - Names and patterns with a `*`.
 * @param names - The names the patterns are matched against.
 * @returns The expanded names without duplicates, and the patterns that matched no name.
 */
export const expandPatterns = (
  patterns: readonly string[],
  names: readonly string[]
): { names: string[]; unmatched: string[] } => {
  const expanded = new Set<string>();
  const unmatched: string[] = [];

  patterns.forEach((pattern) => {
    if (!pattern.includes('*')) {
      expanded.add(pattern);

      return;
    }

    const matches = names.filter((name) => matchesPattern(pattern, name));

    if (matches.length === 0) {
      unmatched.push(pattern);
    }

    matches.forEach((name) => expanded.add(name));
  });

  return { unmatched, names: [...expanded] };
};

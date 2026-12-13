import { dual } from 'effect/Function';

const patternRegExps = new Map<string, RegExp>();

/**
 * Whether a package name matches a name pattern. A `*` stands for any run of characters, as in the esbuild `external`
 * option, and every other character stands for itself, so a plain name matches only that package.
 *
 * It can be used as data first, `matchesPattern(name, pattern)`, and as data last,
 * `names.filter(matchesPattern(pattern))`.
 */
export const matchesPattern: {
  (pattern: string): (name: string) => boolean;
  (name: string, pattern: string): boolean;
} = dual(2, (name: string, pattern: string): boolean => {
  if (!pattern.includes('*')) {
    return pattern === name;
  }

  let regExp = patternRegExps.get(pattern);

  if (!regExp) {
    const source = pattern
      .split('*')
      .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
      .join('.*');

    regExp = new RegExp(`^${source}$`);
    patternRegExps.set(pattern, regExp);
  }

  return regExp.test(name);
});

/**
 * Whether a package name matches at least one of the name patterns, as data first,
 * `matchesAnyPattern(name, patterns)`, or data last, `names.filter(matchesAnyPattern(patterns))`.
 */
export const matchesAnyPattern: {
  (patterns: Iterable<string>): (name: string) => boolean;
  (name: string, patterns: Iterable<string>): boolean;
} = dual(2, (name: string, patterns: Iterable<string>): boolean => {
  for (const pattern of patterns) {
    if (matchesPattern(name, pattern)) {
      return true;
    }
  }

  return false;
});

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

    const matches = names.filter(matchesPattern(pattern));

    if (matches.length === 0) {
      unmatched.push(pattern);
    }

    matches.forEach((name) => expanded.add(name));
  });

  return { unmatched, names: [...expanded] };
};

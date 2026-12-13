import { expandPatterns, matchesAnyPattern, matchesPattern } from '../utils/pattern';

describe('pattern/matchesPattern', () => {
  it('should match a plain name only to itself', () => {
    expect(matchesPattern('aws-sdk', 'aws-sdk')).toBe(true);
    expect(matchesPattern('aws-sdk-v2', 'aws-sdk')).toBe(false);
  });

  it('should match any run of characters, including none, for a *', () => {
    expect(matchesPattern('@middy/core', '@middy/*')).toBe(true);
    expect(matchesPattern('@middy/', '@middy/*')).toBe(true);
    expect(matchesPattern('aws-sdk', 'aws-*')).toBe(true);
    expect(matchesPattern('aws-sdk', '*-sdk')).toBe(true);
    expect(matchesPattern('abbbc', 'a*c')).toBe(true);
    expect(matchesPattern('anything', '*')).toBe(true);
  });

  it('should keep the rest of the pattern anchored to the whole name', () => {
    expect(matchesPattern('x@middy/core', '@middy/*')).toBe(false);
    expect(matchesPattern('my-aws-sdk', 'aws-*')).toBe(false);
    expect(matchesPattern('abcd', 'a*c')).toBe(false);
  });

  it('should take the other characters of a pattern literally', () => {
    expect(matchesPattern('lodashXmerge', 'lodash.*')).toBe(false);
    expect(matchesPattern('lodash.merge', 'lodash.*')).toBe(true);
    expect(matchesPattern('aab', 'a+b*')).toBe(false);
    expect(matchesPattern('(a)b', '(a)*')).toBe(true);
  });
});

describe('pattern/matchesPattern data last', () => {
  it('should be usable to filter names', () => {
    expect(['@middy/core', 'lodash', '@middy/util'].filter(matchesPattern('@middy/*'))).toEqual([
      '@middy/core',
      '@middy/util',
    ]);
  });
});

describe('pattern/matchesAnyPattern', () => {
  it('should be usable to filter names as data last', () => {
    expect(['@middy/core', 'lodash', 'aws-sdk'].filter(matchesAnyPattern(['aws-*', 'lodash']))).toEqual([
      'lodash',
      'aws-sdk',
    ]);
  });

  it('should match when one of the patterns matches', () => {
    expect(matchesAnyPattern('@middy/core', ['aws-sdk', '@middy/*'])).toBe(true);
    expect(matchesAnyPattern('aws-sdk', ['aws-sdk', '@middy/*'])).toBe(true);
  });

  it('should not match when none of the patterns matches or there are none', () => {
    expect(matchesAnyPattern('lodash', ['aws-sdk', '@middy/*'])).toBe(false);
    expect(matchesAnyPattern('lodash', [])).toBe(false);
  });
});

describe('pattern/expandPatterns', () => {
  const names = ['@middy/core', 'lodash', '@middy/util', 'aws-sdk'];

  it('should keep a plain name, also when it is not in the names', () => {
    expect(expandPatterns(['lodash', 'unknown'], names)).toEqual({ names: ['lodash', 'unknown'], unmatched: [] });
  });

  it('should replace a pattern by the names it matches, in the order of the names', () => {
    expect(expandPatterns(['@middy/*'], names)).toEqual({ names: ['@middy/core', '@middy/util'], unmatched: [] });
  });

  it('should list the patterns that match nothing', () => {
    expect(expandPatterns(['nothing-*', 'lodash'], names)).toEqual({ names: ['lodash'], unmatched: ['nothing-*'] });
  });

  it('should not repeat a name that several patterns match', () => {
    expect(expandPatterns(['@middy/*', '*/core', '@middy/core'], names)).toEqual({
      names: ['@middy/core', '@middy/util'],
      unmatched: [],
    });
  });
});

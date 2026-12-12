import { expandPatterns, matchesAnyPattern, matchesPattern } from '../utils/pattern';

describe('pattern/matchesPattern', () => {
  it('should match a plain name only to itself', () => {
    expect(matchesPattern('aws-sdk', 'aws-sdk')).toBe(true);
    expect(matchesPattern('aws-sdk', 'aws-sdk-v2')).toBe(false);
  });

  it('should match any run of characters, including none, for a *', () => {
    expect(matchesPattern('@middy/*', '@middy/core')).toBe(true);
    expect(matchesPattern('@middy/*', '@middy/')).toBe(true);
    expect(matchesPattern('aws-*', 'aws-sdk')).toBe(true);
    expect(matchesPattern('*-sdk', 'aws-sdk')).toBe(true);
    expect(matchesPattern('a*c', 'abbbc')).toBe(true);
    expect(matchesPattern('*', 'anything')).toBe(true);
  });

  it('should keep the rest of the pattern anchored to the whole name', () => {
    expect(matchesPattern('@middy/*', 'x@middy/core')).toBe(false);
    expect(matchesPattern('aws-*', 'my-aws-sdk')).toBe(false);
    expect(matchesPattern('a*c', 'abcd')).toBe(false);
  });

  it('should take the other characters of a pattern literally', () => {
    expect(matchesPattern('lodash.*', 'lodashXmerge')).toBe(false);
    expect(matchesPattern('lodash.*', 'lodash.merge')).toBe(true);
    expect(matchesPattern('a+b*', 'aab')).toBe(false);
    expect(matchesPattern('(a)*', '(a)b')).toBe(true);
  });
});

describe('pattern/matchesAnyPattern', () => {
  it('should match when one of the patterns matches', () => {
    expect(matchesAnyPattern(['aws-sdk', '@middy/*'], '@middy/core')).toBe(true);
    expect(matchesAnyPattern(['aws-sdk', '@middy/*'], 'aws-sdk')).toBe(true);
  });

  it('should not match when none of the patterns matches or there are none', () => {
    expect(matchesAnyPattern(['aws-sdk', '@middy/*'], 'lodash')).toBe(false);
    expect(matchesAnyPattern([], 'lodash')).toBe(false);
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

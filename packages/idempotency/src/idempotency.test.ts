import { describe, expect, it } from 'vitest';
import { canonicalJson, fingerprint } from './index';

describe('fingerprint', () => {
  it('is independent of object key order', () => {
    expect(fingerprint({ a: 1, b: { c: 2, d: 3 } })).toBe(fingerprint({ b: { d: 3, c: 2 }, a: 1 }));
  });

  it('distinguishes different payloads', () => {
    expect(fingerprint({ a: 1 })).not.toBe(fingerprint({ a: 2 }));
  });

  it('handles bigint without losing precision and without colliding with numbers', () => {
    const big = 9_007_199_254_740_993n;
    expect(canonicalJson({ n: big })).toContain('9007199254740993');
    expect(fingerprint({ n: 5n })).not.toBe(fingerprint({ n: 5 }));
    expect(fingerprint({ n: 5n })).not.toBe(fingerprint({ n: '5' }));
  });

  it('keeps array order significant', () => {
    expect(fingerprint([1, 2])).not.toBe(fingerprint([2, 1]));
  });

  it('treats undefined object properties as absent', () => {
    expect(fingerprint({ a: 1, b: undefined })).toBe(fingerprint({ a: 1 }));
  });
});

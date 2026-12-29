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

  it('throws TypeError for non-plain objects instead of colliding them with {}', () => {
    expect(() => fingerprint(new Date())).toThrow(TypeError);
    expect(() => fingerprint(new Map())).toThrow(TypeError);
    expect(() => fingerprint(new Set())).toThrow(TypeError);
    class Money {
      constructor(public amount: number) {}
    }
    expect(() => fingerprint(new Money(5))).toThrow(TypeError);
  });

  it('throws TypeError for undefined, NaN, Infinity, sparse and undefined array slots instead of colliding', () => {
    expect(() => fingerprint(undefined)).toThrow(TypeError);
    expect(() => fingerprint([undefined])).toThrow(TypeError);
    expect(() => fingerprint([1, , 2])).toThrow(TypeError);
    expect(() => fingerprint(NaN)).toThrow(TypeError);
    expect(() => fingerprint(Infinity)).toThrow(TypeError);
  });

  it('throws TypeError for functions, symbols and cyclic structures instead of crashing or guessing', () => {
    expect(() => fingerprint(() => 1)).toThrow(TypeError);
    expect(() => fingerprint(Symbol('s'))).toThrow(TypeError);
    const cyclic: Record<string, unknown> = { a: 1 };
    cyclic.self = cyclic;
    expect(() => fingerprint(cyclic)).toThrow(TypeError);
  });

  it('throws TypeError for the reserved $bigint key so it cannot forge a bigint', () => {
    expect(() => fingerprint({ $bigint: '5' })).toThrow(TypeError);
  });

  it('preserves bigint nested inside arrays and objects', () => {
    expect(fingerprint({ a: [1n] })).not.toBe(fingerprint({ a: [2n] }));
    expect(fingerprint({ a: [1n] })).not.toBe(fingerprint({ a: [1] }));
    expect(fingerprint({ o: { b: 7n } })).not.toBe(fingerprint({ o: { b: 8n } }));
  });

  it('fingerprints null, nested structures and escaped strings deterministically and distinctly', () => {
    expect(fingerprint(null)).toBe(fingerprint(null));
    expect(fingerprint(null)).not.toBe(fingerprint({}));
    expect(fingerprint({ a: [{ b: [1, [2]] }] })).toBe(fingerprint({ a: [{ b: [1, [2]] }] }));
    expect(fingerprint({ a: [{ b: [1, [2]] }] })).not.toBe(fingerprint({ a: [{ b: [1, [3]] }] }));
    expect(fingerprint('say "hi"')).not.toBe(fingerprint('say hi'));
    expect(fingerprint('line1\nline2')).not.toBe(fingerprint('line1line2'));
    expect(fingerprint({ 'k"ey': 'v\\al\n' })).toBe(fingerprint({ 'k"ey': 'v\\al\n' }));
    expect(fingerprint({ 'k"ey': 'v\\al\n' })).not.toBe(fingerprint({ 'k"ey': 'v\\al' }));
  });

  it('matches the pinned SHA-256 vector for {"a":1}', () => {
    expect(fingerprint({ a: 1 })).toBe('015abd7f5cc57a2dd94b7590f04ad8084273905ee33ec5cebeae62276a97f862');
  });
});

import { describe, expect, it } from 'vitest';
import { CLIENT_SEED_RE, evaluateSpec, fairByteSource, open, seal, sha256Hex, verifyFairDraw } from './fair';

const seed = Buffer.alloc(32, 9);

describe('fair draws', () => {
  it('derive the same values from the same inputs and different values when any input changes', () => {
    const spec = { kind: 'int', purpose: 'spin', min: 0, max: 36 } as const;
    const v = (s: Buffer, c: string, r: string, d: number) => evaluateSpec(spec, fairByteSource(s, c, r, 'spin', d));
    expect(v(seed, 'c', 'r', 0)).toBe(v(seed, 'c', 'r', 0));
    const base = Array.from({ length: 20 }, (_, d) => v(seed, 'c', 'r', d));
    expect(new Set(base).size).toBeGreaterThan(5);
    expect(Array.from({ length: 20 }, (_, d) => v(seed, 'other', 'r', d))).not.toEqual(base);
    expect(Array.from({ length: 20 }, (_, d) => v(seed, 'c', 'r2', d))).not.toEqual(base);
    expect(Array.from({ length: 20 }, (_, d) => v(Buffer.alloc(32, 8), 'c', 'r', d))).not.toEqual(base);
  });

  it('verifyFairDraw accepts a true claim and rejects a false claim, a wrong commitment or a wrong client seed', () => {
    const spec = { kind: 'shuffle', purpose: 'deck', n: 52 } as const;
    const value = evaluateSpec(spec, fairByteSource(seed, 'cs', 'round1', 'deck', 3));
    const args = { serverSeedHex: seed.toString('hex'), commitment: sha256Hex(seed), clientSeed: 'cs', roundId: 'round1', drawSeq: 3, spec, claimed: value };
    expect(verifyFairDraw(args)).toBe(true);
    expect(verifyFairDraw({ ...args, claimed: [...(value as number[])].reverse() })).toBe(false);
    expect(verifyFairDraw({ ...args, commitment: sha256Hex('x') })).toBe(false);
    expect(verifyFairDraw({ ...args, clientSeed: 'other' })).toBe(false);
    expect(verifyFairDraw({ ...args, drawSeq: 4 })).toBe(false);
  });

  it('covers every draw kind', () => {
    const read = () => fairByteSource(seed, 'c', 'r', 'p', 0);
    expect(typeof evaluateSpec({ kind: 'int', purpose: 'p', min: 1, max: 6 }, read())).toBe('number');
    expect(evaluateSpec({ kind: 'weighted', purpose: 'p', weights: [1, 1] }, read())).toBeLessThan(2);
    expect(evaluateSpec({ kind: 'bytes', purpose: 'p', n: 4 }, read())).toMatch(/^[0-9a-f]{8}$/);
  });

  it('accepts safe client seeds only', () => {
    expect(CLIENT_SEED_RE.test('player-seed_123=')).toBe(true);
    expect(CLIENT_SEED_RE.test('has space')).toBe(false);
    expect(CLIENT_SEED_RE.test('')).toBe(false);
    expect(CLIENT_SEED_RE.test('x'.repeat(129))).toBe(false);
  });
});

describe('seal', () => {
  const key = Buffer.alloc(32, 1);
  it('round-trips, binds to the context and rejects tampering or a wrong key', () => {
    const sealed = seal(key, seed, 'round1');
    expect(open(key, sealed, 'round1').equals(seed)).toBe(true);
    expect(() => open(key, sealed, 'round2')).toThrow();
    expect(() => open(Buffer.alloc(32, 2), sealed, 'round1')).toThrow();
    const bad = Buffer.from(sealed);
    bad[bad.length - 1]! ^= 1;
    expect(() => open(key, bad, 'round1')).toThrow();
    expect(sealed.includes(seed)).toBe(false);
  });
  it('rejects a key of the wrong size and never reuses an iv', () => {
    expect(() => seal(Buffer.alloc(16), seed, 'a')).toThrow(/32 bytes/);
    expect(seal(key, seed, 'a').equals(seal(key, seed, 'a'))).toBe(false);
  });
});

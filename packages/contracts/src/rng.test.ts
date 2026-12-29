import { describe, expect, it } from 'vitest';
import { DrawRequestSchema, ErrorCode, RNG_ID_RE, httpStatusFor } from './index';

const ok = { roundId: 'r1', drawSeq: 0, spec: { kind: 'int', purpose: 'wheel', min: 0, max: 36 } };

describe('rng contracts', () => {
  it('maps RNG_UNAVAILABLE to 503', () => {
    expect(httpStatusFor(ErrorCode.RNG_UNAVAILABLE)).toBe(503);
  });

  it('accepts every well-formed spec kind', () => {
    for (const spec of [
      ok.spec,
      { kind: 'shuffle', purpose: 'deck', n: 52 },
      { kind: 'weighted', purpose: 'seg', weights: [1, 2, 3] },
      { kind: 'bytes', purpose: 'raw', n: 16 },
    ]) expect(DrawRequestSchema.safeParse({ ...ok, spec }).success).toBe(true);
    expect(DrawRequestSchema.safeParse({ ...ok, mode: 'fair' }).success).toBe(true);
  });

  it('rejects malformed requests', () => {
    const bad: unknown[] = [
      { ...ok, roundId: 'has space' },
      { ...ok, roundId: 'x'.repeat(101) },
      { ...ok, drawSeq: -1 },
      { ...ok, drawSeq: 1.5 },
      { ...ok, drawSeq: 1_000_001 },
      { ...ok, mode: 'other' },
      { ...ok, spec: { kind: 'int', purpose: 'p', min: 0.5, max: 3 } },
      { ...ok, spec: { kind: 'int', purpose: 'p', min: 0 } },
      { ...ok, spec: { kind: 'shuffle', purpose: 'p', n: 0 } },
      { ...ok, spec: { kind: 'shuffle', purpose: 'p', n: 10_001 } },
      { ...ok, spec: { kind: 'weighted', purpose: 'p', weights: [] } },
      { ...ok, spec: { kind: 'weighted', purpose: 'p', weights: [1, 0] } },
      { ...ok, spec: { kind: 'bytes', purpose: 'p', n: 1025 } },
      { ...ok, spec: { kind: 'nope', purpose: 'p' } },
      { ...ok, spec: { kind: 'int', purpose: 'bad purpose', min: 0, max: 1 } },
    ];
    for (const b of bad) expect(DrawRequestSchema.safeParse(b).success, JSON.stringify(b)).toBe(false);
  });

  it('uses the same safe id class as the ledger', () => {
    expect(RNG_ID_RE.test('round_1:a-b.c')).toBe(true);
    expect(RNG_ID_RE.test('a\ud800b')).toBe(false);
    expect(RNG_ID_RE.test('a b')).toBe(false);
  });

  const M = Number.MAX_SAFE_INTEGER;
  const withSpec = (spec: unknown) => ({ ...ok, spec });
  const accepts = (v: unknown) => DrawRequestSchema.safeParse(v).success;

  it('bounds the weight sum to MAX_SAFE_INTEGER', () => {
    const w = (weights: number[]) => withSpec({ kind: 'weighted', purpose: 'p', weights });
    expect(accepts(w([M, M]))).toBe(false);
    expect(accepts(w([M - 1, 1]))).toBe(true);
    expect(accepts(w([M - 1, 2]))).toBe(false);
    expect(accepts(w([1, 2, 3]))).toBe(true);
  });

  it('bounds the int range width', () => {
    const i = (min: number, max: number) => withSpec({ kind: 'int', purpose: 'p', min, max });
    expect(accepts(i(5, 4))).toBe(false);
    expect(accepts(i(-M, M))).toBe(false);
    expect(accepts(i(0, M - 1))).toBe(true);
    expect(accepts(i(0, M))).toBe(false);
    expect(accepts(i(5, 5))).toBe(true);
    expect(accepts(i(-0, 0))).toBe(true);
    expect(accepts(i(-(M + 1), 0))).toBe(false);
    expect(accepts(i(0, M + 1))).toBe(false);
  });

  it('rejects unknown keys at request and spec level', () => {
    expect(accepts({ ...ok, playerId: 'p' })).toBe(false);
    expect(accepts({ ...ok, bet: 5 })).toBe(false);
    expect(accepts(withSpec({ ...ok.spec, bet: 5 }))).toBe(false);
    expect(accepts(withSpec({ kind: 'shuffle', purpose: 'p', n: 3, amount: 1 }))).toBe(false);
    expect(accepts(withSpec({ kind: 'weighted', purpose: 'p', weights: [1], playerId: 'x' }))).toBe(false);
    expect(accepts(withSpec({ kind: 'bytes', purpose: 'p', n: 3, extra: 1 }))).toBe(false);
  });

  it('rejects further malformed input', () => {
    expect(accepts({ ...ok, roundId: 'r1\n' })).toBe(false);
    const { kind: _k, ...noKind } = ok.spec;
    expect(accepts(withSpec(noKind))).toBe(false);
    expect(accepts(withSpec({ kind: 'bogus', purpose: 'p' }))).toBe(false);
    expect(accepts({ ...ok, mode: null })).toBe(false);
  });
});

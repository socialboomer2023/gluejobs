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
});

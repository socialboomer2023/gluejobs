import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { DrawRequestSchema, DrawSpecSchema, ErrorCode, RNG_ID_RE, httpStatusFor } from './index';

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

  describe('never throws on malformed input', () => {
    const weirdNums: [string, unknown][] = [
      ['1.5', 1.5],
      ['Infinity', Infinity],
      ['-Infinity', -Infinity],
      ['NaN', NaN],
      ["'1'", '1'],
      ['null', null],
      ['1e300', 1e300],
      ['2**60', 2 ** 60],
      ['bigint', 9007199254740993n],
      ['{}', {}],
    ];
    const badWeights: [string, unknown][] = [
      ['[1.5]', [1.5]],
      ['[Infinity]', [Infinity]],
      ['[-Infinity]', [-Infinity]],
      ['[NaN]', [NaN]],
      ["['1']", ['1']],
      ['[null]', [null]],
      ['[[1]]', [[1]]],
      ['[1, 1.5]', [1, 1.5]],
      ['[MAX_SAFE+1]', [Number.MAX_SAFE_INTEGER + 1]],
      ['[bigint]', [9007199254740993n]],
      ['[{}]', [{}]],
    ];
    const cases: [string, unknown][] = [];
    for (const [n, weights] of badWeights)
      cases.push([`weights ${n}`, { kind: 'weighted', purpose: 'p', weights }]);
    for (const [n, v] of weirdNums) {
      cases.push([`int min ${n}`, { kind: 'int', purpose: 'p', min: v, max: 5 }]);
      cases.push([`int max ${n}`, { kind: 'int', purpose: 'p', min: 0, max: v }]);
      cases.push([`int both ${n}`, { kind: 'int', purpose: 'p', min: v, max: v }]);
    }
    for (const [n, spec] of [
      ['null', null],
      ['array', []],
      ['string', 'x'],
      ['number', 42],
    ] as [string, unknown][])
      cases.push([`spec ${n}`, spec]);

    const schemas = [
      ['DrawSpecSchema', (spec: unknown) => DrawSpecSchema.safeParse(spec)],
      ['DrawRequestSchema', (spec: unknown) => DrawRequestSchema.safeParse({ ...ok, spec })],
    ] as const;
    for (const [name, parse] of schemas)
      for (const [label, spec] of cases)
        it(`${name}: ${label} fails without throwing`, () => {
          let r: { success: boolean } | undefined;
          expect(() => (r = parse(spec)), `input: ${label}`).not.toThrow();
          expect(r?.success, `input: ${label}`).toBe(false);
        });

    for (const [label, req] of [
      ['null', null],
      ['[]', []],
      ["'x'", 'x'],
      ['42', 42],
      ['undefined', undefined],
    ] as [string, unknown][])
      it(`DrawRequestSchema: whole request ${label} fails without throwing`, () => {
        let r: { success: boolean } | undefined;
        expect(() => (r = DrawRequestSchema.safeParse(req)), `input: ${label}`).not.toThrow();
        expect(r?.success, `input: ${label}`).toBe(false);
      });
  });

  it('property: DrawRequestSchema never throws and successful parses satisfy the contract', () => {
    const num = fc.oneof(
      fc.integer(),
      fc.double({ noNaN: false }),
      fc.constantFrom(NaN, Infinity, -Infinity, -0, M, -M, M + 1, 2 ** 60, 1e300),
      fc.maxSafeInteger(),
    );
    const anyVal = fc.oneof(num, fc.anything(), fc.bigInt());
    const spec = fc.oneof(
      anyVal,
      fc.record({ kind: fc.constant('int'), purpose: fc.constant('p'), min: anyVal, max: anyVal }),
      fc.record({ kind: fc.constant('shuffle'), purpose: fc.constant('p'), n: anyVal }),
      fc.record({ kind: fc.constant('bytes'), purpose: fc.constant('p'), n: anyVal }),
      fc.record({
        kind: fc.constant('weighted'),
        purpose: fc.constant('p'),
        weights: fc.oneof(fc.array(num, { maxLength: 6 }), fc.array(anyVal, { maxLength: 6 }), anyVal),
      }),
    );
    const request = fc.oneof(
      anyVal,
      fc.record({ roundId: fc.constant('r1'), drawSeq: fc.oneof(num, fc.constant(0)), spec }),
    );
    fc.assert(
      fc.property(request, (req) => {
        let r!: ReturnType<typeof DrawRequestSchema.safeParse>;
        expect(() => (r = DrawRequestSchema.safeParse(req))).not.toThrow();
        if (!r.success) return;
        const s = r.data.spec;
        expect(Number.isSafeInteger(r.data.drawSeq)).toBe(true);
        if (s.kind === 'int') {
          expect(Number.isSafeInteger(s.min) && Number.isSafeInteger(s.max)).toBe(true);
          expect(s.min <= s.max).toBe(true);
          expect(BigInt(s.max) - BigInt(s.min) <= BigInt(M) - 1n).toBe(true);
        } else if (s.kind === 'weighted') {
          expect(s.weights.length >= 1 && s.weights.length <= 1000).toBe(true);
          expect(s.weights.every((w) => Number.isSafeInteger(w) && w >= 1)).toBe(true);
          expect(s.weights.reduce((a, w) => a + BigInt(w), 0n) <= BigInt(M)).toBe(true);
        } else if (s.kind === 'shuffle') {
          expect(Number.isInteger(s.n) && s.n >= 1 && s.n <= 10_000).toBe(true);
        } else {
          expect(Number.isInteger(s.n) && s.n >= 1 && s.n <= 1_024).toBe(true);
        }
      }),
      { numRuns: 500 },
    );
  });
});

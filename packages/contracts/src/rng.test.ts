import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { DrawRequestSchema, DrawSpecSchema, ErrorCode, RNG_ID_RE, httpStatusFor, validationDetail } from './index';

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

describe('oversized weights', () => {
  const issuesOf = (weights: unknown) => {
    const r = DrawRequestSchema.safeParse({ roundId: 'r', drawSeq: 0, spec: { kind: 'weighted', purpose: 'p', weights } });
    return r.success ? [] : r.error.issues;
  };

  it('are rejected by their number alone, without a look at the elements', () => {
    let read = 0;
    const weights = new Proxy(Array(1001).fill(0), { get: (t, k, self) => { if (typeof k === 'string' && /^\d+$/.test(k)) read++; return Reflect.get(t, k, self); } });
    expect(issuesOf(weights)).toEqual([{ code: 'too_big', type: 'array', maximum: 1000, inclusive: true, exact: false, path: ['spec', 'weights'], message: 'Array must contain at most 1000 element(s)' }]);
    expect(read).toBe(0);
    expect(issuesOf(Array(500_000).fill(0))).toHaveLength(1);
  });

  it('up to the limit every element is still checked', () => {
    expect(issuesOf(Array(1000).fill(1))).toEqual([]);
    expect(issuesOf(Array(1000).fill(0))).toHaveLength(1000);
    for (const v of [undefined, null, 'x', {}, { length: 5000 }]) expect(issuesOf(v)).toMatchObject([{ code: 'invalid_type', path: ['spec', 'weights'] }]);
  });
});

describe('validationDetail', () => {
  it('clips messages to 200 characters, path entries to 100 and the key list of unrecognized-keys issues to 20', () => {
    const keys = Array.from({ length: 5000 }, (_, i) => `key${i}`);
    const out = validationDetail({ issues: [{ code: 'unrecognized_keys', keys, path: ['a'.repeat(500), 3], message: 'm'.repeat(5000) }] }) as { issues: { keys: string[]; path: unknown[]; message: string }[] };
    expect(out.issues[0].keys).toEqual(keys.slice(0, 20));
    expect(out.issues[0].path).toEqual(['a'.repeat(100), 3]);
    expect(out.issues[0].message).toHaveLength(200);
    expect(JSON.stringify(out).length).toBeLessThan(2000);
  });

  it('a 65 KB body of unknown keys gives a response under 20 KB', () => {
    const body = Object.fromEntries(Array.from({ length: 6000 }, (_, i) => [`k${i}_${'x'.repeat(5)}`, 1]));
    const parsed = DrawRequestSchema.safeParse(body);
    expect(parsed.success).toBe(false);
    if (!parsed.success) expect(JSON.stringify(validationDetail(parsed.error)).length).toBeLessThan(20_000);
  });

  it('keeps up to 20 issues and reports how many there were beyond that', () => {
    const issues = Array.from({ length: 21 }, (_, i) => ({ i }));
    expect(validationDetail({ issues: issues.slice(0, 20) })).toEqual({ issues: issues.slice(0, 20) });
    expect(validationDetail({ issues })).toEqual({ issues: issues.slice(0, 20), truncated: true, issueCount: 21 });
  });
});

/**
 * Pinned known-answer vectors (PINNED below) were produced by the independent Python reference implementation in
 * services/rng/test-vectors/fair_reference.py (standard library only), NOT by this code base. Regenerate with
 * `python3 -I services/rng/test-vectors/fair_reference.py`.
 */
import { describe, expect, it } from 'vitest';
import type { DrawSpec } from '@gp/contracts';
import { CLIENT_SEED_RE, FAIR_PROTOCOL_VERSION, evaluateSpec, fairByteSource, open, seal, sha256Hex, verifyFairDraw } from './fair';

const seed = Buffer.alloc(32, 9);
const refSeed = Buffer.from(Array.from({ length: 32 }, (_, i) => i));
const hex = (u: Uint8Array) => Buffer.from(u).toString('hex');

const PINNED = [
  { name: 'int', clientSeed: 'player-seed', roundId: 'round_1', purpose: 'spin', drawSeq: 0, spec: { kind: 'int', purpose: 'spin', min: 0, max: 36 } as DrawSpec,
    first64: '1c29ea0f6de155a0d62696f772f208e6a9dcb94cb3723db1e693dbdca130712355f2aae9bbac5475f598b0b89cd9d52bfd2d95ccc7a6104ae350520bf5e0712d', result: 28 },
  { name: 'shuffle', clientSeed: 'cs:with:colons', roundId: 'r:1', purpose: 'deck', drawSeq: 3, spec: { kind: 'shuffle', purpose: 'deck', n: 10 } as DrawSpec,
    first64: '3e5a6b54416531a9200b753c65c1d3540970f18265f772523f55eaee4c374ef42f8fd0823890f66fecabb6286460c7158cb307f747f4674d6cf1d4279ef6a24f', result: [2, 9, 7, 3, 0, 6, 8, 5, 1, 4] },
  { name: 'weighted', clientSeed: 'abc', roundId: 'round-9', purpose: 'loot', drawSeq: 7, spec: { kind: 'weighted', purpose: 'loot', weights: [5, 3, 1, 1] } as DrawSpec,
    first64: 'aab8959c0e49b2433797bce076e76962807dfb2d135a597040a60e9f625e58ed774a682179e89cd4c2507a96d35c8d636b58b591cfc331c5f73c953398c60289', result: 2 },
  { name: 'bytes', clientSeed: 'abc', roundId: 'round-9', purpose: 'raw', drawSeq: 1_000_000, spec: { kind: 'bytes', purpose: 'raw', n: 16 } as DrawSpec,
    first64: '959d50be0a224df1498abc1dd7446595576329cccd6f54eaef5bc511fbffa7200d6dde44592ff279d449067122e1898122ad0ff9d3f3fca97ed7acde9dcd718c', result: '959d50be0a224df1498abc1dd7446595' },
  { name: 'int-wide', clientSeed: 'wide-seed', roundId: 'round_2', purpose: 'lotto', drawSeq: 5, spec: { kind: 'int', purpose: 'lotto', min: 0, max: 1000 } as DrawSpec,
    first64: 'eba35026e834c6705405ad7794f8608523f273760a19f24fb3bffced014d82fefe7e41fc8e1e30502729aa5a33e29898c23121cbad14beefda6c2246c6caf9b8', result: 931 },
  { name: 'int-negative', clientSeed: 'wide-seed', roundId: 'round_2', purpose: 'offset', drawSeq: 6, spec: { kind: 'int', purpose: 'offset', min: -500, max: 500 } as DrawSpec,
    first64: 'c23fe1addeeb6604b1cab3565f830e68416782756c056cdb4b86da9b9555d5fd21d7286b98f1d485790f41a1a9ce4d3b0175406ed22fa62bdf9ba671af0b3af7', result: 75 },
  { name: 'weighted-wide', clientSeed: 'wide-seed', roundId: 'round_2', purpose: 'tier', drawSeq: 7, spec: { kind: 'weighted', purpose: 'tier', weights: [100, 100, 100, 100] } as DrawSpec,
    first64: 'f326424b6d5fc528f631720e5d2dddc4a720882d0b23ba236f62581cadf9599965ce94762492b4cc87a707e5d8b3a2f32085de9bf3ccc66aaf427779118fa51b', result: 2 },
  // In the next draws the first sample is rejected, so each needs 2 reads of the stream. They fail for an implementation that
  // reduces a sample modulo the bound, or restarts the stream after a rejection.
  { name: 'int-rejected-95', clientSeed: 'wide-seed', roundId: 'round_2', purpose: 'lotto', drawSeq: 95, spec: { kind: 'int', purpose: 'lotto', min: 0, max: 1000 } as DrawSpec,
    first64: '43fdbecac3c306271bc639636fac2935033309a347c1ce94073093a4c858794446cd0fadacdbdf60db436e257be8a79d80f415e73526fffa3ab6127426a92540', result: 714, reads: 2 },
  { name: 'int-rejected-34', clientSeed: 'wide-seed', roundId: 'round_2', purpose: 'lotto', drawSeq: 34, spec: { kind: 'int', purpose: 'lotto', min: 0, max: 1000 } as DrawSpec,
    first64: '87eb6c05b4c77912dfc80ba68a6bf11fab954fe6f2079e84b04b940aac245794ddf550e2b2823ae332aa3cb7880cd083a531f30842cae440737f6c5561b3a1a5', result: 5, reads: 2 },
  { name: 'int-rejected-104', clientSeed: 'wide-seed', roundId: 'round_2', purpose: 'lotto', drawSeq: 104, spec: { kind: 'int', purpose: 'lotto', min: 0, max: 1000 } as DrawSpec,
    first64: '7ff4552bdac995e633657648eb45791af76256c73a51f491bcd617d2c8a07a1e35e9bbcdd61b08d1370bf456ee03f103ce80c755c17cc452e6175c1aa8ae2a23', result: 299, reads: 2 },
  { name: 'weighted-rejected-2', clientSeed: 'wide-seed', roundId: 'round_2', purpose: 'tier', drawSeq: 2, spec: { kind: 'weighted', purpose: 'tier', weights: [100, 100, 100, 100] } as DrawSpec,
    first64: '139a381e1dba857325ff7f5f96587fd70593eaab702f2c663bd27222685a794c71730d3616f39a2e7ebf4fb32add5c49ba3e87a258a4ef5988669c9d5c50686a', result: 0, reads: 2 },
  { name: 'weighted-rejected-9', clientSeed: 'wide-seed', roundId: 'round_2', purpose: 'tier', drawSeq: 9, spec: { kind: 'weighted', purpose: 'tier', weights: [100, 100, 100, 100] } as DrawSpec,
    first64: '4bed7eaf47ee217391a683c75cc9609b569212813b9d52ea11dd0b82bce27ab536fb23a1cc3fc2fb0854a168db728f54a50d8c06400282f51bc2b205869f6ed0', result: 1, reads: 2 },
  { name: 'weighted-rejected-10', clientSeed: 'wide-seed', roundId: 'round_2', purpose: 'tier', drawSeq: 10, spec: { kind: 'weighted', purpose: 'tier', weights: [100, 100, 100, 100] } as DrawSpec,
    first64: 'ad99b2b4612f6d08f37a37834b26a5a16051f6be028b7ee825e60f2f16f21d33549ef61a94cd4b564d0b79200ca2daa8ba5e6aea9ec3aac1bf051f971efa9847', result: 1, reads: 2 },
  { name: 'negative-rejected-35', clientSeed: 'wide-seed', roundId: 'round_2', purpose: 'offset', drawSeq: 35, spec: { kind: 'int', purpose: 'offset', min: -500, max: 500 } as DrawSpec,
    first64: 'aff1466629db8f2729e0bc847cd19fef10a22028c377bd84604d69f387f56a7ccfc512edcd14aaca0b16efce1775d3c8c15752adedd96ea1c2096f0065b906d9', result: 114, reads: 2 },
  { name: 'negative-rejected-41', clientSeed: 'wide-seed', roundId: 'round_2', purpose: 'offset', drawSeq: 41, spec: { kind: 'int', purpose: 'offset', min: -500, max: 500 } as DrawSpec,
    first64: '73f4583c50285256446710e19b8bba541ebcd64639d03fe20a6cc6b240a03610a1582eb24a09f54d6b9362131fdf46787fb0d5934007ca048fef7fd68c5f224b', result: -440, reads: 2 },
];
const REF_COMMITMENT = '630dcd2966c4336691125448bbb25b4ff412a49c732db2c8abc1b8581bd710dd';

/** CPU time of this process since `from`, in ms. Unlike the clock it does not advance while other processes have the machine. */
const cpuMs = (from: NodeJS.CpuUsage): number => { const { user, system } = process.cpuUsage(from); return (user + system) / 1000; };

describe('pinned known-answer vectors (Python reference)', () => {
  it('uses the documented protocol version', () => {
    expect(FAIR_PROTOCOL_VERSION).toBe('gp-rng-fair-v1');
    expect(sha256Hex(refSeed)).toBe(REF_COMMITMENT);
  });
  for (const v of PINNED) {
    it(`${v.name}: stream prefix and evaluated value match the reference`, () => {
      expect(hex(fairByteSource(refSeed, v.clientSeed, v.roundId, v.purpose, v.drawSeq)(64))).toBe(v.first64);
      expect(evaluateSpec(v.spec, fairByteSource(refSeed, v.clientSeed, v.roundId, v.purpose, v.drawSeq))).toEqual(v.result);
      expect(verifyFairDraw({ serverSeedHex: refSeed.toString('hex'), commitment: REF_COMMITMENT, clientSeed: v.clientSeed, roundId: v.roundId, drawSeq: v.drawSeq, spec: v.spec, claimed: v.result })).toBe(true);
    });
  }
  it('the vectors marked with `reads` really contain a rejected sample', () => {
    const marked = PINNED.filter((v) => 'reads' in v);
    expect(marked).toHaveLength(8);
    for (const v of marked) {
      const source = fairByteSource(refSeed, v.clientSeed, v.roundId, v.purpose, v.drawSeq);
      let reads = 0;
      evaluateSpec(v.spec, (n) => { reads++; return source(n); });
      expect(reads, v.name).toBe(v.reads);
    }
  });
});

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

  it('covers every draw kind with pinned values', () => {
    const [i, , w, b] = PINNED;
    const int = evaluateSpec(i!.spec, fairByteSource(refSeed, i!.clientSeed, i!.roundId, i!.purpose, i!.drawSeq));
    expect(int).toBeGreaterThanOrEqual(0);
    expect(int).toBeLessThanOrEqual(36);
    expect(int).toBe(28);
    const wi = evaluateSpec(w!.spec, fairByteSource(refSeed, w!.clientSeed, w!.roundId, w!.purpose, w!.drawSeq));
    expect(wi).toBe(2);
    expect(evaluateSpec(b!.spec, fairByteSource(refSeed, b!.clientSeed, b!.roundId, b!.purpose, b!.drawSeq))).toBe('959d50be0a224df1498abc1dd7446595');
  });

  it('accepts safe client seeds only', () => {
    expect(CLIENT_SEED_RE.test('player-seed_123=')).toBe(true);
    expect(CLIENT_SEED_RE.test('has space')).toBe(false);
    expect(CLIENT_SEED_RE.test('')).toBe(false);
    expect(CLIENT_SEED_RE.test('x'.repeat(129))).toBe(false);
  });

  it('throws on an unknown draw kind', () => {
    expect(() => evaluateSpec({ kind: 'nope', purpose: 'p' } as unknown as DrawSpec, fairByteSource(seed, 'c', 'r', 'p', 0))).toThrow(TypeError);
    expect(() => evaluateSpec({ kind: 'nope', purpose: 'p' } as unknown as DrawSpec, fairByteSource(seed, 'c', 'r', 'p', 0))).toThrow('unknown draw kind');
  });
});

describe('injective encoding', () => {
  const stream = (c: string, r: string, p: string, d: number) => hex(fairByteSource(seed, c, r, p, d)(64));
  it("clientSeed/roundId boundary: ('a:b','c') differs from ('a','b:c')", () => {
    expect(stream('a:b', 'c', 'p', 0)).not.toBe(stream('a', 'b:c', 'p', 0));
  });
  it('roundId/purpose boundary: ("a","b:c","d") differs from ("a","b","c:d")', () => {
    expect(stream('a', 'b:c', 'd', 0)).not.toBe(stream('a', 'b', 'c:d', 0));
  });
  it('purpose/drawSeq boundary: purpose "p:1" seq 2 differs from purpose "p" seq 12 and "p:12"', () => {
    expect(stream('a', 'r', 'p:1', 2)).not.toBe(stream('a', 'r', 'p', 12));
    expect(stream('a', 'r', 'p:1', 2)).not.toBe(stream('a', 'r', 'p:12', 0));
    expect(stream('a', 'r', 'p', 1)).not.toBe(stream('a', 'r', 'p', 11));
  });
  it('a draw computed under one split fails verification under the other', () => {
    const spec = { kind: 'bytes', purpose: 'c', n: 16 } as const;
    const spec2 = { kind: 'bytes', purpose: 'b:c', n: 16 } as const;
    const claimed = evaluateSpec(spec, fairByteSource(seed, 'a:b', 'x', 'c', 0));
    const base = { serverSeedHex: seed.toString('hex'), commitment: sha256Hex(seed), drawSeq: 0 };
    expect(verifyFairDraw({ ...base, clientSeed: 'a:b', roundId: 'x', spec, claimed })).toBe(true);
    expect(verifyFairDraw({ ...base, clientSeed: 'a', roundId: 'b:x', spec, claimed })).toBe(false);
    const claimed2 = evaluateSpec(spec2, fairByteSource(seed, 'a', 'x', 'b:c', 0));
    expect(verifyFairDraw({ ...base, clientSeed: 'a', roundId: 'x', spec: spec2, claimed: claimed2 })).toBe(true);
    expect(verifyFairDraw({ ...base, clientSeed: 'a', roundId: 'x:b', spec, claimed: claimed2 })).toBe(false);
  });
});

describe('fairByteSource input validation', () => {
  const ok = (s: Uint8Array = seed, c = 'c', r = 'r', p = 'p', d = 0) => () => fairByteSource(s, c, r, p, d);
  it('accepts boundary values', () => {
    expect(ok(seed, 'x'.repeat(128), 'r'.repeat(100), 'p', 1_000_000)).not.toThrow();
    expect(ok(seed, 'c', 'r', 'p', 0)).not.toThrow();
  });
  it('rejects a bad server seed', () => {
    expect(ok(Buffer.alloc(31))).toThrow(RangeError);
    expect(ok(Buffer.alloc(33))).toThrow(RangeError);
    expect(ok('x'.repeat(32) as unknown as Uint8Array)).toThrow(TypeError);
  });
  it('rejects bad client seeds, round ids and purposes', () => {
    expect(ok(seed, '')).toThrow(RangeError);
    expect(ok(seed, 'has space')).toThrow(RangeError);
    expect(ok(seed, 'x'.repeat(129))).toThrow(RangeError);
    expect(ok(seed, 'c', '')).toThrow(RangeError);
    expect(ok(seed, 'c', 'r'.repeat(101))).toThrow(RangeError);
    expect(ok(seed, 'c', 'a\ud800b')).toThrow(RangeError);
    expect(ok(seed, 'c', 'r', 'bad purpose')).toThrow(RangeError);
    expect(ok(seed, 1 as unknown as string)).toThrow(TypeError);
    expect(ok(seed, 'c', null as unknown as string)).toThrow(TypeError);
  });
  it('rejects a bad draw sequence', () => {
    for (const d of [-1, 1.5, NaN, Infinity, 1_000_001, 2 ** 53]) expect(ok(seed, 'c', 'r', 'p', d)).toThrow(RangeError);
    expect(ok(seed, 'c', 'r', 'p', '1' as unknown as number)).toThrow(RangeError);
  });
});

describe('verifyFairDraw input validation (never throws)', () => {
  const spec = { kind: 'int', purpose: 'spin', min: 0, max: 36 } as const;
  const claimed = evaluateSpec(spec, fairByteSource(seed, 'cs', 'r1', 'spin', 2));
  const args = { serverSeedHex: seed.toString('hex'), commitment: sha256Hex(seed), clientSeed: 'cs', roundId: 'r1', drawSeq: 2, spec, claimed };
  it('baseline passes and upper-case seed hex is accepted', () => {
    expect(verifyFairDraw(args)).toBe(true);
    expect(verifyFairDraw({ ...args, serverSeedHex: args.serverSeedHex.toUpperCase() })).toBe(true);
  });
  it('rejects malformed server seed hex', () => {
    const h = args.serverSeedHex;
    for (const bad of ['', h.slice(1), h.slice(2), h + '00', h + 'zz', h.slice(0, 62) + 'zz', h + '\n', ' ' + h, 'g'.repeat(64)]) {
      expect(verifyFairDraw({ ...args, serverSeedHex: bad })).toBe(false);
    }
  });
  it('rejects malformed commitments', () => {
    const c = args.commitment;
    for (const bad of ['', c.slice(1), c + '0', c + '\n', 'z'.repeat(64), c.toUpperCase() + 'x']) expect(verifyFairDraw({ ...args, commitment: bad })).toBe(false);
  });
  it('rejects bad clientSeed, roundId, purpose and drawSeq without throwing', () => {
    expect(verifyFairDraw({ ...args, clientSeed: 'has space' })).toBe(false);
    expect(verifyFairDraw({ ...args, clientSeed: '' })).toBe(false);
    expect(verifyFairDraw({ ...args, roundId: 'bad id' })).toBe(false);
    expect(verifyFairDraw({ ...args, spec: { ...spec, purpose: 'bad purpose' } })).toBe(false);
    for (const d of [-1, 1.5, NaN, 1_000_001]) expect(verifyFairDraw({ ...args, drawSeq: d })).toBe(false);
  });
  it('returns false for non-string / garbage inputs and invalid specs', () => {
    expect(verifyFairDraw({ ...args, serverSeedHex: undefined as unknown as string })).toBe(false);
    expect(verifyFairDraw({ ...args, commitment: null as unknown as string })).toBe(false);
    expect(verifyFairDraw({ ...args, spec: { kind: 'int', purpose: 'spin', min: 5, max: 1 } })).toBe(false);
    expect(verifyFairDraw({ ...args, spec: { kind: 'nope', purpose: 'spin' } as unknown as DrawSpec })).toBe(false);
    expect(verifyFairDraw({ ...args, spec: null as unknown as DrawSpec })).toBe(false);
  });
  it('rejects specs that violate the contract (oversized or unknown keys) quickly, without allocating', () => {
    const t0 = process.cpuUsage();
    const huge = [
      { kind: 'bytes', purpose: 'p', n: 1e9 },
      { kind: 'bytes', purpose: 'p', n: 1025 },
      { kind: 'shuffle', purpose: 'p', n: 1e9 },
      { kind: 'shuffle', purpose: 'p', n: 10_001 },
      { kind: 'weighted', purpose: 'p', weights: [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER] },
      { kind: 'weighted', purpose: 'p', weights: new Array(1001).fill(1) },
      { kind: 'int', purpose: 'spin', min: 0, max: 36, extra: 1 },
    ];
    for (const spec of huge) expect(verifyFairDraw({ ...args, spec: spec as unknown as DrawSpec, claimed: 'x' })).toBe(false);
    expect(cpuMs(t0)).toBeLessThan(500);
  });
});

describe('read granularity and performance', () => {
  it('returns the same bytes regardless of how the stream is read', () => {
    const whole = fairByteSource(seed, 'c', 'r', 'p', 0)(1024);
    const src = fairByteSource(seed, 'c', 'r', 'p', 0);
    const parts: Buffer[] = [];
    let got = 0;
    for (const n of [1, 7, 31, 32, 33, 64, 100]) { while (got + n <= 1024 && parts.length < 1000) { parts.push(Buffer.from(src(n))); got += n; if (n > 7) break; } }
    while (got < 1024) { const n = Math.min(5, 1024 - got); parts.push(Buffer.from(src(n))); got += n; }
    expect(hex(Buffer.concat(parts))).toBe(hex(whole));
  });
  it('a 1024-byte bytes draw and a 10000-element shuffle are fast and granularity-independent', () => {
    const t0 = process.cpuUsage();
    const b = evaluateSpec({ kind: 'bytes', purpose: 'p', n: 1024 }, fairByteSource(seed, 'c', 'r', 'p', 0)) as string;
    const sh = evaluateSpec({ kind: 'shuffle', purpose: 'p', n: 10000 }, fairByteSource(seed, 'c', 'r', 'p', 1)) as number[];
    expect(cpuMs(t0)).toBeLessThan(2000);
    expect(b).toBe(hex(fairByteSource(seed, 'c', 'r', 'p', 0)(1024)));
    const one = fairByteSource(seed, 'c', 'r', 'p', 1);
    const byOne = (n: number) => { const out = new Uint8Array(n); for (let i = 0; i < n; i++) out[i] = one(1)[0]!; return out; };
    expect(evaluateSpec({ kind: 'shuffle', purpose: 'p', n: 10000 }, byOne)).toEqual(sh);
    expect([...sh].sort((x, y) => x - y)).toEqual(Array.from({ length: 10000 }, (_, i) => i));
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
  it('rejects too-short ciphertext with a clear error', () => {
    expect(() => open(key, Buffer.alloc(27), 'a')).toThrow('sealed value too short');
    expect(() => open(key, Buffer.alloc(0), 'a')).toThrow('sealed value too short');
  });
  it('rejects non-Uint8Array plaintext and sealed inputs', () => {
    expect(() => seal(key, 'text' as unknown as Uint8Array, 'a')).toThrow(TypeError);
    expect(() => seal(key, null as unknown as Uint8Array, 'a')).toThrow(TypeError);
    expect(() => open(key, 'text' as unknown as Uint8Array, 'a')).toThrow(TypeError);
    expect(() => open(key, undefined as unknown as Uint8Array, 'a')).toThrow(TypeError);
  });
});

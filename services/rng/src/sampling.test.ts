import { describe, expect, it } from 'vitest';
import { MAX_CONSECUTIVE_REJECTIONS, bytesOf, drawInt, shuffle, uniformBelow, weightedIndex, type ByteSource } from './sampling';

/** A scripted byte source: returns the given bytes in order, then fails loudly. */
const scripted = (...values: number[]): ByteSource => {
  let i = 0;
  return (n) => {
    const out = new Uint8Array(n);
    for (let k = 0; k < n; k++) {
      if (i >= values.length) throw new Error('script exhausted');
      out[k] = values[i++]!;
    }
    return out;
  };
};

describe('uniformBelow', () => {
  it('returns 0 for bound 1 without consuming randomness', () => {
    expect(uniformBelow(1, scripted())).toBe(0);
  });

  it('masks to the needed bits and rejects values at or above the bound', () => {
    // bound 5 needs 3 bits: 0xFF&7=7 (reject), 0xFE&7=6 (reject), 0x03 -> 3
    expect(uniformBelow(5, scripted(0xff, 0xfe, 0x03))).toBe(3);
  });

  it('uses multiple bytes for large bounds', () => {
    // bound 1000 needs 10 bits = 2 bytes: 0x01,0x2c = 300 (masked 0x3ff) -> 300
    expect(uniformBelow(1000, scripted(0x01, 0x2c))).toBe(300);
    // 0x03,0xe8 = 1000 -> reject, then 0x00,0x07 -> 7
    expect(uniformBelow(1000, scripted(0x03, 0xe8, 0x00, 0x07))).toBe(7);
  });

  it('handles exact powers of two without rejection', () => {
    expect(uniformBelow(256, scripted(0xab))).toBe(0xab);
    expect(uniformBelow(2, scripted(0xff))).toBe(1);
  });

  it('rejects invalid bounds', () => {
    for (const b of [0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() => uniformBelow(b, scripted(0))).toThrow(RangeError);
    }
  });

  it('supports bounds up to the largest safe integer (53 bits = 7 bytes)', () => {
    const r = uniformBelow(Number.MAX_SAFE_INTEGER, scripted(0x1f, 0xff, 0xff, 0xff, 0xff, 0xff, 0xfe));
    expect(r).toBe(Number.MAX_SAFE_INTEGER - 1);
  });
});

describe('drawInt', () => {
  it('is inclusive on both ends and supports negative ranges', () => {
    expect(drawInt(0, 36, scripted(0x24))).toBe(36); // 36 needs 6 bits; 0x24 = 36 < 37
    expect(drawInt(-5, -1, scripted(0x00))).toBe(-5);
    expect(drawInt(7, 7, scripted())).toBe(7);
  });

  it('rejects a reversed or oversized range', () => {
    expect(() => drawInt(3, 2, scripted(0))).toThrow(RangeError);
    expect(() => drawInt(-Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER, scripted(0))).toThrow(RangeError);
    expect(() => drawInt(0.5, 2, scripted(0))).toThrow(RangeError);
  });
});

describe('shuffle', () => {
  it('is a Fisher-Yates permutation of 0..n-1 driven by uniformBelow(i + 1) from the top down', () => {
    // n=4: i=3 -> below 4 (2 bits): 0x01 -> j=1, swap(3,1): [0,3,2,1]
    //      i=2 -> below 3 (2 bits): 0x03 reject, 0x00 -> j=0, swap(2,0): [2,3,0,1]
    //      i=1 -> below 2 (1 bit): 0x01 -> j=1, swap(1,1): unchanged
    expect(shuffle(4, scripted(0x01, 0x03, 0x00, 0x01))).toEqual([2, 3, 0, 1]);
  });

  it('returns [0] for n = 1 and rejects bad sizes', () => {
    expect(shuffle(1, scripted())).toEqual([0]);
    expect(() => shuffle(0, scripted())).toThrow(RangeError);
    expect(() => shuffle(2.5, scripted())).toThrow(RangeError);
  });
});

describe('weightedIndex', () => {
  it('maps a uniform draw over the total weight to the index whose range holds it', () => {
    const w = [1, 3, 6]; // total 10 (4 bits)
    expect(weightedIndex(w, scripted(0x00))).toBe(0);
    expect(weightedIndex(w, scripted(0x01))).toBe(1);
    expect(weightedIndex(w, scripted(0x03))).toBe(1);
    expect(weightedIndex(w, scripted(0x04))).toBe(2);
    expect(weightedIndex(w, scripted(0x09))).toBe(2);
    expect(weightedIndex(w, scripted(0x0a, 0x0f, 0x02))).toBe(1); // 10 and 15 rejected, 2 -> index 1
  });

  it('rejects empty, non-integer, non-positive and unsafe totals', () => {
    expect(() => weightedIndex([], scripted(0))).toThrow(RangeError);
    expect(() => weightedIndex([1, 0], scripted(0))).toThrow(RangeError);
    expect(() => weightedIndex([1, 1.5], scripted(0))).toThrow(RangeError);
    expect(() => weightedIndex([Number.MAX_SAFE_INTEGER, 1], scripted(0))).toThrow(RangeError);
  });
});

describe('bytesOf', () => {
  it('returns the requested number of bytes', () => {
    expect(Array.from(bytesOf(3, scripted(1, 2, 3)))).toEqual([1, 2, 3]);
    expect(() => bytesOf(0, scripted())).toThrow(RangeError);
  });

  it('returns a copy: neither the caller nor a source that reuses its buffer can change the other', () => {
    const shared = Uint8Array.of(1, 2, 3);
    const first = bytesOf(3, () => shared);
    first.fill(0);
    expect(Array.from(shared)).toEqual([1, 2, 3]);
    const second = bytesOf(3, () => shared);
    shared.fill(9);
    expect(Array.from(second)).toEqual([1, 2, 3]);
  });
});

describe('broken byte sources fail loudly', () => {
  it('trips after MAX_CONSECUTIVE_REJECTIONS consecutive rejections instead of hanging', () => {
    expect(MAX_CONSECUTIVE_REJECTIONS).toBe(128);
    for (const bound of [3, 5, 129, 1000, 4097]) {
      let calls = 0;
      const stuck: ByteSource = (n) => { calls++; return new Uint8Array(n).fill(0xff); };
      expect(() => uniformBelow(bound, stuck)).toThrow('byte source produced too many rejected samples; the source is broken');
      expect(calls).toBe(MAX_CONSECUTIVE_REJECTIONS);
    }
  });

  it('does not trip when the 128th sample is accepted', () => {
    const vals = [...Array(MAX_CONSECUTIVE_REJECTIONS - 1).fill(0xff), 0x02];
    expect(uniformBelow(5, scripted(...vals))).toBe(2);
  });

  it('counts rejections per sample, not per shuffle', () => {
    for (const [n, rejections] of [[20, MAX_CONSECUTIVE_REJECTIONS - 1], [100, 100]] as const) {
      const script: number[] = [];
      for (let bound = n; bound >= 2; bound--) {
        const powerOfTwo = (bound & (bound - 1)) === 0; // no sample can be rejected
        if (!powerOfTwo) script.push(...new Array<number>(rejections).fill(0xff));
        script.push(0x00);
      }
      expect(script.length).toBeGreaterThan(10 * MAX_CONSECUTIVE_REJECTIONS);
      expect(shuffle(n, scripted(...script))).toEqual(shuffle(n, (k) => new Uint8Array(k)));
    }
  });

  const violations: Array<[string, unknown]> = [
    ['empty', new Uint8Array(0)], ['short', new Uint8Array(1)], ['long', new Uint8Array(3)],
    ['plain array', [1, 2]], ['plain array with values > 255', [300, 2]], ['null', null], ['undefined', undefined],
  ];
  for (const [name, bad] of violations) {
    it(`rejects a ${name} result from the byte source`, () => {
      const src = (() => bad) as unknown as ByteSource;
      expect(() => uniformBelow(1000, src)).toThrow('byte source contract violated: expected n bytes');
      expect(() => bytesOf(2, src)).toThrow('byte source contract violated: expected n bytes');
    });
  }
  it('rejects a non-Uint8Array for a one-byte request and accepts a Buffer', () => {
    expect(() => uniformBelow(5, (() => [1]) as unknown as ByteSource)).toThrow('contract violated');
    expect(Array.from(bytesOf(2, (() => Buffer.from([1, 2])) as ByteSource))).toEqual([1, 2]);
  });
});

describe('size limits', () => {
  it('shuffle rejects n > 100000 before allocating, accepts 100000', () => {
    let calls = 0;
    expect(() => shuffle(100_001, () => { calls++; return new Uint8Array(1); })).toThrow(RangeError);
    expect(calls).toBe(0);
    expect(shuffle(100_000, (n) => new Uint8Array(n)).length).toBe(100_000);
  });
  it('weightedIndex rejects more than 100000 weights', () => {
    expect(() => weightedIndex(new Array(100_001).fill(1), scripted(0))).toThrow(RangeError);
  });
});

/** Source that serves one fixed input once and fails if asked again. */
const once = (bytes: number[]): ByteSource => {
  let used = false;
  return (n) => {
    if (used || bytes.length !== n) throw new Error('unexpected read');
    used = true;
    return Uint8Array.from(bytes);
  };
};

describe('exhaustive uniformity proofs', () => {
  const prove = (bound: number): void => {
    if (bound === 1) { expect(uniformBelow(1, scripted())).toBe(0); return; }
    const bits = (bound - 1).toString(2).length;
    const nBytes = Math.ceil(bits / 8);
    const total = 2 ** (8 * nBytes);
    const counts = new Array<number>(bound).fill(0);
    let rejected = 0;
    let first = true;
    let hi = 0;
    let lo = 0;
    const REJECT = Symbol('rejected'); // a cheap sentinel: a second read means the first draw was rejected
    const src: ByteSource = (n) => {
      if (!first) throw REJECT;
      first = false;
      return nBytes === 1 ? Uint8Array.of(lo) : Uint8Array.of(hi, lo);
    };
    for (let v = 0; v < total; v++) {
      hi = v >> 8;
      lo = v & 0xff;
      first = true;
      try {
        const r = uniformBelow(bound, src);
        if (!(r >= 0 && r < bound)) throw new Error(`bound ${bound}: out-of-range outcome ${r}`);
        counts[r]!++;
      } catch (e) {
        if (e !== REJECT) throw e;
        rejected++;
      }
    }
    const per = total / 2 ** bits; // accepting inputs per outcome (high bits are masked away)
    for (let k = 0; k < bound; k++) if (counts[k] !== per) throw new Error(`bound ${bound}: outcome ${k} has ${counts[k]} inputs, expected ${per}`);
    expect(rejected).toBe(total - bound * per);
  };

  it('every bound 1..300 is exactly uniform over all first-draw inputs', () => {
    for (let b = 1; b <= 300; b++) prove(b);
  });
  it('selected power-of-two boundaries are exactly uniform', () => {
    for (const b of [511, 512, 513, 1023, 1024, 1025, 4095, 4096, 4097]) prove(b);
  });

  it('shuffle yields each of the n! permutations exactly once, n = 1..5', () => {
    for (let n = 1; n <= 5; n++) {
      const seen = new Map<string, number>();
      let fact = 1;
      for (let i = 2; i <= n; i++) fact *= i;
      // step for i = n-1 .. 1 draws uniformly below i+1; enumerate every accepted value sequence
      const rec = (i: number, chosen: number[]): void => {
        if (i === 0) {
          const q = [...chosen];
          const src: ByteSource = (m) => { if (m !== 1) throw new Error('bad size'); const v = q.shift(); if (v === undefined) throw new Error('script exhausted'); return Uint8Array.of(v); };
          const key = shuffle(n, src).join(',');
          expect(q.length).toBe(0);
          seen.set(key, (seen.get(key) ?? 0) + 1);
          return;
        }
        for (let j = 0; j <= i; j++) rec(i - 1, [...chosen, j]);
      };
      rec(n - 1, []);
      expect(seen.size).toBe(fact);
      for (const c of seen.values()) expect(c).toBe(1);
    }
  });

  it('weightedIndex frequencies equal the weights exactly and the input is not mutated', () => {
    const cases = [[1], [1, 1], [1, 3, 6], [5, 1, 1], [2, 2, 2, 2, 2], [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]];
    for (const w of cases) {
      const copy = [...w];
      const total = w.reduce((a, b) => a + b, 0);
      const freq = new Array<number>(w.length).fill(0);
      for (let r = 0; r < total; r++) {
        const src: ByteSource = total === 1 ? scripted() : scripted(r); // total <= 91 fits in one byte
        freq[weightedIndex(w, src)]!++;
      }
      expect(freq).toEqual(copy);
      expect(w).toEqual(copy);
    }
  });

  it('drawInt gives equal counts per value over all single-byte inputs', () => {
    for (const [min, max] of [[-3, 3], [-10, -5], [-1, 0], [5, 5]] as const) {
      const range = max - min + 1;
      const bits = range === 1 ? 0 : (range - 1).toString(2).length;
      const per = bits === 0 ? 1 : 256 / 2 ** bits;
      const counts = new Map<number, number>();
      for (let v = 0; v < 256; v++) {
        try {
          const r = range === 1 ? drawInt(min, max, scripted()) : drawInt(min, max, once([v]));
          counts.set(r, (counts.get(r) ?? 0) + 1);
        } catch (e) { expect((e as Error).message).toBe('unexpected read'); }
        if (range === 1) break;
      }
      expect(counts.size).toBe(range);
      for (let x = min; x <= max; x++) expect(counts.get(x)).toBe(range === 1 ? 1 : per);
    }
  });

  it('drawInt handles the +/-(2^53-1) boundaries', () => {
    const M = Number.MAX_SAFE_INTEGER;
    const zeros: ByteSource = (n) => new Uint8Array(n);
    expect(drawInt(-M, -1, zeros)).toBe(-M);
    expect(drawInt(-M, -1, () => Uint8Array.of(0x1f, 0xff, 0xff, 0xff, 0xff, 0xff, 0xfd))).toBe(-2);
    expect(drawInt(0, M - 1, () => Uint8Array.of(0x1f, 0xff, 0xff, 0xff, 0xff, 0xff, 0xfe))).toBe(M - 1);
    expect(drawInt(1, M, zeros)).toBe(1);
    expect(drawInt(M, M, scripted())).toBe(M);
    expect(drawInt(-M, -M, scripted())).toBe(-M);
  });
});

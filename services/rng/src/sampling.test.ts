import { describe, expect, it } from 'vitest';
import { bytesOf, drawInt, shuffle, uniformBelow, weightedIndex, type ByteSource } from './sampling';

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
});

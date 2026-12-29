import { describe, expect, it } from 'vitest';
import { HmacDrbg, MAX_BYTES_PER_REQUEST } from './drbg';

const bytes = (from: number, n: number) => Uint8Array.from({ length: n }, (_, i) => from + i);
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');

// Expected values come from an independent implementation of NIST SP 800-90A section 10.1.2 (HMAC_DRBG, SHA-256)
// written in Python with the standard library's hmac module, using the same inputs: ../test-vectors/hmac_drbg_reference.py.
describe('HmacDrbg', () => {
  it('matches the reference implementation, including additional input and reseed', () => {
    const d = new HmacDrbg(Buffer.concat([bytes(0, 32), bytes(32, 16)]), Buffer.from('gp-rng'));
    expect(hex(d.generate(64))).toBe('a7a4c1921d11bd3f6e4cad87d36aec631e8cbfed5482d6bc4f467d464c9902c75ee42ecd018b5452173ae6683f3bcbb0894cedaa6f52d42a8402663796af0e8f');
    expect(hex(d.generate(33, Buffer.from('extra-input')))).toBe('46b54dd9498f5c33ceb989ab0f1414d2e0a7d8414f83b5e67b1ac8020b76d5624c');
    d.reseed(bytes(100, 32));
    expect(hex(d.generate(16))).toBe('dcd8bdc4aee48de20a760a2218793dab');
    d.reseed(bytes(140, 32), Buffer.from('reseed-extra'));
    expect(hex(d.generate(32))).toBe('0d9f73c92cca54650e3a6aac7a9260e87127e20ae8db09ff34bc372bb11c8b68');
  });

  it('is deterministic for equal seeds and different for different seeds', () => {
    const a = new HmacDrbg(bytes(1, 48)).generate(32);
    const b = new HmacDrbg(bytes(1, 48)).generate(32);
    const c = new HmacDrbg(bytes(2, 48)).generate(32);
    expect(hex(a)).toBe(hex(b));
    expect(hex(a)).not.toBe(hex(c));
  });

  it('never repeats output across consecutive requests', () => {
    const d = new HmacDrbg(bytes(7, 48));
    expect(hex(d.generate(32))).not.toBe(hex(d.generate(32)));
  });

  it('refuses short seed material, oversized requests and use after the reseed interval', () => {
    expect(() => new HmacDrbg(bytes(0, 16))).toThrow(/at least 32 bytes/);
    const d = new HmacDrbg(bytes(0, 48), undefined, 3);
    expect(() => d.generate(MAX_BYTES_PER_REQUEST + 1)).toThrow(/too large/);
    d.generate(1); d.generate(1);
    expect(() => d.generate(1)).toThrow(/reseed required/);
    d.reseed(bytes(9, 32));
    expect(d.generate(1)).toHaveLength(1);
    expect(() => d.reseed(bytes(0, 8))).toThrow(/at least 32 bytes/);
  });

  it('rejects non-positive request sizes', () => {
    const d = new HmacDrbg(bytes(0, 48));
    expect(() => d.generate(0)).toThrow(/positive/);
    expect(() => d.generate(1.5)).toThrow(/positive/);
  });

  it.each([NaN, 0, -1, 1.5, 2 ** 48 + 2, Infinity, -Infinity])('rejects reseedInterval %s', (bad) => {
    expect(() => new HmacDrbg(bytes(0, 48), undefined, bad)).toThrow(/reseedInterval/);
  });

  it('accepts reseedInterval at both ends of [1, 2^48]', () => {
    expect(() => new HmacDrbg(bytes(0, 48), undefined, 1)).not.toThrow();
    expect(() => new HmacDrbg(bytes(0, 48), undefined, 2 ** 48)).not.toThrow();
  });

  it('an interval of N allows exactly N-1 generate calls and needsReseed flips at the boundary', () => {
    const d = new HmacDrbg(bytes(0, 48), undefined, 4);
    for (let i = 0; i < 3; i++) { expect(d.needsReseed).toBe(false); d.generate(1); }
    expect(d.needsReseed).toBe(true);
    expect(() => d.generate(1)).toThrow(/reseed required/);
    d.reseed(bytes(50, 32));
    expect(d.needsReseed).toBe(false);
    const one = new HmacDrbg(bytes(0, 48), undefined, 1);
    expect(one.needsReseed).toBe(true);
    expect(() => one.generate(1)).toThrow(/reseed required/);
  });

  it('returned buffers never alias internal state', () => {
    const a = new HmacDrbg(bytes(3, 48));
    const b = new HmacDrbg(bytes(3, 48));
    const out = a.generate(40);
    out.fill(0xaa);
    b.generate(40);
    expect(hex(a.generate(32))).toBe(hex(b.generate(32)));
  });

  it('copies plain Uint8Array and offset Buffer.subarray inputs', () => {
    const raw = bytes(0, 48);
    const ref = new HmacDrbg(Uint8Array.from(raw), Uint8Array.from([1, 2, 3]));
    const mutable = Uint8Array.from(raw);
    const extra = Uint8Array.from([1, 2, 3]);
    const d = new HmacDrbg(mutable, extra);
    mutable.fill(0); extra.fill(0);
    expect(hex(d.generate(32))).toBe(hex(ref.generate(32)));
    const backing = Buffer.concat([Buffer.alloc(5, 0xee), Buffer.from(raw), Buffer.alloc(5, 0xee)]);
    const sub = new HmacDrbg(backing.subarray(5, 53));
    expect(hex(sub.generate(32))).toBe(hex(new HmacDrbg(Uint8Array.from(raw)).generate(32)));
    const rs = new HmacDrbg(bytes(0, 48));
    const rsRef = new HmacDrbg(bytes(0, 48));
    const seed2 = Buffer.concat([Buffer.alloc(3), Buffer.from(bytes(60, 32))]);
    rs.reseed(seed2.subarray(3));
    seed2.fill(0);
    rsRef.reseed(bytes(60, 32));
    expect(hex(rs.generate(16))).toBe(hex(rsRef.generate(16)));
  });

  it('a rejected generate leaves state unchanged', () => {
    const a = new HmacDrbg(bytes(5, 48), undefined, 3);
    const b = new HmacDrbg(bytes(5, 48), undefined, 3);
    for (const bad of [0, NaN, 1.5, -1, MAX_BYTES_PER_REQUEST + 1]) expect(() => a.generate(bad, Buffer.from('x'))).toThrow();
    expect(hex(a.generate(16, Buffer.from('y')))).toBe(hex(b.generate(16, Buffer.from('y'))));
    a.generate(1); b.generate(1);
    expect(() => a.generate(4, Buffer.from('z'))).toThrow(/reseed required/);
    a.reseed(bytes(70, 32)); b.reseed(bytes(70, 32));
    expect(hex(a.generate(16))).toBe(hex(b.generate(16)));
  });
});

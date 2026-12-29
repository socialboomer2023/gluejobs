import { describe, expect, it } from 'vitest';
import { HmacDrbg, MAX_BYTES_PER_REQUEST } from './drbg';

const bytes = (from: number, n: number) => Uint8Array.from({ length: n }, (_, i) => from + i);
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');

// Expected values come from an independent implementation of NIST SP 800-90A section 10.1.2 (HMAC_DRBG, SHA-256)
// written in Python with the standard library's hmac module, using the same inputs.
describe('HmacDrbg', () => {
  it('matches the reference implementation, including additional input and reseed', () => {
    const d = new HmacDrbg(Buffer.concat([bytes(0, 32), bytes(32, 16)]), Buffer.from('gp-rng'));
    expect(hex(d.generate(64))).toBe('a7a4c1921d11bd3f6e4cad87d36aec631e8cbfed5482d6bc4f467d464c9902c75ee42ecd018b5452173ae6683f3bcbb0894cedaa6f52d42a8402663796af0e8f');
    expect(hex(d.generate(33, Buffer.from('extra-input')))).toBe('46b54dd9498f5c33ceb989ab0f1414d2e0a7d8414f83b5e67b1ac8020b76d5624c');
    d.reseed(bytes(100, 32));
    expect(hex(d.generate(16))).toBe('dcd8bdc4aee48de20a760a2218793dab');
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
});

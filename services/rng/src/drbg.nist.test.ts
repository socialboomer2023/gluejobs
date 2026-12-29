/**
 * NIST CAVP known-answer vectors for HMAC_DRBG (SHA-256, no prediction resistance); provenance: ../test-vectors/README.md.
 *
 * NOT covered by these vectors: the reseed path (reseed, additional input on reseed) and personalization strings. Those are
 * checked in drbg.test.ts against ../test-vectors/hmac_drbg_reference.py.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HmacDrbg } from './drbg';

interface Vector { name: string; entropy: string; nonce: string; pers: string | null; add: Array<string | null>; expected: string }

const vectors = JSON.parse(readFileSync(join(__dirname, '../test-vectors/hmac-drbg-sha256-nist.json'), 'utf8')) as Vector[];
const fromHex = (h: string | null): Buffer => Buffer.from(h ?? '', 'hex');

/** Output of the last generate call, as the CAVP procedure prescribes. */
function lastOutput(v: Vector, nonce = fromHex(v.nonce)): string {
  const drbg = new HmacDrbg(Buffer.concat([fromHex(v.entropy), nonce]), fromHex(v.pers));
  let last = '';
  for (const add of v.add) last = drbg.generate(v.expected.length / 2, fromHex(add)).toString('hex');
  return last;
}

describe('HmacDrbg against the NIST CAVP vectors', () => {
  it('the fixture is complete: 30 vectors, 15 with additional input, 128 expected bytes each', () => {
    expect(vectors).toHaveLength(30);
    expect(new Set(vectors.map((v) => v.name)).size).toBe(30);
    expect(vectors.filter((v) => v.add.every((a) => a !== null))).toHaveLength(15);
    expect(vectors.filter((v) => v.add.every((a) => a === null))).toHaveLength(15);
    for (const v of vectors) {
      expect(v.add).toHaveLength(2);
      expect(v.pers).toBeNull();
      expect(v.entropy).toMatch(/^[0-9a-f]{64}$/);
      expect(v.nonce).toMatch(/^[0-9a-f]{32}$/);
      expect(v.expected).toMatch(/^[0-9a-f]{256}$/);
    }
  });

  it.each(vectors)('vector $name', (v) => {
    expect(lastOutput(v)).toBe(v.expected);
  });

  it('negative control: vector 0 fails when one bit of the nonce is flipped', () => {
    const v = vectors[0]!;
    const nonce = fromHex(v.nonce);
    nonce[0]! ^= 1;
    expect(lastOutput(v, nonce)).not.toBe(v.expected);
  });
});

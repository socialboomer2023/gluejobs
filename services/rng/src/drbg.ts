import { createHmac } from 'node:crypto';

/** NIST SP 800-90A limit for HMAC_DRBG with SHA-256: 2^19 bits per request. */
export const MAX_BYTES_PER_REQUEST = 65_536;
export const MIN_SEED_BYTES = 32;
/** NIST SP 800-90A allows up to 2^48 generate requests between reseeds for HMAC_DRBG. */
export const MAX_RESEED_INTERVAL = 2 ** 48;

const hmac = (key: Uint8Array, ...parts: Uint8Array[]): Buffer => {
  const h = createHmac('sha256', key);
  for (const p of parts) h.update(p);
  return h.digest();
};

/**
 * HMAC_DRBG (SHA-256) per NIST SP 800-90A section 10.1.2, without prediction resistance: the caller reseeds on a schedule.
 * The seed is the entropy input, nonce and personalization concatenated; it must hold at least 32 bytes.
 * State (K, V) never leaves this object and is never logged.
 *
 * Reseed interval semantics: the internal counter starts at 1 after (re)seeding and is incremented by every successful
 * `generate`; `generate` is refused once the counter reaches `reseedInterval`. So an interval of N allows exactly N-1
 * generate calls after each (re)seed (an interval of 1 allows none). `reseedInterval` must be an integer in [1, 2^48].
 * A rejected call (bad size, reseed required) changes no state.
 */
export class HmacDrbg {
  private k: Buffer = Buffer.alloc(32, 0x00);
  private v: Buffer = Buffer.alloc(32, 0x01);
  private counter = 1;

  constructor(seedMaterial: Uint8Array, personalization: Uint8Array = new Uint8Array(), private readonly reseedInterval = 2 ** 32) {
    if (!Number.isInteger(reseedInterval) || reseedInterval < 1 || reseedInterval > MAX_RESEED_INTERVAL) {
      throw new RangeError(`reseedInterval must be an integer in [1, 2^48], got ${reseedInterval}`);
    }
    if (seedMaterial.length < MIN_SEED_BYTES) throw new Error(`seed material must be at least ${MIN_SEED_BYTES} bytes`);
    this.update(Buffer.concat([seedMaterial, personalization]));
  }

  private update(provided: Uint8Array): void {
    this.k = hmac(this.k, this.v, Uint8Array.of(0x00), provided);
    this.v = hmac(this.k, this.v);
    if (provided.length === 0) return;
    this.k = hmac(this.k, this.v, Uint8Array.of(0x01), provided);
    this.v = hmac(this.k, this.v);
  }

  reseed(seedMaterial: Uint8Array, additional: Uint8Array = new Uint8Array()): void {
    if (seedMaterial.length < MIN_SEED_BYTES) throw new Error(`seed material must be at least ${MIN_SEED_BYTES} bytes`);
    this.update(Buffer.concat([seedMaterial, additional]));
    this.counter = 1;
  }

  get needsReseed(): boolean {
    return this.counter >= this.reseedInterval;
  }

  generate(nBytes: number, additional: Uint8Array = new Uint8Array()): Buffer {
    if (!Number.isInteger(nBytes) || nBytes <= 0) throw new Error('request size must be a positive integer');
    if (nBytes > MAX_BYTES_PER_REQUEST) throw new Error('request too large for one generate call');
    if (this.counter >= this.reseedInterval) throw new Error('reseed required');
    if (additional.length > 0) this.update(additional);
    const out: Buffer[] = [];
    let produced = 0;
    while (produced < nBytes) {
      this.v = hmac(this.k, this.v);
      out.push(this.v);
      produced += this.v.length;
    }
    this.update(additional);
    this.counter += 1;
    return Buffer.concat(out).subarray(0, nBytes);
  }
}

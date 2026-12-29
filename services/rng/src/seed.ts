import { randomBytes } from 'node:crypto';

/** Where entropy comes from. A KMS- or HSM-backed source plugs in here once the cloud is chosen. */
export interface SeedSource {
  getSeed(nBytes: number): Promise<Uint8Array>;
}

/** Operating-system entropy (getrandom / /dev/urandom). */
export class OsEntropySeedSource implements SeedSource {
  async getSeed(nBytes: number): Promise<Uint8Array> {
    return randomBytes(nBytes);
  }
}

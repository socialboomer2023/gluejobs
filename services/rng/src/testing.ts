import { createHash } from 'node:crypto';
import type { SeedSource } from './seed';

/** Deterministic seeds for tests and simulations only: seed number n of a source with label L is SHA-512(L || n). */
export class DeterministicSeedSource implements SeedSource {
  private n = 0;
  constructor(private readonly label: string) {}
  async getSeed(nBytes: number): Promise<Uint8Array> {
    const out = Buffer.alloc(nBytes);
    let filled = 0;
    let block = 0;
    const idx = this.n++;
    while (filled < nBytes) {
      const h = createHash('sha512').update(`${this.label}:${idx}:${block++}`).digest();
      h.copy(out, filled, 0, Math.min(h.length, nBytes - filled));
      filled += h.length;
    }
    return out;
  }
}

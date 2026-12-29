import { createHash } from 'node:crypto';
import type { SeedSource } from './seed';

/**
 * Deterministic seeds for tests and simulations ONLY: seed number n of a source with label L is SHA-512(L || n).
 * The output is fully predictable from the label, so using it in production would void every fairness guarantee.
 * It carries `testOnly`, and RngEngine.create throws when given it while NODE_ENV is 'production'.
 */
export class DeterministicSeedSource implements SeedSource {
  readonly testOnly = true as const;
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

/** Seal key number n for tests ONLY: SHA-256('test-seal-key-n'), so that it passes the checks of the draw service. */
export const testSealKey = (n = 1): Buffer => createHash('sha256').update(`test-seal-key-${n}`).digest();

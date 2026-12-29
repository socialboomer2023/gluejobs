/**
 * Writes output of the real generator to stdout, for external test programs. For validation only.
 *
 *   npx tsx services/rng/scripts/export-random.ts <count> <seed> [bytes|wheel]
 *
 * <seed>: `os` for operating-system entropy, anything else is the label of a DeterministicSeedSource (reproducible).
 * `bytes` (default): <count> raw bytes. `wheel`: <count> draws of int(0, 36), one byte per draw.
 */
import { once } from 'node:events';
import { RngEngine } from '../src/engine';
import { OsEntropySeedSource } from '../src/seed';
import { DeterministicSeedSource } from '../src/testing';

const CHUNK = 65_536;

async function main(): Promise<void> {
  const [countArg, seed, mode = 'bytes'] = process.argv.slice(2);
  const count = Number(countArg);
  if (!Number.isSafeInteger(count) || count < 1 || !seed || !['bytes', 'wheel'].includes(mode)) {
    throw new Error('usage: export-random.ts <count> <seed label | os> [bytes|wheel]');
  }
  const engine = await RngEngine.create({ seedSource: seed === 'os' ? new OsEntropySeedSource() : new DeterministicSeedSource(seed) });
  for (let left = count; left > 0; left -= CHUNK) {
    const n = Math.min(left, CHUNK);
    const chunk = mode === 'bytes' ? await engine.bytes(n) : Buffer.alloc(n);
    if (mode === 'wheel') for (let i = 0; i < n; i++) chunk[i] = await engine.int(0, 36);
    if (!process.stdout.write(chunk)) await once(process.stdout, 'drain');
  }
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exitCode = 1;
});

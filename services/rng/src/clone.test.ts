import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDatabase, type TestDatabase } from '@gp/db';
import { rngMigrations } from './migrations';
import { testSealKey } from './testing';

/** What a virtual machine restored from a snapshot has in common with its twin. `bytes` undefined: real randomness. */
const machine = vi.hoisted(() => ({ bytes: undefined as Buffer | undefined, hostname: 'twin' }));
vi.mock('node:crypto', async (original) => {
  const real = await original<typeof import('node:crypto')>();
  return { ...real, randomBytes: (n: number) => (machine.bytes ? Buffer.from(machine.bytes.subarray(0, n)) : real.randomBytes(n)) };
});
vi.mock('node:os', async (original) => ({ ...(await original<typeof import('node:os')>()), hostname: () => machine.hostname }));

const ROUNDS = 20;
const sealKey = testSealKey(5);
const pid = process.pid;
let db: TestDatabase;
beforeAll(async () => { db = await createTestDatabase('rng_clone', [rngMigrations]); });
beforeEach(() => { machine.bytes = undefined; });
afterAll(async () => { machine.bytes = undefined; await db?.drop(); });

const log = async () => (await db.pool.query('select event_id, commitment from reseed_log order by id')).rows as { event_id: string; commitment: string }[];

/** Starts a service in a fresh copy of the modules, i.e. a new process, with the given process identity. */
async function start(process_: { pid: number; startedAt: bigint }, seed: 'os' | string) {
  vi.resetModules();
  const clock = vi.spyOn(process.hrtime, 'bigint').mockReturnValue(process_.startedAt);
  Object.defineProperty(process, 'pid', { value: process_.pid, configurable: true });
  try {
    const { createDrawService, DeterministicSeedSource, OsEntropySeedSource } = await import('./index');
    return await createDrawService({ pool: db.pool, sealKey, seedSource: seed === 'os' ? new OsEntropySeedSource() : new DeterministicSeedSource(seed) });
  } finally {
    clock.mockRestore();
    Object.defineProperty(process, 'pid', { value: pid, configurable: true });
  }
}
const nextBytes = () => { machine.bytes = undefined; return import('node:crypto').then((c) => c.randomBytes(64)); };

describe('two machines with the same random number state', () => {
  it('same process state, different seeds: the second is refused, because its seed is not the recorded one', async () => {
    for (let i = 0; i < ROUNDS; i++) {
      machine.bytes = await nextBytes();
      const before = (await log()).length;
      const first = await start({ pid: 7, startedAt: 1n }, `diff-${i}-a`);
      await expect(start({ pid: 7, startedAt: 1n }, `diff-${i}-b`)).rejects.toMatchObject({ name: 'EngineFailureError', kind: 'seed_reuse' });
      expect(await log()).toHaveLength(before + 1);
      await first.shutdown();
    }
  });

  it('identical seeds: the second is refused as seed reuse, whether or not the event ids collide', async () => {
    for (let i = 0; i < ROUNDS; i++) {
      machine.bytes = await nextBytes();
      const before = (await log()).length;
      const first = await start({ pid: 7, startedAt: 1n }, 'os');
      for (const from = Date.now(); Date.now() <= from;) await new Promise((ok) => { setTimeout(ok, 1); }); // the clocks of the twins differ
      await expect(start({ pid: i % 2 ? 7 : 8, startedAt: 1n }, 'os')).rejects.toMatchObject({ name: 'EngineFailureError', kind: 'seed_reuse' });
      expect(await log()).toHaveLength(before + 1);
      await first.shutdown();
    }
  });

  it('a different pid, start time or host name is enough for another event id, so both seeds are recorded', async () => {
    for (let i = 0; i < ROUNDS; i++) {
      machine.bytes = await nextBytes();
      const before = (await log()).length;
      const first = await start({ pid: 7, startedAt: 1n }, `ok-${i}-a`);
      const others = [];
      others.push(await start({ pid: 8, startedAt: 1n }, `ok-${i}-b`));
      others.push(await start({ pid: 7, startedAt: 2n }, `ok-${i}-c`));
      machine.hostname = 'other';
      others.push(await start({ pid: 7, startedAt: 1n }, `ok-${i}-d`).finally(() => { machine.hostname = 'twin'; }));
      const added = (await log()).slice(before);
      expect(new Set(added.map((r) => r.event_id)).size).toBe(4);
      expect(new Set(added.map((r) => r.commitment)).size).toBe(4);
      for (const s of [first, ...others]) await s.shutdown();
    }
  });
});

import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { RngEngine, type ReseedEvent } from './engine';
import { OsEntropySeedSource } from './seed';
import { DeterministicSeedSource } from './testing';

describe('RngEngine', () => {
  it('is reproducible from the same seed source and different for another', async () => {
    const draws = async (label: string) => {
      const e = await RngEngine.create({ seedSource: new DeterministicSeedSource(label) });
      return [await e.int(0, 36), await e.int(0, 36), await e.shuffle(10), await e.weighted([1, 2, 3]), (await e.bytes(8)).toString('hex')];
    };
    expect(await draws('a')).toEqual(await draws('a'));
    expect(await draws('a')).not.toEqual(await draws('b'));
  });

  it('reports every reseed with a commitment that is a hash, never the seed', async () => {
    const events: ReseedEvent[] = [];
    const src = new DeterministicSeedSource('c');
    const e = await RngEngine.create({ seedSource: src, reseedEveryOps: 3, onReseed: (ev) => { events.push(ev); } });
    for (let i = 0; i < 7; i++) await e.int(0, 9);
    expect(events.map((x) => x.reason)).toEqual(['init', 'schedule', 'schedule']);
    for (const ev of events) {
      expect(ev.commitment).toMatch(/^[0-9a-f]{64}$/);
    }
    const firstSeed = await new DeterministicSeedSource('c').getSeed(48);
    expect(events[0]!.commitment).toBe(createHash('sha256').update(firstSeed).digest('hex'));
    expect(events[0]!.commitment).not.toContain(Buffer.from(firstSeed).toString('hex').slice(0, 16));
    expect(new Set(events.map((x) => x.commitment)).size).toBe(3);
  });

  it('reseeds on demand', async () => {
    const reasons: string[] = [];
    const e = await RngEngine.create({ seedSource: new DeterministicSeedSource('d'), onReseed: (ev) => { reasons.push(ev.reason); } });
    await e.reseed();
    expect(reasons).toEqual(['init', 'manual']);
  });

  it('serialises concurrent draws so each gets distinct output', async () => {
    const e = await RngEngine.create({ seedSource: new DeterministicSeedSource('e') });
    const out = await Promise.all(Array.from({ length: 50 }, () => e.bytes(16)));
    expect(new Set(out.map((b) => b.toString('hex'))).size).toBe(50);
  });

  it('refuses to run after a failed reseed instead of falling back to weaker randomness', async () => {
    let calls = 0;
    const flaky = { getSeed: async (n: number) => { if (++calls > 1) throw new Error('entropy source down'); return new Uint8Array(n).fill(7); } };
    const e = await RngEngine.create({ seedSource: flaky, reseedEveryOps: 1 });
    await e.int(0, 9);
    await expect(e.int(0, 9)).rejects.toThrow('entropy source down');
    await expect(e.int(0, 9)).rejects.toThrow('entropy source down');
  });

  it('works with real OS entropy', async () => {
    const e = await RngEngine.create({ seedSource: new OsEntropySeedSource() });
    const v = await e.int(1, 6);
    expect(v).toBeGreaterThanOrEqual(1);
    expect(v).toBeLessThanOrEqual(6);
  });

  it('validates its options', async () => {
    await expect(RngEngine.create({ seedSource: new OsEntropySeedSource(), reseedEveryOps: 0 })).rejects.toThrow(/reseedEveryOps/);
  });
});

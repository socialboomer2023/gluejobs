import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { EngineFailureError, RngEngine, type ReseedEvent } from './engine';
import { OsEntropySeedSource, type SeedSource } from './seed';
import { DeterministicSeedSource } from './testing';

/** The operation must reject with the typed engine failure, carrying the expected message. */
const expectFailure = async (p: Promise<unknown>, message: string | RegExp): Promise<EngineFailureError> => {
  const e = await p.then(() => undefined, (x: unknown) => x);
  expect(e).toBeInstanceOf(EngineFailureError);
  expect(() => { throw e; }).toThrow(message);
  return e as EngineFailureError;
};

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
    const good = new DeterministicSeedSource('flaky');
    const flaky = { getSeed: async (n: number) => { if (++calls > 1) throw new Error('entropy source down'); return good.getSeed(n); } };
    const e = await RngEngine.create({ seedSource: flaky, reseedEveryOps: 1 });
    await e.int(0, 9);
    await expectFailure(e.int(0, 9), 'seed source failed: entropy source down');
    await expectFailure(e.int(0, 9), 'seed source failed: entropy source down');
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

const goodSeed = (label: string, i: number) => new DeterministicSeedSource(`${label}`).getSeed(48).then(async (first) => {
  if (i === 0) return first;
  const src = new DeterministicSeedSource(label);
  let last = first;
  for (let k = 0; k <= i; k++) last = await src.getSeed(48);
  return last;
});
/** Source that returns the scripted values in order (a function entry is invoked and may throw). */
const scripted = (items: Array<unknown | (() => unknown)>): SeedSource => {
  let i = 0;
  return { getSeed: async () => { const it = items[Math.min(i++, items.length - 1)]; return (typeof it === 'function' ? (it as () => unknown)() : it) as Uint8Array; } };
};
const pattern = (vals: number[], n = 48) => Uint8Array.from({ length: n }, (_, i) => vals[i % vals.length]!);

describe('RngEngine seed health checks', () => {
  const bad: Array<[string, unknown, RegExp]> = [
    ['48 zero bytes', new Uint8Array(48), /constant/],
    ['all 0xFF', new Uint8Array(48).fill(0xff), /constant/],
    ['two distinct values', pattern([1, 2]), /distinct/],
    ['seven distinct values', pattern([1, 2, 3, 4, 5, 6, 7]), /7 distinct/],
    ['47 bytes', Uint8Array.from({ length: 47 }, (_, i) => i), /47 bytes/],
    ['49 bytes', Uint8Array.from({ length: 49 }, (_, i) => i), /49 bytes/],
    ['100 bytes', Uint8Array.from({ length: 100 }, (_, i) => i), /100 bytes/],
    ['undefined', undefined, /undefined/],
    ['null', null, /null/],
    ['a string', 'x'.repeat(48), /string/],
    ['a plain array', Array.from({ length: 48 }, (_, i) => i), /object/],
  ];

  it.each(bad)('rejects %s at init', async (_n, seed, msg) => {
    await expectFailure(RngEngine.create({ seedSource: scripted([seed]) }), msg);
  });

  it('accepts exactly eight distinct values', async () => {
    const e = await RngEngine.create({ seedSource: scripted([pattern([1, 2, 3, 4, 5, 6, 7, 8])]) });
    expect(await e.int(1, 6)).toBeGreaterThan(0);
  });

  it.each(bad)('fails closed on a reseed returning %s', async (_n, seed, msg) => {
    const e = await RngEngine.create({ seedSource: scripted([await goodSeed('h', 0), seed]) });
    await e.int(0, 9);
    await expectFailure(e.reseed(), msg);
    await expectFailure(e.int(0, 9), msg);
    await expectFailure(e.bytes(4), msg);
    await expectFailure(e.reseed(), msg);
  });

  it('fails closed on a scheduled reseed with a bad seed', async () => {
    const e = await RngEngine.create({ seedSource: scripted([await goodSeed('h', 0), new Uint8Array(48)]), reseedEveryOps: 1 });
    await e.int(0, 9);
    await expectFailure(e.int(0, 9), /constant/);
    await expectFailure(e.int(0, 9), /constant/);
  });

  it('rejects a reseed identical to the previous seed', async () => {
    const s = await goodSeed('same', 0);
    const e = await RngEngine.create({ seedSource: scripted([s, Uint8Array.from(s)]) });
    expect((await expectFailure(e.reseed(), /identical to the previous/)).kind).toBe('seed_health');
    await expectFailure(e.int(0, 9), /identical to the previous/);
  });

  it('wraps a throwing source, keeps the cause, and fails closed', async () => {
    const boom = new Error('hsm offline');
    await expectFailure(RngEngine.create({ seedSource: scripted([() => { throw boom; }]) }), 'seed source failed: hsm offline');
    const e = await RngEngine.create({ seedSource: scripted([await goodSeed('t', 0), () => { throw boom; }]) });
    const err = await e.reseed().catch((x: unknown) => x) as Error;
    expect(err.message).toBe('seed source failed: hsm offline');
    expect(err.cause).toBe(boom);
    expect(err).toMatchObject({ name: 'EngineFailureError', kind: 'seed_source' });
    await expectFailure(e.int(0, 1), 'seed source failed: hsm offline');
  });

  it('accepts seeds from the deterministic and OS sources', async () => {
    await expect(RngEngine.create({ seedSource: new DeterministicSeedSource('ok') })).resolves.toBeDefined();
    for (let i = 0; i < 20; i++) await expect(RngEngine.create({ seedSource: new OsEntropySeedSource() })).resolves.toBeDefined();
  });

  it('does not touch the DRBG when a reseed is rejected (state equals a twin that never saw it)', async () => {
    const s0 = await goodSeed('st', 0);
    const events: string[] = [];
    const a = await RngEngine.create({ seedSource: scripted([s0, pattern([9])]), onReseed: (e) => { events.push(e.reason); } });
    const twin = await RngEngine.create({ seedSource: scripted([Uint8Array.from(s0)]) });
    const before = (await a.bytes(8)).toString('hex');
    expect(before).toBe((await twin.bytes(8)).toString('hex'));
    await expectFailure(a.reseed(), /distinct|constant/);
    // internal DRBG of a: next generate must equal twin's next output
    const internal = (a as unknown as { drbg: { generate(n: number): Buffer } }).drbg;
    expect(internal.generate(16).toString('hex')).toBe((await twin.bytes(16)).toString('hex'));
    expect(events).toEqual(['init']);
  });

  it('zeroes its own copy of the seed but not the caller\'s array', async () => {
    const s = await goodSeed('z', 0);
    const copy = Uint8Array.from(s);
    await RngEngine.create({ seedSource: scripted([s]) });
    expect(Buffer.from(s).equals(Buffer.from(copy))).toBe(true);
  });
});

describe('RngEngine test-only seed guard', () => {
  const orig = process.env.NODE_ENV;
  afterEach(() => { if (orig === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = orig; });

  it('refuses a testOnly source in production', async () => {
    process.env.NODE_ENV = 'production';
    expect(new DeterministicSeedSource('p').testOnly).toBe(true);
    await expect(RngEngine.create({ seedSource: new DeterministicSeedSource('p') })).rejects.toThrow(/test-only/);
    await expect(RngEngine.create({ seedSource: new OsEntropySeedSource() })).resolves.toBeDefined();
  });

  it('allows it in test and development', async () => {
    for (const env of ['test', 'development']) {
      process.env.NODE_ENV = env;
      await expect(RngEngine.create({ seedSource: new DeterministicSeedSource('p') })).resolves.toBeDefined();
    }
    expect(new OsEntropySeedSource()).not.toHaveProperty('testOnly');
  });
});

describe('RngEngine edge cases', () => {
  const mk = (label: string, extra: Partial<Parameters<typeof RngEngine.create>[0]> = {}) => RngEngine.create({ seedSource: new DeterministicSeedSource(label), ...extra });

  it('rejects bytes() above 1 MiB with a RangeError before consuming randomness', async () => {
    const a = await mk('cap');
    const b = await mk('cap');
    await expect(a.bytes(1_048_577)).rejects.toBeInstanceOf(RangeError);
    expect(await a.bytes(1_048_576)).toHaveLength(1_048_576);
    await b.bytes(1_048_576);
    expect(await a.bytes(8)).toEqual(await b.bytes(8));
  });

  it('large bytes() equal a twin reading in pieces', async () => {
    for (const n of [65_537, 200_000]) {
      const a = await mk('big');
      const b = await mk('big');
      const whole = await a.bytes(n);
      const parts: Buffer[] = [];
      for (let left = n; left > 0; left -= 65_536) parts.push(await b.bytes(Math.min(left, 65_536)));
      expect(whole.equals(Buffer.concat(parts))).toBe(true);
    }
  });

  it('invalid requests do not consume reseed budget (reseeds before ops 4 and 7)', async () => {
    const log: string[] = [];
    const e = await mk('sched', { reseedEveryOps: 3, onReseed: (ev) => { log.push(ev.reason); } });
    const mark = () => log.length;
    const reseedsAfter: number[] = [];
    for (let op = 1; op <= 7; op++) {
      // invalid ops placed between valid ones, but never at an exhausted budget boundary
      if (op === 2) await expect(e.int(5, 1)).rejects.toBeInstanceOf(RangeError);
      if (op === 3) { await expect(e.shuffle(0)).rejects.toBeInstanceOf(RangeError); await expect(e.bytes(0)).rejects.toBeInstanceOf(RangeError); }
      if (op === 5) await expect(e.weighted([])).rejects.toBeInstanceOf(RangeError);
      const before = mark();
      await e.below(10);
      reseedsAfter.push(mark() - before);
    }
    expect(reseedsAfter).toEqual([0, 0, 0, 1, 0, 0, 1]);
    expect(log).toEqual(['init', 'schedule', 'schedule']);
  });

  it('a rejected op does not poison the queue or alter later output', async () => {
    const a = await mk('poison');
    const b = await mk('poison');
    const [r1, r2, r3] = await Promise.allSettled([a.int(0, 9), a.int(9, 0), a.int(0, 9)]);
    expect(r2!.status).toBe('rejected');
    expect([r1, r3].map((r) => (r as PromiseFulfilledResult<number>).value)).toEqual([await b.int(0, 9), await b.int(0, 9)]);
  });

  it('is deterministic under 500 concurrent mixed ops, including error messages', async () => {
    const settle = (p: Promise<unknown>) => p.then((v) => ({ v }), (e: Error) => ({ err: e.message }));
    const a = await mk('conc', { reseedEveryOps: 7 });
    const concurrent = await Promise.all(Array.from({ length: 500 }, (_, i) => settle(ops1(a, i))));
    const b = await mk('conc', { reseedEveryOps: 7 });
    const sequential = [];
    for (let i = 0; i < 500; i++) sequential.push(await settle(ops1(b, i)));
    expect(sequential).toEqual(concurrent);
    expect(concurrent.some((r) => 'err' in r)).toBe(true);
    expect(concurrent.some((r) => 'v' in r)).toBe(true);
  });

  it('becomes unusable when onReseed throws after a scheduled reseed', async () => {
    let n = 0;
    const e = await mk('hook', { reseedEveryOps: 1, onReseed: () => { if (++n === 2) throw new Error('persist failed'); } });
    await e.int(0, 9);
    await expectFailure(e.int(0, 9), 'persist failed');
    await expectFailure(e.int(0, 9), 'persist failed');
    const err = await expectFailure(e.reseed(), 'persist failed');
    expect(err).toMatchObject({ kind: 'reseed_hook', cause: { message: 'persist failed' } });
  });

  it('rejects create() when onReseed throws during init', async () => {
    await expectFailure(mk('hook2', { onReseed: () => { throw new Error('no persist'); } }), 'no persist');
    await expectFailure(mk('hook3', { onReseed: async () => { throw new Error('async no persist'); } }), 'async no persist');
  });

  it('never leaves an unhandled rejection after a failed reseed followed by more ops', async () => {
    const seen: unknown[] = [];
    const h = (r: unknown) => { seen.push(r); };
    process.on('unhandledRejection', h);
    try {
      const e = await RngEngine.create({ seedSource: scripted([await goodSeed('u', 0), () => { throw new Error('down'); }]) });
      const p = e.reseed();
      await expectFailure(p, 'down');
      await expectFailure(e.int(0, 1), 'down');
      await expectFailure(e.reseed(), 'down');
      await new Promise((r) => setTimeout(r, 20));
      await e.bytes(1).catch(() => undefined);
      await new Promise((r) => setImmediate(r));
      expect(seen).toEqual([]);
      expect(await (e as unknown as { tail: Promise<unknown> }).tail).toBeUndefined();
    } finally { process.off('unhandledRejection', h); }
  });
});

function ops1(e: RngEngine, i: number): Promise<unknown> {
  switch (i % 6) {
    case 0: return e.int(0, 1000);
    case 1: return e.shuffle(1 + (i % 20));
    case 2: return e.weighted([1, 2, 3 + (i % 5)]);
    case 3: return e.bytes(1 + (i % 50)).then((b) => b.toString('hex'));
    case 4: return e.int(10, i % 7);
    default: return e.shuffle(i % 3 === 0 ? 0 : 5);
  }
}

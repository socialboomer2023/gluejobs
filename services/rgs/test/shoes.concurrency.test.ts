import { afterAll, beforeAll, expect, it } from 'vitest';
import { until } from '@gp/broker/testing';
import { createTransportPool, withTx, type Pool } from '@gp/db';
import { PlatformError } from '@gp/contracts';
import type { RgsService } from '../src/index';
import { Kit } from './kit';

let k: Kit;
const pools: Pool[] = [];
/** Two instances, each with its own connections. */
let instances: RgsService[] = [];
beforeAll(async () => {
  k = await Kit.create('rgs_sconc');
  instances = [0, 1].map(() => { const pool = createTransportPool(k.db.url, { onError: () => undefined, connectionTimeoutMs: 15_000 }); pools.push(pool); return k.engine({ pool }); });
});
afterAll(async () => { await Promise.all(pools.map((p) => p.end())); await k?.stop(); });

const reasonOf = (r: PromiseSettledResult<unknown>) => (r.status === 'fulfilled' ? 'done' : r.reason instanceof PlatformError ? String(r.reason.detail.reason ?? r.reason.detail.rule ?? r.reason.code) : String(r.reason));
/** PostgreSQL counts them for each database. */
const deadlocks = async () => { await k.query('select pg_stat_force_next_flush()'); return Number((await k.query('select deadlocks from pg_stat_database where datname = current_database()'))[0].deadlocks); };
const ready = async (key: string) => { const { tableId, shoeId } = await k.shoeTable(key); await k.service.advancer.advance(shoeId); return { tableId, roundId: await k.nextRound(tableId) }; };

it('one bet sent 60 times at once through two instances is one bet', async () => {
  const { roundId } = await ready(await k.baccarat());
  const p = k.player(1_000n);
  const results = await Promise.allSettled(Array.from({ length: 60 }, (_, i) => instances[i % 2]!.bets.place({ roundId, playerId: p, betKey: 'same', currency: 'USD', amount: 200n, selection: { type: 'banker' } })));
  expect(new Set(results.map(reasonOf))).toEqual(new Set(['done']));
  expect(new Set(results.map((r) => (r as PromiseFulfilledResult<any>).value.betId)).size).toBe(1);
  expect(await k.query('select count(*)::int as n from bets where round_id = $1', [roundId])).toEqual([{ n: 1 }]);
  expect(k.wallet.balance(`player:${p}:cash`)).toBe(800n);
});

it('150 players at once against the cap: exactly as many as fit, and one player cannot pass the limit of a place', async () => {
  const { roundId } = await ready(await k.baccarat({}, { currencies: { USD: { exposureCap: '9000', limits: { default: { min: '20', max: '300' } } } } }));
  // A tie can cost 900 for a stake of 100: ten of them.
  const all = await Promise.allSettled(Array.from({ length: 150 }, (_, i) => instances[i % 2]!.bets.place({ roundId, playerId: k.player(), betKey: 'b', currency: 'USD', amount: 100n, selection: { type: 'tie' } })));
  expect(all.map(reasonOf).filter((r) => r === 'done')).toHaveLength(10);
  expect(new Set(all.map(reasonOf))).toEqual(new Set(['done', 'exposure_limit']));
  expect(await k.liability(roundId)).toBe(9_000n);
  const { roundId: other } = await ready(await k.baccarat({}, { currencies: { USD: { exposureCap: '900000', limits: { default: { min: '20', max: '300' } } } } }));
  const p = k.player();
  const own = await Promise.allSettled(Array.from({ length: 30 }, (_, i) => instances[i % 2]!.bets.place({ roundId: other, playerId: p, betKey: `b${i}`, currency: 'USD', amount: 100n, selection: { type: 'player' } })));
  expect(own.map(reasonOf).filter((r) => r === 'done')).toHaveLength(3);
  expect(new Set(own.map(reasonOf))).toEqual(new Set(['done', 'bet_max']));
});

it('the next round can open while the round that drew the shoe is being worked on: neither waits for the other in a circle', async () => {
  const key = await k.baccarat();
  const { tableId, shoeId } = await k.shoeTable(key);
  await k.service.advancer.advance(shoeId);
  const before = await deadlocks();
  const touch = 'update rounds set attempts = attempts where round_id = $1';
  let opening!: Promise<string>;
  await withTx(k.db.pool, async (c) => {
    await c.query('select 1 from rounds where round_id = $1 for update', [shoeId]);
    await c.query(touch, [shoeId]);
    opening = k.nextRound(tableId);
    await until(async () => (await k.query(`select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`)).length > 0, 'the next round to wait for the shoe');
    await c.query(touch, [shoeId]);
  });
  expect((await k.service.rounds.get(await opening)).shoe).toMatchObject({ roundId: shoeId, preparing: false });
  expect(k.failures).toEqual([]);
  expect(await deadlocks()).toBe(before);
});

it('tables with short shoes, two instances, all workers at once: no card twice, none left out, no deadlock, and every stake is accounted for', async () => {
  await k.query(`update tables set status = 'closed' where mode = 'live'`);
  const before = await deadlocks();
  const key = await k.baccarat({ cutCard: 14 });
  const tables = Array.from({ length: 3 }, (_, i) => `busy-${i}`);
  for (const tableId of tables) await k.service.tables.create({ tableId, configKey: key, mode: 'live', bettingWindowMs: 20_000, cadenceMs: 20_000, drawDeadlineMs: 60_000, actor: 't' });
  const players = Array.from({ length: 6 }, () => k.player(10_000_000n));
  k.failures.length = 0;
  let going = true;
  const finished = async () => Number((await k.query(`select count(*) as n from rounds where table_id = any($1) and state = 'SETTLED' and shoe_round_id <> round_id`, [tables]))[0].n);
  const loop = async (work: () => Promise<unknown>) => { while (going) await work(); };
  const placed = new Set<string>();
  const workers = [
    ...instances.flatMap((s) => [loop(() => s.rounds.openDue()), loop(() => s.advancer.lockDue()), loop(() => s.advancer.runDue(undefined, undefined, 'draw')), loop(() => s.advancer.runDue(undefined, undefined, 'close'))]),
    ...players.map((playerId, i) => loop(async () => {
      const r = await instances[i % 2]!.rounds.current(tables[i % 3]!);
      if (!r || r.state !== 'OPEN' || r.shoe!.preparing) return void (await new Promise((ok) => setTimeout(ok, 5)));
      const b = await instances[(i + 1) % 2]!.bets.place({ roundId: r.roundId, playerId, betKey: 'b', currency: 'USD', amount: 100n, selection: { type: ['player', 'banker', 'tie'][i % 3] } }).catch((e) => { if (e.code !== 'INVALID_STATE') throw e; return null; });
      if (b) placed.add(b.betId);
    })),
    loop(async () => { await new Promise((ok) => setTimeout(ok, 40)); k.skewMs += 4_000; }),
  ];
  try { await until(async () => (await finished()) >= 60, 'sixty rounds', 60_000); } finally { going = false; await Promise.all(workers); }
  await k.query(`update tables set status = 'closed' where table_id = any($1)`, [tables]);
  k.skewMs += 120_000;
  for (let i = 0; i < 20 && (await k.query('select 1 from rounds where table_id = any($1) and finished_at is null', [tables])).length > 0; i++) { await k.service.advancer.lockDue(); await k.service.advancer.runDue(200); k.skewMs += 31_000; }

  expect(k.failures).toEqual([]);
  expect(await deadlocks(), 'deadlocks that PostgreSQL has ended').toBe(before);
  const rounds = await k.query('select * from rounds where table_id = any($1) order by table_id, sequence', [tables]);
  const ends = new Map<string, number>();
  for (const r of rounds) {
    expect(r.state).toBe('SETTLED');
    if (r.shoe_round_id !== r.round_id) expect(r.shoe_start, 'where the round before it has ended').toBe(ends.get(r.shoe_round_id));
    ends.set(r.shoe_round_id, r.shoe_end);
    expect(await k.service.verifier.verifyRound(r.round_id), r.round_id).toMatchObject({ ok: true, problems: [] });
  }
  expect(ends.size, 'shoes').toBeGreaterThan(15);
  expect(k.rng.log.filter((d) => ends.has(d.roundId)), 'a shuffle and a salt for each').toHaveLength(ends.size * 2);
  const bets = await k.query('select * from bets where bet_id = any($1)', [[...placed]]);
  expect(placed.size).toBeGreaterThan(60);
  for (const p of players) expect([k.wallet.balance(`player:${p}:cash`), k.wallet.balance(`player:${p}:reserved`)]).toEqual([bets.filter((b) => b.player_id === p).reduce((a, b) => a + BigInt(b.payout) - BigInt(b.amount), 10_000_000n), 0n]);
  expect(k.wallet.total()).toBe(0n);
}, 120_000);

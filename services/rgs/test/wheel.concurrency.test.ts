import { afterAll, beforeAll, expect, it } from 'vitest';
import { until } from '@gp/broker/testing';
import { createTransportPool, type Pool } from '@gp/db';
import { PlatformError } from '@gp/contracts';
import { KINDS } from '@gp/game-money-wheel';
import type { RgsService } from '../src/index';
import { Kit } from './kit';

let k: Kit;
const pools: Pool[] = [];
/** Two instances, each with its own connections. */
let instances: RgsService[] = [];
beforeAll(async () => {
  k = await Kit.create('rgs_wconc');
  instances = [0, 1].map(() => { const pool = createTransportPool(k.db.url, { onError: () => undefined, connectionTimeoutMs: 15_000 }); pools.push(pool); return k.engine({ pool }); });
});
afterAll(async () => { await Promise.all(pools.map((p) => p.end())); await k?.stop(); });

const reasonOf = (r: PromiseSettledResult<unknown>) => (r.status === 'fulfilled' ? 'done' : r.reason instanceof PlatformError ? String(r.reason.detail.reason ?? r.reason.detail.rule ?? r.reason.code) : String(r.reason));
/** PostgreSQL counts them for each database. */
const deadlocks = async () => { await k.query('select pg_stat_force_next_flush()'); return Number((await k.query('select deadlocks from pg_stat_database where datname = current_database()'))[0].deadlocks); };

it('one bet sent 60 times at once is one bet, and 150 players at once do not pass the cap of the table', async () => {
  const { roundId } = await k.wheelTable(await k.wheel({}, {}, { exposureCap: '10000000' }));
  const p = k.player(1_000n);
  const same = await Promise.allSettled(Array.from({ length: 60 }, (_, i) => instances[i % 2]!.bets.place({ roundId, playerId: p, betKey: 'same', currency: 'USD', amount: 200n, selection: { type: 'number_1' } })));
  expect(new Set(same.map(reasonOf))).toEqual(new Set(['done']));
  expect(new Set(same.map((r) => (r as PromiseFulfilledResult<any>).value.betId)).size).toBe(1);
  expect(k.wallet.balance(`player:${p}:cash`)).toBe(800n);
  // 200 x 51 are gone. A stake of 100 on the grand wheel can cost the 1 000 000 that one player can win: nine more fit.
  const all = await Promise.allSettled(Array.from({ length: 150 }, (_, i) => instances[i % 2]!.bets.place({ roundId, playerId: k.player(), betKey: 'b', currency: 'USD', amount: 100n, selection: { type: 'grand_wheel' } })));
  expect(all.map(reasonOf).filter((r) => r === 'done')).toHaveLength(9);
  expect(new Set(all.map(reasonOf))).toEqual(new Set(['done', 'exposure_limit']));
  expect(await k.liability(roundId)).toBe(9_010_200n);
});

it('three wheels, two instances, all workers at once: every bonus is drawn once and after its wheel, no deadlock, and every stake is accounted for', async () => {
  await k.query(`update tables set status = 'closed' where mode = 'live'`);
  const before = await deadlocks();
  const key = await k.wheel({}, {}, { maxWin: '30000', limits: { default: { min: '10', max: '100' } } });
  const tables = Array.from({ length: 3 }, (_, i) => `busy-${i}`);
  for (const tableId of tables) await k.service.tables.create({ tableId, configKey: key, mode: 'live', bettingWindowMs: 20_000, cadenceMs: 20_000, drawDeadlineMs: 600_000, actor: 't' });
  const players = Array.from({ length: 6 }, () => k.player(10_000_000n));
  k.failures.length = 0;
  let going = true;
  const loop = async (work: () => Promise<unknown>) => { while (going) await work(); };
  const placed = new Set<string>();
  const count = async (where: string) => Number((await k.query(`select count(*) as n from rounds where table_id = any($1) and state = 'SETTLED' ${where}`, [tables]))[0].n);
  const workers = [
    ...instances.flatMap((s) => [loop(() => s.rounds.openDue()), loop(() => s.advancer.lockDue()), loop(() => s.advancer.runDue(undefined, undefined, 'draw')), loop(() => s.advancer.runDue(undefined, undefined, 'draw')), loop(() => s.advancer.runDue(undefined, undefined, 'close'))]),
    ...players.map((playerId, i) => loop(async () => {
      const r = await instances[i % 2]!.rounds.current(tables[i % 3]!);
      if (!r || r.state !== 'OPEN') return void (await new Promise((ok) => setTimeout(ok, 5)));
      const b = await instances[(i + 1) % 2]!.bets.place({ roundId: r.roundId, playerId, betKey: 'b', currency: 'USD', amount: 100n, selection: { type: KINDS[(r.sequence + i) % 8] } }).catch((e) => { if (e.code !== 'INVALID_STATE') throw e; return null; });
      if (b) placed.add(b.betId);
    })),
    loop(async () => { await new Promise((ok) => setTimeout(ok, 40)); k.skewMs += 4_000; }),
  ];
  try { await until(async () => (await count('')) >= 60 && (await count('and stage is not null')) >= 6, 'sixty rounds, some with a bonus', 90_000); } finally { going = false; await Promise.all(workers); }
  await k.query(`update tables set status = 'closed' where table_id = any($1)`, [tables]);
  k.skewMs += 120_000;
  for (let i = 0; i < 20 && (await k.query('select 1 from rounds where table_id = any($1) and finished_at is null', [tables])).length > 0; i++) { await k.service.advancer.lockDue(); await k.service.advancer.runDue(200); k.skewMs += 31_000; }

  expect(k.failures).toEqual([]);
  expect(await deadlocks(), 'deadlocks that PostgreSQL has ended').toBe(before);
  const rounds = await k.query('select * from rounds where table_id = any($1) order by table_id, sequence', [tables]);
  for (const r of rounds) {
    expect(r.state).toBe('SETTLED');
    expect(k.rng.log.filter((d) => d.roundId === r.round_id)).toHaveLength(3 + (r.stage_plan?.length ?? 0));
    expect(await k.service.verifier.verifyRound(r.round_id), r.round_id).toMatchObject({ ok: true, problems: [] });
  }
  const bets = await k.query('select * from bets where bet_id = any($1)', [[...placed]]);
  expect(placed.size).toBeGreaterThan(60);
  for (const p of players) expect([k.wallet.balance(`player:${p}:cash`), k.wallet.balance(`player:${p}:reserved`)]).toEqual([bets.filter((b) => b.player_id === p).reduce((a, b) => a + BigInt(b.payout) - BigInt(b.amount), 10_000_000n), 0n]);
  expect(k.wallet.total()).toBe(0n);
}, 150_000);

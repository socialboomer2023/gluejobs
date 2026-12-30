import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTransportPool, type Pool } from '@gp/db';
import { deferred } from '@gp/broker/testing';
import { ErrorCode, PlatformError } from '@gp/contracts';
import type { RgsService } from '../src/index';
import { Kit, RED, straight } from './kit';

let k: Kit;
const pools: Pool[] = [];
/** Two instances, each with its own connections. */
let instances: RgsService[] = [];
let skewMs = 0;
beforeAll(async () => {
  k = await Kit.create('rgs_conc');
  k.rng.now = () => new Date(Date.now() + skewMs);
  instances = [0, 1].map(() => { const pool = createTransportPool(k.db.url, { onError: () => undefined, connectionTimeoutMs: 15_000 }); pools.push(pool); return k.engine({ pool, now: (t) => new Date(t.getTime() + skewMs) }); });
  await k.service.configs.create({ configKey: 'tight', version: 1, gameId: 'european-roulette', gameVersion: '1.0.0', createdBy: 't', config: { currencies: { USD: { exposureCap: '180035', limits: { default: { min: '1', max: '1000' } } } }, game: {} } });
});
afterAll(async () => { await Promise.all(pools.map((p) => p.end())); await k?.stop(); });

const codeOf = (r: PromiseSettledResult<unknown>) => (r.status === 'fulfilled' ? 'ok' : r.reason instanceof PlatformError ? `${r.reason.code}:${r.reason.detail.rule ?? r.reason.detail.reason}` : String(r.reason));

it('200 bets at once against the exposure cap, over two instances: exactly as many as fit', async () => {
  const { roundId } = await k.liveRound('tight');
  // Each can win 3600; the cap is 50 times that and 35 more, which is one too little for another unit on a number.
  const results = await Promise.allSettled(Array.from({ length: 200 }, (_, i) => instances[i % 2]!.bets.place({ roundId, playerId: k.player(), betKey: 'b', currency: 'USD', amount: 100n, selection: straight(i % 37) })));
  const codes = results.map(codeOf);
  expect(codes.filter((c) => c === 'ok')).toHaveLength(50);
  expect(codes.filter((c) => c === `${ErrorCode.RULE_VIOLATION}:exposure_limit`)).toHaveLength(150);
  expect(await k.liability(roundId)).toBe(180_000n);
  expect((await k.query('select sum(max_payout)::text as total from bets where round_id = $1', [roundId]))[0].total).toBe('180000');
  await expect(instances[0]!.bets.place({ roundId, playerId: k.player(), betKey: 'b', currency: 'USD', amount: 1n, selection: straight(1) })).rejects.toMatchObject({ detail: { rule: 'exposure_limit' } });
  await instances[1]!.bets.place({ roundId, playerId: k.player(), betKey: 'b', currency: 'USD', amount: 17n, selection: RED });
});

it('200 bets around the moment of the lock, over two instances: what a player was told is what counts', async () => {
  const { roundId } = await k.liveRound();
  const closesAt = (await k.round(roundId)).closes_at as Date;
  const players = Array.from({ length: 200 }, () => k.player(1000n));
  let reservations = 0;
  let accepted = 0;
  const over = deferred();
  // Time runs out while bets are at every stage: 50 have been accepted, up to 100 more are being stored or accepted at this very moment,
  // and 50 have their stake reserved and wait for their answer.
  k.wallet.faults.on = (op, at) => (op === 'reserve' && at === 'after' && ++reservations > 150 ? over.promise : undefined);
  const betting = Promise.allSettled(players.map((playerId, i) => instances[i % 2]!.bets.place({ roundId, playerId, betKey: 'b', currency: 'USD', amount: 100n, selection: RED }).then((r) => {
    if (++accepted === 50) { skewMs = closesAt.getTime() - Date.now(); over.resolve(); }
    return r;
  })));
  let going = true;
  const workers = instances.map(async (s) => { while (going) await s.advancer.runDue(); });
  const results = await betting;
  going = false;
  await Promise.all(workers);
  k.wallet.faults.on = undefined;
  expect(accepted).toBeGreaterThanOrEqual(50);
  expect(accepted).toBeLessThanOrEqual(150);
  expect(new Set(results.map(codeOf))).toEqual(new Set(['ok', `${ErrorCode.INVALID_STATE}:betting_closed`]));

  skewMs += 120_000; // past every grace period
  await instances[0]!.advancer.advance(roundId);
  const round = await k.round(roundId);
  expect(round.state).toBe('SETTLED');
  const rows = await k.query('select player_id, state, accepted_at, payout from bets where round_id = $1', [roundId]);
  for (const [i, r] of results.entries()) {
    const row = rows.find((b) => b.player_id === players[i]);
    expect(row?.state ?? 'none', `${codeOf(r)}`).toMatch(r.status === 'fulfilled' ? /^SETTLED$/ : /^(none|CANCELLED)$/);
    if (r.status === 'fulfilled') expect(row.accepted_at < closesAt).toBe(true);
    expect(k.wallet.balance(`player:${players[i]}:cash`)).toBe(r.status === 'fulfilled' ? 900n + BigInt(row.payout) : 1000n);
  }
  expect(rows.filter((b) => b.state === 'CANCELLED').length, 'some were cut off between reservation and acceptance').toBeGreaterThan(0);
  expect(players.reduce((a, p) => a + k.wallet.balance(`player:${p}:reserved`), 0n)).toBe(0n);
  expect(k.wallet.total()).toBe(0n);
  expect(await k.service.verifier.verifyRound(roundId)).toMatchObject({ ok: true, problems: [] });
});

it('one player who places one bet 50 times at once through two instances holds the maximum of the position', async () => {
  skewMs = 0;
  const { roundId } = await k.liveRound('tight');
  const p = k.player();
  const results = await Promise.allSettled(Array.from({ length: 50 }, (_, i) => instances[i % 2]!.bets.place({ roundId, playerId: p, betKey: `b${i}`, currency: 'USD', amount: 150n, selection: RED })));
  expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(6);
  expect(new Set(results.map(codeOf))).toEqual(new Set(['ok', `${ErrorCode.RULE_VIOLATION}:bet_max`]));
  expect(k.wallet.balance(`player:${p}:reserved`)).toBe(900n);
});

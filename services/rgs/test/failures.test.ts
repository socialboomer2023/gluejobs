import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTransportPool, type Pool } from '@gp/db';
import { freezableProxy, type FreezableProxy } from '@gp/db/src/testing';
import { ErrorCode, PlatformError } from '@gp/contracts';
import type { RgsService } from '../src/index';
import { Kit, RED } from './kit';

/** Our own database fails: slow, frozen, gone. */
let k: Kit;
let proxy: FreezableProxy;
let pool: Pool;
let service: RgsService;
beforeAll(async () => {
  k = await Kit.create('rgs_fail');
  proxy = await freezableProxy(k.db.url);
  pool = createTransportPool(proxy.url, { onError: () => undefined, queryTimeoutMs: 400, statementTimeoutMs: 300, lockTimeoutMs: 200, connectionTimeoutMs: 1000 });
  service = k.engine({ pool });
});
afterAll(async () => { await proxy?.close(); await pool?.end().catch(() => undefined); await k?.stop(); });

const bet = (roundId: string, playerId: string) => service.placeBet({ roundId, playerId, betKey: 'b', currency: 'USD', amount: 100n, selection: RED });
const dies = () => k.query('select pg_terminate_backend(pid) from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid()');

describe.each<[string, () => unknown]>([['freeze without closing', () => proxy.freeze()], ['are cut by the server', dies]])('connections that %s', (_what, happen) => {
  it('while the wallet is asked: no acceptance without a record, and the retry finds the bet', async () => {
    const { roundId } = await k.liveRound();
    const p = k.player(1000n);
    let once = false;
    k.wallet.faults.on = async (op, at) => { if (op === 'reserve' && at === 'after' && !once) { once = true; await happen(); } };
    const first = await bet(roundId, p).then((b) => b, (e) => e);
    // A cut connection is noticed at once and replaced, so the bet may go through; a frozen one ends in the time limit.
    if (first instanceof Error) expect(first).toMatchObject({ code: ErrorCode.RGS_UNAVAILABLE, detail: { retryable: true } });
    k.wallet.faults.on = undefined;
    let b;
    for (let i = 0; ; i++) { try { b = await bet(roundId, p); break; } catch (e) { if (i > 20 || !(e instanceof PlatformError) || e.code !== ErrorCode.RGS_UNAVAILABLE) throw e; } }
    expect(b.state).toBe('ACCEPTED');
    expect(k.wallet.balance(`player:${p}:reserved`)).toBe(100n);
    k.skewMs = 20_000;
    expect(await k.service.advancer.advance(roundId)).toBe('SETTLED');
    k.skewMs = 0;
  });
});

it('a round that somebody keeps locked is a retryable refusal in bounded time, not a wait', async () => {
  const { roundId } = await k.liveRound();
  const holder = await k.db.pool.connect();
  await holder.query('begin');
  await holder.query('select 1 from rounds where round_id = $1 for update', [roundId]);
  const started = performance.now();
  await expect(bet(roundId, k.player())).rejects.toMatchObject({ code: ErrorCode.RGS_UNAVAILABLE, detail: { retryable: true, cause: '55P03' } });
  expect(performance.now() - started).toBeLessThan(5_000);
  await holder.query('rollback');
  holder.release();
  expect((await bet(roundId, k.player())).state).toBe('ACCEPTED');
});

it('more requests than connections do not block each other for good', async () => {
  const { roundId } = await k.liveRound();
  const tiny = createTransportPool(k.db.url, { onError: () => undefined });
  (tiny.options as { max: number }).max = 1;
  const s = k.engine({ pool: tiny });
  const results = await Promise.allSettled(Array.from({ length: 30 }, () => s.placeBet({ roundId, playerId: k.player(), betKey: 'b', currency: 'USD', amount: 1n, selection: RED })));
  expect(results.every((r) => r.status === 'fulfilled')).toBe(true);
  k.skewMs = 20_000;
  expect(await s.advancer.advance(roundId)).toBe('SETTLED');
  k.skewMs = 0;
  await tiny.end();
});

it('without a database there is no bet, no round and no verdict, only a typed answer', async () => {
  const nowhere = createTransportPool('postgres://nobody@127.0.0.1:1/x', { onError: () => undefined });
  const s = k.engine({ pool: nowhere });
  const p = k.player(1000n);
  for (const call of [() => s.placeBet({ roundId: 'r', playerId: p, betKey: 'b', currency: 'USD', amount: 1n, selection: RED }), () => s.openInstant({ playerId: p, roundKey: 'k', tableId: 'solo' }), () => s.play({ roundId: 'r', playerId: p, clientSeed: 's' }), () => s.rtp()]) {
    await expect(call()).rejects.toMatchObject({ code: ErrorCode.RGS_UNAVAILABLE, detail: { retryable: true, cause: 'ECONNREFUSED' } });
  }
  expect(k.wallet.balance(`player:${p}:reserved`)).toBe(0n);
  await nowhere.end();
});

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TestBroker, until } from '@gp/broker/testing';
import { ErrorCode, PlatformError, type LedgerClient } from '@gp/contracts';
import { HttpRulesClient } from '@gp/rules-client';
import { Wallet } from '@gp/wallet';
import { World, type Instance } from './world';

/** Bets and deposits that were allowed, never reached the ledger, and are sent again later: over HTTP, with every real service. */
let w: World;
let broker: TestBroker;
let rules: Instance;
/** While true, posts end without an answer and without an effect. */
let stalled = false;
let wallet: Wallet;
beforeAll(async () => {
  broker = new TestBroker();
  w = await World.create('rules_replay', broker);
  rules = await w.startRules();
  await w.open(rules);
  const ledger: LedgerClient = {
    post: (r) => (stalled ? Promise.reject(new PlatformError(ErrorCode.LEDGER_UNAVAILABLE, 'no answer', { retryable: true })) : w.ledger.post(r)),
    find: (c, k) => w.ledger.find(c, k), balance: (c, a) => w.ledger.balance(c, a), balances: (c, p) => w.ledger.balances(c, p),
  };
  wallet = new Wallet({ pool: w.dbs.wallet.pool, ledger, rules: new HttpRulesClient(rules.url, 10_000) });
});
afterAll(async () => { await rules?.stop(); await w?.stop(); await broker?.close(); });

const refusal = (rule: string) => ({ code: ErrorCode.RULE_VIOLATION, detail: { rule } });
const limit = (playerId: string, kind: 'deposit' | 'loss', amount: bigint) => rules.runtime.service.limits.set({ playerId, currency: 'USD', kind, period: 'month', amount, actor: 'player', reason: 'my choice' });
const bet = (playerId: string, i: number | string) => ({ betId: `${playerId}-${i}`, roundId: 'r', playerId, currency: 'USD', amount: 100n });
const deposit = (playerId: string, i: number | string, amount = 1000n) => ({ idempotencyKey: `${playerId}-${i}`, playerId, currency: 'USD', amount });
const lost = async (attempt: () => Promise<unknown>) => { stalled = true; try { await expect(attempt()).rejects.toMatchObject({ code: ErrorCode.LEDGER_UNAVAILABLE }); } finally { stalled = false; } };
/** The time of every open authorization is up; the sweeper asks the ledger and releases it. */
const expireAll = async (playerId: string) => {
  for (const table of ['authorizations', 'deposit_authorizations']) {
    await w.dbs.rules.pool.query(`update ${table} set expires_at = created_at where player_id = $1 and released_at is null`, [playerId]);
    await until(async () => (await w.dbs.rules.pool.query(`select 1 from ${table} where player_id = $1 and verdict = 'allow' and released_at is null`, [playerId])).rowCount === 0, 'the authorizations to expire');
  }
};
const exclude = async (playerId: string) => {
  await w.players.setStatus(playerId, 'self_excluded', 'asked', 'player', { until: new Date(Date.now() + 48 * 3_600_000) });
  await w.settled();
};
const outcomes = async (all: Promise<unknown>[], rule: string) => {
  const results = await Promise.allSettled(all);
  for (const r of results) if (r.status === 'rejected') expect(r.reason).toMatchObject(refusal(rule));
  return results.filter((r) => r.status === 'fulfilled').length;
};

it('30 bets of 100 that stayed PENDING and expired in three rounds of ten: sent again, no more than the limit of 1000 is reserved', async () => {
  const p = await w.player();
  await wallet.deposit(deposit(p, 'fund', 100_000n));
  await limit(p, 'loss', 1000n);
  for (let round = 0; round < 3; round++) {
    await lost(() => Promise.any(Array.from({ length: 10 }, (_, i) => wallet.reserve(bet(p, round * 10 + i)))).catch((e: AggregateError) => { expect(e.errors).toHaveLength(10); throw e.errors[0]; }));
    await expireAll(p);
  }
  expect((await w.dbs.wallet.pool.query(`select 1 from reservations where player_id = $1 and state = 'PENDING'`, [p])).rowCount).toBe(30);
  expect(await outcomes(Array.from({ length: 30 }, (_, i) => wallet.reserve(bet(p, i))), 'loss_limit')).toBe(10);
  expect((await wallet.balance(p, 'USD')).reserved).toBe(1000n);
  expect((await w.dbs.wallet.pool.query('select state, count(*)::int as n from reservations where player_id = $1 group by 1 order by 1', [p])).rows).toEqual([{ state: 'REJECTED', n: 20 }, { state: 'RESERVED', n: 10 }]);
});

it('five deposits of 1000 that expired: sent again, only one is accepted against a limit of 1000', async () => {
  const p = await w.player();
  await limit(p, 'deposit', 1000n);
  for (let i = 0; i < 5; i++) { await lost(() => wallet.deposit(deposit(p, i))); await expireAll(p); }
  expect(await outcomes(Array.from({ length: 5 }, (_, i) => wallet.deposit(deposit(p, i))), 'deposit_limit')).toBe(1);
  expect((await wallet.balance(p, 'USD')).cash).toBe(1000n);
});

describe('after a self-exclusion', () => {
  it('neither a PENDING bet, nor one that was allowed long ago and never placed, nor a deposit that failed can be finished', async () => {
    const p = await w.player();
    await wallet.deposit(deposit(p, 'fund'));
    await lost(() => wallet.reserve(bet(p, 'pending')));
    await lost(() => wallet.deposit(deposit(p, 'failed')));
    const { betId, roundId, playerId, currency, amount } = bet(p, 'kept');
    expect((await new HttpRulesClient(rules.url).checkBet({ betId, roundId, playerId, currency, currencyKind: 'real', amount })).allowed).toBe(true);
    await expireAll(p);
    await exclude(p);
    for (const attempt of [1, 2]) {
      await expect(wallet.reserve(bet(p, 'pending')), String(attempt)).rejects.toMatchObject(refusal('self_exclusion'));
      await expect(wallet.reserve(bet(p, 'kept')), String(attempt)).rejects.toMatchObject(refusal('self_exclusion'));
      await expect(wallet.deposit(deposit(p, 'failed')), String(attempt)).rejects.toMatchObject(refusal('self_exclusion'));
    }
    expect(await wallet.balance(p, 'USD')).toEqual({ cash: 1000n, reserved: 0n });
    expect((await wallet.getReservation(`${p}-pending`))!.state).toBe('REJECTED');
  });
});

it('at the end the counters agree with the ledger', async () => { await w.expectAgreement(rules); });

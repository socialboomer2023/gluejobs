import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TestBroker, until } from '@gp/broker/testing';
import { ErrorCode, PlatformError } from '@gp/contracts';
import { HttpRulesClient } from '@gp/rules-client';
import type { Wallet } from '@gp/wallet';
import { World, retrying, type Instance } from './world';

const HOUR = 3_600_000;
let w: World;
let broker: TestBroker;
let rules: Instance;
let wallet: Wallet;
beforeAll(async () => {
  broker = new TestBroker();
  w = await World.create('rules_e2e', broker);
  rules = await w.startRules();
  await w.open(rules);
  wallet = w.wallet(rules);
});
afterAll(async () => { await rules?.stop(); await w?.stop(); await broker?.close(); });

const refusal = (rule: string) => ({ code: ErrorCode.RULE_VIOLATION, detail: { rule } });
const deposit = (playerId: string, amount: bigint, key = w.id('d')) => wallet.deposit({ playerId, currency: 'USD', amount, idempotencyKey: key });
const bet = (playerId: string, amount: bigint, betId = w.id('b')) => wallet.reserve({ betId, roundId: 'r', playerId, currency: 'USD', amount });
const funded = async (amount = 100_000n) => { const p = await w.player(); await deposit(p, amount); return p; };
const limit = (playerId: string, kind: 'deposit' | 'wager' | 'loss', amount: bigint | null) => rules.runtime.service.limits.set({ playerId, currency: 'USD', kind, period: 'day', amount, actor: 'player', reason: 'my choice' });

describe('limits, over HTTP and events', () => {
  it('a deposit beyond the limit is refused, and no money moves', async () => {
    const p = await w.player();
    await limit(p, 'deposit', 1000n);
    await deposit(p, 700n);
    await expect(deposit(p, 301n)).rejects.toMatchObject(refusal('deposit_limit'));
    await w.settled(); // counted instead of open: the same answer
    await expect(deposit(p, 301n)).rejects.toMatchObject(refusal('deposit_limit'));
    await deposit(p, 300n);
    expect(await wallet.balance(p, 'USD')).toEqual({ cash: 1000n, reserved: 0n });
  });

  it('losses count against the loss limit; winnings and refunds give room again', async () => {
    const p = await funded();
    await limit(p, 'loss', 100n);
    await bet(p, 60n, `${p}-1`);
    await expect(bet(p, 41n)).rejects.toMatchObject(refusal('loss_limit'));
    await wallet.settleBet(`${p}-1`, 50n);
    await w.settled();
    await bet(p, 90n, `${p}-2`);
    await expect(bet(p, 1n)).rejects.toMatchObject(refusal('loss_limit'));
    await wallet.refundBet(`${p}-2`);
    await w.settled();
    await bet(p, 90n);
  });

  it('a raise applies after the cooling-off period and not before', async () => {
    const p = await funded();
    await limit(p, 'wager', 100n);
    await limit(p, 'wager', 500n);
    w.skewMs += 23 * HOUR;
    try {
      await expect(bet(p, 101n)).rejects.toMatchObject(refusal('wager_limit'));
      w.skewMs += HOUR + 60_000;
      await until(async () => (await rules.runtime.service.limits.get(p)).limits[0]!.amount === '500', 'the raise');
      await bet(p, 101n);
    } finally { w.skewMs = 0; }
  });

  it('the session limit ends play and a break allows it again; a reality check comes with an allowed bet', async () => {
    const p = await funded();
    await w.configurePlayer(rules, p, { session: { maxDurationMs: HOUR, realityCheckIntervalMs: HOUR / 2, idleTimeoutMs: 0.75 * HOUR, minBreakMs: 0.75 * HOUR } });
    try {
      expect((await bet(p, 1n)).realityCheckDue).toBeUndefined();
      w.skewMs += HOUR / 2;
      expect((await bet(p, 1n)).realityCheckDue).toBe(true);
      w.skewMs += HOUR / 2;
      await expect(bet(p, 1n)).rejects.toMatchObject(refusal('session_limit'));
      w.skewMs += HOUR / 2;
      expect((await bet(p, 1n)).realityCheckDue).toBeUndefined();
    } finally { w.skewMs = 0; }
  });

  it('jurisdiction and KYC level come from the player service', async () => {
    await rules.runtime.service.createConfig({ scope: 'jurisdiction', scopeKey: 'US', version: 1, rules: { jurisdictionAllowed: false }, createdBy: 'ops' });
    await rules.runtime.service.createConfig({ scope: 'jurisdiction', scopeKey: 'GB', version: 1, rules: { kycMinLevel: { deposit: 2 } }, createdBy: 'ops' });
    await expect(deposit(await w.player({ jurisdiction: 'US-NJ' }), 1n)).rejects.toMatchObject(refusal('jurisdiction_allowed'));
    await expect(deposit(await w.player({ jurisdiction: 'GB', kycLevel: 1 }), 1n)).rejects.toMatchObject(refusal('kyc_level'));
    await deposit(await w.player({ jurisdiction: 'GB', kycLevel: 2 }), 1n);
  });
});

it('self-exclusion at the player service stops bets and deposits here; bets in play are still settled', async () => {
  const p = await funded();
  await bet(p, 10n, `${p}-open`);
  await w.players.setStatus(p, 'self_excluded', 'asked', 'player', { until: new Date(Date.now() + 48 * HOUR) });
  await w.settled();
  await expect(bet(p, 1n)).rejects.toMatchObject(refusal('self_exclusion'));
  await expect(deposit(p, 1n)).rejects.toMatchObject(refusal('self_exclusion'));
  await w.players.setStatus(p, 'blocked', 'review', 'agent'); // the marker survives another status
  await w.settled();
  await expect(bet(p, 1n)).rejects.toMatchObject(refusal('player_status'));
  expect((await wallet.settleBet(`${p}-open`, 25n)).state).toBe('SETTLED');
});

describe('verdicts are final', () => {
  it('a wallet that crashes after the verdict gets the same one; an allowance only if the limits still admit it', async () => {
    const p = await funded();
    const [allowed, denied] = [w.id('crash'), w.id('crash')];
    const direct = new HttpRulesClient(rules.url);
    const ask = (betId: string, amount: bigint) => direct.checkBet({ betId, roundId: 'r', playerId: p, currency: 'USD', currencyKind: 'real', amount });
    await limit(p, 'loss', 100n);
    expect((await ask(allowed, 100n)).allowed).toBe(true); // and here the wallet dies, before it has recorded the bet
    expect((await ask(denied, 1n)).allowed).toBe(false);
    expect((await bet(p, 100n, allowed)).state).toBe('RESERVED');
    await limit(p, 'loss', 5n);
    await wallet.refundBet(allowed);
    await w.settled();
    await expect(bet(p, 1n, denied)).rejects.toMatchObject(refusal('loss_limit'));
    await bet(p, 1n); // the same bet under a new id

    const other = await funded();
    const kept = w.id('crash');
    expect((await direct.checkBet({ betId: kept, roundId: 'r', playerId: other, currency: 'USD', currencyKind: 'real', amount: 100n })).allowed).toBe(true);
    await limit(other, 'loss', 0n); // before the wallet is back
    await expect(bet(other, 100n, kept)).rejects.toMatchObject(refusal('loss_limit'));
    expect(await w.ledger.find('wallet', `reserve:${kept}`)).toBeNull();
  });

  it('a lost answer changes nothing for a deposit either', async () => {
    const p = await w.player();
    const key = w.id('lost');
    const flaky = { checkBet: async () => { throw new Error('unused'); }, checkDeposit: async (q: Parameters<HttpRulesClient['checkDeposit']>[0]) => { await new HttpRulesClient(rules.url).checkDeposit(q); throw new PlatformError(ErrorCode.RULES_UNAVAILABLE, 'answer lost'); } };
    const { Wallet: W } = await import('@gp/wallet');
    const unlucky = new W({ pool: w.dbs.wallet.pool, ledger: w.ledger, rules: flaky, allowTestRules: true });
    await limit(p, 'deposit', 100n);
    await expect(unlucky.deposit({ playerId: p, currency: 'USD', amount: 100n, idempotencyKey: key })).rejects.toMatchObject({ code: ErrorCode.RULES_UNAVAILABLE });
    await deposit(p, 100n, key);
    await expect(deposit(p, 1n)).rejects.toMatchObject(refusal('deposit_limit'));
  });
});

it('without the rules service there are no bets and no deposits; settling goes on; afterwards the same requests succeed', async () => {
  const p = await funded();
  await bet(p, 10n, `${p}-open`);
  const port = Number(new URL(rules.url).port);
  await rules.stop();
  const app = w.walletApp(rules);
  try {
    const reserve = () => app.inject({ method: 'POST', url: '/v1/reservations', payload: { betId: `${p}-x`, roundId: 'r', playerId: p, currency: 'USD', amount: '10' } });
    const refused = await reserve();
    expect([refused.statusCode, refused.json().error.code, refused.headers['retry-after']]).toEqual([503, 'RULES_UNAVAILABLE', '1']);
    await expect(deposit(p, 5n, `${p}-d`)).rejects.toMatchObject({ code: ErrorCode.RULES_UNAVAILABLE });
    expect(await w.ledger.find('wallet', `deposit:${p}-d`)).toBeNull();
    await wallet.settleBet(`${p}-open`, 0n);
    expect(await wallet.balance(p, 'USD')).toEqual({ cash: 99_990n, reserved: 0n });
    rules = await w.startRules({}, port);
    expect((await reserve()).statusCode).toBe(201);
    await deposit(p, 5n, `${p}-d`);
  } finally { await app.close(); }
});

it('50 bets at once through two instances and two wallets: the loss limit holds to the last cent', async () => {
  const second = await w.startRules();
  try {
    const p = await funded();
    await limit(p, 'loss', 1234n);
    const wallets = [wallet, w.wallet(second)];
    const results = await Promise.allSettled(Array.from({ length: 50 }, (_, i) => retrying(() => wallets[i % 2]!.reserve({ betId: `${p}-${i}`, roundId: 'r', playerId: p, currency: 'USD', amount: 100n }))));
    const refused = results.filter((r) => r.status === 'rejected');
    for (const r of refused) expect((r as PromiseRejectedResult).reason).toMatchObject(refusal('loss_limit'));
    expect(results.length - refused.length).toBe(12);
    expect((await wallet.balance(p, 'USD')).reserved).toBe(1200n);
    await w.settled();
    await expect(bet(p, 35n)).rejects.toMatchObject(refusal('loss_limit'));
    await bet(p, 34n);
  } finally { await second.stop(); }
});

it('at the end the counters agree with the ledger for everybody', async () => { await w.expectAgreement(rules); });

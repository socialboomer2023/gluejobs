import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { audit } from '@gp/ledger';
import { ErrorCode } from '@gp/contracts';
import { reconcileReserved } from './reconcile';
import { startHarness, type Harness } from './testkit';

let h: Harness;
beforeAll(async () => { h = await startHarness(); });
afterAll(async () => { await h.stop(); });

let n = 0;
const ids = () => { n++; return { player: `p${n}`, bet: `bet${n}`, round: `round${n}` }; };
const funded = async (amount = 1000n, currency = 'USD') => {
  const i = ids();
  await h.wallet.deposit({ playerId: i.player, currency, amount, idempotencyKey: `dep-${i.player}` });
  return i;
};

describe('reserve', () => {
  it('moves funds from cash to reserved', async () => {
    const i = await funded();
    const r = await h.wallet.reserve({ betId: i.bet, roundId: i.round, playerId: i.player, currency: 'USD', amount: 300n });
    expect(r.state).toBe('RESERVED');
    expect(await h.wallet.balance(i.player, 'USD')).toEqual({ cash: 700n, reserved: 300n });
  });

  it('rejects an overdraw, records it as REJECTED, and keeps rejecting on retry', async () => {
    const i = await funded(100n);
    const req = { betId: i.bet, roundId: i.round, playerId: i.player, currency: 'USD', amount: 101n };
    await expect(h.wallet.reserve(req)).rejects.toMatchObject({ code: ErrorCode.INSUFFICIENT_FUNDS });
    await expect(h.wallet.reserve(req)).rejects.toMatchObject({ code: ErrorCode.INSUFFICIENT_FUNDS });
    expect((await h.wallet.getReservation(i.bet))!.state).toBe('REJECTED');
    expect(await h.wallet.balance(i.player, 'USD')).toEqual({ cash: 100n, reserved: 0n });
  });

  it('is idempotent per betId, including under concurrency, and rejects changed parameters', async () => {
    const i = await funded();
    const req = { betId: i.bet, roundId: i.round, playerId: i.player, currency: 'USD', amount: 250n };
    const results = await Promise.all(Array.from({ length: 6 }, () => h.wallet.reserve(req)));
    expect(results.every((r) => r.state === 'RESERVED')).toBe(true);
    expect(await h.wallet.balance(i.player, 'USD')).toEqual({ cash: 750n, reserved: 250n });
    await expect(h.wallet.reserve({ ...req, amount: 251n })).rejects.toMatchObject({ code: ErrorCode.IDEMPOTENCY_CONFLICT });
  });

  it('refuses unknown currencies and non-positive amounts', async () => {
    const i = await funded();
    await expect(h.wallet.reserve({ betId: i.bet, roundId: i.round, playerId: i.player, currency: 'XXX', amount: 1n })).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
    await expect(h.wallet.reserve({ betId: i.bet, roundId: i.round, playerId: i.player, currency: 'USD', amount: 0n })).rejects.toMatchObject({ code: ErrorCode.VALIDATION });
  });
});

describe('settle', () => {
  it('pays a win from the house and moves the stake to house wagers', async () => {
    const i = await funded();
    await h.wallet.reserve({ betId: i.bet, roundId: i.round, playerId: i.player, currency: 'USD', amount: 100n });
    const s = await h.wallet.settleBet(i.bet, 250n);
    expect(s.state).toBe('SETTLED');
    expect(await h.wallet.balance(i.player, 'USD')).toEqual({ cash: 1150n, reserved: 0n });
  });

  it('takes the stake on a loss', async () => {
    const i = await funded();
    await h.wallet.reserve({ betId: i.bet, roundId: i.round, playerId: i.player, currency: 'USD', amount: 100n });
    await h.wallet.settleBet(i.bet, 0n);
    expect(await h.wallet.balance(i.player, 'USD')).toEqual({ cash: 900n, reserved: 0n });
  });

  it('is idempotent, and refuses a different payout for an already-settled bet', async () => {
    const i = await funded();
    await h.wallet.reserve({ betId: i.bet, roundId: i.round, playerId: i.player, currency: 'USD', amount: 100n });
    await h.wallet.settleBet(i.bet, 50n);
    await h.wallet.settleBet(i.bet, 50n);
    await expect(h.wallet.settleBet(i.bet, 60n)).rejects.toMatchObject({ code: ErrorCode.IDEMPOTENCY_CONFLICT });
    expect(await h.wallet.balance(i.player, 'USD')).toEqual({ cash: 950n, reserved: 0n });
  });

  it('settles a whole round and refuses bets from another round', async () => {
    const a = await funded();
    const b = await funded();
    await h.wallet.reserve({ betId: a.bet, roundId: 'shared', playerId: a.player, currency: 'USD', amount: 100n });
    await h.wallet.reserve({ betId: b.bet, roundId: 'shared', playerId: b.player, currency: 'USD', amount: 100n });
    await h.wallet.settleRound('shared', [{ betId: a.bet, payout: 200n }, { betId: b.bet, payout: 0n }]);
    expect((await h.wallet.balance(a.player, 'USD')).cash).toBe(1100n);
    expect((await h.wallet.balance(b.player, 'USD')).cash).toBe(900n);
    await expect(h.wallet.settleRound('other', [{ betId: a.bet, payout: 0n }])).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
  });
});

describe('refund', () => {
  it('returns a reservation to cash and is idempotent', async () => {
    const i = await funded();
    await h.wallet.reserve({ betId: i.bet, roundId: i.round, playerId: i.player, currency: 'USD', amount: 400n });
    await h.wallet.refundBet(i.bet);
    await h.wallet.refundBet(i.bet);
    expect(await h.wallet.balance(i.player, 'USD')).toEqual({ cash: 1000n, reserved: 0n });
  });

  it('refunds every open bet in a round', async () => {
    const a = await funded();
    const b = await funded();
    await h.wallet.reserve({ betId: a.bet, roundId: 'void1', playerId: a.player, currency: 'USD', amount: 10n });
    await h.wallet.reserve({ betId: b.bet, roundId: 'void1', playerId: b.player, currency: 'USD', amount: 20n });
    expect(await h.wallet.refundRound('void1')).toHaveLength(2);
    expect((await h.wallet.balance(b.player, 'USD')).cash).toBe(1000n);
  });

  it('cannot refund a settled bet or settle a refunded one', async () => {
    const s = await funded();
    await h.wallet.reserve({ betId: s.bet, roundId: s.round, playerId: s.player, currency: 'USD', amount: 10n });
    await h.wallet.settleBet(s.bet, 0n);
    await expect(h.wallet.refundBet(s.bet)).rejects.toMatchObject({ code: ErrorCode.INVALID_STATE });
    const r = await funded();
    await h.wallet.reserve({ betId: r.bet, roundId: r.round, playerId: r.player, currency: 'USD', amount: 10n });
    await h.wallet.refundBet(r.bet);
    await expect(h.wallet.settleBet(r.bet, 5n)).rejects.toMatchObject({ code: ErrorCode.INVALID_STATE });
  });

  it('lets exactly one of a concurrent settle and refund win, with no double spend', async () => {
    const i = await funded();
    const other = await funded();
    await h.wallet.reserve({ betId: i.bet, roundId: i.round, playerId: i.player, currency: 'USD', amount: 100n });
    await h.wallet.reserve({ betId: other.bet, roundId: other.round, playerId: other.player, currency: 'USD', amount: 100n });
    const results = await Promise.allSettled([h.wallet.settleBet(i.bet, 0n), h.wallet.refundBet(i.bet)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect((await h.wallet.balance(i.player, 'USD')).reserved).toBe(0n);
    expect((await h.wallet.balance(other.player, 'USD')).reserved).toBe(100n);
  });
});

describe('failure handling', () => {
  it('recovers when the ledger applied a settle but the response was lost', async () => {
    const i = await funded();
    await h.wallet.reserve({ betId: i.bet, roundId: i.round, playerId: i.player, currency: 'USD', amount: 100n });
    h.ledger.loseNextPostResponse = true;
    await expect(h.wallet.settleBet(i.bet, 300n)).rejects.toMatchObject({ code: ErrorCode.LEDGER_UNAVAILABLE });
    expect((await h.wallet.getReservation(i.bet))!.state).toBe('RESERVED');
    await h.wallet.settleBet(i.bet, 300n);
    expect(await h.wallet.balance(i.player, 'USD')).toEqual({ cash: 1200n, reserved: 0n });
  });

  it('recovers a reserve whose ledger response was lost', async () => {
    const i = await funded();
    const req = { betId: i.bet, roundId: i.round, playerId: i.player, currency: 'USD', amount: 100n };
    h.ledger.loseNextPostResponse = true;
    await expect(h.wallet.reserve(req)).rejects.toMatchObject({ code: ErrorCode.LEDGER_UNAVAILABLE });
    expect((await h.wallet.getReservation(i.bet))!.state).toBe('PENDING');
    expect((await h.wallet.reserve(req)).state).toBe('RESERVED');
    expect(await h.wallet.balance(i.player, 'USD')).toEqual({ cash: 900n, reserved: 100n });
  });
});

describe('reaper', () => {
  it('refunds reservations that outlive their round, and only those', async () => {
    const stale = await funded();
    const fresh = await funded();
    await h.wallet.reserve({ betId: stale.bet, roundId: stale.round, playerId: stale.player, currency: 'USD', amount: 100n, ttlMs: 1000 });
    await h.wallet.reserve({ betId: fresh.bet, roundId: fresh.round, playerId: fresh.player, currency: 'USD', amount: 100n, ttlMs: 3_600_000 });
    h.clock.now = new Date(Date.now() + 5000);
    const expired = await h.wallet.expireStale();
    expect(expired.map((r) => r.betId)).toEqual([stale.bet]);
    expect((await h.wallet.getReservation(stale.bet))!.state).toBe('EXPIRED');
    expect(await h.wallet.balance(stale.player, 'USD')).toEqual({ cash: 1000n, reserved: 0n });
    expect((await h.wallet.balance(fresh.player, 'USD')).reserved).toBe(100n);
    expect(await h.wallet.expireStale()).toEqual([]);
    h.clock.now = new Date();
  });

  it('clears a PENDING reservation whether or not the ledger write landed', async () => {
    const landed = await funded();
    const lost = await funded();
    h.ledger.loseNextPostResponse = true;
    await expect(h.wallet.reserve({ betId: landed.bet, roundId: landed.round, playerId: landed.player, currency: 'USD', amount: 100n, ttlMs: 1000 })).rejects.toBeTruthy();
    // a PENDING row whose ledger write never happened
    await h.walletDb.pool.query(
      "insert into reservations (bet_id, round_id, player_id, currency, amount, state, expires_at) values ($1,$2,$3,'USD',100,'PENDING', now() + interval '1 second')",
      [lost.bet, lost.round, lost.player],
    );
    h.clock.now = new Date(Date.now() + 5000);
    expect(await h.wallet.expireStale()).toHaveLength(2);
    expect(await h.wallet.balance(landed.player, 'USD')).toEqual({ cash: 1000n, reserved: 0n });
    expect(await h.wallet.balance(lost.player, 'USD')).toEqual({ cash: 1000n, reserved: 0n });
    h.clock.now = new Date();
  });
});

describe('multi-currency and rules', () => {
  it('keeps currencies independent', async () => {
    const i = ids();
    await h.wallet.deposit({ playerId: i.player, currency: 'USD', amount: 500n, idempotencyKey: `u-${i.player}` });
    await h.wallet.deposit({ playerId: i.player, currency: 'GC', amount: 9000n, idempotencyKey: `g-${i.player}` });
    await h.wallet.reserve({ betId: i.bet, roundId: i.round, playerId: i.player, currency: 'GC', amount: 4000n });
    expect(await h.wallet.balance(i.player, 'GC')).toEqual({ cash: 5000n, reserved: 4000n });
    expect(await h.wallet.balance(i.player, 'USD')).toEqual({ cash: 500n, reserved: 0n });
  });

  it('refuses a bet the rules service denies, without touching money or leaving a reservation', async () => {
    const denied = await startHarness({ checkBet: async () => ({ allowed: false, rule: 'daily_loss_limit', reason: 'daily loss limit reached' }) });
    try {
      await denied.wallet.deposit({ playerId: 'rp', currency: 'USD', amount: 100n, idempotencyKey: 'd' });
      await expect(denied.wallet.reserve({ betId: 'rb', roundId: 'rr', playerId: 'rp', currency: 'USD', amount: 10n }))
        .rejects.toMatchObject({ code: ErrorCode.RULE_VIOLATION, detail: { rule: 'daily_loss_limit' } });
      expect(await denied.wallet.getReservation('rb')).toBeNull();
      expect(await denied.wallet.balance('rp', 'USD')).toEqual({ cash: 100n, reserved: 0n });
    } finally {
      await denied.stop();
    }
  });
});

describe('reconciliation and audit', () => {
  it('finds no mismatch on a healthy system and flags drift', async () => {
    expect(await reconcileReserved(h.walletDb.pool, h.ledger, 'USD')).toEqual([]);
    const i = await funded();
    // money moved to reserved in the ledger with no wallet reservation behind it
    await h.ledger.post({
      client: 'rogue', idempotencyKey: `drift-${i.player}`, kind: 'drift', currency: 'USD',
      postings: [{ accountId: `player:${i.player}:cash`, amount: -5n }, { accountId: `player:${i.player}:reserved`, amount: 5n }],
    });
    expect(await reconcileReserved(h.walletDb.pool, h.ledger, 'USD')).toEqual([{ playerId: i.player, walletReserved: 0n, ledgerReserved: 5n }]);
  });

  it('leaves the ledger audit-clean after everything above', async () => {
    for (const currency of ['USD', 'GC']) {
      expect(await audit(h.ledgerDb.pool, currency)).toMatchObject({ chainOk: true, currencyNetZero: true, balanceMismatches: [] });
    }
  });
});

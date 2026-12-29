import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { audit } from '@gp/ledger';
import { createPool } from '@gp/db';
import { RULES_CLIENT, ErrorCode, PlatformError, envelopeOf, parseEvent, type LedgerClient } from '@gp/contracts';
import { drain } from '@gp/outbox';
import { HttpLedgerClient } from '@gp/ledger-client';
import { Wallet } from './wallet';
import type { BetCheck, RulesClient } from './rules';
import { allowAllRulesForTests } from './testing';
import { reconcileReserved } from './reconcile';
import { startHarness, type Harness } from './testkit';

let h: Harness;
beforeAll(async () => { h = await startHarness(); });
afterAll(async () => { await h.stop(); });
afterEach(() => { h.clock.now = new Date(); h.ledger.loseNextPostResponse = false; h.ledger.delayNextPost = false; h.ledger.failFindFor.clear(); });

/** The wallet's default pendingGraceMs. */
const GRACE = 60_000;
const DAY = 24 * 3600_000;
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
  it('reports an internal ledger error as LEDGER_UNAVAILABLE and keeps the bet PENDING', async () => {
    const i = await funded();
    const broken = createServer((_q, r) => { r.writeHead(500, { 'content-type': 'application/json' }); r.end('{"error":{"code":"INTERNAL","message":"internal error","detail":{}}}'); });
    await new Promise<void>((ok) => broken.listen(0, '127.0.0.1', ok));
    try {
      const w = new Wallet({ pool: h.walletDb.pool, ledger: new HttpLedgerClient(`http://127.0.0.1:${(broken.address() as AddressInfo).port}`), rules: allowAllRulesForTests, allowTestRules: true });
      await expect(w.deposit({ playerId: i.player, currency: 'USD', amount: 1n, idempotencyKey: `5xx-${i.player}` })).rejects.toMatchObject({ code: ErrorCode.LEDGER_UNAVAILABLE });
      await expect(w.balance(i.player, 'USD')).rejects.toMatchObject({ code: ErrorCode.LEDGER_UNAVAILABLE });
      await expect(w.reserve({ betId: i.bet, roundId: i.round, playerId: i.player, currency: 'USD', amount: 1n })).rejects.toMatchObject({ code: ErrorCode.LEDGER_UNAVAILABLE });
      expect((await w.getReservation(i.bet))!.state).toBe('PENDING');
    } finally { await new Promise<void>((ok) => { broken.close(() => ok()); broken.closeAllConnections(); }); }
  });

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

const reservedMatches = async (player: string) => {
  const r = await h.walletDb.pool.query("select coalesce(sum(amount),0)::text as t from reservations where player_id = $1 and currency = 'USD' and state = 'RESERVED'", [player]);
  expect((await h.wallet.balance(player, 'USD')).reserved).toBe(BigInt(r.rows[0].t));
};
const auditClean = async () => expect(await audit(h.ledgerDb.pool, 'USD')).toMatchObject({ chainOk: true, headMatches: true, currencyNetZero: true, balanceMismatches: [] });
const twoBets = async (a1 = 100n, a2 = 50n) => {
  const i = await funded();
  const other = `${i.bet}-other`;
  await h.wallet.reserve({ betId: i.bet, roundId: i.round, playerId: i.player, currency: 'USD', amount: a1, ttlMs: 1000 });
  await h.wallet.reserve({ betId: other, roundId: i.round, playerId: i.player, currency: 'USD', amount: a2, ttlMs: 3_600_000 });
  return { ...i, other };
};

describe('single closing key per bet', () => {
  it('a: settle applied but response lost, then refund moves no money and adopts SETTLED', async () => {
    const i = await twoBets();
    h.ledger.loseNextPostResponse = true;
    await expect(h.wallet.settleBet(i.bet, 300n)).rejects.toMatchObject({ code: ErrorCode.LEDGER_UNAVAILABLE });
    await expect(h.wallet.refundBet(i.bet)).rejects.toMatchObject({ code: ErrorCode.INVALID_STATE, detail: { betId: i.bet, state: 'SETTLED' } });
    const row = (await h.wallet.getReservation(i.bet))!;
    expect(row.state).toBe('SETTLED');
    expect(row.payout).toBe(300n);
    expect(await h.wallet.balance(i.player, 'USD')).toEqual({ cash: 1150n, reserved: 50n });
    await reservedMatches(i.player);
    expect((await h.wallet.settleBet(i.other, 0n)).state).toBe('SETTLED');
    expect(await h.wallet.balance(i.player, 'USD')).toEqual({ cash: 1150n, reserved: 0n });
    await reservedMatches(i.player);
    await auditClean();
  });

  it('b: refund applied but response lost, then settle is INVALID_STATE and the row ends REFUNDED', async () => {
    const i = await twoBets();
    h.ledger.loseNextPostResponse = true;
    await expect(h.wallet.refundBet(i.bet)).rejects.toMatchObject({ code: ErrorCode.LEDGER_UNAVAILABLE });
    await expect(h.wallet.settleBet(i.bet, 50n)).rejects.toMatchObject({ code: ErrorCode.INVALID_STATE, detail: { betId: i.bet, state: 'REFUNDED' } });
    expect((await h.wallet.getReservation(i.bet))!.state).toBe('REFUNDED');
    expect(await h.wallet.balance(i.player, 'USD')).toEqual({ cash: 950n, reserved: 50n });
    await reservedMatches(i.player);
    await auditClean();
  });

  it('c: settle applied but response lost, then the reaper adopts SETTLED and posts nothing more', async () => {
    const i = await twoBets();
    h.ledger.loseNextPostResponse = true;
    await expect(h.wallet.settleBet(i.bet, 200n)).rejects.toMatchObject({ code: ErrorCode.LEDGER_UNAVAILABLE });
    h.clock.now = new Date(Date.now() + 5000);
    expect((await h.wallet.expireStale()).map((r) => r.betId)).not.toContain(i.bet);
    const row = (await h.wallet.getReservation(i.bet))!;
    expect(row.state).toBe('SETTLED');
    expect(row.payout).toBe(200n);
    expect(await h.wallet.balance(i.player, 'USD')).toEqual({ cash: 1050n, reserved: 50n });
    await reservedMatches(i.player);
    await auditClean();
  });

  it('d: settle(100) applied, response lost, retry with 200 is IDEMPOTENCY_CONFLICT and 100 stands', async () => {
    const i = await twoBets();
    h.ledger.loseNextPostResponse = true;
    await expect(h.wallet.settleBet(i.bet, 100n)).rejects.toMatchObject({ code: ErrorCode.LEDGER_UNAVAILABLE });
    await expect(h.wallet.settleBet(i.bet, 200n)).rejects.toMatchObject({ code: ErrorCode.IDEMPOTENCY_CONFLICT });
    const row = (await h.wallet.getReservation(i.bet))!;
    expect(row.state).toBe('SETTLED');
    expect(row.payout).toBe(100n);
    expect(await h.wallet.balance(i.player, 'USD')).toEqual({ cash: 950n, reserved: 50n });
    await reservedMatches(i.player);
    await auditClean();
  });

  it('e: expire applied but response lost, then refund is INVALID_STATE; funds return once', async () => {
    const i = await twoBets();
    h.clock.now = new Date(Date.now() + 5000);
    h.ledger.loseNextPostResponse = true;
    expect(await h.wallet.expireStale()).toEqual([]); // lost response: reported via onError, row stays RESERVED
    expect((await h.wallet.getReservation(i.bet))!.state).toBe('RESERVED');
    await expect(h.wallet.refundBet(i.bet)).rejects.toMatchObject({ code: ErrorCode.INVALID_STATE, detail: { betId: i.bet, state: 'EXPIRED' } });
    expect((await h.wallet.getReservation(i.bet))!.state).toBe('EXPIRED');
    expect(await h.wallet.balance(i.player, 'USD')).toEqual({ cash: 950n, reserved: 50n });
    await reservedMatches(i.player);
    await auditClean();
  });
});

describe('reaper isolation and TTL', () => {
  it('a poison row does not stop the pass, is reported once, and expires after recovery', async () => {
    const errors: string[] = [];
    const local = new Wallet({ pool: h.walletDb.pool, ledger: h.ledger, rules: allowAllRulesForTests, allowTestRules: true, now: () => h.clock.now, onError: (b) => errors.push(b) });
    const a = await funded(); const p = await funded(); const b = await funded();
    for (const x of [a, b]) await local.reserve({ betId: x.bet, roundId: x.round, playerId: x.player, currency: 'USD', amount: 10n, ttlMs: 1000 });
    await h.walletDb.pool.query(
      "insert into reservations (bet_id, round_id, player_id, currency, amount, state, expires_at) values ($1,$2,$3,'USD',10,'PENDING', now() + interval '1 second')",
      [p.bet, p.round, p.player],
    );
    h.clock.now = new Date(Date.now() + 5000 + GRACE);
    h.ledger.failFindFor.add(`reserve:${p.bet}`);
    const out = await local.expireStale();
    expect(out.map((r) => r.betId).sort()).toEqual([a.bet, b.bet].sort());
    expect(errors).toEqual([p.bet]);
    expect((await local.getReservation(p.bet))!.state).toBe('PENDING');
    h.ledger.failFindFor.clear();
    expect((await local.expireStale()).map((r) => r.betId)).toEqual([p.bet]);
  });

  it('rejects a reserve retry for an EXPIRED bet, while other terminal states still return the row', async () => {
    const i = await funded();
    const req = { betId: i.bet, roundId: i.round, playerId: i.player, currency: 'USD', amount: 10n, ttlMs: 1000 };
    await h.wallet.reserve(req);
    h.clock.now = new Date(Date.now() + 5000);
    await h.wallet.expireStale();
    await expect(h.wallet.reserve(req)).rejects.toMatchObject({ code: ErrorCode.INVALID_STATE, detail: { state: 'EXPIRED' } });
    const s = await funded();
    const sreq = { betId: s.bet, roundId: s.round, playerId: s.player, currency: 'USD', amount: 10n };
    await h.wallet.reserve(sreq);
    await h.wallet.settleBet(s.bet, 0n);
    expect((await h.wallet.reserve(sreq)).state).toBe('SETTLED');
  });
});

describe('input validation', () => {
  const base = () => { const i = ids(); return { betId: i.bet, roundId: i.round, playerId: i.player, currency: 'USD', amount: 1n }; };
  const bad = { code: ErrorCode.VALIDATION };
  it('rejects malformed ids and keys', async () => {
    for (const v of ['', 'a b', 'x'.repeat(101), 'é']) {
      await expect(h.wallet.reserve({ ...base(), betId: v })).rejects.toMatchObject(bad);
      await expect(h.wallet.reserve({ ...base(), roundId: v })).rejects.toMatchObject(bad);
      await expect(h.wallet.deposit({ playerId: 'pv', currency: 'USD', amount: 1n, idempotencyKey: v })).rejects.toMatchObject(bad);
    }
  });
  it('rejects bad ttl values', async () => {
    for (const ttlMs of [0, -1, 1.5, NaN, Infinity, 30 * 24 * 3600 * 1000 + 1]) {
      await expect(h.wallet.reserve({ ...base(), ttlMs })).rejects.toMatchObject(bad);
    }
  });
  it('rejects amounts and payouts beyond int64', async () => {
    const big = 9_223_372_036_854_775_808n;
    await expect(h.wallet.reserve({ ...base(), amount: big })).rejects.toMatchObject(bad);
    await expect(h.wallet.deposit({ playerId: 'pv', currency: 'USD', amount: big, idempotencyKey: 'big' })).rejects.toMatchObject(bad);
    await expect(h.wallet.settleBet('whatever', big)).rejects.toMatchObject(bad);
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
    h.clock.now = new Date(Date.now() + 5000 + GRACE);
    expect(await h.wallet.expireStale()).toHaveLength(2);
    expect(await h.wallet.balance(landed.player, 'USD')).toEqual({ cash: 1000n, reserved: 0n });
    expect(await h.wallet.balance(lost.player, 'USD')).toEqual({ cash: 1000n, reserved: 0n });
    h.clock.now = new Date();
  });
});

describe('wallet busy', () => {
  it('maps a lock timeout to a retryable LEDGER_UNAVAILABLE before any ledger call, and succeeds after the lock is released', async () => {
    const i = await funded();
    await h.wallet.reserve({ betId: i.bet, roundId: i.round, playerId: i.player, currency: 'USD', amount: 100n });
    const pool = createPool(h.walletDb.url, { lockTimeoutMs: 300, onError: () => undefined });
    const impatient = new Wallet({ pool, ledger: h.ledger, rules: allowAllRulesForTests, allowTestRules: true, now: () => h.clock.now });
    const holder = await h.walletDb.pool.connect();
    try {
      await holder.query('begin');
      await holder.query('select * from reservations where bet_id = $1 for update', [i.bet]);
      const err = await impatient.settleBet(i.bet, 50n).catch((e) => e);
      expect(err).toMatchObject({ code: ErrorCode.LEDGER_UNAVAILABLE, detail: { retryable: true, cause: '55P03' } });
      expect(await h.ledger.find('wallet', `close:${i.bet}`)).toBeNull();
      await holder.query('rollback');
    } finally {
      holder.release();
    }
    expect(await impatient.settleBet(i.bet, 50n)).toMatchObject({ state: 'SETTLED', payout: 50n });
    await pool.end();
  });

  it('maps a connection-acquire timeout the same way', async () => {
    const pool = createPool(h.walletDb.url, { connectionTimeoutMs: 200, onError: () => undefined });
    const busy = new Wallet({ pool, ledger: h.ledger, rules: allowAllRulesForTests, allowTestRules: true, now: () => h.clock.now });
    const held = await Promise.all(Array.from({ length: 10 }, () => pool.connect()));
    try {
      await expect(busy.getReservation('nobody')).rejects.toMatchObject({ code: ErrorCode.LEDGER_UNAVAILABLE, detail: { retryable: true } });
      await expect(busy.settleBet('nobody', 1n)).rejects.toMatchObject({ code: ErrorCode.LEDGER_UNAVAILABLE, detail: { retryable: true } });
    } finally {
      held.forEach((c) => c.release());
      await pool.end();
    }
  });
});

describe('a reserve that lands after the wallet gave up on it', () => {
  const row = async (bet: string) => (await h.walletDb.pool.query('select state, reserve_unconfirmed_until as until from reservations where bet_id = $1', [bet])).rows[0];
  const expiredEvents = async (bet: string) =>
    (await h.walletDb.pool.query("select count(*)::int as n from outbox where msg_key = $1 and topic = 'wallet.reservation.expired'", [bet])).rows[0].n;
  const expiredPayloads = async (bet: string) =>
    (await h.walletDb.pool.query("select payload from outbox where msg_key = $1 and topic = 'wallet.reservation.expired' order by id", [bet])).rows.map((r) => r.payload.stakeReturned);
  const reserveReq = (i: { bet: string; round: string; player: string }, amount: bigint, ttlMs = 1000) =>
    ({ betId: i.bet, roundId: i.round, playerId: i.player, currency: 'USD', amount, ttlMs });
  const recovered = async (i: { bet: string; player: string }, cash: bigint) => {
    expect(await row(i.bet)).toEqual({ state: 'EXPIRED', until: null });
    expect(await h.wallet.balance(i.player, 'USD')).toEqual({ cash, reserved: 0n });
    expect((await h.ledger.find('wallet', `close:${i.bet}`))?.kind).toBe('expire');
    expect(await reconcileReserved(h.walletDb.pool, h.ledger, 'USD')).toEqual([]);
    await auditClean();
  };
  const passAfter = async (ms: number) => { h.clock.now = new Date(Date.now() + ms); return (await h.wallet.expireStale()).map((r) => r.betId); };

  it('returns the stake when the post was blocked inside the ledger while the reaper expired the row', async () => {
    const i = await funded();
    const impatient = new Wallet({ pool: h.walletDb.pool, ledger: new HttpLedgerClient(h.ledgerUrl, 300), rules: allowAllRulesForTests, allowTestRules: true, now: () => h.clock.now });
    const holder = await h.ledgerDb.pool.connect();
    let held = false;
    try {
      await holder.query('begin');
      held = true;
      await holder.query("select * from chain_heads where currency = 'USD' for update");
      await expect(impatient.reserve(reserveReq(i, 400n))).rejects.toMatchObject({ code: ErrorCode.LEDGER_UNAVAILABLE });
      expect((await row(i.bet)).state).toBe('PENDING');

      expect(await passAfter(5000 + GRACE)).toEqual([i.bet]);
      const gaveUp = await row(i.bet);
      expect(gaveUp.state).toBe('EXPIRED');
      expect(gaveUp.until).toEqual(new Date(h.clock.now.getTime() + DAY));
      expect(await h.wallet.balance(i.player, 'USD')).toEqual({ cash: 1000n, reserved: 0n });

      await holder.query('commit');
      held = false;
      const deadline = Date.now() + 5000;
      while ((await h.wallet.balance(i.player, 'USD')).reserved === 0n) {
        if (Date.now() > deadline) throw new Error('the in-flight post never landed');
        await new Promise((ok) => setTimeout(ok, 20));
      }
    } finally {
      if (held) await holder.query('rollback');
      holder.release();
    }
    expect(await h.wallet.balance(i.player, 'USD')).toEqual({ cash: 600n, reserved: 400n });
    expect(await passAfter(6000 + GRACE)).toEqual([i.bet]);
    await recovered(i, 1000n);
    expect(await expiredEvents(i.bet)).toBe(2); // gave up, then returned the stake
    expect(await expiredPayloads(i.bet)).toEqual([false, true]); // consumers must be idempotent per betId
    expect(await passAfter(7000 + GRACE)).toEqual([]);
  });

  it('returns the stake when the retry was REJECTED but the first post applied later', async () => {
    const i = await funded(100n);
    h.ledger.delayNextPost = true;
    await expect(h.wallet.reserve(reserveReq(i, 400n, 3_600_000))).rejects.toMatchObject({ code: ErrorCode.LEDGER_UNAVAILABLE });
    await expect(h.wallet.reserve(reserveReq(i, 400n, 3_600_000))).rejects.toMatchObject({ code: ErrorCode.INSUFFICIENT_FUNDS });
    expect(await row(i.bet)).toEqual({ state: 'REJECTED', until: new Date(h.clock.now.getTime() + DAY) });

    await h.wallet.deposit({ playerId: i.player, currency: 'USD', amount: 500n, idempotencyKey: `late-${i.player}` });
    await h.ledger.deliverDelayed(`reserve:${i.bet}`);
    expect(await h.wallet.balance(i.player, 'USD')).toEqual({ cash: 200n, reserved: 400n });
    expect(await passAfter(1000)).toEqual([i.bet]);
    await recovered(i, 600n);
    expect(await expiredEvents(i.bet)).toBe(1);
    expect(await expiredPayloads(i.bet)).toEqual([true]);
  });

  it('keeps re-checking until the window passes, then makes one last check before giving up for good', async () => {
    const late = await funded();
    const never = await funded();
    for (const i of [late, never]) {
      h.ledger.delayNextPost = true;
      await expect(h.wallet.reserve(reserveReq(i, 50n))).rejects.toMatchObject({ code: ErrorCode.LEDGER_UNAVAILABLE });
    }
    expect((await passAfter(5000 + GRACE)).sort()).toEqual([late.bet, never.bet].sort());
    expect(await passAfter(DAY)).not.toContain(never.bet);
    expect((await row(never.bet)).until).not.toBeNull();
    await h.ledger.deliverDelayed(`reserve:${late.bet}`);
    // The reaper was down for the whole window: the landed post is still found by the final check.
    expect(await passAfter(3 * DAY)).toContain(late.bet);
    await recovered(late, 1000n);
    expect(await row(never.bet)).toEqual({ state: 'EXPIRED', until: null });
  });

  it('isolates a failing re-check and does not let unresolved rows starve the others', async () => {
    const errors: string[] = [];
    const local = new Wallet({ pool: h.walletDb.pool, ledger: h.ledger, rules: allowAllRulesForTests, allowTestRules: true, now: () => h.clock.now, onError: (b) => errors.push(b) });
    const bad = await funded(10n); const missing = await funded(10n); const landed = await funded(10n);
    for (const i of [bad, missing, landed]) {
      h.ledger.delayNextPost = i === landed;
      if (i === landed) await expect(local.reserve(reserveReq(i, 40n))).rejects.toMatchObject({ code: ErrorCode.LEDGER_UNAVAILABLE });
      await expect(local.reserve(reserveReq(i, 40n))).rejects.toMatchObject({ code: ErrorCode.INSUFFICIENT_FUNDS });
    }
    await local.deposit({ playerId: landed.player, currency: 'USD', amount: 100n, idempotencyKey: `late-${landed.player}` });
    await h.ledger.deliverDelayed(`reserve:${landed.bet}`);
    h.ledger.failFindFor.add(`reserve:${bad.bet}`);
    const total = (await h.walletDb.pool.query('select count(*)::int as n from reservations where reserve_unconfirmed_until is not null')).rows[0].n;
    const found: string[] = [];
    for (let k = 0; k < total; k++) h.clock.now = new Date(h.clock.now.getTime() + 1000), found.push(...(await local.recheckUnconfirmed(1)).map((r) => r.betId)); // one row per pass
    expect(found).toEqual([landed.bet]);
    expect(errors).toEqual([bad.bet]);
    expect((await row(bad.bet)).until).not.toBeNull();
    await recovered(landed, 110n);
  });

  it('re-checks an older unconfirmed row even when new rejections fill every pass', async () => {
    const limit = 3;
    const s0 = await funded(100n);
    const stranded = { ...s0, bet: `zz-stranded-${s0.bet}` };
    h.ledger.delayNextPost = true;
    await expect(h.wallet.reserve(reserveReq(stranded, 400n, 3_600_000))).rejects.toMatchObject({ code: ErrorCode.LEDGER_UNAVAILABLE });
    await expect(h.wallet.reserve(reserveReq(stranded, 400n, 3_600_000))).rejects.toMatchObject({ code: ErrorCode.INSUFFICIENT_FUNDS });
    await h.wallet.deposit({ playerId: stranded.player, currency: 'USD', amount: 500n, idempotencyKey: `late-${stranded.player}` });
    await h.ledger.deliverDelayed(`reserve:${stranded.bet}`);
    const base = h.clock.now.getTime();
    const found: string[] = [];
    for (let pass = 1; pass <= 10; pass++) {
      h.clock.now = new Date(base + pass * 1000);
      for (let k = 0; k < limit; k++) {
        const j = await funded(10n);
        await expect(h.wallet.reserve(reserveReq({ ...j, bet: `a-new-${j.bet}` }, 40n, 3_600_000))).rejects.toMatchObject({ code: ErrorCode.INSUFFICIENT_FUNDS });
      }
      found.push(...(await h.wallet.recheckUnconfirmed(limit)).map((r) => r.betId));
    }
    expect(found).toEqual([stranded.bet]);
    await recovered(stranded, 600n);
  });

  it('never marks a confirmed reservation', async () => {
    const i = await funded();
    await h.wallet.reserve(reserveReq(i, 10n));
    expect((await row(i.bet)).until).toBeNull();
    expect(await passAfter(5000)).toEqual([i.bet]);
    expect(await row(i.bet)).toEqual({ state: 'EXPIRED', until: null });
  });

  it('refuses to revive a PENDING reservation past its TTL, and leaves it alone during the grace period', async () => {
    const i = await funded();
    h.ledger.loseNextPostResponse = true;
    await expect(h.wallet.reserve(reserveReq(i, 100n))).rejects.toMatchObject({ code: ErrorCode.LEDGER_UNAVAILABLE });
    h.clock.now = new Date(Date.now() + 5000);
    await expect(h.wallet.reserve(reserveReq(i, 100n))).rejects.toMatchObject({ code: ErrorCode.INVALID_STATE, message: expect.stringMatching(/expired/), detail: { state: 'PENDING' } });
    expect(await passAfter(GRACE - 5000)).toEqual([]);
    expect((await row(i.bet)).state).toBe('PENDING');
    expect(await passAfter(5000 + GRACE)).toEqual([i.bet]);
    expect(await h.wallet.balance(i.player, 'USD')).toEqual({ cash: 1000n, reserved: 0n });
  });

  it('validates its timing options', () => {
    const make = (o: object) => () => new Wallet({ pool: h.walletDb.pool, ledger: h.ledger, rules: allowAllRulesForTests, allowTestRules: true, ...o });
    for (const v of [-1, NaN, Infinity, 1.5]) {
      expect(make({ pendingGraceMs: v })).toThrow(/pendingGraceMs/);
      expect(make({ recheckWindowMs: v })).toThrow(/recheckWindowMs/);
    }
    expect(make({ pendingGraceMs: 1000, recheckWindowMs: 999 })).toThrow(/recheckWindowMs/);
  });
});

describe('a deactivated currency', () => {
  const setActive = (active: boolean) => h.walletDb.pool.query("update currencies set active = $1 where code = 'SC'", [active]);
  afterEach(async () => { await setActive(true); });

  it('replays the original deposit and reservation, but accepts nothing new', async () => {
    const i = ids();
    const dep = { playerId: i.player, currency: 'SC', amount: 1000n, idempotencyKey: `sc-${i.player}` };
    const bet = { betId: i.bet, roundId: i.round, playerId: i.player, currency: 'SC', amount: 100n };
    expect(await h.wallet.deposit(dep)).toEqual({ replayed: false });
    const original = await h.wallet.reserve(bet);
    await setActive(false);

    expect(await h.wallet.deposit(dep)).toEqual({ replayed: true });
    expect(await h.wallet.reserve(bet)).toEqual(original);
    expect(await h.wallet.balance(i.player, 'SC')).toEqual({ cash: 900n, reserved: 100n });

    const conflict = { code: ErrorCode.IDEMPOTENCY_CONFLICT };
    await expect(h.wallet.deposit({ ...dep, amount: 1001n })).rejects.toMatchObject(conflict);
    await expect(h.wallet.deposit({ ...dep, playerId: 'someone-else' })).rejects.toMatchObject(conflict);
    await expect(h.wallet.deposit({ ...dep, currency: 'USD' })).rejects.toMatchObject(conflict);
    await expect(h.wallet.reserve({ ...bet, amount: 101n })).rejects.toMatchObject(conflict);
    await expect(h.wallet.reserve({ ...bet, currency: 'USD' })).rejects.toMatchObject(conflict);

    const inactive = { code: ErrorCode.CURRENCY_INACTIVE };
    await expect(h.wallet.deposit({ ...dep, idempotencyKey: `${dep.idempotencyKey}-new` })).rejects.toMatchObject(inactive);
    await expect(h.wallet.reserve({ ...bet, betId: `${i.bet}-new` })).rejects.toMatchObject(inactive);
    expect(await h.wallet.getReservation(`${i.bet}-new`)).toBeNull();
    expect((await h.wallet.settleBet(i.bet, 0n)).state).toBe('SETTLED');
  });

  it('finishes a reservation whose ledger response was lost before the deactivation', async () => {
    const i = await funded(1000n, 'SC');
    const bet = { betId: i.bet, roundId: i.round, playerId: i.player, currency: 'SC', amount: 100n };
    h.ledger.loseNextPostResponse = true;
    await expect(h.wallet.reserve(bet)).rejects.toMatchObject({ code: ErrorCode.LEDGER_UNAVAILABLE });
    await setActive(false);
    expect((await h.wallet.reserve(bet)).state).toBe('RESERVED');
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
    const denied = await startHarness({ ...allowAllRulesForTests, checkBet: async () => ({ allowed: false, rule: 'daily_loss_limit', reason: 'daily loss limit reached' }) });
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

describe('rules check and events', () => {
  it('tells the rules service which bet it is asked about', async () => {
    const checks: BetCheck[] = [];
    const own = await startHarness({ ...allowAllRulesForTests, checkBet: async (c) => { checks.push(c); return { allowed: true }; } });
    try {
      await own.wallet.deposit({ playerId: 'pr', currency: 'USD', amount: 10n, idempotencyKey: 'd' });
      await own.wallet.reserve({ betId: 'bet-r', roundId: 'round-r', playerId: 'pr', currency: 'USD', amount: 10n });
      expect(checks).toEqual([{ betId: 'bet-r', roundId: 'round-r', playerId: 'pr', currency: 'USD', currencyKind: 'real', amount: 10n }]);
    } finally {
      await own.stop();
    }
  });

  it('every state with the largest amounts and the longest ids gives a valid event', async () => {
    const own = await startHarness();
    try {
      const max = 9223372036854775807n;
      const id = (s: string) => s.padEnd(100, ':');
      const player = (s: string) => s.padEnd(64, '_');
      const rich = player('rich');
      // One player and one deposit: the house and deposit accounts are limited to 64 bits as well.
      await own.wallet.deposit({ playerId: rich, currency: 'USD', amount: max, idempotencyKey: 'd' });
      const reserve = (name: string, playerId = rich) => own.wallet.reserve({ betId: id(name), roundId: id(`round-${name}`), playerId, currency: 'USD', amount: max, ttlMs: 1000 });
      const expire = async () => { own.clock.now = new Date(own.clock.now.getTime() + 2 * GRACE); await own.wallet.expireStale(); };

      await expect(reserve('rejected', player('poor'))).rejects.toMatchObject({ code: ErrorCode.INSUFFICIENT_FUNDS });
      await reserve('refunded');
      await own.wallet.refundBet(id('refunded'));
      await reserve('expired');
      await expire();
      own.ledger.delayNextPost = true;
      await expect(reserve('late')).rejects.toMatchObject({ code: ErrorCode.LEDGER_UNAVAILABLE });
      await expire(); // the wallet gives up
      await own.ledger.deliverDelayed(`reserve:${id('late')}`);
      await expire(); // and returns the stake that arrived after all
      await reserve('settled');
      await own.wallet.settleBet(id('settled'), max);

      const states = (await own.walletDb.pool.query('select bet_id, state from reservations')).rows.map((r) => [r.bet_id.replace(/:+$/, ''), r.state]);
      expect(Object.fromEntries(states)).toEqual({ rejected: 'REJECTED', refunded: 'REFUNDED', expired: 'EXPIRED', late: 'EXPIRED', settled: 'SETTLED' });
      const names = new Map<string, number>();
      while (await drain(own.walletDb.pool, { publish: async (m) => {
        const r = parseEvent(JSON.stringify(envelopeOf('wallet', m)), { topic: 'wallet.reservation', key: m.partitionKey });
        expect(r).toMatchObject({ ok: true });
        if (r.ok) names.set(r.name, (names.get(r.name) ?? 0) + 1);
      } }));
      expect(Object.fromEntries(names)).toEqual({ 'wallet.reservation.reserved@1': 3, 'wallet.reservation.settled@1': 1, 'wallet.reservation.refunded@1': 1, 'wallet.reservation.expired@1': 3, 'wallet.reservation.rejected@1': 1 });
    } finally {
      await own.stop();
    }
  });

  it('a change whose event would break its contract fails, and the reservation stays as it was', async () => {
    await h.walletDb.pool.query("insert into currencies (code, kind, exponent, cashout_allowed) values ('not a code', 'virtual', 2, false)");
    const ledger: LedgerClient = { post: async () => ({}) as never, find: async () => null, balance: async () => 0n, balances: async () => [] };
    const wallet = new Wallet({ pool: h.walletDb.pool, ledger, rules: allowAllRulesForTests, allowTestRules: true });
    await expect(wallet.reserve({ betId: 'contract', roundId: 'r', playerId: 'p', currency: 'not a code', amount: 1n }))
      .rejects.toMatchObject({ code: ErrorCode.INTERNAL, message: expect.stringContaining('wallet.reservation.reserved@1') });
    expect((await h.wallet.getReservation('contract'))!.state).toBe('PENDING');
    await h.walletDb.pool.query("delete from reservations where bet_id = 'contract'");
    await h.walletDb.pool.query("delete from currencies where code = 'not a code'");
  });

  it('every event this file has caused satisfies its contract and is keyed by its player', async () => {
    const names = new Set<string>();
    while (await drain(h.walletDb.pool, {
      publish: async (m) => {
        const r = parseEvent(JSON.stringify(envelopeOf('wallet', m)));
        expect(r).toMatchObject({ ok: true, event: { key: (m.payload as { playerId: string }).playerId } });
        if (r.ok) names.add(r.name);
      },
    }));
    expect([...names].sort()).toEqual(['expired', 'refunded', 'rejected', 'reserved', 'settled'].map((s) => `wallet.reservation.${s}@1`));
  });
});

describe('the gate of the rules service', () => {
  const allow = { allowed: true as const, configVersion: 'v1' };
  const deny = { allowed: false as const, rule: 'some_limit', reason: 'too much', configVersion: 'v7' };
  /** A wallet whose rules answer from a list, one after the other; the last answer repeats. */
  const gated = (...answers: (() => Promise<unknown>)[]) => {
    const asked: unknown[] = [];
    const next = async (q: unknown) => { asked.push(q); return (answers.length > 1 ? answers.shift()! : answers[0]!)(); };
    const rules = { checkBet: next, checkDeposit: next } as RulesClient;
    return { asked, wallet: new Wallet({ pool: h.walletDb.pool, ledger: h.ledger, rules, allowTestRules: true, now: () => h.clock.now }) };
  };
  const answer = (v: unknown) => async () => v;
  const fails = (e: unknown) => async () => { throw e; };
  const away = fails(new PlatformError(ErrorCode.RULES_UNAVAILABLE, 'away', { retryable: true }));
  let k = 0;
  const depositOf = (key: string, amount = 100n) => ({ playerId: `gate-${key}`, currency: 'USD', amount, idempotencyKey: `gate-${key}` });
  const betOf = (key: string, amount = 10n) => ({ betId: `gate-${key}`, roundId: 'gr', playerId: `gate-${key}`, currency: 'USD', amount });

  it('is asked before a deposit is posted, and not again for one that is in the ledger', async () => {
    const key = `d${++k}`;
    const { wallet, asked } = gated(answer(allow), away);
    expect(await wallet.deposit(depositOf(key))).toEqual({ replayed: false });
    expect(asked).toEqual([{ depositId: `gate-${key}`, playerId: `gate-${key}`, currency: 'USD', currencyKind: 'real', amount: 100n }]);
    expect(await wallet.deposit(depositOf(key))).toEqual({ replayed: true });
    expect(asked).toHaveLength(1);
  });

  it('a denial names rule and configuration, and no money moves', async () => {
    const key = `d${++k}`;
    const { wallet } = gated(answer(deny));
    const denied = { code: ErrorCode.RULE_VIOLATION, message: 'too much', detail: { rule: 'some_limit', configVersion: 'v7' } };
    await expect(wallet.deposit(depositOf(key))).rejects.toMatchObject(denied);
    await expect(wallet.reserve(betOf(key))).rejects.toMatchObject(denied);
    expect(await wallet.balance(`gate-${key}`, 'USD')).toEqual({ cash: 0n, reserved: 0n });
    expect(await wallet.getReservation(`gate-${key}`)).toBeNull();
  });

  it('an outage, an unknown error and anything that is not a verdict refuse both bets and deposits', async () => {
    const cases: [string, () => Promise<unknown>][] = [
      ['outage', away], ['foreign error', fails(new TypeError('boom'))], ['foreign code', fails(new PlatformError(ErrorCode.NOT_FOUND, 'x'))], ['nothing', answer(undefined)], ['null', answer(null)], ['true', answer(true)],
      ['truthy', answer({ allowed: 'true' })], ['one', answer({ allowed: 1 })], ['empty', answer({})], ['denial without rule', answer({ allowed: false })],
    ];
    for (const [name, reply] of cases) {
      const key = `x${++k}`;
      const { wallet } = gated(reply);
      await expect(wallet.deposit(depositOf(key)), name).rejects.toMatchObject({ code: ErrorCode.RULES_UNAVAILABLE });
      await expect(wallet.reserve(betOf(key)), name).rejects.toMatchObject({ code: ErrorCode.RULES_UNAVAILABLE });
      expect(await h.ledger.find('wallet', `deposit:gate-${key}`)).toBeNull();
      expect(await wallet.getReservation(`gate-${key}`)).toBeNull();
    }
  });

  it('after an outage the same request succeeds; a reused id is the fault of the caller', async () => {
    const key = `r${++k}`;
    const conflict = fails(new PlatformError(ErrorCode.IDEMPOTENCY_CONFLICT, 'reused'));
    const { wallet } = gated(away, answer(allow), away, answer(allow), conflict);
    await expect(wallet.deposit(depositOf(key))).rejects.toMatchObject({ code: ErrorCode.RULES_UNAVAILABLE });
    await wallet.deposit(depositOf(key));
    await expect(wallet.reserve(betOf(key))).rejects.toMatchObject({ code: ErrorCode.RULES_UNAVAILABLE });
    expect((await wallet.reserve(betOf(key))).state).toBe('RESERVED');
    await expect(wallet.reserve(betOf(`${key}-2`))).rejects.toMatchObject({ code: ErrorCode.IDEMPOTENCY_CONFLICT });
  });

  it('is not asked again for a bet that has reached the ledger', async () => {
    const key = `p${++k}`;
    const { wallet, asked } = gated(answer(allow), answer(allow), answer(deny));
    await wallet.deposit(depositOf(key));
    h.ledger.loseNextPostResponse = true;
    await expect(wallet.reserve(betOf(key))).rejects.toMatchObject({ code: ErrorCode.LEDGER_UNAVAILABLE });
    expect((await wallet.reserve(betOf(key))).state).toBe('RESERVED');
    expect(asked).toHaveLength(2);
  });

  describe('a retry of a PENDING bet that has not reached the ledger', () => {
    const pending = async (...answers: (() => Promise<unknown>)[]) => {
      const key = `q${++k}`;
      const g = gated(answer(allow), answer(allow), ...answers);
      await g.wallet.deposit(depositOf(key));
      h.ledger.delayNextPost = true;
      await expect(g.wallet.reserve(betOf(key))).rejects.toMatchObject({ code: ErrorCode.LEDGER_UNAVAILABLE });
      return { ...g, key, state: async () => (await g.wallet.getReservation(`gate-${key}`))!.state };
    };
    const refused = { code: ErrorCode.RULE_VIOLATION, message: 'too much', detail: { rule: 'some_limit', configVersion: 'v7' } };

    it('is allowed again before anything is posted', async () => {
      const { wallet, asked, key } = await pending(answer({ ...allow, realityCheckDue: true }));
      expect(await wallet.reserve({ ...betOf(key), game: 'roulette' })).toMatchObject({ state: 'RESERVED', realityCheckDue: true });
      expect(asked).toHaveLength(3);
      expect(asked[2]).toEqual({ betId: `gate-${key}`, roundId: 'gr', playerId: `gate-${key}`, currency: 'USD', currencyKind: 'real', amount: 10n, game: 'roulette' });
      expect(await wallet.reserve(betOf(key))).toMatchObject({ state: 'RESERVED' });
      expect(asked).toHaveLength(3);
    });

    it('is REJECTED for good by a denial, with the same answer each time, and nothing is posted', async () => {
      const { wallet, asked, key, state } = await pending(answer(deny), answer(allow));
      for (let i = 0; i < 3; i++) await expect(wallet.reserve(betOf(key))).rejects.toMatchObject(refused);
      expect(asked).toHaveLength(3);
      expect(await state()).toBe('REJECTED');
      expect(await wallet.balance(`gate-${key}`, 'USD')).toEqual({ cash: 100n, reserved: 0n });
    });

    it('is returned by the reaper when the first post lands after the denial', async () => {
      const { wallet, key, state } = await pending(answer(deny));
      await expect(wallet.reserve(betOf(key))).rejects.toMatchObject(refused);
      await h.ledger.deliverDelayed(`reserve:gate-${key}`);
      expect((await wallet.balance(`gate-${key}`, 'USD')).reserved).toBe(10n);
      expect((await wallet.expireStale()).map((r) => r.betId)).toContain(`gate-${key}`);
      expect(await wallet.balance(`gate-${key}`, 'USD')).toEqual({ cash: 100n, reserved: 0n });
      expect(await state()).toBe('EXPIRED');
    });

    it('stays PENDING when the rules, or the ledger that is asked first, do not answer', async () => {
      const { wallet, asked, key, state } = await pending(away, answer(allow));
      h.ledger.failFindFor.add(`reserve:gate-${key}`);
      try { await expect(wallet.reserve(betOf(key))).rejects.toMatchObject({ code: ErrorCode.LEDGER_UNAVAILABLE }); } finally { h.ledger.failFindFor.clear(); }
      expect(asked).toHaveLength(2);
      await expect(wallet.reserve(betOf(key))).rejects.toMatchObject({ code: ErrorCode.RULES_UNAVAILABLE });
      expect(await state()).toBe('PENDING');
      expect((await wallet.reserve(betOf(key))).state).toBe('RESERVED');
    });

    it('returns the reservation when the post lands while a denial is on its way', async () => {
      let land = async () => undefined as void;
      const { wallet, key } = await pending(async () => { await land(); return deny; });
      const other = gated(answer(allow)).wallet;
      land = async () => { await other.reserve(betOf(key)); };
      expect((await wallet.reserve(betOf(key))).state).toBe('RESERVED');
    });

    it('past its time is refused without asking, and is left to the reaper', async () => {
      const { wallet, asked, key, state } = await pending(answer(deny));
      const before = h.clock.now;
      h.clock.now = new Date(before.getTime() + 7 * 3_600_000);
      try { await expect(wallet.reserve(betOf(key))).rejects.toMatchObject({ code: ErrorCode.INVALID_STATE, detail: { state: 'PENDING' } }); } finally { h.clock.now = before; }
      expect(asked).toHaveLength(2);
      expect(await state()).toBe('PENDING');
    });

    it('with other parameters is a conflict, and nobody is asked', async () => {
      const { wallet, asked, key } = await pending(answer(allow));
      await expect(wallet.reserve(betOf(key, 11n))).rejects.toMatchObject({ code: ErrorCode.IDEMPOTENCY_CONFLICT });
      expect(asked).toHaveLength(2);
    });
  });

  it('passes the game on, and a due reality check back', async () => {
    const key = `g${++k}`;
    const { wallet, asked } = gated(answer(allow), answer({ ...allow, realityCheckDue: true }));
    await wallet.deposit(depositOf(key));
    expect(await wallet.reserve({ ...betOf(key), game: 'roulette' })).toMatchObject({ state: 'RESERVED', realityCheckDue: true });
    expect(asked[1]).toMatchObject({ game: 'roulette' });
    await expect(wallet.reserve({ ...betOf(`${key}-2`), game: 'No Such Game' })).rejects.toMatchObject({ code: ErrorCode.VALIDATION });
  });

  describe('what may stand in for the rules service', () => {
    const before = process.env.NODE_ENV;
    afterEach(() => { process.env.NODE_ENV = before; });
    const inEnv = (env: string | undefined) => { if (env === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = env; };
    const make = (rules: unknown, allowTestRules?: boolean) => () => new Wallet({ pool: h.walletDb.pool, ledger: h.ledger, rules: rules as RulesClient, ...(allowTestRules === undefined ? {} : { allowTestRules }) });
    const inline = { checkBet: async () => allow, checkDeposit: async () => allow };
    const genuine = { ...inline, [RULES_CLIENT]: true as const };

    it.each(['production', 'prod', 'Production', 'PRODUCTION', 'staging', 'Test', 'dev', '', undefined])('NODE_ENV %s: only the client of the rules service, whatever the flag says', (env) => {
      inEnv(env);
      for (const rules of [allowAllRulesForTests, { ...allowAllRulesForTests }, { ...allowAllRulesForTests, [RULES_CLIENT]: true }, inline]) {
        expect(make(rules)).toThrow(/rules client/);
        expect(make(rules, true)).toThrow(/rules client/);
      }
      expect(make(genuine)).not.toThrow();
    });
    it.each(['test', 'development'])('NODE_ENV %s: a stand-in only with allowTestRules: true', (env) => {
      inEnv(env);
      for (const rules of [allowAllRulesForTests, inline]) {
        expect(make(rules)).toThrow(/allowTestRules/);
        expect(make(rules, false)).toThrow(/allowTestRules/);
        expect(make(rules, true)).not.toThrow();
      }
      expect(make(genuine)).not.toThrow();
    });
    it('nothing, and half a client, are refused everywhere', () => {
      for (const env of ['test', 'development', 'production']) {
        inEnv(env);
        for (const rules of [undefined, null, {}, true, { checkBet: inline.checkBet }, { checkDeposit: inline.checkDeposit, [RULES_CLIENT]: true }]) expect(make(rules, true)).toThrow(/rules client/);
      }
    });
  });

  it('the stub is not part of the package', async () => {
    expect(Object.keys(await import('./index')).filter((name) => /allow|test/i.test(name))).toEqual([]);
  });
});

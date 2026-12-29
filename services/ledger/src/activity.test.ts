import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { createTestDatabase, type TestDatabase } from '@gp/db';
import { drain, outboxMigrations } from '@gp/outbox';
import { HttpLedgerClient } from '@gp/ledger-client';
import { ErrorCode, activityDeltas, type EventPayload, type PostingInput } from '@gp/contracts';
import { buildLedgerApp } from './app';
import { ledgerMigrations } from './migrations';
import { postEntry } from './ledger';

let db: TestDatabase;
let app: ReturnType<typeof buildLedgerApp>;
let client: HttpLedgerClient;
beforeAll(async () => {
  db = await createTestDatabase('ledger_activity', [outboxMigrations, ledgerMigrations]);
  app = buildLedgerApp(db.pool);
  client = new HttpLedgerClient(await app.listen({ port: 0, host: '127.0.0.1' }));
});
afterAll(async () => { await app.close(); await db.drop(); });

let n = 0;
const post = async (kind: string, postings: [string, bigint][], currency = 'USD') =>
  (await postEntry(db.pool, { client: 't', idempotencyKey: `a${++n}`, kind, currency, postings: postings.map(([accountId, amount]): PostingInput => ({ accountId, amount })) })).entry;
const deposit = (p: string, a: bigint, currency?: string) => post('deposit', [['external:deposits', -a], [`player:${p}:cash`, a]], currency);
const reserve = (p: string, a: bigint) => post('reserve', [[`player:${p}:cash`, -a], [`player:${p}:reserved`, a]]);
const giveBack = (kind: string, p: string, a: bigint) => post(kind, [[`player:${p}:reserved`, -a], [`player:${p}:cash`, a]]);
const settle = (p: string, stake: bigint, win: bigint) => post('settle', [[`player:${p}:reserved`, -stake], ['house:wagers', stake], ...(win > 0n ? [['house:payouts', -win], [`player:${p}:cash`, win]] as [string, bigint][] : [])]);
const window = () => ({ from: new Date(Date.now() - 3600_000), to: new Date(Date.now() + 3600_000) });

describe('ledger activity', () => {
  it('sums stakes, returns, payouts and deposits of one player and currency', async () => {
    const first = await deposit('p1', 1000n);
    await deposit('p1', 50n, 'EUR');
    await deposit('p10', 777n);
    await deposit('p_1', 888n);
    await reserve('p1', 300n);
    await settle('p1', 300n, 450n);
    await reserve('p1', 200n);
    await settle('p1', 200n, 0n);
    await reserve('p1', 100n);
    await giveBack('refund', 'p1', 100n);
    await reserve('p1', 60n);
    const last = await giveBack('expire', 'p1', 60n);
    const q = { playerId: 'p1', currency: 'USD', ...window() };
    expect(await client.activity(q)).toEqual({
      ...q, staked: 660n, refunded: 160n, paidOut: 450n, deposited: 1000n, entries: 9,
      byKind: [{ kind: 'deposit', entries: 1 }, { kind: 'expire', entries: 1 }, { kind: 'refund', entries: 1 }, { kind: 'reserve', entries: 4 }, { kind: 'settle', entries: 2 }],
      firstAt: first.createdAt, lastAt: last.createdAt,
    });
    expect(await client.activity({ ...q, currency: 'EUR' })).toMatchObject({ deposited: 50n, entries: 1 });
  });

  it('includes the start of the window and excludes its end', async () => {
    const e = await deposit('edge', 5n);
    const t = e.createdAt.getTime();
    const count = async (from: number, to: number) => (await client.activity({ playerId: 'edge', currency: 'USD', from: new Date(from), to: new Date(to) })).entries;
    expect(await count(t, t + 1)).toBe(1);
    expect(await count(t - 1000, t)).toBe(0);
    expect(await count(t + 1, t + 1000)).toBe(0);
  });

  it('answers zeros for a player without entries', async () => {
    expect(await client.activity({ playerId: 'nobody', currency: 'USD', ...window() })).toMatchObject({ staked: 0n, refunded: 0n, paidOut: 0n, deposited: 0n, entries: 0, byKind: [], firstAt: null, lastAt: null });
  });

  it('counts an entry once however many of the player\'s accounts it touches, and for each player of it', async () => {
    await deposit('m1', 100n);
    await post('transfer', [['player:m1:cash', -30n], ['player:m1:bonus', 10n], ['player:m2:cash', 20n]]);
    await post('__proto__', [['player:m1:cash', -1n], ['house:wagers', 1n]]);
    expect(await client.activity({ playerId: 'm1', currency: 'USD', ...window() })).toMatchObject({ entries: 3, deposited: 100n, byKind: [{ kind: '__proto__', entries: 1 }, { kind: 'deposit' }, { kind: 'transfer', entries: 1 }] });
    await post('deposit', [['player:m1:cash', -7n], ['external:deposits', 7n]]); // a debit is not a deposit
    expect(await client.activity({ playerId: 'm1', currency: 'USD', ...window() })).toMatchObject({ entries: 4, deposited: 100n });
    expect(await client.activity({ playerId: 'm2', currency: 'USD', ...window() })).toMatchObject({ entries: 1, deposited: 0n });
  });

  it('counts an entry that touches only the bonus account as an entry, and never as money', async () => {
    const e = await post('bonus', [['house:bonus_liability', -40n], ['player:bo:bonus', 40n]]);
    // The kinds that count as money do so for cash and reserved only.
    for (const kind of ['deposit', 'settle', 'refund', 'expire', 'reserve']) await post(kind, [['house:bonus_liability', -1n], ['player:bo:bonus', 1n]]);
    const a = await client.activity({ playerId: 'bo', currency: 'USD', ...window() });
    expect(a).toMatchObject({ staked: 0n, refunded: 0n, paidOut: 0n, deposited: 0n, entries: 6, firstAt: e.createdAt });
    expect(a.byKind).toContainEqual({ kind: 'bonus', entries: 1 });
    const zero = { staked: 0n, refunded: 0n, paidOut: 0n, deposited: 0n };
    expect([...activityDeltas({ kind: 'deposit', postings: [{ accountId: 'house:bonus_liability', amount: -1n }, { accountId: 'player:bo:bonus', amount: 1n }] })], 'consumers count the same').toEqual([['bo', zero]]);
  });

  it('keeps full precision when sums pass 2^53 and 2^63', async () => {
    const big = 9_000_000_000_000_000_001n;
    await deposit('big', big);
    await reserve('big', big);
    await giveBack('refund', 'big', big);
    await reserve('big', big);
    expect(await client.activity({ playerId: 'big', currency: 'USD', ...window() })).toMatchObject({ staked: 2n * big, refunded: big });
  });

  it('refuses invalid requests with a typed 400', async () => {
    const ok = { currency: 'USD', from: '2026-01-01T00:00:00Z', to: '2026-01-02T00:00:00Z' };
    const get = (q: string, player = 'p1') => app.inject({ method: 'GET', url: `/v1/players/${player}/activity?${q}` });
    const qs = (o: Record<string, string>) => new URLSearchParams(o).toString();
    expect((await get(qs(ok))).statusCode).toBe(200);
    expect((await get(qs({ ...ok, to: '2027-01-02T00:00:00.000Z' }))).statusCode, '366 days').toBe(200);
    const bad: [string, string, string?][] = [
      ['no parameters', ''], ['currency', qs({ ...ok, currency: 'usd' })], ['no currency', qs({ from: ok.from, to: ok.to })], ['repeated currency', `${qs(ok)}&currency=EUR`],
      ['repeated from', `${qs(ok)}&from=${ok.from}`], ['date only', qs({ ...ok, from: '2026-01-01' })], ['no zone', qs({ ...ok, from: '2026-01-01T00:00:00' })],
      ['impossible date', qs({ ...ok, from: '2025-02-30T00:00:00Z' })], ['equal bounds', qs({ ...ok, to: ok.from })], ['reversed', qs({ ...ok, from: ok.to, to: ok.from })],
      ['too long', qs({ ...ok, to: '2027-01-02T00:00:00.001Z' })], ['player', qs(ok), 'a:b'], ['player too long', qs(ok), 'x'.repeat(65)], ['player with encoded quote', qs(ok), 'a%27b'],
    ];
    for (const [name, q, player] of bad) {
      const res = await get(q, player);
      expect(res.statusCode, name).toBe(400);
      expect(res.json().error.code, name).toBe(ErrorCode.VALIDATION);
    }
  });

  it('agrees with the deltas computed from the events', async () => {
    const players = ['x1', 'x2', 'x3'];
    for (const p of players) await deposit(p, 1_000_000n);
    const step = fc.record({ p: fc.constantFrom(...players), stake: fc.bigInt(1n, 1000n), win: fc.bigInt(0n, 3000n), end: fc.constantFrom('settle', 'refund', 'expire', 'open') });
    for (const s of fc.sample(step, { numRuns: 60, seed: 7 })) {
      await reserve(s.p, s.stake);
      if (s.end === 'settle') await settle(s.p, s.stake, s.win);
      else if (s.end !== 'open') await giveBack(s.end, s.p, s.stake);
    }
    const totals = new Map(players.map((p) => [p, { staked: 0n, refunded: 0n, paidOut: 0n, deposited: 0n, entries: 0 }]));
    while (await drain(db.pool, {
      publish: async (m) => {
        const e = m.payload as EventPayload<'ledger.entry.posted@1'>;
        if (e.currency !== 'USD') return;
        for (const [p, d] of activityDeltas(e)) {
          const t = totals.get(p);
          if (!t) continue;
          t.staked += d.staked; t.refunded += d.refunded; t.paidOut += d.paidOut; t.deposited += d.deposited; t.entries++;
        }
      },
    }));
    for (const p of players) expect(await client.activity({ playerId: p, currency: 'USD', ...window() })).toMatchObject(totals.get(p)!);
  });
});

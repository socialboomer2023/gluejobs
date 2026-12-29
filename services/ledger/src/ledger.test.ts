import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '@gp/db';
import { outboxMigrations } from '@gp/outbox';
import { ErrorCode, type PostEntryRequest } from '@gp/contracts';
import { audit, findEntry, getBalance, listBalances, postEntry } from './ledger';
import { ledgerMigrations } from './migrations';

let db: TestDatabase;
beforeAll(async () => { db = await createTestDatabase('ledger', [outboxMigrations, ledgerMigrations]); });
afterAll(async () => { await db.drop(); });

let n = 0;
const key = () => `k${++n}`;
const deposit = (player: string, amount: bigint, currency = 'USD', k = key()): PostEntryRequest => ({
  client: 't', idempotencyKey: k, kind: 'deposit', currency,
  postings: [{ accountId: 'external:deposits', amount: -amount }, { accountId: `player:${player}:cash`, amount }],
});

describe('postEntry', () => {
  it('posts a balanced entry and updates balances', async () => {
    const { entry, replayed } = await postEntry(db.pool, deposit('a1', 1000n));
    expect(replayed).toBe(false);
    expect(entry.hash).toHaveLength(64);
    expect(await getBalance(db.pool, 'USD', 'player:a1:cash')).toBe(1000n);
    expect(await getBalance(db.pool, 'USD', 'external:deposits')).toBe(-1000n);
  });

  it('rejects unbalanced, single-posting, duplicate-account and bad-account entries', async () => {
    const base = deposit('a2', 10n);
    await expect(postEntry(db.pool, { ...base, idempotencyKey: key(), postings: [{ accountId: 'player:a2:cash', amount: 10n }, { accountId: 'external:deposits', amount: -9n }] }))
      .rejects.toMatchObject({ code: ErrorCode.VALIDATION });
    await expect(postEntry(db.pool, { ...base, idempotencyKey: key(), postings: [{ accountId: 'player:a2:cash', amount: 10n }] }))
      .rejects.toMatchObject({ code: ErrorCode.VALIDATION });
    await expect(postEntry(db.pool, { ...base, idempotencyKey: key(), postings: [{ accountId: 'player:a2:cash', amount: 10n }, { accountId: 'player:a2:cash', amount: -10n }] }))
      .rejects.toMatchObject({ code: ErrorCode.VALIDATION });
    await expect(postEntry(db.pool, { ...base, idempotencyKey: key(), postings: [{ accountId: 'bogus', amount: 10n }, { accountId: 'external:deposits', amount: -10n }] }))
      .rejects.toMatchObject({ code: ErrorCode.VALIDATION });
  });

  it('refuses to overdraw a player account and leaves no trace', async () => {
    await postEntry(db.pool, deposit('a3', 100n));
    const overdraw: PostEntryRequest = {
      client: 't', idempotencyKey: key(), kind: 'bet', currency: 'USD',
      postings: [{ accountId: 'player:a3:cash', amount: -101n }, { accountId: 'house:wagers', amount: 101n }],
    };
    await expect(postEntry(db.pool, overdraw)).rejects.toMatchObject({ code: ErrorCode.INSUFFICIENT_FUNDS });
    expect(await getBalance(db.pool, 'USD', 'player:a3:cash')).toBe(100n);
    expect(await findEntry(db.pool, 't', overdraw.idempotencyKey)).toBeNull();
  });

  it('is idempotent: same key and payload replays; different payload conflicts', async () => {
    const req = deposit('a4', 500n);
    const first = await postEntry(db.pool, req);
    const again = await postEntry(db.pool, req);
    expect(again.replayed).toBe(true);
    expect(again.entry.id).toBe(first.entry.id);
    expect(await getBalance(db.pool, 'USD', 'player:a4:cash')).toBe(500n);
    await expect(postEntry(db.pool, { ...deposit('a4', 501n), idempotencyKey: req.idempotencyKey }))
      .rejects.toMatchObject({ code: ErrorCode.IDEMPOTENCY_CONFLICT });
  });

  it('applies one entry when the same key is posted concurrently', async () => {
    const req = deposit('a5', 250n);
    const results = await Promise.all(Array.from({ length: 8 }, () => postEntry(db.pool, req)));
    expect(new Set(results.map((r) => r.entry.id)).size).toBe(1);
    expect(results.filter((r) => !r.replayed)).toHaveLength(1);
    expect(await getBalance(db.pool, 'USD', 'player:a5:cash')).toBe(250n);
  });

  it('keeps currencies in separate chains and never mixes them', async () => {
    await postEntry(db.pool, deposit('a6', 7n, 'GC'));
    expect(await getBalance(db.pool, 'GC', 'player:a6:cash')).toBe(7n);
    expect(await getBalance(db.pool, 'USD', 'player:a6:cash')).toBe(0n);
    // an account id is bound to a currency per (id, currency), so the same id in two currencies is two accounts
    const a = await audit(db.pool, 'GC');
    expect(a.chainOk && a.currencyNetZero).toBe(true);
  });

  it('lists non-zero balances by prefix', async () => {
    await postEntry(db.pool, deposit('lst', 5n));
    const rows = await listBalances(db.pool, 'USD', 'player:lst');
    expect(rows).toEqual([{ accountId: 'player:lst:cash', balance: 5n }]);
  });
});

describe('database guards', () => {
  it('refuses UPDATE, DELETE and TRUNCATE on ledger tables even for the owner', async () => {
    await postEntry(db.pool, deposit('g1', 1n));
    await expect(db.pool.query("update journal_entries set kind = 'x'")).rejects.toMatchObject({ code: '55000' });
    await expect(db.pool.query('delete from postings')).rejects.toMatchObject({ code: '55000' });
    await expect(db.pool.query('truncate postings, journal_entries cascade')).rejects.toMatchObject({ code: '55000' });
  });

  it('refuses unbalanced postings inserted around the service', async () => {
    const e = await postEntry(db.pool, deposit('g2', 1n));
    await expect(db.pool.query(
      "insert into postings (entry_seq, account_id, currency, amount) values ($1, 'external:deposits', 'USD', 5)", [e.entry.seq],
    )).rejects.toMatchObject({ code: '23514' });
  });
});

describe('audit', () => {
  it('passes on a healthy ledger', async () => {
    const report = await audit(db.pool, 'USD');
    expect(report).toMatchObject({ chainOk: true, brokenAtSeq: null, balanceMismatches: [], currencyNetZero: true });
    expect(report.entries).toBeGreaterThan(3);
  });

  it('detects a tampered entry and a drifted balance', async () => {
    const t = await createTestDatabase('ledger_tamper', [outboxMigrations, ledgerMigrations]);
    try {
      await postEntry(t.pool, deposit('t1', 100n));
      const second = await postEntry(t.pool, deposit('t1', 200n));
      await t.pool.query('alter table journal_entries disable trigger journal_entries_immutable');
      await t.pool.query("update journal_entries set kind = 'tampered' where seq = $1", [second.entry.seq]);
      await t.pool.query("update balances set balance = balance + 1 where account_id = 'player:t1:cash'");
      const report = await audit(t.pool, 'USD');
      expect(report.chainOk).toBe(false);
      expect(report.brokenAtSeq).toBe(second.entry.seq);
      expect(report.balanceMismatches).toEqual([{ accountId: 'player:t1:cash', expected: 300n, actual: 301n }]);
    } finally {
      await t.drop();
    }
  });
});

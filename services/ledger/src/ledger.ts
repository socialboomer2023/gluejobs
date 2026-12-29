import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from '@gp/db';
import { withTx } from '@gp/db';
import { enqueue } from '@gp/outbox';
import { fingerprint } from '@gp/idempotency';
import { isCurrencyCode } from '@gp/money';
import {
  ErrorCode, PlatformError, accountAllowsNegative, isValidAccountId,
  type AccountBalance, type LedgerEntry, type PostEntryRequest, type PostResult, type PostingInput,
} from '@gp/contracts';
import { GENESIS_HASH, computeHash, sortPostings } from './hash';

function validate(req: PostEntryRequest): void {
  const bad = (msg: string): never => { throw new PlatformError(ErrorCode.VALIDATION, msg); };
  if (!req.client) bad('client is required');
  if (!req.idempotencyKey) bad('idempotencyKey is required');
  if (!req.kind) bad('kind is required');
  if (!isCurrencyCode(req.currency)) bad(`invalid currency: ${req.currency}`);
  if (req.postings.length < 2) bad('an entry needs at least two postings');
  const seen = new Set<string>();
  let sum = 0n;
  for (const p of req.postings) {
    if (!isValidAccountId(p.accountId)) bad(`invalid account id: ${p.accountId}`);
    if (seen.has(p.accountId)) bad(`duplicate account in entry: ${p.accountId}`);
    seen.add(p.accountId);
    if (typeof p.amount !== 'bigint' || p.amount === 0n) bad('posting amounts must be non-zero bigints');
    sum += p.amount;
  }
  if (sum !== 0n) bad(`entry does not balance (sum ${sum})`);
}

async function loadEntry(c: Pick<PoolClient, 'query'>, row: any): Promise<LedgerEntry> {
  const postings = await c.query('select account_id, amount from postings where entry_seq = $1 order by id', [row.seq]);
  return {
    id: row.id,
    seq: Number(row.seq),
    client: row.client,
    idempotencyKey: row.idempotency_key,
    kind: row.kind,
    ref: row.ref,
    currency: row.currency,
    postings: postings.rows.map((p) => ({ accountId: p.account_id, amount: BigInt(p.amount) })),
    prevHash: row.prev_hash,
    hash: row.hash,
    createdAt: row.created_at,
  };
}

async function postInTx(c: PoolClient, req: PostEntryRequest, requestHash: string): Promise<PostResult> {
  await c.query('insert into chain_heads(currency, last_hash, last_seq) values ($1, $2, 0) on conflict do nothing', [req.currency, GENESIS_HASH]);
  const head = (await c.query('select last_hash from chain_heads where currency = $1 for update', [req.currency])).rows[0];

  const existing = await c.query('select * from journal_entries where client = $1 and idempotency_key = $2', [req.client, req.idempotencyKey]);
  if (existing.rowCount) {
    const row = existing.rows[0];
    if (row.request_hash !== requestHash) {
      throw new PlatformError(ErrorCode.IDEMPOTENCY_CONFLICT, 'idempotency key reused with a different request', { idempotencyKey: req.idempotencyKey });
    }
    return { entry: await loadEntry(c, row), replayed: true };
  }

  const id = randomUUID();
  const createdAt = new Date();
  const ref = req.ref ?? null;
  const hash = computeHash({ prevHash: head.last_hash, id, client: req.client, idempotencyKey: req.idempotencyKey, kind: req.kind, ref, currency: req.currency, postings: req.postings, createdAt });

  const inserted = await c.query(
    `insert into journal_entries (id, client, idempotency_key, request_hash, kind, ref, currency, prev_hash, hash, created_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) returning seq`,
    [id, req.client, req.idempotencyKey, requestHash, req.kind, ref, req.currency, head.last_hash, hash, createdAt],
  );
  const seq = Number(inserted.rows[0].seq);

  for (const p of req.postings) {
    await c.query('insert into accounts (id, currency, allow_negative) values ($1,$2,$3) on conflict do nothing', [p.accountId, req.currency, accountAllowsNegative(p.accountId)]);
    await c.query('insert into postings (entry_seq, account_id, currency, amount) values ($1,$2,$3,$4)', [seq, p.accountId, req.currency, p.amount.toString()]);
    const bal = await c.query(
      `insert into balances (account_id, currency, balance) values ($1,$2,$3)
       on conflict (account_id, currency) do update set balance = balances.balance + excluded.balance
       returning balance`,
      [p.accountId, req.currency, p.amount.toString()],
    );
    if (BigInt(bal.rows[0].balance) < 0n && !accountAllowsNegative(p.accountId)) {
      throw new PlatformError(ErrorCode.INSUFFICIENT_FUNDS, `insufficient funds in ${p.accountId}`, { accountId: p.accountId, currency: req.currency });
    }
  }

  await c.query('update chain_heads set last_hash = $2, last_seq = $3 where currency = $1', [req.currency, hash, seq]);

  const entry: LedgerEntry = { id, seq, client: req.client, idempotencyKey: req.idempotencyKey, kind: req.kind, ref, currency: req.currency, postings: req.postings, prevHash: head.last_hash, hash, createdAt };
  await enqueue(c, 'ledger.entry.posted', id, { id, seq, kind: req.kind, ref, currency: req.currency, postings: req.postings });
  return { entry, replayed: false };
}

/** Atomically appends one balanced single-currency entry. Replaying the same (client, key, payload) returns the original. */
export async function postEntry(pool: Pool, req: PostEntryRequest): Promise<PostResult> {
  validate(req);
  const requestHash = fingerprint({ kind: req.kind, ref: req.ref ?? null, currency: req.currency, postings: sortPostings(req.postings) });
  for (let attempt = 0; ; attempt++) {
    try {
      return await withTx(pool, (c) => postInTx(c, req, requestHash));
    } catch (e: any) {
      // Two first-time posts with one key can race on the unique index; the retry will see the winner and replay it.
      if (e?.code === '23505' && attempt === 0) continue;
      throw e;
    }
  }
}

export async function findEntry(pool: Pool, client: string, idempotencyKey: string): Promise<LedgerEntry | null> {
  const r = await pool.query('select * from journal_entries where client = $1 and idempotency_key = $2', [client, idempotencyKey]);
  return r.rowCount ? loadEntry(pool, r.rows[0]) : null;
}

export async function getBalance(pool: Pool, currency: string, accountId: string): Promise<bigint> {
  const r = await pool.query('select balance from balances where currency = $1 and account_id = $2', [currency, accountId]);
  return r.rowCount ? BigInt(r.rows[0].balance) : 0n;
}

export async function listBalances(pool: Pool, currency: string, prefix: string): Promise<AccountBalance[]> {
  const like = `${prefix.replace(/[\\%_]/g, '\\$&')}%`;
  const r = await pool.query(
    "select account_id, balance from balances where currency = $1 and account_id like $2 escape '\\' and balance <> 0 order by account_id",
    [currency, like],
  );
  return r.rows.map((row) => ({ accountId: row.account_id, balance: BigInt(row.balance) }));
}

export interface AuditReport {
  currency: string;
  entries: number;
  chainOk: boolean;
  brokenAtSeq: number | null;
  balanceMismatches: { accountId: string; expected: bigint; actual: bigint }[];
  currencyNetZero: boolean;
}

/** Re-verifies the hash chain, rebuilds balances from postings, and checks the currency nets to zero. */
export async function audit(pool: Pool, currency: string): Promise<AuditReport> {
  const entries = await pool.query('select * from journal_entries where currency = $1 order by seq', [currency]);
  let prev = GENESIS_HASH;
  let brokenAtSeq: number | null = null;
  for (const row of entries.rows) {
    const entry = await loadEntry(pool, row);
    const expected = computeHash({ ...entry, prevHash: prev });
    if (row.prev_hash !== prev || row.hash !== expected) { brokenAtSeq = entry.seq; break; }
    prev = row.hash;
  }

  const rebuilt = await pool.query('select account_id, sum(amount)::text as total from postings where currency = $1 group by account_id', [currency]);
  const cached = await pool.query('select account_id, balance from balances where currency = $1', [currency]);
  const expectedMap = new Map(rebuilt.rows.map((r) => [r.account_id as string, BigInt(r.total)]));
  const actualMap = new Map(cached.rows.map((r) => [r.account_id as string, BigInt(r.balance)]));
  const mismatches: AuditReport['balanceMismatches'] = [];
  for (const id of new Set([...expectedMap.keys(), ...actualMap.keys()])) {
    const expected = expectedMap.get(id) ?? 0n;
    const actual = actualMap.get(id) ?? 0n;
    if (expected !== actual) mismatches.push({ accountId: id, expected, actual });
  }
  const net = [...expectedMap.values()].reduce((a, b) => a + b, 0n);

  return { currency, entries: entries.rowCount ?? 0, chainOk: brokenAtSeq === null, brokenAtSeq, balanceMismatches: mismatches, currencyNetZero: net === 0n };
}

export type { PostingInput };

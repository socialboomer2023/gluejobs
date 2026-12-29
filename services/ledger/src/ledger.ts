import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from '@gp/db';
import { withClient, withTx } from '@gp/db';
import { enqueueEvent } from '@gp/outbox';
import { fingerprint } from '@gp/idempotency';
import { isCurrencyCode } from '@gp/money';
import {
  ErrorCode, PlatformError, accountAllowsNegative, isLedgerText, isValidAccountId, ledgerTextRule, solePlayerIdOf,
  type AccountBalance, type EventPayload, type LedgerEntry, type PostEntryRequest, type PostResult, type PostingInput,
} from '@gp/contracts';
import { GENESIS_HASH, computeHash, sortPostings } from './hash';

const INT64_MAX = 9223372036854775807n;

function validate(req: PostEntryRequest): void {
  const bad = (msg: string): never => { throw new PlatformError(ErrorCode.VALIDATION, msg); };
  for (const field of ['client', 'idempotencyKey', 'kind'] as const) {
    if (!isLedgerText(field, req[field])) bad(ledgerTextRule(field));
  }
  if (req.ref !== undefined && req.ref !== null && !isLedgerText('ref', req.ref)) bad(ledgerTextRule('ref'));
  if (!isCurrencyCode(req.currency)) bad(`invalid currency: ${req.currency}`);
  if (!Array.isArray(req.postings)) bad('postings must be an array');
  if (req.postings.length < 2) bad('an entry needs at least two postings');
  const seen = new Set<string>();
  let sum = 0n;
  for (const p of req.postings) {
    if (!p || !isValidAccountId(p.accountId)) bad(`invalid account id: ${p?.accountId}`);
    if (seen.has(p.accountId)) bad(`duplicate account in entry: ${p.accountId}`);
    seen.add(p.accountId);
    if (typeof p.amount !== 'bigint' || p.amount === 0n) bad('posting amounts must be non-zero bigints');
    if (p.amount > INT64_MAX || p.amount < -INT64_MAX) bad('posting amount out of int64 range');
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
    // Row-lock the balance, check funds in code (so the right error code surfaces), then apply. The table CHECK is a backstop.
    const allowNeg = accountAllowsNegative(p.accountId);
    await c.query('insert into balances (account_id, currency, balance, allow_negative) values ($1,$2,0,$3) on conflict do nothing', [p.accountId, req.currency, allowNeg]);
    const cur = BigInt((await c.query('select balance from balances where account_id = $1 and currency = $2 for update', [p.accountId, req.currency])).rows[0].balance);
    const next = cur + p.amount;
    if (next < 0n && !allowNeg) {
      throw new PlatformError(ErrorCode.INSUFFICIENT_FUNDS, `insufficient funds in ${p.accountId}`, { accountId: p.accountId, currency: req.currency });
    }
    await c.query('update balances set balance = $3 where account_id = $1 and currency = $2', [p.accountId, req.currency, next.toString()]);
  }

  await c.query('update chain_heads set last_hash = $2, last_seq = $3 where currency = $1', [req.currency, hash, seq]);

  const entry: LedgerEntry = { id, seq, client: req.client, idempotencyKey: req.idempotencyKey, kind: req.kind, ref, currency: req.currency, postings: req.postings, prevHash: head.last_hash, hash, createdAt };
  const event: EventPayload<'ledger.entry.posted@1'> = {
    id, seq, client: req.client, idempotencyKey: req.idempotencyKey, kind: req.kind, ref, currency: req.currency, playerId: solePlayerIdOf(req.postings), createdAt: createdAt.toISOString(),
    postings: req.postings.map((p) => ({ accountId: p.accountId, amount: p.amount.toString() })),
  };
  await enqueueEvent(c, { type: 'ledger.entry.posted', version: 1, key: id, payload: event, producer: 'ledger' });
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
      // Database backstops (balance trigger / CHECK / numeric range) surface as validation failures, not raw pg errors.
      if (e?.code === '23514' || e?.code === '22003') throw new PlatformError(ErrorCode.VALIDATION, 'entry rejected by ledger constraints', { pgCode: e.code });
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
  /** True when the last verified entry equals chain_heads (guards against tail truncation). */
  headMatches: boolean;
  brokenAtSeq: number | null;
  balanceMismatches: { accountId: string; expected: bigint; actual: bigint }[];
  currencyNetZero: boolean;
}

const AUDIT_PAGE = 500;

/**
 * Re-verifies the hash chain from genesis and anchors it to chain_heads, rebuilds balances from postings,
 * and checks the currency nets to zero. Everything is read in one REPEATABLE READ snapshot.
 */
export async function audit(pool: Pool, currency: string): Promise<AuditReport> {
  return withClient(pool, async (c, discard) => {
    try {
      await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      await c.query('set local statement_timeout = 0'); // full scans of a large ledger may outlast the service timeout; nothing is locked
      let prev = GENESIS_HASH;
      let lastSeq = 0;
      let count = 0;
      let brokenAtSeq: number | null = null;
      for (;;) {
        const page = await c.query('select * from journal_entries where currency = $1 and seq > $2 order by seq limit $3', [currency, lastSeq, AUDIT_PAGE]);
        if (!page.rowCount) break;
        const seqs = page.rows.map((r) => r.seq);
        const ps = await c.query('select entry_seq, account_id, amount from postings where entry_seq = any($1::bigint[]) order by entry_seq, id', [seqs]);
        const bySeq = new Map<string, { accountId: string; amount: bigint }[]>();
        for (const p of ps.rows) {
          const k = String(p.entry_seq);
          if (!bySeq.has(k)) bySeq.set(k, []);
          bySeq.get(k)!.push({ accountId: p.account_id, amount: BigInt(p.amount) });
        }
        for (const row of page.rows) {
          const expected = computeHash({
            prevHash: prev, id: row.id, client: row.client, idempotencyKey: row.idempotency_key, kind: row.kind, ref: row.ref,
            currency: row.currency, postings: bySeq.get(String(row.seq)) ?? [], createdAt: row.created_at,
          });
          if (row.prev_hash !== prev || row.hash !== expected) { brokenAtSeq = Number(row.seq); break; }
          prev = row.hash;
          lastSeq = Number(row.seq);
          count++;
        }
        if (brokenAtSeq !== null || page.rowCount < AUDIT_PAGE) break;
      }

      const headRow = (await c.query('select last_hash, last_seq from chain_heads where currency = $1', [currency])).rows[0];
      let headMatches: boolean;
      if (brokenAtSeq !== null) headMatches = false;
      else if (count === 0) headMatches = !headRow || (Number(headRow.last_seq) === 0 && headRow.last_hash === GENESIS_HASH);
      else headMatches = !!headRow && Number(headRow.last_seq) === lastSeq && headRow.last_hash === prev;

      const rebuilt = await c.query('select account_id, sum(amount)::text as total from postings where currency = $1 group by account_id', [currency]);
      const cached = await c.query('select account_id, balance from balances where currency = $1', [currency]);
      await c.query('COMMIT');
      const expectedMap = new Map(rebuilt.rows.map((r) => [r.account_id as string, BigInt(r.total)]));
      const actualMap = new Map(cached.rows.map((r) => [r.account_id as string, BigInt(r.balance)]));
      const mismatches: AuditReport['balanceMismatches'] = [];
      for (const id of new Set([...expectedMap.keys(), ...actualMap.keys()])) {
        const expected = expectedMap.get(id) ?? 0n;
        const actual = actualMap.get(id) ?? 0n;
        if (expected !== actual) mismatches.push({ accountId: id, expected, actual });
      }
      const net = [...expectedMap.values()].reduce((a, b) => a + b, 0n);
      return { currency, entries: count, chainOk: brokenAtSeq === null && headMatches, headMatches, brokenAtSeq, balanceMismatches: mismatches, currencyNetZero: net === 0n };
    } catch (e) {
      await c.query('ROLLBACK').catch(discard);
      throw e;
    }
  });
}

export type { PostingInput };

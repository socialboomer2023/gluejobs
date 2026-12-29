import type { Pool } from '@gp/db';
import { isCurrencyCode } from '@gp/money';
import {
  ACTIVITY_RULES, ErrorCode, MAX_ACTIVITY_WINDOW_MS, PLAYER_ID_RE, PlatformError, isIsoInstant, playerAccount,
  type ActivityAmount, type ActivityQuery, type PlayerActivity,
} from '@gp/contracts';

const bad = (msg: string) => new PlatformError(ErrorCode.VALIDATION, msg);

/** Validates the raw parts of an activity request. Every one is `unknown`: a repeated query parameter arrives as an array. */
export function parseActivityQuery(raw: { playerId: unknown; currency?: unknown; from?: unknown; to?: unknown }): ActivityQuery {
  const { playerId, currency } = raw;
  if (typeof playerId !== 'string' || !PLAYER_ID_RE.test(playerId)) throw bad('invalid player id');
  if (typeof currency !== 'string' || !isCurrencyCode(currency)) throw bad('invalid currency');
  if (!isIsoInstant(raw.from) || !isIsoInstant(raw.to)) throw bad('from and to must be UTC instants such as 2026-01-31T00:00:00.000Z');
  const from = new Date(raw.from);
  const to = new Date(raw.to);
  if (from >= to) throw bad('from must be before to');
  if (to.getTime() - from.getTime() > MAX_ACTIVITY_WINDOW_MS) throw bad('the window must not exceed 366 days');
  return { playerId, currency, from, to };
}

const sumOf = (amount: ActivityAmount): string =>
  `coalesce(sum(p.amount) filter (where p.amount > 0 and (${ACTIVITY_RULES.filter((r) => r.amount === amount)
    .map((r) => `(j.kind = '${r.kind}' and p.account_id = ${r.account === 'cash' ? '$1' : '$2'})`).join(' or ')})), 0)::text`;

/** Grouped by kind, so that one statement, and therefore one snapshot, gives totals and counts that agree. */
export const ACTIVITY_SQL = `
  select j.kind, count(distinct j.seq)::text as entries, min(j.created_at) as first_at, max(j.created_at) as last_at,
         ${sumOf('staked')} as staked, ${sumOf('refunded')} as refunded, ${sumOf('paidOut')} as paid_out, ${sumOf('deposited')} as deposited
  from postings p join journal_entries j on j.seq = p.entry_seq
  where p.account_id in ($1, $2, $3) and p.currency = $4 and j.currency = $4 and j.created_at >= $5 and j.created_at < $6
  group by j.kind`;

export const activityParams = (q: ActivityQuery): unknown[] =>
  [playerAccount(q.playerId, 'cash'), playerAccount(q.playerId, 'reserved'), playerAccount(q.playerId, 'bonus'), q.currency, q.from, q.to];

/**
 * A player's activity from the postings alone: the reference for counters that other services build from events. An entry
 * gets its `createdAt` shortly before it commits, so a window that ended just now can still grow; reconcile closed windows
 * some seconds after their end.
 */
export async function getActivity(pool: Pool, q: ActivityQuery): Promise<PlayerActivity> {
  const { rows } = await pool.query(ACTIVITY_SQL, activityParams(q));
  const sum = (column: string) => rows.reduce((t: bigint, r) => t + BigInt(r[column]), 0n);
  const times = (column: string) => rows.map((r) => (r[column] as Date).getTime());
  return {
    ...q,
    staked: sum('staked'), refunded: sum('refunded'), paidOut: sum('paid_out'), deposited: sum('deposited'),
    entries: rows.reduce((n: number, r) => n + Number(r.entries), 0),
    byKind: rows.map((r) => ({ kind: r.kind as string, entries: Number(r.entries) })).sort((a, b) => (a.kind < b.kind ? -1 : 1)),
    firstAt: rows.length ? new Date(Math.min(...times('first_at'))) : null,
    lastAt: rows.length ? new Date(Math.max(...times('last_at'))) : null,
  };
}

import { z } from 'zod';
import { isCurrencyCode } from '@gp/money';
import { PLAYER_ID_RE, playerAccount } from './accounts';
import { playerIdsOf } from './events';
import { isIsoInstant } from './time';

/** What a player did in one currency within `from <= createdAt < to`, computed from the ledger's postings. */
export interface PlayerActivity {
  playerId: string;
  currency: string;
  from: Date;
  to: Date;
  /** Stakes moved into `reserved` by `reserve` entries. Includes stakes that were returned later. */
  staked: bigint;
  /** Stakes returned to `cash` by `refund` and `expire` entries. */
  refunded: bigint;
  /** Winnings credited to `cash` by `settle` entries. */
  paidOut: bigint;
  /** Credited to `cash` by `deposit` entries. */
  deposited: bigint;
  /** Entries of any kind that touch an account of the player, `bonus` included. No amount above counts the bonus account. */
  entries: number;
  /** The same entries by kind, sorted by kind. */
  byKind: { kind: string; entries: number }[];
  firstAt: Date | null;
  lastAt: Date | null;
}

export interface ActivityQuery {
  playerId: string;
  currency: string;
  /** Inclusive. */
  from: Date;
  /** Exclusive. */
  to: Date;
}

/** For services that reconcile their own counters against the ledger. */
export interface LedgerActivityReader {
  activity(query: ActivityQuery): Promise<PlayerActivity>;
}

export const MAX_ACTIVITY_WINDOW_MS = 366 * 24 * 60 * 60 * 1000;

export type ActivityAmount = 'staked' | 'refunded' | 'paidOut' | 'deposited';

/** Which credits count as what. The ledger's activity query and `activityDeltas` both follow this table. */
export const ACTIVITY_RULES: readonly { kind: string; account: 'cash' | 'reserved'; amount: ActivityAmount }[] = [
  { kind: 'reserve', account: 'reserved', amount: 'staked' },
  { kind: 'refund', account: 'cash', amount: 'refunded' },
  { kind: 'expire', account: 'cash', amount: 'refunded' },
  { kind: 'settle', account: 'cash', amount: 'paidOut' },
  { kind: 'deposit', account: 'cash', amount: 'deposited' },
];

export type ActivityDelta = Record<ActivityAmount, bigint>;

/**
 * What one posted entry adds to the activity of every player it touches; each of them also gets one more entry. Adding these
 * up over the `ledger.entry.posted` events of a window gives what the ledger's activity endpoint answers for it.
 */
export function activityDeltas(entry: { kind: string; postings: readonly { accountId: string; amount: string | bigint }[] }): Map<string, ActivityDelta> {
  const out = new Map<string, ActivityDelta>();
  for (const playerId of playerIdsOf(entry.postings)) {
    const delta: ActivityDelta = { staked: 0n, refunded: 0n, paidOut: 0n, deposited: 0n };
    for (const rule of ACTIVITY_RULES) {
      if (rule.kind !== entry.kind) continue;
      for (const p of entry.postings) {
        const amount = BigInt(p.amount);
        if (amount > 0n && p.accountId === playerAccount(playerId, rule.account)) delta[rule.amount] += amount;
      }
    }
    out.set(playerId, delta);
  }
  return out;
}

// ---- wire format ----

export interface PlayerActivityJson {
  playerId: string;
  currency: string;
  from: string;
  to: string;
  staked: string;
  refunded: string;
  paidOut: string;
  deposited: string;
  entries: number;
  byKind: { kind: string; entries: number }[];
  firstAt: string | null;
  lastAt: string | null;
}

export const activityToJson = (a: PlayerActivity): PlayerActivityJson => ({
  ...a,
  from: a.from.toISOString(), to: a.to.toISOString(),
  staked: a.staked.toString(), refunded: a.refunded.toString(), paidOut: a.paidOut.toString(), deposited: a.deposited.toString(),
  firstAt: a.firstAt?.toISOString() ?? null, lastAt: a.lastAt?.toISOString() ?? null,
});

const instant = z.string().refine(isIsoInstant, 'invalid instant').transform((v) => new Date(v));
/** A sum may exceed the 64-bit range of a single posting. */
const total = z.string().max(40).regex(/^(0|[1-9]\d*)$/).transform(BigInt);
const count = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);

export const PlayerActivityJsonSchema = z
  .object({
    playerId: z.string().regex(PLAYER_ID_RE),
    currency: z.string().refine(isCurrencyCode),
    from: instant,
    to: instant,
    staked: total, refunded: total, paidOut: total, deposited: total,
    entries: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    byKind: z.array(z.object({ kind: z.string().min(1).max(64), entries: count }).strict()),
    firstAt: instant.nullable(),
    lastAt: instant.nullable(),
  })
  .strict()
  .superRefine((a, ctx) => {
    const bad = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
    if (a.byKind.reduce((n, k) => n + k.entries, 0) !== a.entries) bad('byKind', 'counts do not add up to entries');
    if (new Set(a.byKind.map((k) => k.kind)).size !== a.byKind.length) bad('byKind', 'duplicate kind');
    if (a.entries === 0) {
      if (a.firstAt || a.lastAt || a.staked || a.refunded || a.paidOut || a.deposited) bad('entries', 'activity without entries');
    } else if (!a.firstAt || !a.lastAt || a.firstAt > a.lastAt || a.firstAt < a.from || a.lastAt >= a.to) {
      bad('firstAt', 'entry times do not fit the window');
    }
  });

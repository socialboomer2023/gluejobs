import { z } from 'zod';
import type { Pool } from '@gp/db';
import { PLAYER_ID_RE, playerAccount } from '@gp/contracts';
import { isCurrencyCode } from '@gp/money';

export const EntriesParams = z.object({ playerId: z.string().regex(PLAYER_ID_RE) });
export const EntriesQuery = z
  .object({
    currency: z.string().refine(isCurrencyCode, 'invalid currency').optional(),
    limit: z.string().regex(/^\d{1,3}$/).transform(Number).pipe(z.number().min(1).max(100)).default('50'),
    /** `next` of the page before. */
    before: z.string().regex(/^[1-9]\d{0,15}$/).optional(),
  })
  .strict();

export interface PlayerEntry {
  id: string;
  seq: number;
  client: string;
  idempotencyKey: string;
  kind: string;
  ref: string | null;
  currency: string;
  createdAt: string;
  /** What the entry changed in each account of the player. */
  cash: string;
  reserved: string;
  bonus: string;
}

/** The statement of a player, newest first. */
export async function listPlayerEntries(pool: Pool, playerId: string, q: z.output<typeof EntriesQuery>): Promise<{ entries: PlayerEntry[]; next: string | null }> {
  const { rows } = await pool.query(
    `with own as (
       select entry_seq, coalesce(sum(amount) filter (where account_id = $1), 0) as cash, coalesce(sum(amount) filter (where account_id = $2), 0) as reserved, coalesce(sum(amount) filter (where account_id = $3), 0) as bonus
       from postings where account_id in ($1, $2, $3) and ($4::text is null or currency = $4) and ($5::bigint is null or entry_seq < $5)
       group by entry_seq order by entry_seq desc limit $6
     )
     select j.*, own.cash::text, own.reserved::text, own.bonus::text from own join journal_entries j on j.seq = own.entry_seq order by j.seq desc`,
    [playerAccount(playerId, 'cash'), playerAccount(playerId, 'reserved'), playerAccount(playerId, 'bonus'), q.currency ?? null, q.before ?? null, q.limit + 1],
  );
  const page = rows.slice(0, q.limit);
  return {
    entries: page.map((r) => ({ id: r.id, seq: Number(r.seq), client: r.client, idempotencyKey: r.idempotency_key, kind: r.kind, ref: r.ref, currency: r.currency, createdAt: r.created_at.toISOString(), cash: r.cash, reserved: r.reserved, bonus: r.bonus })),
    next: rows.length > q.limit ? String(page.at(-1)!.seq) : null,
  };
}

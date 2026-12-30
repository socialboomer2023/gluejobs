import { z } from 'zod';
import { GAME_ID_RE, TABLE_ID_RE, type EventName } from '@gp/contracts';
import type { Handlers } from '@gp/consumer';
import type { Queryable } from '@gp/outbox';
import { parseInput } from './errors';

export const RTP_GROUP = 'rgs-rtp';
export const RTP_TOPICS = ['rgs.bet'];
export const RTP_IGNORED: EventName[] = ['rgs.bet.placed@1', 'rgs.bet.voided@1'];

/** Counts every settled bet once. The consumer runs on the database of the engine; duplicates are dropped by event id. */
export const rtpHandlers: Handlers = {
  'rgs.bet.settled@1': async ({ payload: p }, tx) => {
    await tx.query(
      `insert into rtp_totals as t (game_id, config_key, config_version, table_id, currency, bets, wagered, paid) values ($1,$2,$3,$4,$5,1,$6,$7)
       on conflict (game_id, config_key, config_version, table_id, currency) do update set bets = t.bets + 1, wagered = t.wagered + excluded.wagered, paid = t.paid + excluded.paid`,
      [p.gameId, p.configKey, p.configVersion, p.tableId, p.currency, p.amount, p.payout],
    );
  },
};

export interface RtpTotals { bets: number; wagered: bigint; paid: bigint }
interface RtpKey { gameId: string; configKey: string; configVersion: number; tableId: string; currency: string }
export interface RtpRow extends RtpKey, RtpTotals {
  /** paid / wagered in millionths, rounded down. */
  rtpPpm: bigint;
}

const FilterSchema = z.object({ gameId: z.string().regex(GAME_ID_RE).optional(), tableId: z.string().regex(TABLE_ID_RE).optional() }).strict();
export type RtpFilter = z.input<typeof FilterSchema>;

const keyOf = (r: any): RtpKey => ({ gameId: r.game_id, configKey: r.config_key, configVersion: r.config_version, tableId: r.table_id, currency: r.currency });

/** The running RTP, as far as the events have been counted. Compare it with the theoretical one of the configuration version. */
export async function readRtp(db: Queryable, filter: RtpFilter = {}): Promise<RtpRow[]> {
  const f = parseInput(FilterSchema, filter);
  const { rows } = await db.query(
    `select game_id, config_key, config_version, table_id, currency, bets::text, wagered::text, paid::text from rtp_totals
     where ($1::text is null or game_id = $1) and ($2::text is null or table_id = $2) order by game_id, table_id, config_key, config_version, currency`,
    [f.gameId ?? null, f.tableId ?? null],
  );
  return rows.map((r) => {
    const [wagered, paid] = [BigInt(r.wagered), BigInt(r.paid)];
    return { ...keyOf(r), bets: Number(r.bets), wagered, paid, rtpPpm: (paid * 1_000_000n) / wagered };
  });
}

export interface RtpDifference extends RtpKey { events: RtpTotals | null; stored: RtpTotals | null }

/** Compares the totals from events with the bets themselves. Differences are normal while events are on their way. Reads all bets. */
export async function compareRtp(db: Queryable): Promise<RtpDifference[]> {
  const { rows } = await db.query(
    `with b as (select r.game_id, r.config_key, r.config_version, r.table_id, b.currency, count(*) as bets, sum(b.amount) as wagered, sum(b.payout) as paid
                from bets b join rounds r using (round_id) where b.state = 'SETTLED' group by 1, 2, 3, 4, 5)
     select game_id, config_key, config_version, table_id, currency, t.bets::text as e_bets, t.wagered::text as e_wagered, t.paid::text as e_paid, b.bets::text as s_bets, b.wagered::text as s_wagered, b.paid::text as s_paid
     from rtp_totals t full join b using (game_id, config_key, config_version, table_id, currency)
     where (t.bets, t.wagered, t.paid) is distinct from (b.bets, b.wagered, b.paid) order by 1, 4, 2, 3, 5`,
  );
  const totals = (bets: string | null, wagered: string, paid: string): RtpTotals | null => (bets === null ? null : { bets: Number(bets), wagered: BigInt(wagered), paid: BigInt(paid) });
  return rows.map((r) => ({ ...keyOf(r), events: totals(r.e_bets, r.e_wagered, r.e_paid), stored: totals(r.s_bets, r.s_wagered, r.s_paid) }));
}

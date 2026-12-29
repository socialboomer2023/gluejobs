import { activityDeltas } from '@gp/contracts';
import type { Handlers } from '../src/index';

export const TOPIC = 'ledger.entry';

export const COUNTER_TABLE = `create table player_activity (
  player_id text not null, currency text not null,
  staked numeric not null default 0, refunded numeric not null default 0, paid_out numeric not null default 0, deposited numeric not null default 0,
  entries int not null default 0, last_seq bigint not null default 0, disorder int not null default 0,
  primary key (player_id, currency))`;

/** Adds each entry to the counters of every player it touches. Additions commute, so entries of several players may come in any order. */
export const activityHandlers: Handlers = {
  'ledger.entry.posted@1': async ({ payload: e }, tx) => {
    // An entry of several players is keyed by its own id: it has no order relative to the others, so it is left out of the check.
    const orderedSeq = e.playerId === null ? 0 : e.seq;
    for (const [playerId, d] of activityDeltas(e)) {
      await tx.query(
        `insert into player_activity as a (player_id, currency, staked, refunded, paid_out, deposited, entries, last_seq) values ($1,$2,$3,$4,$5,$6,1,$7)
         on conflict (player_id, currency) do update set staked = a.staked + excluded.staked, refunded = a.refunded + excluded.refunded,
           paid_out = a.paid_out + excluded.paid_out, deposited = a.deposited + excluded.deposited, entries = a.entries + 1,
           disorder = a.disorder + (case when excluded.last_seq > 0 and excluded.last_seq < a.last_seq then 1 else 0 end), last_seq = greatest(a.last_seq, excluded.last_seq)`,
        [playerId, e.currency, d.staked.toString(), d.refunded.toString(), d.paidOut.toString(), d.deposited.toString(), orderedSeq],
      );
    }
  },
};

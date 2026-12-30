import { NonRetryableError, type Handlers, type Tx } from '@gp/consumer';
import { activityDeltas, type ActivityDelta, type EventEnvelope, type EventPayload } from '@gp/contracts';
import { AUTHORIZATIONS, COUNTERS_GROUP, ELIGIBILITY_GROUP } from './checks';
import { bucketStart } from './periods';
import { lockPlayer } from './store';

export { COUNTERS_GROUP, ELIGIBILITY_GROUP };
export const COUNTERS_TOPICS = ['ledger.entry'];
export const ELIGIBILITY_TOPICS = ['player'];

type Entry = EventPayload<'ledger.entry.posted@1'>;

/** The wallet reserves the stake of a bet under `reserve:<bet>` and ends the bet under `close:<bet>`. */
const RESERVE = 'reserve:';
const CLOSE = 'close:';

/** Books a returned stake on the bucket of the stake itself. */
const bookReturn = (tx: Tx, playerId: string, currency: string, stakedAt: Date, amount: string) =>
  tx.query('update player_counters set returned = returned + $4 where player_id = $1 and currency = $2 and bucket_start = $3', [playerId, currency, bucketStart(stakedAt), amount]);

/** Whether the entry is new. The same entry can come under two event ids, when a producer's outbox was filled again. */
async function markApplied(tx: Tx, e: Entry, playerId: string, d: ActivityDelta): Promise<boolean> {
  const inserted = await tx.query(
    `insert into applied_entries (client, idempotency_key, player_id, entry_id, kind, currency, staked, refunded, paid_out, deposited, created_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) on conflict do nothing`,
    [e.client, e.idempotencyKey, playerId, e.id, e.kind, e.currency, d.staked.toString(), d.refunded.toString(), d.paidOut.toString(), d.deposited.toString(), e.createdAt],
  );
  if (inserted.rowCount) return true;
  const { rows: [r] } = await tx.query('select entry_id from applied_entries where client = $1 and idempotency_key = $2 and player_id = $3', [e.client, e.idempotencyKey, playerId]);
  if (r?.entry_id !== e.id) throw new NonRetryableError('another ledger entry was counted under the same client and key');
  return false;
}

async function countEntry(e: Entry, tx: Tx): Promise<void> {
  // Sorted, so that two entries of the same players cannot wait for each other.
  for (const [playerId, d] of [...activityDeltas(e)].sort(([a], [b]) => (a < b ? -1 : 1))) {
    await lockPlayer(tx, playerId, e.currency);
    if (!(await markApplied(tx, e, playerId, d))) continue;
    await tx.query(
      `insert into player_counters as c (player_id, currency, bucket_start, staked, refunded, paid_out, deposited, entries) values ($1,$2,$3,$4,$5,$6,$7,1)
       on conflict (player_id, currency, bucket_start) do update set staked = c.staked + excluded.staked, refunded = c.refunded + excluded.refunded,
         paid_out = c.paid_out + excluded.paid_out, deposited = c.deposited + excluded.deposited, entries = c.entries + 1`,
      [playerId, e.currency, bucketStart(new Date(e.createdAt)), d.staked.toString(), d.refunded.toString(), d.paidOut.toString(), d.deposited.toString()],
    );
    await matchReturn(tx, e, playerId);
  }
  if (e.client === 'wallet') await releaseAuthorization(tx, e);
}

/**
 * Finds the other half of a stake and its return. Usually the stake is there first; after a dead letter it can be the other way
 * round, and until both are there nothing is given back.
 */
async function matchReturn(tx: Tx, e: Entry, playerId: string): Promise<void> {
  const prefix = [RESERVE, CLOSE].find((x) => e.idempotencyKey.startsWith(x));
  if (prefix === undefined) return;
  const bet = e.idempotencyKey.slice(prefix.length);
  const { rows: [r] } = await tx.query(
    `select s.created_at, least(s.staked, c.refunded)::text as amount from applied_entries s
     join applied_entries c on c.client = s.client and c.player_id = s.player_id and c.currency = s.currency and c.idempotency_key = $3
     where s.client = $1 and s.idempotency_key = $2 and s.player_id = $4 and s.currency = $5`,
    [e.client, RESERVE + bet, CLOSE + bet, playerId, e.currency],
  );
  if (r && r.amount !== '0') await bookReturn(tx, playerId, e.currency, r.created_at, r.amount);
}

/** From here on the amount is in the counters. An authorization that had expired is marked too, so that no retry opens it again. */
async function releaseAuthorization(tx: Tx, e: Entry): Promise<void> {
  for (const { table, id, prefix } of Object.values(AUTHORIZATIONS)) {
    if (!e.idempotencyKey.startsWith(prefix)) continue;
    await tx.query(`update ${table} set released_at = coalesce(released_at, $2), release_reason = 'posted' where ${id} = $1 and verdict = 'allow'`, [e.idempotencyKey.slice(prefix.length), e.createdAt]);
  }
}

export const counterHandlers: Handlers = {
  'ledger.entry.posted@1': ({ payload }, tx) => countEntry(payload, tx),
};

/** The number of the event in the outbox of the player service. Changes of one player are committed in this order. */
const outboxNumber = (event: EventEnvelope): bigint => BigInt(event.id.slice(event.id.indexOf(':') + 1));

/** Longer than any transaction of the player service, whose start is the time of its events: it can have waited for a lock. */
const MAX_TIME_SKEW_MS = 60_000;

/**
 * Whether the event is newer than the one that `what` came from; an older one, such as a replayed dead letter, changes nothing.
 * The number decides. The time must agree with it: if the outbox was numbered anew after a restore, or a clock went back, a new
 * self-exclusion could look old. That is a fault, so that the event is dead-lettered and the player refused until an operator has
 * looked, and never a silent skip. The same goes for a number that is not higher when the time of the last event is unknown (rows
 * from before migration 003): nothing then shows that the event is really old.
 */
async function isNewer(tx: Tx, event: EventEnvelope, playerId: string, what: 'kyc' | 'status'): Promise<boolean> {
  await tx.query('insert into player_eligibility (player_id) values ($1) on conflict do nothing', [playerId]);
  const { rows: [r] } = await tx.query(`select ${what}_seq as seq, ${what}_at as at from player_eligibility where player_id = $1 for update`, [playerId]);
  const newer = outboxNumber(event) > BigInt(r.seq);
  if (!newer && r.at === null) throw new NonRetryableError('the number of the event is not higher than the last one, whose time is not known: was the outbox of the producer numbered anew?');
  const later = r.at === null ? 0 : Date.parse(event.occurredAt) - r.at.getTime();
  if (newer ? later < -MAX_TIME_SKEW_MS : later > MAX_TIME_SKEW_MS) throw new NonRetryableError('the number and the time of the event contradict each other: was the outbox of the producer numbered anew?');
  return newer;
}

export const eligibilityHandlers: Handlers = {
  'player.created@1': async ({ payload: { playerId, jurisdiction } }, tx) => {
    await tx.query(
      `insert into player_eligibility (player_id, jurisdiction) values ($1, $2)
       on conflict (player_id) do update set jurisdiction = excluded.jurisdiction, updated_at = now()`,
      [playerId, jurisdiction],
    );
  },
  'player.kyc_level_set@1': async (event, tx) => {
    const { playerId, level } = event.payload;
    if (!(await isNewer(tx, event, playerId, 'kyc'))) return;
    await tx.query('update player_eligibility set kyc_level = $2, kyc_seq = $3, kyc_at = $4, updated_at = now() where player_id = $1', [playerId, level, outboxNumber(event).toString(), event.occurredAt]);
  },
  'player.status_changed@1': async (event, tx) => {
    const { playerId, to, selfExcludedUntil } = event.payload;
    if (!(await isNewer(tx, event, playerId, 'status'))) return;
    await tx.query(
      'update player_eligibility set status = $2, self_excluded_until = $3, status_seq = $4, status_at = $5, updated_at = now() where player_id = $1',
      [playerId, to, selfExcludedUntil, outboxNumber(event).toString(), event.occurredAt],
    );
  },
};

import type { Broker } from '@gp/broker';
import { rebuildConsumer, type RebuildReport } from '@gp/consumer';
import type { Pool } from '@gp/db';
import type { LedgerClient } from '@gp/contracts';
import { COUNTERS_GROUP, COUNTERS_TOPICS, ELIGIBILITY_GROUP, ELIGIBILITY_TOPICS } from './handlers';
import { BUCKET_MS, bucketStart } from './periods';
import type { Reconciler, ReconcileSummary } from './reconcile';
import { databaseTime, readTime, type Clock } from './store';

/** The tables that the counters' consumer fills. The marks in `processed_events` go together with them. */
const DERIVED = ['player_counters', 'applied_entries'];

export interface CounterRebuildReport extends RebuildReport {
  /** Copies of the cleared tables. Drop them when the rebuild is finished. */
  copies: string[];
}

/**
 * Empties the counters and lets their consumer, which must be stopped everywhere, read the ledger topic from the start.
 *
 * Closes the service first, in all instances, and leaves it closed whatever happens next: checks against empty counters would
 * allow what they must refuse. Afterwards start the consumer, wait until its lag is 0, and call `openForService`.
 */
export async function rebuildCounters({ pool, broker }: { pool: Pool; broker: Broker }): Promise<CounterRebuildReport> {
  await pool.query(`update service_state set serving = false, generation = generation + 1, reason = 'counter rebuild', changed_at = now()`);
  const suffix = `_before_rebuild_${new Date().toISOString().replace(/\D/g, '')}`;
  const report = await rebuildConsumer({
    pool, broker, group: COUNTERS_GROUP, topics: COUNTERS_TOPICS,
    clearDerived: async (tx) => {
      for (const t of DERIVED) {
        await tx.query(`create table ${t}${suffix} as table ${t}`);
        await tx.query(`delete from ${t}`);
      }
    },
  });
  return { ...report, copies: DERIVED.map((t) => t + suffix) };
}

/** The service was not opened. The message says why. */
export class OpenRefusedError extends Error {
  override name = 'OpenRefusedError';
}

export interface OpenOptions {
  pool: Pool;
  broker: Pick<Broker, 'lag'>;
  ledger: Pick<LedgerClient, 'balances'>;
  reconciler: Pick<Reconciler, 'reconcileAll'>;
  /** Every currency in use: players that the ledger knows but this service has never seen are looked for in them. */
  currencies: string[];
  /** Only for tests. Default: the time of the database. */
  now?: Clock;
}

/** The longest period of a limit, a month, at the most distant offset, with room to spare. */
const LOOK_BACK_MS = 33 * 86_400_000;

/**
 * Lets the service answer checks, for the first time or after a rebuild, once its counters are proven to agree with the ledger:
 * both consumers have read everything, nothing lies in the dead letters, every entry was counted with all its amounts, and every player's counters equal the ledger over the
 * time that limits look back to. Otherwise throws and leaves the service as it is.
 */
export async function openForService({ pool, broker, ledger, reconciler, currencies, now = databaseTime }: OpenOptions): Promise<ReconcileSummary> {
  const refuse = (why: string): never => { throw new OpenRefusedError(why); };
  const generation = (await pool.query('select generation from service_state')).rows[0].generation;
  for (const [group, topics] of [[COUNTERS_GROUP, COUNTERS_TOPICS], [ELIGIBILITY_GROUP, ELIGIBILITY_TOPICS]] as const) {
    const lag = await broker.lag(group, [...topics]);
    if (lag > 0n) refuse(`consumer ${group} has not read everything: ${lag} events are waiting`);
  }
  const { rows: letters } = await pool.query('select consumer, count(*)::int as n from dead_letters where consumer = any($1) and resolved_at is null group by consumer order by 1', [[COUNTERS_GROUP, ELIGIBILITY_GROUP]]);
  if (letters.length > 0) refuse(`open dead letters: ${letters.map((l) => `${l.consumer} ${l.n}`).join(', ')}`);

  // Empty topics look like a consumer that has read everything. Players with money in the ledger must have been seen.
  for (const currency of currencies) {
    const known = new Set((await pool.query('select player_id from player_state where currency = $1', [currency])).rows.map((r) => r.player_id));
    const missing = new Set((await ledger.balances(currency, 'player:')).filter((b) => b.accountId.startsWith('player:')).map((b) => b.accountId.split(':')[1]!).filter((p) => !known.has(p)));
    if (missing.size > 0) refuse(`${missing.size} player(s) with a balance in ${currency} have no ledger event here: is the relay of the ledger running?`);
  }

  const end = bucketStart(await readTime(pool, now)).getTime() + BUCKET_MS;
  const from = new Date(end - LOOK_BACK_MS);
  // Without these amounts, payouts and deposits can be compared only over the whole time and not for each quarter of an hour.
  const { rows: [old] } = await pool.query('select count(*)::int as n from applied_entries where created_at >= $1 and (paid_out is null or deposited is null)', [from]);
  if (old.n > 0) refuse(`${old.n} counted entries do not say what they paid out or deposited, because an older version counted them: rebuild the counters`);
  const summary = await reconciler.reconcileAll({ from, to: new Date(end) });
  if (summary.behind.length > 0) refuse('events were still arriving during the comparison with the ledger; try again');
  if (summary.drifted.length > 0) refuse(`the counters of ${summary.drifted.length} player(s) or more differ from the ledger, see reconciliation_findings`);
  const opened = await pool.query(`update service_state set serving = true, reason = 'reconciled', changed_at = now() where generation = $1`, [generation]);
  if (!opened.rowCount) refuse('another rebuild began meanwhile');
  return summary;
}

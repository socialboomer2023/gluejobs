import { notify, sleep } from '@gp/broker';
import type { Pool } from '@gp/db';
import { ErrorCode, MAX_ACTIVITY_WINDOW_MS, PlatformError, type LedgerActivityReader } from '@gp/contracts';
import type { Guard } from './errors';
import { BUCKET_MS } from './periods';

/** `from` inclusive, `to` exclusive, both on a multiple of 15 minutes. `to` may lie in the future. */
export interface Window { from: Date; to: Date }

/**
 * Only the fields that differ. `counter` is what this service has, `ledger` what the ledger says or, for `returned`, `wagered` and
 * `netLoss`, what follows from it. `booked...`: the entries counted one by one, from which returned stakes are recomputed, are not
 * those of the ledger. `buckets`: how many quarters of an hour do not follow from these entries, also when the sums are right.
 */
export type Differences = Record<string, { counter: string; ledger: string }>;
export type ReconcileResult =
  | { status: 'equal' }
  /** Different, but events are still on their way: nothing can be said yet. */
  | { status: 'behind'; differences: Differences }
  /** Recorded in `reconciliation_findings`. */
  | { status: 'drift'; differences: Differences };

export interface ReconcilerOptions {
  pool: Pool;
  ledger: LedgerActivityReader;
  guard: Guard;
  /** Events that the counters' consumer has not processed. */
  lag: () => Promise<bigint>;
  /** How often a difference is looked at again before it counts, because new entries take a moment to arrive. Default 5. */
  attempts?: number;
  /** Default 1000. */
  retryMs?: number;
  /** For alarms: ids and amounts. */
  onDrift?: (d: { playerId: string; currency: string; differences: Differences }) => unknown;
}

export interface ReconcileSummary {
  checked: number;
  /** At most 100 of each. */
  drifted: { playerId: string; currency: string }[];
  behind: { playerId: string; currency: string }[];
}

const PARALLEL = 8;
const MAX_LISTED = 100;

/** Compares counters with the ledger, which is right by definition. Reports and records differences; never changes a counter. */
export class Reconciler {
  constructor(private readonly o: ReconcilerOptions) {}

  reconcilePlayer(playerId: string, currency: string, window: Window): Promise<ReconcileResult> {
    return this.o.guard.run('reconcilePlayer', async () => {
      checkWindow(window);
      const { attempts = 5, retryMs = 1000 } = this.o;
      let differences: Differences = {};
      for (let i = 0; i < attempts; i++) {
        if (i > 0) await sleep(retryMs);
        differences = await this.compare(playerId, currency, window);
        if (Object.keys(differences).length === 0) return { status: 'equal' };
      }
      if ((await this.o.lag()) > 0n) return { status: 'behind', differences };
      // What was on its way at the last look may have arrived just before the lag was read.
      differences = await this.compare(playerId, currency, window);
      if (Object.keys(differences).length === 0) return { status: 'equal' };
      await this.o.pool.query('insert into reconciliation_findings (player_id, currency, from_at, to_at, differences) values ($1,$2,$3,$4,$5)', [playerId, currency, window.from, window.to, JSON.stringify(differences)]);
      notify(this.o.onDrift, { playerId, currency, differences });
      return { status: 'drift', differences };
    });
  }

  /** Every player and currency the service has ever seen, a few at a time. Takes long; run it on a schedule. */
  async reconcileAll(window: Window, signal?: AbortSignal): Promise<ReconcileSummary> {
    const summary: ReconcileSummary = { checked: 0, drifted: [], behind: [] };
    let last = ['', ''];
    for (;;) {
      const { rows } = await this.o.pool.query('select player_id, currency from player_state where (player_id, currency) > ($1, $2) order by player_id, currency limit 500', last);
      if (rows.length === 0) return summary;
      const queue = [...rows];
      const results = await Promise.allSettled(Array.from({ length: PARALLEL }, async () => {
        for (let r = queue.shift(); r && !signal?.aborted; r = queue.shift()) {
          const { status } = await this.reconcilePlayer(r.player_id, r.currency, window);
          summary.checked++;
          const list = status === 'drift' ? summary.drifted : status === 'behind' ? summary.behind : null;
          if (list && list.length < MAX_LISTED) list.push({ playerId: r.player_id, currency: r.currency });
        }
      }));
      const failed = results.find((r) => r.status === 'rejected');
      if (failed) throw failed.reason;
      if (signal?.aborted) return summary;
      last = [rows.at(-1)!.player_id, rows.at(-1)!.currency];
    }
  }

  private async compare(playerId: string, currency: string, { from, to }: Window): Promise<Differences> {
    const { rows: [c] } = await this.o.pool.query(COMPARE, [playerId, currency, from, to]);
    const a = await this.o.ledger.activity({ playerId, currency, from, to });
    // The ledger does not say when the stake of a refund was placed. The entries do, and they are compared with it as well.
    const wagered = a.staked - BigInt(c.returned_due);
    const expected: Record<string, bigint | number | string> = {
      staked: a.staked, refunded: a.refunded, paidOut: a.paidOut, deposited: a.deposited, entries: a.entries,
      returned: c.returned_due, wagered, netLoss: wagered - a.paidOut,
      bookedStaked: a.staked, bookedRefunded: a.refunded, bookedEntries: a.entries, buckets: 0,
    };
    const differences: Differences = {};
    for (const [f, value] of Object.entries(expected)) {
      if (c[f] !== String(value)) differences[f] = { counter: c[f], ledger: String(value) };
    }
    return differences;
  }
}

const BUCKET = (at: string) => `date_bin('15 minutes', ${at}, 'epoch'::timestamptz)`;
/** One statement, and so one snapshot, of the counters and of the entries behind them. */
const COMPARE = `
  with counted as (
    select * from player_counters where player_id = $1 and currency = $2 and bucket_start >= $3 and bucket_start < $4
  ), booked as (
    select ${BUCKET('created_at')} as bucket_start, sum(staked) as staked, sum(refunded) as refunded, count(*) as entries,
           -- null when one of the entries was counted before these amounts were kept (migration 004)
           case when count(paid_out) = count(*) then sum(paid_out) end as paid_out, case when count(deposited) = count(*) then sum(deposited) end as deposited
    from applied_entries where player_id = $1 and currency = $2 and created_at >= $3 and created_at < $4 group by 1
  ), due as (
    select ${BUCKET('s.created_at')} as bucket_start, sum(least(s.staked, c.refunded)) as returned
    from applied_entries s
    join applied_entries c on c.client = s.client and c.player_id = s.player_id and c.currency = s.currency and c.idempotency_key = 'close:' || substr(s.idempotency_key, length('reserve:') + 1)
    where s.player_id = $1 and s.currency = $2 and s.created_at >= $3 and s.created_at < $4 and starts_with(s.idempotency_key, 'reserve:') group by 1
  ), b as (
    select coalesce(k.staked, 0) as staked, coalesce(k.refunded, 0) as refunded, coalesce(k.paid_out, 0) as paid_out, coalesce(k.deposited, 0) as deposited, coalesce(k.returned, 0) as returned,
           coalesce(k.entries, 0) as entries, coalesce(k.wagered, 0) as wagered, coalesce(k.net_loss, 0) as net_loss,
           coalesce(e.staked, 0) as booked_staked, coalesce(e.refunded, 0) as booked_refunded, coalesce(e.entries, 0) as booked_entries,
           -- An unknown amount is taken to be right; \`openForService\` accepts no such entry.
           case when e.entries is null then 0 else coalesce(e.paid_out, k.paid_out, 0) end as booked_paid_out, case when e.entries is null then 0 else coalesce(e.deposited, k.deposited, 0) end as booked_deposited,
           coalesce(d.returned, 0) as returned_due
    from counted k full join booked e using (bucket_start) full join due d using (bucket_start)
  )
  select coalesce(sum(staked), 0)::text as staked, coalesce(sum(refunded), 0)::text as refunded, coalesce(sum(paid_out), 0)::text as "paidOut", coalesce(sum(deposited), 0)::text as deposited,
         coalesce(sum(entries), 0)::text as entries, coalesce(sum(returned), 0)::text as returned, coalesce(sum(wagered), 0)::text as wagered, coalesce(sum(net_loss), 0)::text as "netLoss",
         coalesce(sum(booked_staked), 0)::text as "bookedStaked", coalesce(sum(booked_refunded), 0)::text as "bookedRefunded", coalesce(sum(booked_entries), 0)::text as "bookedEntries",
         coalesce(sum(returned_due), 0)::text as returned_due,
         count(*) filter (where (staked, refunded, paid_out, deposited, entries, returned, wagered, net_loss) is distinct from (booked_staked, booked_refunded, booked_paid_out, booked_deposited, booked_entries, returned_due, staked - returned, staked - returned - paid_out))::text as buckets
  from b`;

function checkWindow({ from, to }: Window): void {
  const [a, b] = [from.getTime(), to.getTime()];
  if (!(a % BUCKET_MS === 0 && b % BUCKET_MS === 0 && a < b && b - a <= MAX_ACTIVITY_WINDOW_MS)) {
    throw new PlatformError(ErrorCode.VALIDATION, 'from and to must be multiples of 15 minutes, in this order, and at most 366 days apart');
  }
}

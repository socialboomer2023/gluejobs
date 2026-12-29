import { notify, sleep } from '@gp/broker';
import type { Pool } from '@gp/db';
import { ErrorCode, MAX_ACTIVITY_WINDOW_MS, PlatformError, type LedgerActivityReader } from '@gp/contracts';
import type { Guard } from './errors';
import { BUCKET_MS } from './periods';

/** `from` inclusive, `to` exclusive, both on a multiple of 15 minutes. `to` may lie in the future. */
export interface Window { from: Date; to: Date }

/** Only the fields that differ. */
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
    const { rows: [c] } = await this.o.pool.query(
      `select coalesce(sum(staked), 0)::text as staked, coalesce(sum(refunded), 0)::text as refunded, coalesce(sum(paid_out), 0)::text as "paidOut",
              coalesce(sum(deposited), 0)::text as deposited, coalesce(sum(entries), 0)::text as entries
       from player_counters where player_id = $1 and currency = $2 and bucket_start >= $3 and bucket_start < $4`,
      [playerId, currency, from, to],
    );
    const a = await this.o.ledger.activity({ playerId, currency, from, to });
    const differences: Differences = {};
    for (const f of ['staked', 'refunded', 'paidOut', 'deposited', 'entries'] as const) {
      if (c[f] !== String(a[f])) differences[f] = { counter: c[f], ledger: String(a[f]) };
    }
    return differences;
  }
}

function checkWindow({ from, to }: Window): void {
  const [a, b] = [from.getTime(), to.getTime()];
  if (!(a % BUCKET_MS === 0 && b % BUCKET_MS === 0 && a < b && b - a <= MAX_ACTIVITY_WINDOW_MS)) {
    throw new PlatformError(ErrorCode.VALIDATION, 'from and to must be multiples of 15 minutes, in this order, and at most 366 days apart');
  }
}

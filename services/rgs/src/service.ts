import { assertQueryTimeout, type Pool } from '@gp/db';
import type { LedgerClient } from '@gp/contracts';
import type { GameRegistry } from '@gp/game-sdk';
import { notify } from '@gp/broker';
import type { BetWallet } from '@gp/wallet-client';
import { Advancer, type Metric } from './advance';
import { Bets, type PlaceBet, type PlacedBetResult } from './bets';
import { Configs } from './configs';
import { Guard, type FailureInfo } from './errors';
import { Rounds, type RngPort, type RoundView } from './rounds';
import { readRtp, type RtpFilter, type RtpRow } from './rtp';
import { databaseTime, type Clock } from './store';
import { Tables } from './tables';
import { Verifier } from './verify';

const DAY_MS = 86_400_000;
const positive = (name: string, value: number | undefined, fallback: number): number => {
  const v = value ?? fallback;
  if (!Number.isSafeInteger(v) || v < 1) throw new Error(`${name} must be a positive integer`);
  return v;
};

export interface RgsServiceOptions {
  /** From `createTransportPool` (@gp/db). A pool without a client-side query timeout is refused. */
  pool: Pool;
  games: GameRegistry;
  rng: RngPort;
  wallet: BetWallet;
  /** Read only, for auditors. */
  ledger: Pick<LedgerClient, 'find'>;
  /** Only for tests. Default: the time of the database, never that of the instance. */
  now?: Clock;
  /** After this long the wallet returns a stake by itself, and a winning bet can no longer be paid. Default 7 days, at least 3, at most 30. */
  reservationTtlMs?: number;
  /** Default 5. */
  maxOpenInstantRounds?: number;
  /** Longest time for which a request to the wallet can take effect after it was sent. Must exceed the timeout of the wallet client and the time the wallet can take. Default 60 000. */
  cancelGraceMs?: number;
  /** A round claimed by a worker that died is due again after this. Default 30 000. */
  leaseMs?: number;
  /** Wait after a failure, doubling from `baseMs`. Default 250 to 10 000. */
  retry?: { baseMs: number; maxMs: number };
  /** Calls to the wallet at the same time while closing bets. Fewer than the connections of the pool. Default 4. */
  closeConcurrency?: number;
  onMetric?: (m: Metric) => unknown;
  /** Every failure that is not the caller's fault, for logs and alarms. */
  onFailure?: (info: FailureInfo) => unknown;
}

/** The operations of the engine. RgsRuntime keeps the rounds moving. */
export class RgsService {
  private readonly pool: Pool;
  readonly configs: Configs;
  readonly tables: Tables;
  readonly rounds: Rounds;
  readonly bets: Bets;
  readonly guard: Guard;
  readonly advancer: Advancer;
  readonly verifier: Verifier;

  constructor(o: RgsServiceOptions) {
    assertQueryTimeout(o.pool, 'rgs');
    const { pool, games, rng, wallet, now = databaseTime, reservationTtlMs = 7 * DAY_MS } = o;
    // A table may keep a round open for a day and wait another for the draw.
    if (!Number.isSafeInteger(reservationTtlMs) || reservationTtlMs < 3 * DAY_MS || reservationTtlMs > 30 * DAY_MS) throw new Error('reservationTtlMs must be from 3 to 30 days');
        this.pool = pool;
    this.guard = new Guard(o.onFailure);
    this.configs = new Configs({ pool, games, now });
    this.tables = new Tables({ pool, configs: this.configs, now });
    this.rounds = new Rounds({ pool, configs: this.configs, rng, guard: this.guard, now, maxOpenInstantRounds: positive('maxOpenInstantRounds', o.maxOpenInstantRounds, 5) });
    this.bets = new Bets({ pool, configs: this.configs, wallet, now, reservationTtlMs });
    this.verifier = new Verifier({ pool, configs: this.configs, rounds: this.rounds, rng, ledger: o.ledger });
    this.advancer = new Advancer({
      pool, configs: this.configs, rng, wallet, guard: this.guard, now, reservationTtlMs, metric: (m) => notify(o.onMetric, m),
      cancelGraceMs: positive('cancelGraceMs', o.cancelGraceMs, 60_000), leaseMs: positive('leaseMs', o.leaseMs, 30_000), closeConcurrency: positive('closeConcurrency', o.closeConcurrency, 4),
      retry: { baseMs: positive('retry.baseMs', o.retry?.baseMs, 250), maxMs: positive('retry.maxMs', o.retry?.maxMs, 10_000) },
    });
  }

  placeBet(bet: PlaceBet): Promise<PlacedBetResult> { return this.guard.run('placeBet', () => this.bets.place(bet)); }
  openInstant(q: { playerId: string; roundKey: string; tableId: string }): Promise<RoundView> { return this.guard.run('openInstant', () => this.rounds.openInstant(q)); }
  rtp(filter?: RtpFilter): Promise<RtpRow[]> { return this.guard.run('rtp', () => readRtp(this.pool, filter)); }
}

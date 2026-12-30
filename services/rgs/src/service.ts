import { assertQueryTimeout, type Pool } from '@gp/db';
import type { LedgerClient } from '@gp/contracts';
import type { GameRegistry } from '@gp/game-sdk';
import type { BetWallet } from '@gp/wallet-client';
import { Bets, type PlaceBet, type PlacedBetResult } from './bets';
import { Configs } from './configs';
import { Guard, type FailureInfo } from './errors';
import { Rounds, type RngPort, type RoundView } from './rounds';
import { databaseTime, type Clock } from './store';
import { Tables } from './tables';

const DAY_MS = 86_400_000;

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
  /** Every failure that is not the caller's fault, for logs and alarms. */
  onFailure?: (info: FailureInfo) => unknown;
}

/** The operations of the engine. RgsRuntime keeps the rounds moving. */
export class RgsService {
  readonly configs: Configs;
  readonly tables: Tables;
  readonly rounds: Rounds;
  readonly bets: Bets;
  readonly guard: Guard;

  constructor(o: RgsServiceOptions) {
    assertQueryTimeout(o.pool, 'rgs');
    const { pool, games, rng, wallet, now = databaseTime, reservationTtlMs = 7 * DAY_MS, maxOpenInstantRounds = 5 } = o;
    // A table may keep a round open for a day and wait another for the draw.
    if (!Number.isSafeInteger(reservationTtlMs) || reservationTtlMs < 3 * DAY_MS || reservationTtlMs > 30 * DAY_MS) throw new Error('reservationTtlMs must be from 3 to 30 days');
    if (!Number.isSafeInteger(maxOpenInstantRounds) || maxOpenInstantRounds < 1) throw new Error('maxOpenInstantRounds must be a positive integer');
    this.guard = new Guard(o.onFailure);
    this.configs = new Configs({ pool, games, now });
    this.tables = new Tables({ pool, configs: this.configs, now });
    this.rounds = new Rounds({ pool, configs: this.configs, rng, guard: this.guard, now, maxOpenInstantRounds });
    this.bets = new Bets({ pool, configs: this.configs, wallet, now, reservationTtlMs });
  }

  placeBet(bet: PlaceBet): Promise<PlacedBetResult> { return this.guard.run('placeBet', () => this.bets.place(bet)); }
  openInstant(q: { playerId: string; roundKey: string; tableId: string }): Promise<RoundView> { return this.guard.run('openInstant', () => this.rounds.openInstant(q)); }
}

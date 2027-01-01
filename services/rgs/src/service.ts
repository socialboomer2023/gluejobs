import { assertQueryTimeout, type Pool } from '@gp/db';
import { PlatformError, type LedgerClient } from '@gp/contracts';
import type { GameRegistry } from '@gp/game-sdk';
import { notify, withTimeout } from '@gp/broker';
import type { BetWallet } from '@gp/wallet-client';
import { Advancer, type Metric } from './advance';
import { DrawBreaker } from './breaker';
import type { CallOffInput, CallOffReport } from './calloff';
import { DamagedShoes, type DamageInput } from './damage';
import { Bets, type PlaceBet, type PlacedBetResult } from './bets';
import { Configs } from './configs';
import { Guard, unavailable, type FailureInfo } from './errors';
import { Hands, type ActInput, type OwnHand } from './hands';
import { StuckRounds } from './stuck';
import { Rounds, type RngPort, type RoundState, type RoundView } from './rounds';
import { readRtp, type RtpFilter, type RtpRow } from './rtp';
import { databaseTime, readTime, type Clock } from './store';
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
  /** A table stops opening rounds after so many in a row that could not be drawn. Default 5. */
  drawBreakerThreshold?: number;
  /** How often a stopped table is tried again. Default 30 000. */
  probeIntervalMs?: number;
  /** Longest time that `play` waits for the result. Then it answers with the round as it stands, and the workers finish it. Default 10 000. */
  playWaitMs?: number;
  /** Why this instance does not move rounds on, or null. RgsRuntime supplies it. */
  workersReady?: () => string | null;
  onMetric?: (m: Metric) => unknown;
  /** Every failure that is not the caller's fault, for logs and alarms. */
  onFailure?: (info: FailureInfo) => unknown;
}

/** The operations of the engine. RgsRuntime keeps the rounds moving. */
export class RgsService {
  private readonly pool: Pool;
  private readonly now: Clock;
  private readonly playWaitMs: number;
  private readonly blocked: () => string | null;
  readonly configs: Configs;
  readonly tables: Tables;
  readonly rounds: Rounds;
  readonly bets: Bets;
  readonly hands: Hands;
  readonly guard: Guard;
  readonly advancer: Advancer;
  readonly breaker: DrawBreaker;
  readonly verifier: Verifier;
  readonly damage: DamagedShoes;
  readonly stuck: StuckRounds;

  constructor(o: RgsServiceOptions) {
    assertQueryTimeout(o.pool, 'rgs');
    const { pool, games, rng, wallet, now = databaseTime, reservationTtlMs = 7 * DAY_MS } = o;
    // A table may keep a round open for a day and wait another for the draw.
    if (!Number.isSafeInteger(reservationTtlMs) || reservationTtlMs < 3 * DAY_MS || reservationTtlMs > 30 * DAY_MS) throw new Error('reservationTtlMs must be from 3 to 30 days');
    this.pool = pool;
    this.now = now;
    this.playWaitMs = positive('playWaitMs', o.playWaitMs, 10_000);
    this.blocked = o.workersReady ?? (() => 'not_running');
    this.guard = new Guard(o.onFailure);
    this.configs = new Configs({ pool, games, now });
    this.tables = new Tables({ pool, configs: this.configs, now, reservationTtlMs });
    this.rounds = new Rounds({ pool, configs: this.configs, rng, guard: this.guard, now, reservationTtlMs, maxOpenInstantRounds: positive('maxOpenInstantRounds', o.maxOpenInstantRounds, 5) });
    this.bets = new Bets({ pool, configs: this.configs, wallet, guard: this.guard, now, reservationTtlMs });
    this.hands = new Hands({ pool, configs: this.configs, bets: this.bets, rounds: this.rounds, guard: this.guard, now });
    this.verifier = new Verifier({ pool, configs: this.configs, rounds: this.rounds, rng, ledger: o.ledger, now });
    this.damage = new DamagedShoes({ pool, configs: this.configs, now });
    this.stuck = new StuckRounds({ pool, configs: this.configs, now });
    const metric = (m: Metric) => notify(o.onMetric, m);
    this.breaker = new DrawBreaker({ pool, configs: this.configs, rng, guard: this.guard, now, metric, threshold: positive('drawBreakerThreshold', o.drawBreakerThreshold, 5), probeIntervalMs: positive('probeIntervalMs', o.probeIntervalMs, 30_000) });
    this.advancer = new Advancer({
      pool, configs: this.configs, rng, wallet, guard: this.guard, breaker: this.breaker, hands: this.hands, now, reservationTtlMs, metric,
      cancelGraceMs: positive('cancelGraceMs', o.cancelGraceMs, 60_000), leaseMs: positive('leaseMs', o.leaseMs, 30_000), closeConcurrency: positive('closeConcurrency', o.closeConcurrency, 4),
      retry: { baseMs: positive('retry.baseMs', o.retry?.baseMs, 250), maxMs: positive('retry.maxMs', o.retry?.maxMs, 10_000) },
    });
  }

  placeBet(bet: PlaceBet): Promise<PlacedBetResult> { return this.guard.run('placeBet', () => this.bets.place(bet)); }
  openInstant(q: { playerId: string; roundKey: string; tableId: string }): Promise<RoundView> { return this.guard.run('openInstant', () => this.rounds.openInstant(q)); }
  rtp(filter?: RtpFilter): Promise<RtpRow[]> { return this.guard.run('rtp', () => readRtp(this.pool, filter)); }

  ownHand(roundId: string, playerId: string): Promise<OwnHand> { return this.guard.run('ownHand', () => this.hands.own(roundId, playerId)); }
  /** Takes a decision and gives the hand after it, with the result if it was the last one. A retry with the same `actionId` is safe at any time. */
  act(q: ActInput): Promise<OwnHand> {
    return this.guard.run('act', async () => {
      await this.hands.act(q);
      if ((await this.pool.query('select state from rounds where round_id = $1', [q.roundId])).rows[0].state === 'DEALER') await this.moveOn('actAdvance', q.roundId);
      return this.hands.own(q.roundId, q.playerId);
    });
  }

  /** Does at once what the workers would do in a moment, and does not wait longer than a player should. */
  private async moveOn(operation: string, roundId: string): Promise<void> {
    try { await withTimeout(this.advancer.advance(roundId), this.playWaitMs, () => unavailable('the round takes longer than usual', 'slow_round')); } catch (e) { this.guard.report(operation, e, { roundId }); }
  }

  /** Ends the betting of a player's round and gives its result, or the first cards, normally at once. A retry with the same seed is safe at any time. */
  play(q: { roundId: string; playerId: string; clientSeed: string }): Promise<RoundView> {
    return this.guard.run('play', async () => {
      await this.rounds.play(q);
      await this.moveOn('playAdvance', q.roundId); // the round is locked and will be finished by the workers whatever happens here
      return this.rounds.get(q.roundId);
    });
  }

  /** The second person calls a round with a damaged shoe off. The stakes go back at once; what the wallet delays the workers finish. */
  confirmDamage(q: DamageInput): Promise<RoundView> {
    return this.guard.run('confirmDamage', async () => {
      await this.damage.confirm(q);
      await this.moveOn('damageAdvance', q.roundId);
      return this.rounds.get(q.roundId);
    });
  }

  /** A round that was drawn and has no end. The engine itself tries once more to finish it, before a person may say that it cannot be finished. */
  reportStuck(q: CallOffInput): Promise<CallOffReport> {
    return this.guard.run('reportStuck', async () => { await this.moveOn('stuckAdvance', q.roundId); return this.stuck.report(q); });
  }
  /** The second person. Here too the engine tries first. */
  confirmStuck(q: CallOffInput): Promise<RoundView> {
    return this.guard.run('confirmStuck', async () => {
      await this.moveOn('stuckAdvance', q.roundId);
      await this.stuck.confirm(q);
      await this.moveOn('stuckAdvance', q.roundId);
      return this.rounds.get(q.roundId);
    });
  }

  /** What is left to do, for RuntimeStatus. */
  async workload(): Promise<{ unfinishedRounds: Partial<Record<RoundState, number>>; dueLagMs: number; contradictions: number; pausedTables: number; overdueBonuses: number }> {
    const now = await readTime(this.pool, this.now);
    const [{ rows: states }, { rows: [due] }, { rows: [stuck] }, { rows: [late] }, pausedTables] = await Promise.all([
      this.pool.query('select state, count(*)::int as n from rounds where finished_at is null group by state'),
      this.pool.query('select min(due_at) as oldest from rounds where due_at is not null'),
      this.pool.query(`select count(*)::int as n from bets b join rounds r using (round_id) where r.finished_at is null and b.closed_at is null and b.last_error is not null and b.last_error <> 'WALLET_PENDING'`),
      this.pool.query(`select count(*)::int as n from rounds where state = 'BONUS' and stage_due_at + draw_deadline_ms * interval '1 ms' <= $1`, [now]),
      this.breaker.paused(this.pool),
    ]);
    return { unfinishedRounds: Object.fromEntries(states.map((s) => [s.state, s.n])), dueLagMs: due.oldest === null ? 0 : Math.max(0, now.getTime() - due.oldest.getTime()), contradictions: stuck.n, pausedTables, overdueBonuses: late.n };
  }

  /** Whether this instance takes part in the game, and if not, why. Never throws. */
  async ready(): Promise<{ ready: boolean; reasons: string[] }> {
    const reasons: string[] = [];
    const blocked = this.blocked();
    if (blocked !== null) reasons.push(blocked);
    try {
      const now = await readTime(this.pool, this.now);
      const { rows } = await this.pool.query(`select distinct config_key from tables where status = 'open'`);
      for (const { config_key: key } of rows) {
        try { await this.configs.resolve(this.pool, key, now); } catch (e) {
          if (!(e instanceof PlatformError)) throw e;
          if (e.detail.cause === 'no_configuration') continue; // that table waits for its configuration, on every instance
          reasons.push('configuration');
          break;
        }
      }
    } catch { reasons.push('database_unavailable'); }
    return { ready: reasons.length === 0, reasons };
  }
}

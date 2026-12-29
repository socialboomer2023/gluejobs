import { notify } from '@gp/broker';
import type { Pool } from '@gp/db';
import type { BetCheck, CheckAnswer, DepositCheck, LedgerActivityReader, LedgerClient } from '@gp/contracts';
import { Checks, type DecisionInfo } from './checks';
import { ConfigStore, scopeKeysFor, type NewConfig, type ResolvedConfig, type ScopeKey, type StoredConfig } from './config';
import { Guard, toRulesError, type FailureInfo } from './errors';
import { Limits } from './limits';
import { Reconciler, type ReconcilerOptions } from './reconcile';
import { Sessions } from './sessions';
import { databaseTime, readTime, type Clock } from './store';

export type RulesLedger = Pick<LedgerClient, 'find'> & LedgerActivityReader;

export interface RulesServiceOptions {
  /** From `createTransportPool` (@gp/db). A pool without a client-side query timeout is refused. */
  pool: Pool;
  ledger: RulesLedger;
  /** Events that the counters' consumer has not processed, for the reconciliation. */
  lag: () => Promise<bigint>;
  /** Why this instance must not answer checks at the moment, or null. RulesRuntime supplies it from the lag of the player events. */
  blocked?: () => string | null;
  /** Only for tests. Default: the time of the database, never that of the instance. */
  now?: Clock;
  /** Every decision, for metrics. */
  onDecision?: (info: DecisionInfo) => unknown;
  /** Every failure that is not the caller's fault, for logs and alarms. */
  onFailure?: (info: FailureInfo) => unknown;
  onDrift?: ReconcilerOptions['onDrift'];
}

/** The operations of the service. Use it through RulesRuntime, which also keeps it up to date. */
export class RulesService {
  readonly configs: ConfigStore;
  readonly sessions: Sessions;
  readonly limits: Limits;
  readonly checks: Checks;
  readonly reconciler: Reconciler;
  readonly guard: Guard;
  private readonly pool: Pool;
  private readonly now: Clock;
  private readonly counts: Record<string, number> = {};
  /** Why this instance must not answer checks at the moment, or null. */
  readonly blocked: () => string | null;

  constructor(o: RulesServiceOptions) {
    this.pool = o.pool;
    this.now = o.now ?? databaseTime;
    this.blocked = o.blocked ?? (() => null);
    this.guard = new Guard(o.onFailure);
    this.configs = new ConfigStore(o.pool, this.now);
    const common = { pool: o.pool, configs: this.configs, guard: this.guard, now: this.now };
    this.sessions = new Sessions(common);
    this.limits = new Limits(common);
    this.checks = new Checks({
      ...common, ledger: o.ledger, blocked: this.blocked,
      onDecision: (d) => {
        if (!d.replayed) { const key = `${d.kind} ${d.verdict}${d.rule ? ` ${d.rule}` : ''}`; this.counts[key] = (this.counts[key] ?? 0) + 1; }
        notify(o.onDecision, d);
      },
    });
    this.reconciler = new Reconciler({ pool: o.pool, ledger: o.ledger, guard: this.guard, lag: o.lag, ...(o.onDrift ? { onDrift: o.onDrift } : {}) });
  }

  checkBet(q: BetCheck): Promise<CheckAnswer> { return this.checks.checkBet(q); }
  checkDeposit(q: DepositCheck): Promise<CheckAnswer> { return this.checks.checkDeposit(q); }
  createConfig(c: NewConfig): Promise<StoredConfig & { replayed: boolean }> { return this.guard.run('createConfig', () => this.configs.create(c)); }

  /** The rules in force now for these scopes. */
  effectiveRules(keys: ScopeKey[]): Promise<ResolvedConfig> { return this.guard.run('effectiveRules', () => readTime(this.pool, this.now).then((now) => this.configs.resolve(this.pool, keys, now))); }

  /** Decisions of this instance since it started, by kind, verdict and rule. */
  decisionCounts(): Record<string, number> { return { ...this.counts }; }

  /** Whether checks would be answered now, and if not, why. Never throws. */
  async ready(): Promise<{ ready: boolean; reasons: string[] }> {
    const reasons: string[] = [];
    const blocked = this.blocked();
    if (blocked !== null) reasons.push(blocked);
    try {
      if (!(await this.pool.query('select serving from service_state')).rows[0]?.serving) reasons.push('not_serving');
      await this.configs.resolve(this.pool, scopeKeysFor({ jurisdiction: '', currency: '', playerId: '' }).slice(0, 1), await readTime(this.pool, this.now));
    } catch (e) {
      const { detail } = toRulesError(e);
      reasons.push(['no_configuration', 'invalid_configuration'].includes(detail.cause as string) ? (detail.cause as string) : 'database_unavailable');
    }
    return { ready: reasons.length === 0, reasons };
  }
}

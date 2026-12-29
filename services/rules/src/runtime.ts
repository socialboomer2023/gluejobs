import { notify, sleep, withTimeout, type Broker } from '@gp/broker';
import { consume, type Consumer, type ConsumerHooks, type ConsumerStatus } from '@gp/consumer';
import { COUNTERS_GROUP, COUNTERS_TOPICS, ELIGIBILITY_GROUP, ELIGIBILITY_TOPICS, counterHandlers, eligibilityHandlers } from './handlers';
import { RulesService, type RulesServiceOptions } from './service';

/** Runs `work` again and again with a pause between runs, until stopped. A run that fails is reported and does not end the loop. */
export class Loop {
  private readonly abort = new AbortController();
  private running: Promise<void> | undefined;
  constructor(private readonly intervalMs: number, private readonly work: (signal: AbortSignal) => Promise<unknown>, private readonly onError: (e: unknown) => unknown) {}

  start(): void {
    if (this.abort.signal.aborted) throw new Error('a stopped loop cannot be started again');
    this.running ??= this.run();
  }

  /** Finishes the run at work, which sees the signal, and starts no other. */
  async stop(): Promise<void> {
    this.abort.abort();
    await this.running;
  }

  private async run(): Promise<void> {
    const { signal } = this.abort;
    while (!signal.aborted) {
      try { await this.work(signal); } catch (e) { notify(this.onError, e); }
      await sleep(this.intervalMs, signal);
    }
  }
}

export interface FreshnessOptions {
  lag: () => Promise<bigint>;
  /** How long ago the consumer may have caught up at most. */
  maxAgeMs: number;
  /** Monotonic, in ms. */
  clock?: () => number;
  /** Longest wait for the lag. Default 5000. */
  timeoutMs?: number;
}

/**
 * Whether the player data can be trusted. A self-exclusion that waits in the broker is not enforced, so without proof that the
 * consumer had read everything within the last `maxAgeMs`, checks must be refused. No news counts as bad news.
 */
export class Freshness {
  private caughtUpAt: number | null = null;
  private readonly clock: () => number;
  constructor(private readonly o: FreshnessOptions) { this.clock = o.clock ?? (() => performance.now()); }

  async sample(): Promise<bigint> {
    const asked = this.clock();
    const lag = await withTimeout(this.o.lag(), this.o.timeoutMs ?? 5_000, () => new Error('the broker did not answer'));
    if (lag === 0n) this.caughtUpAt = Math.max(asked, this.caughtUpAt ?? asked);
    return lag;
  }

  blocked(): 'stale_player_data' | null {
    return this.caughtUpAt !== null && this.clock() - this.caughtUpAt <= this.o.maxAgeMs ? null : 'stale_player_data';
  }
}

export interface RuntimeOptions extends Omit<RulesServiceOptions, 'lag' | 'blocked'> {
  broker: Broker;
  /** Checks are refused when the consumer of player events has not caught up for this long. Default 60 000. */
  maxEventLagMs?: number;
  /** Default 1000. */
  freshnessIntervalMs?: number;
  /** How often expired authorizations are looked after. Default 5000. */
  sweepIntervalMs?: number;
  /** How often raised limits whose time has come are applied. Default 30 000. */
  applyIntervalMs?: number;
  consumerHooks?: ConsumerHooks;
  /** For metrics: the lag of both consumers, at every freshness interval. */
  onLag?: (l: { group: string; lag: bigint }) => unknown;
  /** Called one after the other at the end of `stop`, for example `[() => broker.close(), () => pool.end()]`. */
  closeAfterStop?: (() => Promise<unknown>)[];
  /** Longest wait for each of them. Then it is reported, and the next one has its turn. Default 15 000. */
  closeTimeoutMs?: number;
}

export interface RuntimeStatus {
  ready: boolean;
  reasons: string[];
  decisions: Record<string, number>;
  consumers: { counters: ConsumerStatus; eligibility: ConsumerStatus };
}

/** One instance of the service: the operations, both consumers, and the loops that keep it in order. Run as many as needed. */
export class RulesRuntime {
  readonly service: RulesService;
  private readonly loops: Loop[];
  private readonly freshness: Freshness;
  private consumers: { counters: Consumer; eligibility: Consumer } | undefined;
  private starting: Promise<void> | undefined;
  private stopping: Promise<void> | undefined;
  private stopped = false;

  constructor(private readonly o: RuntimeOptions) {
    const { broker } = o;
    this.freshness = new Freshness({ lag: () => broker.lag(ELIGIBILITY_GROUP, ELIGIBILITY_TOPICS), maxAgeMs: o.maxEventLagMs ?? 60_000 });
    const service = new RulesService({ ...o, lag: () => broker.lag(COUNTERS_GROUP, COUNTERS_TOPICS), blocked: () => (this.stopped ? 'stopped' : this.freshness.blocked()) });
    this.service = service;
    const report = (operation: string) => (e: unknown) => service.guard.report(operation, e);
    this.loops = [
      new Loop(o.freshnessIntervalMs ?? 1_000, async () => {
        notify(o.onLag, { group: ELIGIBILITY_GROUP, lag: await this.freshness.sample() });
        if (o.onLag) notify(o.onLag, { group: COUNTERS_GROUP, lag: await withTimeout(broker.lag(COUNTERS_GROUP, COUNTERS_TOPICS), 5_000, () => new Error('the broker did not answer')) });
      }, report('sampleLag')),
      new Loop(o.sweepIntervalMs ?? 5_000, (signal) => service.checks.sweepExpired(undefined, signal), report('sweepExpired')),
      new Loop(o.applyIntervalMs ?? 30_000, (signal) => service.limits.applyDueLimitChanges((o.now ?? (() => new Date()))(), undefined, signal), report('applyDueLimitChanges')),
    ];
  }

  /** Joins both consumer groups and starts the loops. When it fails, nothing is left running. An instance starts once. */
  start(): Promise<void> {
    if (this.starting || this.stopped) return Promise.reject(new Error('a runtime starts only once'));
    return (this.starting = this.open());
  }

  private async open(): Promise<void> {
    const { pool, broker, consumerHooks: hooks = {} } = this.o;
    const counters = await consume({ pool, broker, group: COUNTERS_GROUP, topics: COUNTERS_TOPICS, handlers: counterHandlers, hooks });
    try {
      const eligibility = await consume({ pool, broker, group: ELIGIBILITY_GROUP, topics: ELIGIBILITY_TOPICS, handlers: eligibilityHandlers, hooks });
      this.consumers = { counters, eligibility };
    } catch (e) {
      await counters.stop();
      throw e;
    }
    for (const l of this.loops) l.start();
  }

  async status(): Promise<RuntimeStatus> {
    if (!this.consumers) throw new Error('the runtime has not been started');
    return {
      ...(await this.service.ready()), decisions: this.service.decisionCounts(),
      consumers: { counters: this.consumers.counters.status(), eligibility: this.consumers.eligibility.status() },
    };
  }

  /**
   * Refuses further checks at once, finishes the event and the run in hand, leaves the groups, and then calls `closeAfterStop`.
   * Close the HTTP app first, so that requests in hand still find the pool. Idempotent.
   */
  stop(): Promise<void> {
    this.stopped = true;
    return (this.stopping ??= (async () => {
      await this.starting?.catch(() => undefined);
      await Promise.all([...this.loops.map((l) => l.stop()), this.consumers?.counters.stop(), this.consumers?.eligibility.stop()]);
      for (const close of this.o.closeAfterStop ?? []) {
        try { await withTimeout((async () => close())(), this.o.closeTimeoutMs ?? 15_000, () => new Error('closing took too long')); } catch (e) { this.service.guard.report('stop', e); }
      }
    })());
  }
}

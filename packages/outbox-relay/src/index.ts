import { assertQueryTimeout, type Pool } from '@gp/db';
import { EVENTS, EVENT_NAMES, envelopeOf, eventDefinition } from '@gp/contracts';
import { drainExclusive, outboxLag, type OutboxLag, type OutboxMessage } from '@gp/outbox';
import { errorText, fullJitter, notify, sleep, withTimeout, type BackoffOptions, type Broker } from '@gp/broker';

export interface PublishedBatch {
  count: number;
  /** Outbox id of the last event. */
  lastId: number;
  byType: Record<string, number>;
}

export interface RelayError {
  /** `publish`: the broker refused or did not answer, or the event is not one this relay may publish. `database`: the outbox could not be read or marked. */
  stage: 'publish' | 'database';
  message: string;
  consecutiveFailures: number;
  /** The event that could not be published. */
  eventId?: string;
  topic?: string;
}

/** For metrics and alarms. Hooks get ids, topics and error messages, never payloads; what they throw is ignored. */
export interface RelayHooks {
  onPublished?: (batch: PublishedBatch) => unknown;
  onError?: (error: RelayError) => unknown;
}

export interface RelayOptions {
  /** From `createTransportPool` (@gp/db). A pool without a client-side query timeout is refused. */
  pool: Pool;
  broker: Broker;
  /** The service whose database this is, as named in the event registry. */
  producer: string;
  /** Most events per transaction. Default 100. */
  batch?: number;
  /** Wait between passes when there is nothing to publish, or another instance is publishing. Default 250. */
  pollIntervalMs?: number;
  /** Longest time for one publish. Default 20 000: above KafkaBroker's own limit, which knows better what went wrong. */
  publishTimeoutMs?: number;
  /** After this long no further event of a batch is started. Default 10 000. */
  maxBatchMs?: number;
  /** Wait after a failure. Default up to 200 ms, doubling to at most 30 s. */
  backoff?: BackoffOptions;
  hooks?: RelayHooks;
}

export interface RelayStatus {
  state: 'new' | 'running' | 'stopped';
  /** Whether the last pass held the publishing lock. In a group of instances exactly one does. */
  leader: boolean;
  consecutiveFailures: number;
  lastError: string | null;
  /** End of the last pass that reached the database. If this gets old, the relay is stuck. */
  lastPassAt: Date | null;
}

/**
 * Moves the events of one service database from its outbox to the broker: every committed event at least once, in commit order
 * per partition key. Run one or more instances per database; `drainExclusive` lets only one publish at a time, and another one
 * goes on when it stops or dies.
 *
 * An event of an unregistered type or version, or one that belongs to another service, halts the relay at that event, with an
 * error on every attempt. Skipping it would lose it or break the order; deploying a relay that knows it is the cure.
 */
export class OutboxRelay {
  private readonly opts;
  private readonly abort = new AbortController();
  private loop: Promise<void> | undefined;
  private leader = false;
  private failures = 0;
  private lastError: string | null = null;
  private lastPassAt: Date | null = null;

  constructor(options: RelayOptions) {
    if (!EVENT_NAMES.some((name) => EVENTS[name].producer === options.producer)) throw new Error(`relay: "${options.producer}" is not a producer in the event registry`);
    assertQueryTimeout(options.pool, 'relay');
    this.opts = { batch: 100, pollIntervalMs: 250, publishTimeoutMs: 20_000, maxBatchMs: 10_000, backoff: { baseMs: 200, maxMs: 30_000 }, ...options };
  }

  /** Starts the loop. Calling it again while running does nothing. */
  start(): void {
    if (this.abort.signal.aborted) throw new Error('relay: a stopped relay cannot be started again');
    this.loop ??= this.run();
  }

  /**
   * Finishes the event in hand, marks what was published, then ends. Waits are cut short. Idempotent. Takes at most
   * `publishTimeoutMs`, plus the query timeout of the pool if the database does not answer.
   */
  async stop(): Promise<void> {
    this.abort.abort();
    await this.loop;
  }

  status(): RelayStatus {
    const state = this.abort.signal.aborted ? 'stopped' : this.loop ? 'running' : 'new';
    return { state, leader: this.leader, consecutiveFailures: this.failures, lastError: this.lastError, lastPassAt: this.lastPassAt };
  }

  /** The backlog in the database, whichever instance publishes. */
  lag(): Promise<OutboxLag> {
    return outboxLag(this.opts.pool);
  }

  private async run(): Promise<void> {
    const { signal } = this.abort;
    while (!signal.aborted) {
      const wait = await this.pass();
      if (wait > 0) await sleep(wait, signal);
    }
    this.leader = false;
  }

  /** One batch. Returns how long to wait before the next. Never throws. */
  private async pass(): Promise<number> {
    const { pool, batch, maxBatchMs, publishTimeoutMs, pollIntervalMs, hooks } = this.opts;
    let current: OutboxMessage | undefined;
    const publish = async (m: OutboxMessage) => { current = m; await this.publish(m); };
    try {
      // The database may end the transaction only after a publish must have ended.
      const r = await drainExclusive(pool, { publish }, { batch, maxBatchMs, idleTimeoutMs: publishTimeoutMs * 2, signal: this.abort.signal });
      this.leader = r.leader;
      this.lastPassAt = new Date();
      if (r.published.length > 0) {
        this.failures = 0;
        const byType: Record<string, number> = {};
        for (const p of r.published) byType[p.topic] = (byType[p.topic] ?? 0) + 1;
        notify(hooks?.onPublished, { count: r.published.length, lastId: r.published.at(-1)!.id, byType });
      }
      if (r.failure) return this.failed('publish', r.failure.error, current);
      this.failures = 0;
      this.lastError = null;
      return r.more ? 0 : pollIntervalMs;
    } catch (e) {
      this.leader = false;
      return this.failed('database', e);
    }
  }

  private failed(stage: RelayError['stage'], e: unknown, m?: OutboxMessage): number {
    this.failures++;
    this.lastError = errorText(e);
    notify(this.opts.hooks?.onError, {
      stage, message: this.lastError, consecutiveFailures: this.failures,
      ...(m ? { eventId: `${this.opts.producer}:${m.id}`, topic: eventDefinition(m.topic, m.version)?.topic ?? m.topic } : {}),
    });
    return fullJitter(this.failures - 1, this.opts.backoff);
  }

  private async publish(m: OutboxMessage): Promise<void> {
    const { broker, producer, publishTimeoutMs } = this.opts;
    const def = eventDefinition(m.topic, m.version);
    if (def?.producer !== producer) throw new Error(`${m.topic}@${m.version} is not a registered event of ${producer}`);
    await withTimeout(broker.publish(def.topic, m.partitionKey, envelopeOf(producer, m)), publishTimeoutMs, () => new Error('publish timed out'));
  }
}

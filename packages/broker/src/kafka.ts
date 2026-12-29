import type { ConnectionOptions } from 'node:tls';
import { Kafka, Partitioners, logLevel, type Admin, type EachBatchPayload, type ISocketFactory, type Producer, type SASLOptions } from 'kafkajs';
import type { EventEnvelope } from '@gp/contracts';
import {
  BrokerError, checkGroupTopics, checkSubscribe, checkTopicSpec, encodeEnvelope,
  type Broker, type OffsetReset, type ResetOptions, type SubscribeOptions, type Subscription, type TopicSpec,
} from './types';
import { errorText, fullJitter, notify, sleep, withTimeout, type BackoffOptions } from './util';

export interface KafkaBrokerOptions {
  brokers: string[];
  clientId: string;
  ssl?: boolean | ConnectionOptions;
  /** Needs `ssl`: credentials are never sent in clear text. */
  sasl?: SASLOptions;
  connectionTimeoutMs?: number;
  /** One request to the broker. Default 5 000. */
  requestTimeoutMs?: number;
  /** One `publish`, connecting and retrying included. Default 15 000. */
  publishTimeoutMs?: number;
  /** After this long without a heartbeat the group gives a member's partitions away. Default 30 000. */
  sessionTimeoutMs?: number;
  /** Default 3 000. Heartbeats go on while a handler runs, so a slow handler does not lose its partitions. */
  heartbeatIntervalMs?: number;
  rebalanceTimeoutMs?: number;
  /** Longest wait of a fetch when there is nothing new. Default 500. New messages arrive at once. */
  maxWaitMs?: number;
  /** How many partitions one subscription works on at the same time. Default 4. */
  partitionsConsumedConcurrently?: number;
  /** Wait before a failed message is delivered again. */
  redelivery?: BackoffOptions;
  /** Wait before a failed consumer is replaced. */
  reconnect?: BackoffOptions;
  /** For topics this client creates. Replication -1 is the broker's default. */
  topicDefaults?: { replicationFactor?: number; config?: Record<string, string> };
  /** Errors and warnings of the client library: text only, never message content. */
  onClientLog?: (entry: { level: 'error' | 'warn'; message: string }) => void;
  /** TEST: to inject network faults. */
  socketFactory?: ISocketFactory;
}

const ADMIN_TIMEOUT_MS = 30_000;
/** How long `stop` waits for the client to leave its group once the message in hand is finished. */
const LEAVE_TIMEOUT_MS = 5_000;

/** The Kafka protocol error behind a kafkajs error, which may be wrapped several times. */
function protocolType(e: unknown): string | undefined {
  for (let i = 0, x = e as { type?: unknown; cause?: unknown; originalError?: unknown } | undefined; x && i < 6; i++) {
    if (typeof x.type === 'string') return x.type;
    x = (x.cause ?? x.originalError) as typeof x;
  }
  return undefined;
}

const toBrokerError = (e: unknown): BrokerError => {
  if (e instanceof BrokerError) return e;
  return protocolType(e) === 'UNKNOWN_TOPIC_OR_PARTITION'
    ? new BrokerError('UNKNOWN_TOPIC', 'unknown topic', { cause: e })
    : new BrokerError('UNAVAILABLE', errorText(e), { cause: e });
};

/**
 * Kafka (or Redpanda) through kafkajs.
 *
 * Producer: idempotent, acknowledged by all in-sync replicas, one request at a time. A producer that has failed once is never
 * used again. kafkajs takes its sequence number back when a send fails; if the broker had stored that message and only the
 * acknowledgement was lost, the next, different message would carry the same number, and the broker would confirm it as a
 * duplicate without storing it. A new producer has a new id, so nothing it sends can be mistaken for an earlier message.
 */
export class KafkaBroker implements Broker {
  private readonly opts;
  private slot: { producer: Producer; connected: Promise<void> } | undefined;
  /** Publishes run one after the other, so that none is under way when a failed producer is replaced. */
  private queue: Promise<unknown> = Promise.resolve();
  private readonly subscriptions = new Set<KafkaSubscription>();
  private closed = false;

  constructor(options: KafkaBrokerOptions) {
    if (options.sasl && !options.ssl) throw new BrokerError('INVALID', 'SASL needs TLS: credentials must not be sent in clear text');
    if (options.brokers.length === 0) throw new BrokerError('INVALID', 'at least one broker is required');
    this.opts = {
      connectionTimeoutMs: 3_000, requestTimeoutMs: 5_000, publishTimeoutMs: 15_000, sessionTimeoutMs: 30_000, heartbeatIntervalMs: 3_000,
      rebalanceTimeoutMs: 60_000, maxWaitMs: 500, partitionsConsumedConcurrently: 4,
      redelivery: { baseMs: 100, maxMs: 10_000 }, reconnect: { baseMs: 250, maxMs: 15_000 },
      ...options,
    };
  }

  /** A client of its own for every producer, consumer and admin: kafkajs clients share offset state between consumers of a group. */
  client(): Kafka {
    const o = this.opts;
    return new Kafka({
      brokers: o.brokers, clientId: o.clientId, ssl: o.ssl, sasl: o.sasl,
      connectionTimeout: o.connectionTimeoutMs, requestTimeout: o.requestTimeoutMs,
      retry: { retries: 3, initialRetryTime: 100, maxRetryTime: 2_000 },
      logLevel: logLevel.WARN,
      logCreator: () => ({ level, log }) => {
        if (level === logLevel.ERROR || level === logLevel.WARN) notify(o.onClientLog, { level: level === logLevel.ERROR ? 'error' as const : 'warn' as const, message: errorText(log.message) });
      },
      ...(o.socketFactory ? { socketFactory: o.socketFactory } : {}),
    });
  }

  // ---- publish ----

  async publish(topic: string, key: string, envelope: EventEnvelope): Promise<void> {
    this.assertOpen();
    const value = encodeEnvelope(key, envelope);
    await this.send(topic, key, value);
  }

  /** TEST and tooling: stores arbitrary bytes. */
  async publishRaw(topic: string, key: string | null, value: Buffer | null): Promise<void> {
    this.assertOpen();
    await this.send(topic, key, value);
  }

  private send(topic: string, key: string | null, value: Buffer | null): Promise<void> {
    const run = async () => {
      this.assertOpen();
      const slot = (this.slot ??= this.newProducer());
      const work = slot.connected.then(() => slot.producer.send({ topic, acks: -1, timeout: this.opts.requestTimeoutMs, messages: [{ key, value }] }));
      try {
        await withTimeout(work, this.opts.publishTimeoutMs, () => new BrokerError('UNAVAILABLE', 'publish timed out'));
      } catch (e) {
        if (this.slot === slot) this.slot = undefined;
        const discard = () => slot.producer.disconnect().catch(() => undefined);
        void discard();
        // A send that timed out may still be retrying, and would open its connections again.
        void work.then(discard, discard);
        throw toBrokerError(e);
      }
    };
    const result = this.queue.then(run, run);
    this.queue = result.catch(() => undefined);
    return result;
  }

  private newProducer() {
    const producer = this.client().producer({ idempotent: true, maxInFlightRequests: 1, allowAutoTopicCreation: false, createPartitioner: Partitioners.DefaultPartitioner });
    const connected = producer.connect();
    connected.catch(() => undefined); // reported by the publish that waits for it
    return { producer, connected };
  }

  // ---- topics and lag ----

  private async withAdmin<T>(fn: (admin: Admin) => Promise<T>): Promise<T> {
    this.assertOpen();
    const admin = this.client().admin();
    try {
      return await withTimeout((async () => { await admin.connect(); return fn(admin); })(), ADMIN_TIMEOUT_MS, () => new BrokerError('UNAVAILABLE', 'broker administration timed out'));
    } catch (e) {
      throw toBrokerError(e);
    } finally {
      void admin.disconnect().catch(() => undefined);
    }
  }

  async createTopics(topics: TopicSpec[]): Promise<void> {
    this.assertOpen();
    topics.forEach(checkTopicSpec);
    if (topics.length === 0) return;
    const { replicationFactor = -1, config = {} } = this.opts.topicDefaults ?? {};
    await this.withAdmin(async (admin) => {
      const existing = new Set(await admin.listTopics());
      for (const { topic, partitions } of topics) {
        if (existing.has(topic)) continue;
        // False when another instance has just created it: checked below like any existing topic.
        await admin.createTopics({
          waitForLeaders: true,
          topics: [{ topic, numPartitions: partitions ?? -1, replicationFactor, configEntries: Object.entries(config).map(([name, value]) => ({ name, value })) }],
        });
        existing.add(topic);
      }
      const { topics: found } = await admin.fetchTopicMetadata({ topics: topics.map((t) => t.topic) });
      for (const { topic, partitions } of topics) {
        const actual = found.find((f) => f.name === topic)?.partitions.length;
        if (partitions !== undefined && actual !== partitions) throw new BrokerError('INVALID', `topic ${topic} has ${actual} partitions, not ${partitions}`);
      }
    });
  }

  async lag(group: string, topics: string[]): Promise<bigint> {
    return this.withAdmin(async (admin) => {
      const committed = await admin.fetchOffsets({ groupId: group, topics });
      let behind = 0n;
      for (const topic of topics) {
        const offsets = new Map(committed.find((c) => c.topic === topic)?.partitions.map((p) => [p.partition, BigInt(p.offset)]));
        for (const { partition, high, low } of await admin.fetchTopicOffsets(topic)) {
          const at = offsets.get(partition) ?? -1n;
          // Never committed, or committed below what retention has left: everything stored is still to come.
          behind += BigInt(high) - (at < BigInt(low) ? BigInt(low) : at);
        }
      }
      return behind;
    });
  }

  async resetOffsets(group: string, topics: string[], { dryRun }: ResetOptions): Promise<OffsetReset[]> {
    checkGroupTopics({ group, topics });
    return this.withAdmin(async (admin) => {
      const { groups } = await admin.describeGroups([group]);
      // A member that crashed counts until its session times out.
      if (groups.some((g) => g.members.length > 0 || !['Empty', 'Dead'].includes(g.state))) throw new BrokerError('GROUP_ACTIVE', 'the group still has members');
      const plan: OffsetReset[] = [];
      for (const topic of topics) {
        const stored = (await admin.fetchTopicOffsets(topic)).sort((a, b) => a.partition - b.partition);
        const committed = new Map((await admin.fetchOffsets({ groupId: group, topics: [topic] }))[0]?.partitions.map((p) => [p.partition, p.offset]));
        for (const { partition, low, high } of stored) {
          const from = committed.get(partition);
          plan.push({ topic, partition, from: from === undefined || from.startsWith('-') ? null : from, to: low, end: high });
        }
      }
      if (!dryRun) {
        for (const topic of topics) {
          await admin.setOffsets({ groupId: group, topic, partitions: plan.filter((p) => p.topic === topic).map((p) => ({ partition: p.partition, offset: p.to })) });
        }
      }
      return plan;
    });
  }

  // ---- subscribe ----

  async subscribe(options: SubscribeOptions): Promise<Subscription> {
    this.assertOpen();
    checkSubscribe(options);
    const subscription = new KafkaSubscription(this.opts, () => this.client(), options, () => this.subscriptions.delete(subscription));
    this.subscriptions.add(subscription);
    return subscription;
  }

  async close(): Promise<void> {
    this.closed = true;
    await Promise.all([...this.subscriptions].map((s) => s.stop()));
    await this.queue;
    const slot = this.slot;
    this.slot = undefined;
    await slot?.producer.disconnect().catch(() => undefined);
  }

  private assertOpen(): void {
    if (this.closed) throw new BrokerError('CLOSED', 'broker is closed');
  }
}

type ConsumerSettings = Required<Pick<KafkaBrokerOptions,
  'sessionTimeoutMs' | 'heartbeatIntervalMs' | 'rebalanceTimeoutMs' | 'maxWaitMs' | 'partitionsConsumedConcurrently' | 'redelivery' | 'reconnect'>>;

/**
 * One member of a consumer group. kafkajs restarts a failed consumer in some cases, gives up in others, and can do either after
 * it was told to stop. So its own restart is off, and this class replaces the consumer with a new one, for as long as it takes.
 */
class KafkaSubscription implements Subscription {
  private readonly abort = new AbortController();
  private readonly running: Promise<void>;
  private readonly inHand = new Set<Promise<void>>();
  private readonly attempts = new Map<string, { offset: string; count: number }>();
  private readonly readiness: Promise<void>;
  private settleReady!: { resolve: () => void; reject: (e: Error) => void };
  private clientFailures = 0;

  constructor(
    private readonly settings: ConsumerSettings,
    private readonly newClient: () => Kafka,
    private readonly options: SubscribeOptions,
    private readonly onStopped: () => void,
  ) {
    this.readiness = new Promise((resolve, reject) => { this.settleReady = { resolve, reject }; });
    this.readiness.catch(() => undefined);
    this.running = this.supervise();
  }

  ready(): Promise<void> {
    return this.readiness;
  }

  async stop(): Promise<void> {
    this.abort.abort();
    this.settleReady.reject(new BrokerError('CLOSED', 'subscription was stopped'));
    await Promise.all(this.inHand);
    // From here on no handler can start. Leaving the group can take long while the broker is away; the group notices by itself.
    const enough = new AbortController();
    await Promise.race([this.running, sleep(LEAVE_TIMEOUT_MS, enough.signal)]);
    enough.abort();
    this.onStopped();
  }

  private get stopped(): boolean {
    return this.abort.signal.aborted;
  }

  private async supervise(): Promise<void> {
    while (!this.stopped) {
      try {
        await this.consumeUntilFailure();
      } catch (e) {
        if (this.stopped) return;
        this.clientFailures++;
        notify(this.options.onIssue, { stage: 'client', group: this.options.group, message: errorText(e), attempt: this.clientFailures });
        await sleep(fullJitter(this.clientFailures - 1, this.settings.reconnect), this.abort.signal);
      }
    }
  }

  /** Returns when stopped, throws when the consumer has failed for good. */
  private async consumeUntilFailure(): Promise<void> {
    const { group, topics, fromBeginning = true } = this.options;
    const s = this.settings;
    const consumer = this.newClient().consumer({
      groupId: group, sessionTimeout: s.sessionTimeoutMs, heartbeatInterval: s.heartbeatIntervalMs, rebalanceTimeout: s.rebalanceTimeoutMs,
      maxWaitTimeInMs: s.maxWaitMs, allowAutoTopicCreation: false,
      retry: { retries: 3, initialRetryTime: 100, maxRetryTime: 2_000, restartOnFailure: async () => false },
    });
    /** Counts joins. A batch from before the latest join may no longer be ours: it stops at the next message. */
    const generation = { value: 0 };
    consumer.on(consumer.events.GROUP_JOIN, () => { generation.value++; });
    // The first fetch after a join has resolved the start position of every assigned partition.
    consumer.on(consumer.events.FETCH, () => { if (generation.value > 0) { this.clientFailures = 0; this.settleReady.resolve(); } });
    const crashed = new Promise<Error>((resolve) => { consumer.on(consumer.events.CRASH, (e) => resolve(e.payload.error)); });
    const stopped = new Promise<undefined>((resolve) => {
      if (this.stopped) resolve(undefined);
      this.abort.signal.addEventListener('abort', () => resolve(undefined), { once: true });
    });
    try {
      await consumer.connect();
      await consumer.subscribe({ topics, fromBeginning });
      if (this.stopped) return;
      await consumer.run({
        autoCommit: false, eachBatchAutoResolve: false, partitionsConsumedConcurrently: s.partitionsConsumedConcurrently,
        eachBatch: async (payload) => {
          const work = this.handleBatch(payload, generation);
          const settled = work.then(() => undefined, () => undefined);
          this.inHand.add(settled);
          try { await work; } finally { this.inHand.delete(settled); }
        },
      });
      const failure = await Promise.race([crashed, stopped]);
      if (failure) throw failure;
    } finally {
      await consumer.disconnect().catch(() => undefined);
    }
  }

  private async handleBatch(payload: EachBatchPayload, generation: { value: number }): Promise<void> {
    const { batch, heartbeat, resolveOffset, commitOffsetsIfNecessary, isRunning, isStale, pause } = payload;
    const { topic, partition } = batch;
    const slot = `${topic}/${partition}`;
    const joined = generation.value;
    for (const message of batch.messages) {
      if (this.stopped || !isRunning() || isStale() || generation.value !== joined) return;
      const { offset } = message;
      let beat: { error: unknown } | undefined;
      const timer = setInterval(() => { heartbeat().catch((error: unknown) => { beat = { error }; }); }, this.settings.heartbeatIntervalMs);
      try {
        await this.options.handler({ topic, partition, offset, key: message.key === null ? null : message.key.toString(), value: message.value });
      } catch (e) {
        const previous = this.attempts.get(slot);
        const attempt = previous?.offset === offset ? previous.count + 1 : 1;
        this.attempts.set(slot, { offset, count: attempt });
        notify(this.options.onIssue, { stage: 'handler', group: this.options.group, message: errorText(e), topic, partition, offset, attempt });
        // The offset stays unresolved, so the next fetch of this partition starts at this message again.
        const resume = pause();
        void sleep(fullJitter(attempt - 1, this.settings.redelivery), this.abort.signal).then(resume).catch(() => undefined);
        return;
      } finally {
        clearInterval(timer);
      }
      this.attempts.delete(slot);
      if (generation.value !== joined) return;
      resolveOffset(offset);
      // Errors of the group (a rebalance, a lost coordinator) go to kafkajs, which joins again and reads the committed offset.
      await commitOffsetsIfNecessary({ topics: [{ topic, partitions: [{ partition, offset: (BigInt(offset) + 1n).toString() }] }] });
      if (beat) throw beat.error;
      await heartbeat();
    }
  }
}

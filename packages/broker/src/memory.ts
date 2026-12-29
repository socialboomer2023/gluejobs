import { createHash } from 'node:crypto';
import type { EventEnvelope } from '@gp/contracts';
import {
  BrokerError, checkGroupTopics, checkSubscribe, checkTopicSpec, encodeEnvelope,
  type Broker, type BrokerMessage, type OffsetReset, type ResetOptions, type SubscribeOptions, type Subscription, type TopicSpec,
} from './types';
import { errorText, fullJitter, notify, sleep, type BackoffOptions } from './util';

export interface InMemoryBrokerOptions {
  /** Partitions of a topic created without a count. Default 4. */
  partitions?: number;
  redelivery?: BackoffOptions;
}

export interface InMemorySubscription extends Subscription {
  /** TEST: the member vanishes as if its process had been killed. The message in hand is never committed and goes to another member. */
  crash(): void;
}

interface Stored { key: string | null; value: Buffer | null }
interface Member { options: SubscribeOptions; stop: AbortController; crashed: boolean }
/** One partition being worked on. `abandoned` when its member crashed: it may finish its handler but no longer commits. */
interface Worker { member: Member; abandoned: boolean; done: Promise<void> }
interface Group { committed: Map<string, number>; members: Member[]; workers: Map<string, Worker>; attempts: Map<string, number> }

const slot = (topic: string, partition: number) => `${topic}/${partition}`;

/**
 * A broker for tests and single-process use that keeps the promises of Kafka that code relies on, and breaks the ones Kafka
 * does not make: order only within a partition, groups with their own offsets, members sharing partitions, re-delivery after a
 * failure or crash. Messages are stored as bytes, so nothing is shared by reference between producer and consumer.
 */
export class InMemoryBroker implements Broker {
  private readonly topics = new Map<string, Stored[][]>();
  private readonly groups = new Map<string, Group>();
  private readonly subscriptions = new Set<InMemorySubscription>();
  private readonly defaultPartitions: number;
  private readonly redelivery: BackoffOptions;
  private available = true;
  private ackLost = false;
  private closed = false;

  constructor(opts: InMemoryBrokerOptions = {}) {
    this.defaultPartitions = opts.partitions ?? 4;
    this.redelivery = opts.redelivery ?? { baseMs: 2, maxMs: 50 };
  }

  // ---- faults, for tests ----

  /** False: publishing fails and nothing is delivered or committed, as in a broker outage. Stored messages survive. */
  setAvailable(available: boolean): void {
    this.available = available;
    if (available) for (const g of this.groups.values()) this.pump(g);
  }

  /** The next publish stores the message but reports a failure, as when the acknowledgement is lost. */
  loseNextAck(): void {
    this.ackLost = true;
  }

  /** Stores arbitrary bytes, as a faulty or foreign producer could. */
  publishRaw(topic: string, key: string | null, value: Buffer | null): void {
    const partitions = this.topics.get(topic);
    if (!partitions) throw new BrokerError('UNKNOWN_TOPIC', `unknown topic ${topic}`);
    const p = key === null ? 0 : createHash('sha1').update(key).digest().readUInt32BE(0) % partitions.length;
    partitions[p]!.push({ key, value: value === null ? null : Buffer.from(value) });
    for (const g of this.groups.values()) this.pump(g);
  }

  /** Every stored message of a topic, partition by partition. */
  messages(topic: string): BrokerMessage[] {
    return (this.topics.get(topic) ?? []).flatMap((list, partition) => list.map((m, i) => ({ topic, partition, offset: String(i), ...m })));
  }

  // ---- Broker ----

  async createTopics(topics: TopicSpec[]): Promise<void> {
    this.assertUsable();
    topics.forEach(checkTopicSpec);
    for (const { topic, partitions } of topics) {
      const existing = this.topics.get(topic);
      if (existing && partitions !== undefined && existing.length !== partitions) {
        throw new BrokerError('INVALID', `topic ${topic} has ${existing.length} partitions, not ${partitions}`);
      }
      if (!existing) this.topics.set(topic, Array.from({ length: partitions ?? this.defaultPartitions }, () => []));
    }
  }

  async publish(topic: string, key: string, envelope: EventEnvelope): Promise<void> {
    this.assertUsable();
    this.publishRaw(topic, key, encodeEnvelope(key, envelope));
    if (this.ackLost) {
      this.ackLost = false;
      throw new BrokerError('UNAVAILABLE', 'acknowledgement lost');
    }
  }

  async subscribe(options: SubscribeOptions): Promise<InMemorySubscription> {
    if (this.closed) throw new BrokerError('CLOSED', 'broker is closed');
    checkSubscribe(options);
    for (const t of options.topics) if (!this.topics.has(t)) throw new BrokerError('UNKNOWN_TOPIC', `unknown topic ${t}`);
    let group = this.groups.get(options.group);
    if (!group) this.groups.set(options.group, (group = { committed: new Map(), members: [], workers: new Map(), attempts: new Map() }));
    if (options.fromBeginning === false) {
      for (const t of options.topics) {
        this.topics.get(t)!.forEach((list, p) => { if (!group.committed.has(slot(t, p))) group.committed.set(slot(t, p), list.length); });
      }
    }
    const member: Member = { options, stop: new AbortController(), crashed: false };
    group.members.push(member);
    this.pump(group);
    const leave = () => { group.members = group.members.filter((m) => m !== member); };
    const subscription: InMemorySubscription = {
      ready: async () => undefined,
      stop: async () => {
        member.stop.abort();
        await Promise.all([...group.workers.values()].filter((w) => w.member === member).map((w) => w.done));
        leave();
        this.subscriptions.delete(subscription);
        this.pump(group);
      },
      crash: () => {
        member.crashed = true;
        member.stop.abort();
        leave();
        for (const [key, w] of group.workers) if (w.member === member) { w.abandoned = true; group.workers.delete(key); }
        this.subscriptions.delete(subscription);
        this.pump(group);
      },
    };
    this.subscriptions.add(subscription);
    return subscription;
  }

  async lag(group: string, topics: string[]): Promise<bigint> {
    this.assertUsable();
    let behind = 0;
    for (const t of topics) {
      const partitions = this.topics.get(t);
      if (!partitions) throw new BrokerError('UNKNOWN_TOPIC', `unknown topic ${t}`);
      partitions.forEach((list, p) => { behind += list.length - (this.groups.get(group)?.committed.get(slot(t, p)) ?? 0); });
    }
    return BigInt(behind);
  }

  async resetOffsets(name: string, topics: string[], { dryRun }: ResetOptions): Promise<OffsetReset[]> {
    this.assertUsable();
    checkGroupTopics({ group: name, topics });
    const group = this.groups.get(name);
    if (group && group.members.length > 0) throw new BrokerError('GROUP_ACTIVE', 'the group still has members');
    const plan = topics.flatMap((topic) => {
      const partitions = this.topics.get(topic);
      if (!partitions) throw new BrokerError('UNKNOWN_TOPIC', `unknown topic ${topic}`);
      return partitions.map((list, partition) => ({ topic, partition, from: group?.committed.get(slot(topic, partition))?.toString() ?? null, to: '0', end: String(list.length) }));
    });
    if (!dryRun) for (const p of plan) { group?.committed.set(slot(p.topic, p.partition), 0); group?.attempts.delete(slot(p.topic, p.partition)); }
    return plan;
  }

  async close(): Promise<void> {
    this.closed = true;
    await Promise.all([...this.subscriptions].map((s) => s.stop()));
  }

  // ---- delivery ----

  private assertUsable(): void {
    if (this.closed) throw new BrokerError('CLOSED', 'broker is closed');
    if (!this.available) throw new BrokerError('UNAVAILABLE', 'broker is not available');
  }

  private ownerOf(group: Group, topic: string, partition: number): Member | undefined {
    const candidates = group.members.filter((m) => m.options.topics.includes(topic));
    return candidates[partition % candidates.length];
  }

  /** Starts a worker for every partition that has something to deliver, an owner, and nobody working on it. */
  private pump(group: Group): void {
    for (const topic of new Set(group.members.flatMap((m) => m.options.topics))) {
      this.topics.get(topic)!.forEach((list, partition) => {
        const key = slot(topic, partition);
        const member = this.ownerOf(group, topic, partition);
        if (!member || member.stop.signal.aborted || !this.available || group.workers.has(key) || (group.committed.get(key) ?? 0) >= list.length) return;
        const worker: Worker = { member, abandoned: false, done: Promise.resolve() };
        group.workers.set(key, worker);
        worker.done = this.work(group, topic, partition, worker).finally(() => {
          if (group.workers.get(key) !== worker) return;
          group.workers.delete(key);
          this.pump(group);
        });
      });
    }
  }

  private async work(group: Group, topic: string, partition: number, worker: Worker): Promise<void> {
    await Promise.resolve(); // never call a handler from inside publish or subscribe
    const { member } = worker;
    const { options, stop } = member;
    const key = slot(topic, partition);
    const list = this.topics.get(topic)![partition]!;
    while (!stop.signal.aborted && this.available && this.ownerOf(group, topic, partition) === member) {
      const offset = group.committed.get(key) ?? 0;
      if (offset >= list.length) return;
      const m = list[offset]!;
      let failure: { error: unknown } | undefined;
      try {
        await options.handler({ topic, partition, offset: String(offset), key: m.key, value: m.value === null ? null : Buffer.from(m.value) });
      } catch (error) {
        failure = { error };
      }
      if (worker.abandoned) return;
      if (!failure) {
        if (!this.available) return; // the commit is lost with the broker: delivered again later
        group.committed.set(key, offset + 1);
        group.attempts.delete(key);
        continue;
      }
      const attempt = (group.attempts.get(key) ?? 0) + 1;
      group.attempts.set(key, attempt);
      notify(options.onIssue, { stage: 'handler', group: options.group, message: errorText(failure.error), topic, partition, offset: String(offset), attempt });
      await sleep(fullJitter(attempt - 1, this.redelivery), stop.signal);
    }
  }
}

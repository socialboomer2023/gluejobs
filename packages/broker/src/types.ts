import type { EventEnvelope } from '@gp/contracts';

/** A message as the broker stored it. `value` is raw: whoever consumes it must be able to handle bytes that are not an event. */
export interface BrokerMessage {
  topic: string;
  partition: number;
  offset: string;
  key: string | null;
  value: Buffer | null;
}

export interface TopicSpec {
  topic: string;
  /** Leave out to accept the broker's default, or whatever an existing topic has. */
  partitions?: number;
}

/** Something a subscription recovers from by itself. Never carries message content. */
export interface SubscriptionIssue {
  /** `handler`: the handler rejected, the message will be delivered again. `client`: connection or group trouble. */
  stage: 'handler' | 'client';
  group: string;
  message: string;
  topic?: string;
  partition?: number;
  offset?: string;
  /** How often this message, or this client, has failed in a row. */
  attempt: number;
}

export interface SubscribeOptions {
  /** Members of one group share the partitions; every group gets every message. */
  group: string;
  topics: string[];
  /**
   * Called for one message of a partition at a time, in order. Resolve: the offset is committed. Reject: the same message is
   * delivered again after a backoff, without limit, and nothing after it on that partition is delivered before. The same
   * message can also arrive again after success (crash, rebalance), so effects must be idempotent. Must settle in bounded time.
   */
  handler: (message: BrokerMessage) => Promise<void>;
  /**
   * Where a group without a committed offset starts. Default TRUE, unlike Kafka clients: starting at the end would silently
   * skip everything published before, and again whenever the group's offsets have expired.
   */
  fromBeginning?: boolean;
  onIssue?: (issue: SubscriptionIssue) => void;
}

export interface Subscription {
  /** Resolves once the group has been joined and the start position is fixed. Rejects when stopped before that. */
  ready(): Promise<void>;
  /** Finishes the message in hand, commits it, and leaves the group. No handler call starts afterwards. Idempotent. */
  stop(): Promise<void>;
}

/** At-least-once transport with order per key. Implementations share the contract suite in `test/contract.ts`. */
export interface Broker {
  /** Creates what is missing. Refuses an existing topic with another partition count: changing it would move keys to other partitions. */
  createTopics(topics: TopicSpec[]): Promise<void>;
  /**
   * Resolves once the message is stored durably. Rejects with a BrokerError in bounded time otherwise; the message may have been
   * stored all the same, so publish it again: consumers de-duplicate on the envelope id.
   */
  publish(topic: string, key: string, envelope: EventEnvelope): Promise<void>;
  subscribe(options: SubscribeOptions): Promise<Subscription>;
  /** How many messages the group has not committed yet, over all partitions of the topics. */
  lag(group: string, topics: string[]): Promise<bigint>;
  /** Stops every subscription and disconnects. Idempotent. */
  close(): Promise<void>;
}

export type BrokerErrorCode = 'UNAVAILABLE' | 'UNKNOWN_TOPIC' | 'CLOSED' | 'INVALID';

export class BrokerError extends Error {
  constructor(readonly code: BrokerErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'BrokerError';
  }
}

const TOPIC_RE = /^[A-Za-z0-9._-]{1,249}$/;

export function checkTopicSpec(t: TopicSpec): void {
  if (!TOPIC_RE.test(t.topic)) throw new BrokerError('INVALID', 'topic names are 1-249 characters of [A-Za-z0-9._-]');
  if (t.partitions !== undefined && (!Number.isInteger(t.partitions) || t.partitions < 1)) throw new BrokerError('INVALID', 'partitions must be a positive integer');
}

export function encodeEnvelope(key: string, envelope: EventEnvelope): Buffer {
  if (typeof key !== 'string' || key === '' || key !== envelope.key) throw new BrokerError('INVALID', 'the message key must be the key of the envelope');
  return Buffer.from(JSON.stringify(envelope));
}

export function checkSubscribe(o: SubscribeOptions): void {
  if (!o.group) throw new BrokerError('INVALID', 'group is required');
  if (!Array.isArray(o.topics) || o.topics.length === 0 || new Set(o.topics).size !== o.topics.length) throw new BrokerError('INVALID', 'topics must be a non-empty list without duplicates');
  o.topics.forEach((topic) => checkTopicSpec({ topic }));
}

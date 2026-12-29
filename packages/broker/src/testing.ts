/**
 * TEST ONLY: `@gp/broker/testing`. Faults and raw access that production code must not be able to reach by accident, so none of
 * it is exported by `@gp/broker`.
 */
import type { ISocketFactory, KafkaConfig } from 'kafkajs';
import type { EventEnvelope } from '@gp/contracts';
import { KafkaBroker, type KafkaBrokerOptions } from './kafka';
import { InMemoryBroker } from './memory';
import { BrokerError, type BrokerMessage, type SubscribeOptions, type Subscription } from './types';

export interface TestSubscription extends Subscription {
  /** The member vanishes as if its process had been killed. The message in hand is never committed and goes to another member. */
  crash(): void;
}

/** InMemoryBroker with faults on demand. */
export class TestBroker extends InMemoryBroker {
  private ackLost = false;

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
    this.store(topic, key, value);
  }

  /** Every stored message of a topic, partition by partition. */
  messages(topic: string): BrokerMessage[] {
    return (this.topics.get(topic) ?? []).flatMap((list, partition) => list.map((m, i) => ({ topic, partition, offset: String(i), ...m })));
  }

  override async publish(topic: string, key: string, envelope: EventEnvelope): Promise<void> {
    await super.publish(topic, key, envelope);
    if (!this.ackLost) return;
    this.ackLost = false;
    throw new BrokerError('UNAVAILABLE', 'acknowledgement lost');
  }

  override async subscribe(options: SubscribeOptions): Promise<TestSubscription> {
    const { subscription, group, member } = this.join(options);
    return Object.assign(subscription, {
      crash: () => {
        member.stop.abort();
        for (const [key, w] of group.workers) if (w.member === member) { w.abandoned = true; group.workers.delete(key); }
        this.leave(group, member, subscription);
      },
    });
  }
}

export interface TestKafkaBrokerOptions extends KafkaBrokerOptions {
  /** To inject network faults. */
  socketFactory?: ISocketFactory;
}

/** KafkaBroker with raw publishing and a replaceable socket. */
export class TestKafkaBroker extends KafkaBroker {
  private readonly socketFactory: ISocketFactory | undefined;

  constructor({ socketFactory, ...options }: TestKafkaBrokerOptions) {
    super(options);
    this.socketFactory = socketFactory;
  }

  protected override clientConfig(): KafkaConfig {
    return { ...super.clientConfig(), ...(this.socketFactory ? { socketFactory: this.socketFactory } : {}) };
  }

  /** Stores arbitrary bytes, as a faulty or foreign producer could. */
  async publishRaw(topic: string, key: string | null, value: Buffer | null): Promise<void> {
    await this.send(topic, key, value);
  }
}

/** Polls until `cond` holds. The deadline only bounds a failing test; a passing one never waits for it. */
export async function until(cond: () => boolean | Promise<boolean>, what: string, deadlineMs = 30_000): Promise<void> {
  const end = Date.now() + deadlineMs;
  while (!(await cond())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** A promise with its resolver. */
export function deferred<T = void>(): { promise: Promise<T>; resolve: (v: T) => void } {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

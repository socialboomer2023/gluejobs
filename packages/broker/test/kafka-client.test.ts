import type { EachBatchPayload, Kafka } from 'kafkajs';
import { describe, expect, it } from 'vitest';
import { KafkaBroker } from '../src/index';
import { deferred, until } from '../src/testing';
import { envelope } from './contract';

/** KafkaBroker on a stand-in for the kafkajs client, to steer moments that a real broker does not produce on demand. */
class OnFakeClient extends KafkaBroker {
  constructor(private readonly fake: object) { super({ brokers: ['localhost:1'], clientId: 'fake', heartbeatIntervalMs: 60_000 }); }
  protected override client(): Kafka { return this.fake as Kafka; }
}

describe('KafkaBroker.publish', () => {
  it('sends one message at a time, also right after a failure, and never uses a failed producer again', async () => {
    let producers = 0;
    let active = 0;
    let most = 0;
    const sent: [number, string][] = [];
    const broker = new OnFakeClient({
      producer: () => {
        const id = ++producers;
        return {
          connect: async () => undefined, disconnect: async () => undefined,
          send: async ({ messages }: { messages: { key: string }[] }) => {
            most = Math.max(most, ++active);
            await new Promise((r) => setTimeout(r, 2));
            active--;
            sent.push([id, messages[0]!.key]);
            if (messages[0]!.key === 'k2') throw new Error('acknowledgement lost');
          },
        };
      },
    });
    const results = await Promise.allSettled([1, 2, 3, 4].map((n) => broker.publish('t', `k${n}`, envelope(`k${n}`, n))));
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected', 'fulfilled', 'fulfilled']);
    expect(most).toBe(1);
    expect(sent).toEqual([[1, 'k1'], [1, 'k2'], [2, 'k3'], [2, 'k4']]);
    await broker.close();
  });
});

describe('a rebalance while a batch is being worked on', () => {
  const setup = async (handler: (n: number) => Promise<void>) => {
    const listeners = new Map<string, ((e: object) => void)[]>();
    let eachBatch: ((p: EachBatchPayload) => Promise<void>) | undefined;
    const broker = new OnFakeClient({
      consumer: () => ({
        events: { GROUP_JOIN: 'join', FETCH: 'fetch', CRASH: 'crash' },
        on: (name: string, fn: (e: object) => void) => { listeners.set(name, [...(listeners.get(name) ?? []), fn]); },
        connect: async () => undefined, subscribe: async () => undefined, disconnect: async () => undefined,
        run: async (o: { eachBatch: typeof eachBatch }) => { eachBatch = o.eachBatch; },
      }),
    });
    const seen: number[] = [];
    const committed: string[] = [];
    const resolved: string[] = [];
    let onCommit = () => {};
    await broker.subscribe({ group: 'g', topics: ['t'], handler: async (m) => { seen.push(Number(m.offset)); await handler(Number(m.offset)); } });
    await until(() => eachBatch !== undefined, 'the consumer to run');
    const join = () => listeners.get('join')!.forEach((fn) => fn({}));
    join();
    const run = () => eachBatch!({
      batch: { topic: 't', partition: 0, messages: [0, 1, 2].map((n) => ({ offset: String(n), key: null, value: null })) },
      heartbeat: async () => undefined, isRunning: () => true, isStale: () => false, pause: () => () => undefined,
      resolveOffset: (o: string) => { resolved.push(o); },
      commitOffsetsIfNecessary: async (o: { topics: { partitions: { offset: string }[] }[] }) => { committed.push(o.topics[0]!.partitions[0]!.offset); onCommit(); },
    } as unknown as EachBatchPayload);
    return { broker, seen, committed, resolved, join, run, setOnCommit: (f: () => void) => { onCommit = f; } };
  };

  it('without one, every message is handled and committed', async () => {
    const t = await setup(async () => undefined);
    await t.run();
    expect([t.seen, t.committed]).toEqual([[0, 1, 2], ['1', '2', '3']]);
    await t.broker.close();
  });

  it('during a handler: its message is not committed, and nothing after it is started', async () => {
    const gate = deferred();
    const t = await setup(() => gate.promise);
    const running = t.run();
    await until(() => t.seen.length === 1, 'the handler');
    t.join(); // the partition may belong to another member now
    gate.resolve();
    await running;
    expect([t.seen, t.committed, t.resolved]).toEqual([[0], [], []]);
    await t.broker.close();
  });

  it('during a commit: nothing after it is started', async () => {
    const t = await setup(async () => undefined);
    t.setOnCommit(t.join);
    await t.run();
    expect([t.seen, t.committed]).toEqual([[0], ['1']]);
    await t.broker.close();
  });
});

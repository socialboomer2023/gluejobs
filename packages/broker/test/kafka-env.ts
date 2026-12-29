import { execFileSync } from 'node:child_process';
import { kafkaConfigFromEnv, type Broker } from '../src/index';
import { TestKafkaBroker, type TestKafkaBrokerOptions } from '../src/testing';

/** Set to run the tests against a real broker. */
export const HAS_KAFKA = Boolean(process.env.KAFKA_BROKERS);
/** Script that accepts `kill` and `start` (`infra/kafka/local-broker.sh`), for the outage tests. */
const CONTROL = process.env.KAFKA_CONTROL;
export const CAN_KILL_KAFKA = HAS_KAFKA && Boolean(CONTROL);
export const kafkaControl = (command: 'kill' | 'start'): void => { execFileSync(CONTROL!, [command], { stdio: 'ignore', timeout: 90_000 }); };

/** Short timeouts, so that the tests need not wait for production values. */
export const testKafka = (overrides: Partial<TestKafkaBrokerOptions> = {}): TestKafkaBroker => new TestKafkaBroker({
  ...kafkaConfigFromEnv(process.env, 'gp-test'),
  requestTimeoutMs: 3_000, publishTimeoutMs: 5_000, sessionTimeoutMs: 6_000, heartbeatIntervalMs: 500, rebalanceTimeoutMs: 10_000, maxWaitMs: 100,
  redelivery: { baseMs: 5, maxMs: 100 }, reconnect: { baseMs: 50, maxMs: 1_000 },
  ...overrides,
});

/** The same broker under topic names of its own, so that a test never reads what earlier runs have left in the cluster. */
export function withTopicPrefix(inner: Broker, prefix: string): Broker {
  const add = (t: string) => `${prefix}.${t}`;
  return {
    createTopics: (topics) => inner.createTopics(topics.map((t) => ({ ...t, topic: add(t.topic) }))),
    publish: (topic, key, e) => inner.publish(add(topic), key, e),
    subscribe: (o) => inner.subscribe({ ...o, group: add(o.group), topics: o.topics.map(add), handler: (m) => o.handler({ ...m, topic: m.topic.slice(prefix.length + 1) }) }),
    lag: (group, topics) => inner.lag(add(group), topics.map(add)),
    resetOffsets: async (group, topics, o) => (await inner.resetOffsets(add(group), topics.map(add), o)).map((r) => ({ ...r, topic: r.topic.slice(prefix.length + 1) })),
    close: () => inner.close(),
  };
}

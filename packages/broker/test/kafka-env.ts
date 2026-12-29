import { execFileSync } from 'node:child_process';
import { KafkaBroker, kafkaConfigFromEnv, type KafkaBrokerOptions } from '../src/index';

/** Set to run the tests against a real broker. */
export const HAS_KAFKA = Boolean(process.env.KAFKA_BROKERS);
/** Script that accepts `kill` and `start` (`infra/kafka/local-broker.sh`), for the outage tests. */
const CONTROL = process.env.KAFKA_CONTROL;
export const CAN_KILL_KAFKA = HAS_KAFKA && Boolean(CONTROL);
export const kafkaControl = (command: 'kill' | 'start'): void => { execFileSync(CONTROL!, [command], { stdio: 'ignore', timeout: 90_000 }); };

/** Short timeouts, so that the tests need not wait for production values. */
export const testKafka = (overrides: Partial<KafkaBrokerOptions> = {}): KafkaBroker => new KafkaBroker({
  ...kafkaConfigFromEnv(process.env, 'gp-test'),
  requestTimeoutMs: 3_000, publishTimeoutMs: 5_000, sessionTimeoutMs: 6_000, heartbeatIntervalMs: 500, rebalanceTimeoutMs: 10_000, maxWaitMs: 100,
  redelivery: { baseMs: 5, maxMs: 100 }, reconnect: { baseMs: 50, maxMs: 1_000 },
  ...overrides,
});

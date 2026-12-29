/**
 * A relay or a consumer in a process of its own that kills itself with SIGKILL at the worst moment: no handler, no flush, no
 * goodbye to the broker or the database. Started by e2e.kafka.test.ts.
 */
import { createTransportPool } from '@gp/db';
import type { Broker } from '@gp/broker';
import { OutboxRelay } from '@gp/outbox-relay';
import { testKafka, withTopicPrefix } from '@gp/broker/testing/kafka-env';
import { consume } from '../src/index';
import { TOPIC, activityHandlers } from './activity-consumer';

const { CHILD_ROLE, CHILD_DB, CHILD_PREFIX, CHILD_DIE_AFTER } = process.env as Record<string, string>;
const pool = createTransportPool(CHILD_DB!);
const broker = withTopicPrefix(testKafka(), CHILD_PREFIX!);
let left = Number(CHILD_DIE_AFTER);
const die = () => { if (--left === 0) process.kill(process.pid, 'SIGKILL'); };

if (CHILD_ROLE === 'relay') {
  // Dies after the broker has the event and before the outbox knows.
  const deadly: Broker = { ...broker, publish: async (t, k, e) => { await broker.publish(t, k, e); die(); } };
  new OutboxRelay({ pool, broker: deadly, producer: 'ledger', batch: 1000, pollIntervalMs: 5 }).start();
} else {
  // Dies after the database commit and before the offset commit.
  const deadly: Broker = { ...broker, subscribe: (o) => broker.subscribe({ ...o, handler: async (m) => { await o.handler(m); die(); } }) };
  void consume({ pool, broker: deadly, group: 'activity', topics: [TOPIC], handlers: activityHandlers });
}

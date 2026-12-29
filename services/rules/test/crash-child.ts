/**
 * A member of the counters' consumer group in a process of its own that kills itself with SIGKILL after the commit of an effect and
 * before that of the offset. Started by rules.kafka.test.ts.
 */
import type { Broker } from '@gp/broker';
import { testKafka, withTopicPrefix } from '@gp/broker/testing/kafka-env';
import { consume } from '@gp/consumer';
import { createTransportPool } from '@gp/db';
import { COUNTERS_GROUP, COUNTERS_TOPICS, counterHandlers } from '../src/index';

const { CHILD_DB, CHILD_PREFIX, CHILD_DIE_AFTER } = process.env as Record<string, string>;
const broker = withTopicPrefix(testKafka(), CHILD_PREFIX!);
let left = Number(CHILD_DIE_AFTER);
const deadly: Broker = { ...broker, subscribe: (o) => broker.subscribe({ ...o, handler: async (m) => { await o.handler(m); if (--left === 0) process.kill(process.pid, 'SIGKILL'); } }) };
void consume({ pool: createTransportPool(CHILD_DB!), broker: deadly, group: COUNTERS_GROUP, topics: COUNTERS_TOPICS, handlers: counterHandlers });

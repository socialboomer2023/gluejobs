import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { InMemoryBroker } from '@gp/broker';
import { until } from '@gp/broker/src/testing';
import { TOPIC, closeBets, createWorld, expectCountersEqualLedger, faulty, fund, killPublishingRelay, openBets, settled, startConsumer, startRelay, type World } from './e2e';

let w: World;
beforeAll(async () => { w = await createWorld('e2e'); });
afterAll(async () => { await w.stop(); });

describe('ledger -> outbox -> relay -> broker -> counters', () => {
  it('counters equal the ledger after duplicates, crashes, restarts and an outage under concurrent postings', async () => {
    const memory = new InMemoryBroker();
    await memory.createTopics([{ topic: TOPIC, partitions: 4 }]);
    const broker = faulty(memory, { duplicateEvery: 7, crashAfterCommit: 10 });
    const errors = { count: 0 };
    let relays = [startRelay(w, broker, errors), startRelay(w, broker, errors)];
    const consumers = [await startConsumer(w, broker), await startConsumer(w, broker)];

    await fund(w.ledger);
    const opening = openBets(w.ledger);
    await killPublishingRelay(w.ledgerDb.pool);
    memory.loseNextAck();
    await until(() => errors.count > 0, 'the relay to notice its lost connection');
    await opening;

    const closing = closeBets(w.ledger);
    memory.setAvailable(false);
    const before = errors.count;
    await until(() => errors.count >= before + 3, 'the relays to notice the outage');
    // Restart everything while the broker is away.
    await Promise.all([...relays.map((r) => r.stop()), consumers[0]!.stop()]);
    relays = [startRelay(w, broker, errors)];
    consumers[0] = await startConsumer(w, broker);
    memory.setAvailable(true);
    await closing;

    await settled(w, broker);
    await expectCountersEqualLedger(w);
    expect(broker.duplicated).toBeGreaterThan(20);
    expect(broker.crashed).toBe(10);
    expect(consumers.reduce((n, c) => n + c.status().duplicates, 0), 'duplicates did arrive and were recognised').toBeGreaterThan(0);
    await Promise.all([...relays.map((r) => r.stop()), ...consumers.map((c) => c.stop())]);
    await memory.close();
  });

  it('a new consumer group rebuilds the same counters from the log', async () => {
    const memory = new InMemoryBroker();
    await memory.createTopics([{ topic: TOPIC, partitions: 8 }]);
    await w.consumerDb.pool.query('truncate player_activity, processed_events');
    await w.ledgerDb.pool.query('update outbox set published_at = null'); // republish everything, as in the runbook
    const relay = startRelay(w, memory);
    const consumer = await startConsumer(w, memory, 'rebuild');
    await settled(w, memory, 'rebuild');
    await expectCountersEqualLedger(w);
    await Promise.all([relay.stop(), consumer.stop()]);
    await memory.close();
  });
});

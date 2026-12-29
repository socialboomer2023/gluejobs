import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Broker } from '@gp/broker';
import { until } from '@gp/broker/src/testing';
import { outboxLag } from '@gp/outbox';
import { CAN_KILL_KAFKA, HAS_KAFKA, kafkaControl, testKafka, withTopicPrefix } from '@gp/broker/test/kafka-env';
import {
  TOPIC, TOTAL_ENTRIES, closeBets, createWorld, expectCountersEqualLedger, faulty, fund, killPublishingRelay, openBets, settled, startConsumer, startRelay, type World,
} from './e2e';

/** Runs crash-child.ts and resolves with the signal that ended it. */
const runChild = (role: 'relay' | 'consumer', dbUrl: string, prefix: string, dieAfter: number): Promise<string | null> => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, ['--import', 'tsx', fileURLToPath(new URL('./crash-child.ts', import.meta.url))], {
    env: { ...process.env, CHILD_ROLE: role, CHILD_DB: dbUrl, CHILD_PREFIX: prefix, CHILD_DIE_AFTER: String(dieAfter) }, stdio: ['ignore', 'ignore', 'inherit'],
  });
  const timer = setTimeout(() => child.kill('SIGTERM'), 60_000);
  child.on('error', reject);
  child.on('exit', (_code, signal) => { clearTimeout(timer); resolve(signal); });
});

describe.skipIf(!HAS_KAFKA)('ledger -> real Kafka -> counters', () => {
  let w: World;
  let broker: Broker;
  let prefix: string;
  beforeEach(async () => {
    w = await createWorld('e2ek');
    prefix = `e2e-${process.pid}-${Date.now().toString(36)}`;
    broker = withTopicPrefix(testKafka(), prefix);
    await broker.createTopics([{ topic: TOPIC, partitions: 4 }]);
  });
  afterEach(async () => { await broker.close(); await w.stop(); });

  it('duplicates, a killed relay connection, consumer crashes, and members that join and leave under load', async () => {
    const b = faulty(broker, { duplicateEvery: 7, crashAfterCommit: 10 });
    const errors = { count: 0 };
    const relays = [startRelay(w, b, errors), startRelay(w, b, errors)];
    const first = await startConsumer(w, b);
    await first.ready();
    await fund(w.ledger);
    const opening = openBets(w.ledger);
    await killPublishingRelay(w.ledgerDb.pool);
    const second = await startConsumer(w, b); // rebalance while events flow
    await opening;
    const closing = closeBets(w.ledger);
    await until(() => second.status().processed > 0, 'the second member to work');
    await first.stop(); // and again
    await closing;
    await settled(w, b);
    await expectCountersEqualLedger(w);
    expect(errors.count).toBeGreaterThan(0);
    expect(b.crashed).toBe(10);
    expect(first.status().duplicates + second.status().duplicates).toBeGreaterThan(20);
    expect(first.status().processed, 'both members did part of the work').toBeGreaterThan(0);
    await Promise.all([...relays.map((r) => r.stop()), second.stop()]);
  });

  it('relay and consumer processes killed with SIGKILL at the worst moment', async () => {
    await fund(w.ledger);
    await openBets(w.ledger);
    await closeBets(w.ledger);
    expect(await runChild('relay', w.ledgerDb.url, prefix, 40)).toBe('SIGKILL');
    expect((await outboxLag(w.ledgerDb.pool)).unpublished, 'forty events are in Kafka and none is marked').toBe(TOTAL_ENTRIES);
    expect(await broker.lag('activity', [TOPIC])).toBe(40n);
    expect(await runChild('consumer', w.consumerDb.url, prefix, 15)).toBe('SIGKILL');
    const applied = Number((await w.consumerDb.pool.query('select count(*) as n from processed_events')).rows[0].n);
    const uncommitted = 40n - BigInt(applied);
    expect(applied).toBeGreaterThanOrEqual(15);
    expect(await broker.lag('activity', [TOPIC]), 'the last effect is committed, its offset is not').toBeGreaterThan(uncommitted);

    const relay = startRelay(w, broker);
    const consumer = await startConsumer(w, broker);
    await settled(w, broker);
    await expectCountersEqualLedger(w);
    expect(consumer.status().duplicates).toBeGreaterThanOrEqual(41); // 40 events published twice, and the one with the lost offset
    await Promise.all([relay.stop(), consumer.stop()]);
  });

  it.skipIf(!CAN_KILL_KAFKA)('Kafka killed under load and started again', async () => {
    const errors = { count: 0 };
    const relays = [startRelay(w, broker, errors), startRelay(w, broker, errors)];
    const consumers = [await startConsumer(w, broker), await startConsumer(w, broker)];
    await fund(w.ledger);
    const opening = openBets(w.ledger);
    await until(() => consumers.some((c) => c.status().processed > 30), 'events to flow');
    kafkaControl('kill');
    await opening; // the money path does not notice
    await closeBets(w.ledger);
    await until(() => errors.count > 0, 'the relay to notice');
    const waiting = (await outboxLag(w.ledgerDb.pool)).unpublished;
    expect(waiting).toBeGreaterThan(0);
    kafkaControl('start');
    await settled(w, broker);
    await expectCountersEqualLedger(w);
    const duplicates = consumers.reduce((n, c) => n + c.status().duplicates, 0);
    console.log(`kafka killed: ${waiting} events waited in the outbox, ${errors.count} relay errors, ${duplicates} duplicates recognised`);
    await Promise.all([...relays.map((r) => r.stop()), ...consumers.map((c) => c.stop())]);
  });
});

import { connect, type Socket } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import { describe, expect, it } from 'vitest';
import type { KafkaBroker } from '../src/index';
import { until } from '../src/testing';
import { brokerContract, decode, envelope, firstSeen } from './contract';
import { CAN_KILL_KAFKA, HAS_KAFKA, kafkaControl, testKafka } from './kafka-env';

let seq = 0;
const unique = (name: string) => `${name}-${process.pid}-${Date.now().toString(36)}-${++seq}`;

describe.skipIf(!HAS_KAFKA)('real Kafka', () => {
  brokerContract('KafkaBroker', () => testKafka(), (b, topic, key, value) => (b as KafkaBroker).publishRaw(topic, key, value));

  /** Sockets whose incoming data can be thrown away: requests arrive at the broker, answers do not arrive here. */
  const deafSockets = () => {
    const state = { deaf: false };
    const socketFactory = ({ host, port, ssl, onConnect }: { host: string; port: number; ssl: any; onConnect: () => void }): Socket => {
      const socket = ssl ? tlsConnect({ host, port, ...ssl }, onConnect) : connect({ host, port }, onConnect);
      const emit = socket.emit.bind(socket);
      socket.emit = ((event: string, ...args: unknown[]) => (event === 'data' && state.deaf ? true : emit(event as 'data', ...(args as [])))) as typeof socket.emit;
      return socket;
    };
    return { state, socketFactory: socketFactory as any };
  };

  it('a lost acknowledgement does not make the next, different message disappear', async () => {
    const t = unique('ack');
    const { state, socketFactory } = deafSockets();
    const b = testKafka({ socketFactory, requestTimeoutMs: 500, publishTimeoutMs: 700 });
    const reader = testKafka();
    await reader.createTopics([{ topic: t, partitions: 1 }]);
    const seen: number[] = [];
    const sub = await reader.subscribe({ group: unique('g'), topics: [t], handler: async (m) => { seen.push(decode(m).n); } });
    await b.publish(t, 'k', envelope('k', 0));
    state.deaf = true;
    await expect(b.publish(t, 'k', envelope('k', 1))).rejects.toMatchObject({ code: 'UNAVAILABLE' });
    await until(() => seen.includes(1), 'the message whose acknowledgement was lost');
    state.deaf = false;
    // Not a repetition of message 1: with the old producer the broker would take 2 for a duplicate of 1 and drop it.
    await b.publish(t, 'k', envelope('k', 2));
    await b.publish(t, 'k', envelope('k', 3));
    await until(() => seen.includes(3), 'the messages after it');
    expect([...new Set(seen)]).toEqual([0, 1, 2, 3]);
    await sub.stop();
    await Promise.all([b.close(), reader.close()]);
  });

  it('keeps its partitions while a handler runs longer than the session timeout', async () => {
    const t = unique('slow');
    const b = testKafka({ sessionTimeoutMs: 1_000, heartbeatIntervalMs: 200 });
    await b.createTopics([{ topic: t, partitions: 1 }]);
    const group = unique('g');
    const seen: number[] = [];
    const sub = await b.subscribe({ group, topics: [t], handler: async (m) => { seen.push(decode(m).n); if (decode(m).n === 0) await new Promise((r) => setTimeout(r, 4_000)); } });
    for (let i = 0; i < 3; i++) await b.publish(t, 'k', envelope('k', i));
    await until(async () => (await b.lag(group, [t])) === 0n, 'all messages');
    expect(seen, 'nothing came twice').toEqual([0, 1, 2]);
    await sub.stop();
    await b.close();
  });

  it.skipIf(!CAN_KILL_KAFKA)('broker killed mid-stream: nothing published is lost, order holds, consumers and producer recover', async () => {
    const t = unique('outage');
    const b = testKafka();
    await b.createTopics([{ topic: t, partitions: 4 }]);
    const group = unique('g');
    const keys = Array.from({ length: 8 }, (_, i) => `k${i}`);
    const seen: { key: string; n: number }[] = [];
    const issues: string[] = [];
    const sub = await b.subscribe({ group, topics: [t], onIssue: (i) => { issues.push(i.stage); }, handler: async (m) => { seen.push(decode(m)); } });
    await sub.ready();
    const TOTAL = 60;
    let failures = 0;
    let round = 0;
    // As the relay does: the next message only once this one is stored.
    const producing = (async () => {
      for (; round < TOTAL; round++) {
        for (const k of keys) {
          const e = envelope(k, round);
          for (;;) {
            try { await b.publish(t, k, e); break; } catch { failures++; await new Promise((r) => setTimeout(r, 50)); }
          }
        }
      }
    })();
    await until(() => round >= 15, 'the stream to be under way');
    kafkaControl('kill');
    // Long enough for kafkajs to give up on the consumer, so that the subscription has to replace it.
    await until(() => failures > 1 && issues.filter((i) => i === 'client').length > 1, 'producer and consumer to fail', 90_000);
    kafkaControl('start');
    await producing;
    await until(async () => (await b.lag(group, [t]).catch(() => 1n)) === 0n, 'the consumer to catch up', 90_000);
    const order = firstSeen(seen);
    for (const k of keys) expect(order.get(k), k).toEqual(Array.from({ length: TOTAL }, (_, i) => i));
    console.log(`outage: ${failures} failed publishes, ${seen.length - TOTAL * keys.length} duplicate deliveries, ${issues.length} client issues`);
    await sub.stop();
    await b.close();
  });
});

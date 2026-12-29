import { describe, expect, it } from 'vitest';
import { kafkaConfigFromEnv } from './config';
import { KafkaBroker } from './kafka';

describe('kafkaConfigFromEnv', () => {
  it('reads brokers, client id and TLS', () => {
    expect(kafkaConfigFromEnv({ KAFKA_BROKERS: 'a:9092, b.example:9093', KAFKA_SSL: 'true', KAFKA_CLIENT_ID: 'x' }, 'relay')).toEqual({ brokers: ['a:9092', 'b.example:9093'], clientId: 'x', ssl: true });
    expect(kafkaConfigFromEnv({ KAFKA_BROKERS: '[::1]:9092' }, 'relay')).toEqual({ brokers: ['[::1]:9092'], clientId: 'relay', ssl: false });
  });
  it('refuses missing or malformed settings instead of guessing', () => {
    for (const env of [{}, { KAFKA_BROKERS: '' }, { KAFKA_BROKERS: ' , ' }, { KAFKA_BROKERS: 'localhost' }, { KAFKA_BROKERS: 'a:0' }, { KAFKA_BROKERS: 'a:70000' }, { KAFKA_BROKERS: 'kafka://a:1' }, { KAFKA_BROKERS: 'a:1', KAFKA_SSL: 'yes' }]) {
      expect(() => kafkaConfigFromEnv(env, 'relay'), JSON.stringify(env)).toThrow(/KAFKA_/);
    }
  });
});

describe('KafkaBroker', () => {
  it('refuses to send credentials without TLS', () => {
    expect(() => new KafkaBroker({ brokers: ['a:1'], clientId: 'x', sasl: { mechanism: 'plain', username: 'u', password: 'p' } })).toThrow(/TLS/);
    expect(() => new KafkaBroker({ brokers: [], clientId: 'x' })).toThrow(/broker/);
  });
  it('reports an unreachable broker as a typed error in bounded time, and can be closed', async () => {
    const b = new KafkaBroker({ brokers: ['127.0.0.1:1'], clientId: 'x', publishTimeoutMs: 200 });
    const e = { id: 'player:1', type: 't', version: 1, key: 'k', occurredAt: '2026-01-01T00:00:00Z', producer: 'player', payload: {} };
    await expect(b.publish('t', 'k', e)).rejects.toMatchObject({ name: 'BrokerError', code: 'UNAVAILABLE' });
    const issues: string[] = [];
    const sub = await b.subscribe({ group: 'g', topics: ['t'], handler: async () => undefined, onIssue: (i) => { issues.push(i.stage); } });
    const ready = expect(sub.ready()).rejects.toMatchObject({ code: 'CLOSED' });
    await sub.stop();
    await ready;
    await b.close();
    await expect(b.publish('t', 'k', e)).rejects.toMatchObject({ code: 'CLOSED' });
  });
});

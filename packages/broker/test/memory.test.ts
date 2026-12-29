import { describe, expect, it } from 'vitest';
import { InMemoryBroker } from '../src/index';
import { deferred, until } from '../src/testing';
import { brokerContract, decode, envelope, firstSeen } from './contract';

brokerContract('InMemoryBroker', () => new InMemoryBroker(), async (b, topic, key, value) => { (b as InMemoryBroker).publishRaw(topic, key, value); });

describe('InMemoryBroker faults', () => {
  const setup = async () => { const b = new InMemoryBroker(); await b.createTopics([{ topic: 't', partitions: 2 }]); return b; };

  it('crash(): the message in hand is not committed and goes to another member', async () => {
    const b = await setup();
    const gate = deferred();
    const seen: string[] = [];
    const a = await b.subscribe({ group: 'g', topics: ['t'], handler: async (m) => { seen.push(`a${decode(m).n}`); await gate.promise; } });
    await b.publish('t', 'k', envelope('k', 0));
    await b.publish('t', 'k', envelope('k', 1));
    await until(() => seen.length === 1, 'the first member');
    a.crash();
    await b.subscribe({ group: 'g', topics: ['t'], handler: async (m) => { seen.push(`b${decode(m).n}`); } });
    await until(async () => (await b.lag('g', ['t'])) === 0n, 'the second member');
    gate.resolve();
    expect(seen).toEqual(['a0', 'b0', 'b1']);
    await b.close();
  });

  it('an outage fails publishing, stops delivery, and loses nothing that was stored', async () => {
    const b = await setup();
    const gate = deferred();
    const seen: { key: string; n: number }[] = [];
    await b.subscribe({ group: 'g', topics: ['t'], handler: async (m) => { seen.push(decode(m)); if (seen.length === 1) await gate.promise; } });
    for (let i = 0; i < 3; i++) await b.publish('t', 'k', envelope('k', i));
    await until(() => seen.length === 1, 'the first message');
    b.setAvailable(false);
    gate.resolve();
    await expect(b.publish('t', 'k', envelope('k', 9))).rejects.toMatchObject({ code: 'UNAVAILABLE' });
    await expect(b.lag('g', ['t'])).rejects.toMatchObject({ code: 'UNAVAILABLE' });
    await new Promise((r) => setTimeout(r, 20));
    expect(seen).toHaveLength(1);
    b.setAvailable(true);
    await until(async () => (await b.lag('g', ['t'])) === 0n, 'recovery');
    expect(seen.map((s) => s.n), 'the uncommitted message comes again').toEqual([0, 0, 1, 2]);
    await b.close();
  });

  it('a lost acknowledgement stores the message and reports a failure once', async () => {
    const b = await setup();
    b.loseNextAck();
    await expect(b.publish('t', 'k', envelope('k', 0))).rejects.toMatchObject({ code: 'UNAVAILABLE' });
    await b.publish('t', 'k', envelope('k', 0));
    expect(b.messages('t')).toHaveLength(2);
    expect(firstSeen(b.messages('t').map(decode)).get('k')).toEqual([0]);
    await b.close();
  });
});

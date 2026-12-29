import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EventEnvelope } from '@gp/contracts';
import type { Broker, BrokerMessage, SubscriptionIssue } from '../src/types';
import { deferred, until } from '../src/testing';

let seq = 0;
/** Unique per run, because a real broker keeps topics and groups. */
const unique = (name: string) => `${name}-${process.pid}-${Date.now().toString(36)}-${++seq}`;

export const envelope = (key: string, n: number): EventEnvelope<{ n: number }> => ({
  id: `test:${++seq}`, type: 'test.event', version: 1, key, occurredAt: '2026-01-01T00:00:00.000Z', producer: 'test', payload: { n },
});
export const decode = (m: BrokerMessage): { key: string; n: number; id: string } => {
  const e = JSON.parse(m.value!.toString()) as EventEnvelope<{ n: number }>;
  return { key: e.key, n: e.payload.n, id: e.id };
};

/** The numbers seen for each key, repeats dropped. */
export const firstSeen = (seen: { key: string; n: number }[]): Map<string, number[]> => {
  const out = new Map<string, number[]>();
  for (const { key, n } of seen) {
    const list = out.get(key) ?? [];
    if (!list.includes(n)) list.push(n);
    out.set(key, list);
  }
  return out;
};
const range = (n: number) => Array.from({ length: n }, (_, i) => i);

/** What every Broker implementation must do. Run by `memory.test.ts` and, against a real broker, `broker.kafka.test.ts`. */
export function brokerContract(name: string, create: () => Broker, publishRaw: (b: Broker, topic: string, key: string | null, value: Buffer | null) => Promise<void>): void {
  describe(`${name}: broker contract`, () => {
    let broker: Broker;
    beforeAll(() => { broker = create(); });
    afterAll(async () => { await broker.close(); });

    const topic = async (partitions: number) => { const t = unique('contract'); await broker.createTopics([{ topic: t, partitions }]); return t; };
    const publish = async (t: string, key: string, count: number, from = 0) => { for (let i = from; i < from + count; i++) await broker.publish(t, key, envelope(key, i)); };

    it('delivers every message once in order per key, to every group', async () => {
      const t = await topic(4);
      const keys = range(6).map((i) => `k${i}`);
      const seen: Record<string, { key: string; n: number }[]> = { a: [], b: [] };
      const groups = Object.fromEntries(['a', 'b'].map((g) => [g, unique(g)]));
      const early = await broker.subscribe({ group: groups.a!, topics: [t], handler: async (m) => { seen.a!.push(decode(m)); } });
      await Promise.all(keys.map((k) => publish(t, k, 10)));
      const late = await broker.subscribe({ group: groups.b!, topics: [t], handler: async (m) => { seen.b!.push(decode(m)); } });
      for (const g of ['a', 'b']) {
        await until(async () => (await broker.lag(groups[g]!, [t])) === 0n, `group ${g}`);
        expect(seen[g]).toHaveLength(60);
        for (const k of keys) expect(seen[g]!.filter((m) => m.key === k).map((m) => m.n)).toEqual(range(10));
      }
      await Promise.all([early.stop(), late.stop()]);
    });

    it('hands over topic, key, position and the exact bytes', async () => {
      const t = await topic(1);
      const got: BrokerMessage[] = [];
      const e = envelope('ключ', 1);
      await broker.publish(t, 'ключ', e);
      await publishRaw(broker, t, 'raw', Buffer.from([0xff, 0x00, 0x01]));
      await publishRaw(broker, t, null, null);
      const sub = await broker.subscribe({ group: unique('g'), topics: [t], handler: async (m) => { got.push(m); } });
      await until(() => got.length === 3, 'three messages');
      expect(got[0]).toMatchObject({ topic: t, partition: 0, offset: '0', key: 'ключ' });
      expect(JSON.parse(got[0]!.value!.toString())).toEqual(e);
      expect([...got[1]!.value!]).toEqual([0xff, 0x00, 0x01]);
      expect(got[2]).toMatchObject({ key: null, value: null, offset: '2' });
      await sub.stop();
    });

    it('delivers a failed message again, before anything later on its partition, and does not commit it', async () => {
      const t = await topic(1);
      const group = unique('g');
      await publish(t, 'k', 4);
      const seen: number[] = [];
      const issues: SubscriptionIssue[] = [];
      let failures = 3;
      const held = deferred();
      const sub = await broker.subscribe({
        group, topics: [t], onIssue: (i) => { issues.push(i); throw new Error('a hook must not matter'); },
        handler: async (m) => {
          const { n } = decode(m);
          seen.push(n);
          if (n === 1 && failures-- > 0) throw new Error('handler down');
          if (n === 2) await held.promise;
        },
      });
      await until(() => seen.includes(2), 'the message after the failing one');
      expect(seen).toEqual([0, 1, 1, 1, 1, 2]);
      expect(await broker.lag(group, [t]), 'the message in hand is not committed').toBe(2n);
      expect(issues.filter((i) => i.stage === 'handler')).toMatchObject([1, 2, 3].map((attempt) => ({ topic: t, partition: 0, offset: '1', message: 'handler down', attempt })));
      held.resolve();
      await until(async () => (await broker.lag(group, [t])) === 0n, 'the rest');
      expect(seen).toEqual([0, 1, 1, 1, 1, 2, 3]);
      await sub.stop();
    });

    it('a failing partition does not hold up the others', async () => {
      const t = await topic(4);
      const partitionOf = new Map<string, number>();
      const keys = range(20).map((i) => `k${i}`);
      for (const k of keys) await publish(t, k, 2);
      const probe = await broker.subscribe({ group: unique('probe'), topics: [t], handler: async (m) => { partitionOf.set(m.key!, m.partition); } });
      await until(() => partitionOf.size === keys.length, 'the layout');
      await probe.stop();
      const elsewhere = keys.filter((k) => partitionOf.get(k) !== partitionOf.get('k0'));
      expect(elsewhere.length).toBeGreaterThan(0);
      const done: { key: string; n: number }[] = [];
      let broken = true;
      const group = unique('g');
      const sub = await broker.subscribe({ group, topics: [t], handler: async (m) => { if (m.key === 'k0' && broken) throw new Error('stuck'); done.push(decode(m)); } });
      await until(() => elsewhere.every((k) => done.filter((d) => d.key === k).length === 2), 'the other partitions');
      expect(done.some((d) => d.key === 'k0')).toBe(false);
      broken = false;
      await until(async () => (await broker.lag(group, [t])) === 0n, 'the partition that was stuck');
      await sub.stop();
      expect([...firstSeen(done).values()].every((l) => l.join() === '0,1')).toBe(true);
    });

    it('members share the partitions, and those of a member that leaves go to the others', async () => {
      const t = await topic(6);
      const group = unique('g');
      const keys = range(24).map((i) => `k${i}`);
      const seen: { member: string; key: string; n: number }[] = [];
      const join = (member: string) => broker.subscribe({ group, topics: [t], handler: async (m) => { seen.push({ member, ...decode(m) }); } });
      const a = await join('a');
      const b = await join('b');
      await Promise.all([a.ready(), b.ready()]);
      let round = 0;
      // A real group takes a moment to settle: publish rounds until both have worked.
      await until(async () => {
        for (const k of keys) await broker.publish(t, k, envelope(k, round));
        round++;
        await until(async () => (await broker.lag(group, [t])) === 0n, 'the round');
        return new Set(seen.map((s) => s.member)).size === 2;
      }, 'both members to get messages');
      await a.stop();
      const before = seen.length;
      for (const k of keys) await broker.publish(t, k, envelope(k, round));
      await until(async () => (await broker.lag(group, [t])) === 0n, 'the last round');
      expect(seen.slice(before).every((s) => s.member === 'b')).toBe(true);
      const order = firstSeen(seen);
      for (const k of keys) expect(order.get(k), k).toEqual(range(round + 1));
      await b.stop();
    });

    it('stop() finishes and commits the message in hand, starts no other, and can be called twice', async () => {
      const t = await topic(1);
      const group = unique('g');
      await publish(t, 'k', 3);
      const gate = deferred();
      const started: number[] = [];
      let finished = 0;
      const sub = await broker.subscribe({ group, topics: [t], handler: async (m) => { started.push(decode(m).n); await gate.promise; finished++; } });
      await until(() => started.length === 1, 'the first message');
      const stopping = Promise.all([sub.stop(), sub.stop()]);
      gate.resolve();
      await stopping;
      expect(started).toEqual([0]);
      expect(finished).toBe(1);
      expect(await broker.lag(group, [t])).toBe(2n);
      await sub.stop();
      const rest: number[] = [];
      const next = await broker.subscribe({ group, topics: [t], handler: async (m) => { rest.push(decode(m).n); } });
      await until(() => rest.length === 2, 'the rest');
      expect(rest, 'a new member continues at the committed offset').toEqual([1, 2]);
      await next.stop();
    });

    it('stop() does not wait out the backoff of a failing message', async () => {
      const t = await topic(1);
      const group = unique('g');
      await publish(t, 'k', 1);
      let calls = 0;
      const sub = await broker.subscribe({ group, topics: [t], handler: async () => { calls++; throw new Error('no'); } });
      await until(() => calls > 0, 'a failure');
      await sub.stop();
      const after = calls;
      expect(await broker.lag(group, [t])).toBe(1n);
      await new Promise((r) => setTimeout(r, 50));
      expect(calls).toBe(after);
    });

    it('a new group starts at the beginning, or at the end when told so', async () => {
      const t = await topic(1);
      await publish(t, 'k', 2);
      const all: number[] = [];
      const fresh: number[] = [];
      const a = await broker.subscribe({ group: unique('all'), topics: [t], handler: async (m) => { all.push(decode(m).n); } });
      const b = await broker.subscribe({ group: unique('new'), topics: [t], fromBeginning: false, handler: async (m) => { fresh.push(decode(m).n); } });
      await b.ready();
      await publish(t, 'k', 1, 2);
      await until(() => all.length === 3 && fresh.length === 1, 'both groups');
      expect(all).toEqual([0, 1, 2]);
      expect(fresh).toEqual([2]);
      await Promise.all([a.stop(), b.stop()]);
    });

    it('resetOffsets: a dry run changes nothing; a real reset delivers everything again; a group with members is refused', async () => {
      const t = await topic(2);
      const untouched = await topic(1);
      const group = unique('g');
      const seen: number[] = [];
      const join = () => broker.subscribe({ group, topics: [t, untouched], handler: async (m) => { seen.push(decode(m).n); } });
      await publish(t, 'k', 3);
      await publish(untouched, 'k', 1, 100);
      const first = await join();
      await until(async () => (await broker.lag(group, [t, untouched])) === 0n, 'the first pass');
      await expect(broker.resetOffsets(group, [t], { dryRun: false })).rejects.toMatchObject({ code: 'GROUP_ACTIVE' });
      await first.stop();
      const messages = (plan: { to: string; end: string }[]) => plan.reduce((n, p) => n + Number(p.end) - Number(p.to), 0);
      await until(async () => broker.resetOffsets(group, [t], { dryRun: true }).then(() => true, () => false), 'the group to be empty');
      const dry = await broker.resetOffsets(group, [t], { dryRun: true });
      expect(dry.map((p) => [p.topic, p.partition])).toEqual([[t, 0], [t, 1]]);
      expect(messages(dry)).toBe(3);
      expect(await broker.lag(group, [t]), 'a dry run leaves the group where it is').toBe(0n);
      expect(messages(await broker.resetOffsets(group, [t], { dryRun: false }))).toBe(3);
      expect(await broker.lag(group, [t])).toBe(3n);
      expect(await broker.lag(group, [untouched]), 'other topics keep their offsets').toBe(0n);
      const again = await join();
      await until(async () => (await broker.lag(group, [t, untouched])) === 0n, 'the second pass');
      expect(seen.filter((n) => n < 100)).toEqual([0, 1, 2, 0, 1, 2]);
      expect(seen.filter((n) => n >= 100)).toEqual([100]);
      await again.stop();
      await expect(broker.resetOffsets(group, [unique('missing')], { dryRun: true })).rejects.toMatchObject({ code: 'UNKNOWN_TOPIC' });
    });

    it('creating topics is idempotent and never changes the number of partitions', async () => {
      const t = await topic(3);
      await broker.createTopics([{ topic: t, partitions: 3 }, { topic: t }]);
      await expect(broker.createTopics([{ topic: t, partitions: 5 }])).rejects.toMatchObject({ code: 'INVALID' });
      await expect(broker.createTopics([{ topic: 'bad topic' }])).rejects.toMatchObject({ code: 'INVALID' });
      await expect(broker.createTopics([{ topic: unique('t'), partitions: 0 }])).rejects.toMatchObject({ code: 'INVALID' });
    });

    it('refuses what cannot work', async () => {
      const t = await topic(1);
      await expect(broker.publish(unique('missing'), 'k', envelope('k', 1))).rejects.toMatchObject({ name: 'BrokerError', code: 'UNKNOWN_TOPIC' });
      await expect(broker.publish(t, 'other', envelope('k', 1))).rejects.toMatchObject({ code: 'INVALID' });
      await expect(broker.publish(t, '', envelope('', 1))).rejects.toMatchObject({ code: 'INVALID' });
      const handler = async () => undefined;
      for (const bad of [{ group: '', topics: [t] }, { group: 'g', topics: [] }, { group: 'g', topics: [t, t] }, { group: 'g', topics: ['a b'] }]) {
        await expect(broker.subscribe({ ...bad, handler })).rejects.toMatchObject({ code: 'INVALID' });
      }
      expect(await broker.lag(unique('nobody'), [t])).toBe(0n);
    });

    it('close() stops subscriptions and refuses further use', async () => {
      const own = create();
      const t = await topic(1);
      let calls = 0;
      const group = unique('g');
      await own.createTopics([{ topic: t, partitions: 1 }]);
      const sub = await own.subscribe({ group, topics: [t], handler: async () => { calls++; } });
      await own.publish(t, 'k', envelope('k', 1));
      await until(() => calls === 1, 'delivery');
      await own.close();
      await own.close();
      await sub.stop();
      await expect(own.publish(t, 'k', envelope('k', 1))).rejects.toMatchObject({ code: 'CLOSED' });
      await expect(own.subscribe({ group, topics: [t], handler: async () => undefined })).rejects.toMatchObject({ code: 'CLOSED' });
      await expect(own.createTopics([])).rejects.toMatchObject({ code: 'CLOSED' });
    });
  });
}

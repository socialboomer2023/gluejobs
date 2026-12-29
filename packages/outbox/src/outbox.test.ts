import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, withTx, type TestDatabase } from '@gp/db';
import { drain, enqueue, outboxMigrations, type OutboxMessage } from './index';

let db: TestDatabase | undefined;
beforeAll(async () => { db = await createTestDatabase('outbox', [outboxMigrations]); });
afterAll(async () => { await db?.drop(); });

describe('outbox', () => {
  it('publishes committed events in order and marks them published', async () => {
    await withTx(db!.pool, async (c) => {
      await enqueue(c, 't.one', 'k1', { n: 1n });
      await enqueue(c, 't.two', 'k2', { n: 2 });
    });
    const seen: OutboxMessage[] = [];
    const count = await drain(db!.pool, { publish: async (m) => { seen.push(m); } });
    expect(count).toBe(2);
    expect(seen.map((m) => m.topic)).toEqual(['t.one', 't.two']);
    expect(seen[0]!.payload).toEqual({ n: '1' });
    expect(await drain(db!.pool, { publish: async () => {} })).toBe(0);
  });

  it('never publishes events from a rolled-back transaction', async () => {
    await expect(withTx(db!.pool, async (c) => {
      await enqueue(c, 't.lost', 'k', {});
      throw new Error('boom');
    })).rejects.toThrow('boom');
    const seen: OutboxMessage[] = [];
    await drain(db!.pool, { publish: async (m) => { seen.push(m); } });
    expect(seen).toEqual([]);
    const { rows } = await db!.pool.query("select count(*)::int as n from outbox where topic = 't.lost'");
    expect(rows[0].n).toBe(0);
  });

  it('leaves events unpublished when the publisher fails, then retries them', async () => {
    await withTx(db!.pool, (c) => enqueue(c, 't.retry', 'k', {}));
    await expect(drain(db!.pool, { publish: async () => { throw new Error('broker down'); } })).rejects.toThrow('broker down');
    const { rows } = await db!.pool.query("select published_at from outbox where topic = 't.retry'");
    expect(rows[0].published_at).toBeNull();
    const seen: OutboxMessage[] = [];
    expect(await drain(db!.pool, { publish: async (m) => { seen.push(m); } })).toBe(1);
    expect(seen[0]!.topic).toBe('t.retry');
  });

  it('throws a clear error when payload is undefined', async () => {
    await expect(enqueue(db!.pool, 't.undef', 'k', undefined)).rejects.toThrow(/payload/);
  });

  it('respects the batch limit', async () => {
    await withTx(db!.pool, async (c) => {
      for (let i = 0; i < 3; i++) await enqueue(c, 't.batch', `k${i}`, { i });
    });
    const pub = { publish: async () => {} };
    expect(await drain(db!.pool, pub, 2)).toBe(2);
    expect(await drain(db!.pool, pub, 2)).toBe(1);
  });

  it('concurrent drains publish each event exactly once (skip locked)', async () => {
    await withTx(db!.pool, async (c) => {
      for (let i = 0; i < 4; i++) await enqueue(c, 't.conc', `k${i}`, { i });
    });
    const mk = () => {
      const ids: number[] = [];
      return { ids, publish: async (m: OutboxMessage) => { await new Promise((r) => setTimeout(r, 50)); if (m.topic === 't.conc') ids.push(m.id); } };
    };
    const a = mk(), b = mk();
    await Promise.all([drain(db!.pool, a, 2), drain(db!.pool, b, 2)]);
    const all = [...a.ids, ...b.ids];
    expect(all).toHaveLength(4);
    expect(new Set(all).size).toBe(4);
    expect(a.ids.filter((i) => b.ids.includes(i))).toEqual([]);
  });
});

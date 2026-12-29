import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, withTx, type TestDatabase } from '@gp/db';
import { drain, enqueue, outboxMigrations, type OutboxMessage } from './index';

let db: TestDatabase;
beforeAll(async () => { db = await createTestDatabase('outbox', [outboxMigrations]); });
afterAll(async () => { await db.drop(); });

describe('outbox', () => {
  it('publishes committed events in order and marks them published', async () => {
    await withTx(db.pool, async (c) => {
      await enqueue(c, 't.one', 'k1', { n: 1n });
      await enqueue(c, 't.two', 'k2', { n: 2 });
    });
    const seen: OutboxMessage[] = [];
    const count = await drain(db.pool, { publish: async (m) => { seen.push(m); } });
    expect(count).toBe(2);
    expect(seen.map((m) => m.topic)).toEqual(['t.one', 't.two']);
    expect(seen[0]!.payload).toEqual({ n: '1' });
    expect(await drain(db.pool, { publish: async () => {} })).toBe(0);
  });

  it('never publishes events from a rolled-back transaction', async () => {
    await expect(withTx(db.pool, async (c) => {
      await enqueue(c, 't.lost', 'k', {});
      throw new Error('boom');
    })).rejects.toThrow('boom');
    const seen: OutboxMessage[] = [];
    await drain(db.pool, { publish: async (m) => { seen.push(m); } });
    expect(seen).toEqual([]);
  });

  it('leaves events unpublished when the publisher fails, then retries them', async () => {
    await withTx(db.pool, (c) => enqueue(c, 't.retry', 'k', {}));
    await expect(drain(db.pool, { publish: async () => { throw new Error('broker down'); } })).rejects.toThrow('broker down');
    const seen: OutboxMessage[] = [];
    expect(await drain(db.pool, { publish: async (m) => { seen.push(m); } })).toBe(1);
    expect(seen[0]!.topic).toBe('t.retry');
  });
});

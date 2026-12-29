import { fileURLToPath } from 'node:url';
import type { Pool } from 'pg';
import { withTx, type MigrationSource } from '@gp/db';

/** Add this to a service's migration sources to get the outbox table. */
export const outboxMigrations: MigrationSource = {
  name: 'outbox',
  dir: fileURLToPath(new URL('../migrations', import.meta.url)),
};

export interface Queryable {
  query(text: string, params?: unknown[]): Promise<{ rows: any[]; rowCount: number | null }>;
}

export interface OutboxMessage {
  id: number;
  topic: string;
  key: string;
  payload: unknown;
}

export interface Publisher {
  publish(message: OutboxMessage): Promise<void>;
}

const bigintSafe = (_: string, v: unknown) => (typeof v === 'bigint' ? v.toString() : v);

/** Call inside the same transaction as the state change, so the event and the change commit together. */
export async function enqueue(db: Queryable, topic: string, key: string, payload: unknown): Promise<void> {
  await db.query('insert into outbox(topic, msg_key, payload) values ($1, $2, $3::jsonb)', [
    topic,
    key,
    JSON.stringify(payload, bigintSafe),
  ]);
}

/** At-least-once delivery: consumers must de-duplicate on message.id. Returns the number published. */
export async function drain(pool: Pool, publisher: Publisher, batch = 100): Promise<number> {
  return withTx(pool, async (c) => {
    const { rows } = await c.query(
      'select id, topic, msg_key, payload from outbox where published_at is null order by id limit $1 for update skip locked',
      [batch],
    );
    for (const r of rows) {
      await publisher.publish({ id: Number(r.id), topic: r.topic, key: r.msg_key, payload: r.payload });
      await c.query('update outbox set published_at = now() where id = $1', [r.id]);
    }
    return rows.length;
  });
}

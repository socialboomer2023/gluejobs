import { fileURLToPath } from 'node:url';
import type { Pool } from 'pg';
import { withTx, type MigrationSource } from '@gp/db';
import { ErrorCode, PlatformError, checkEvent } from '@gp/contracts';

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
  /** Schema version of the payload. */
  version: number;
  /** What orders the event in the broker: the partition key given to `enqueue`, else `key`. */
  partitionKey: string;
  /** Start of the transaction that wrote the event. */
  createdAt: Date;
}

export interface Publisher {
  /** Resolves only once the event is stored durably. Must settle in bounded time: a drain holds row locks meanwhile. */
  publish(message: OutboxMessage): Promise<void>;
}

export interface EnqueueOptions {
  /** Schema version of the payload. Default 1. */
  version?: number;
  /** Events with the same partition key are delivered in commit order. Default: `key`. */
  partitionKey?: string;
}

/** Well below the usual 1 MiB message limit of a broker, which also has to hold the envelope. */
export const MAX_PAYLOAD_BYTES = 512 * 1024;
const MAX_TOPIC_LENGTH = 100;
const MAX_KEY_LENGTH = 200;

const bigintSafe = (_: string, v: unknown) => (typeof v === 'bigint' ? v.toString() : v);
const checkText = (what: string, v: string, max: number): void => {
  if (typeof v !== 'string' || v.length === 0 || v.length > max) throw new Error(`outbox: ${what} must be 1-${max} characters`);
};

/**
 * Call inside the same transaction as the state change, so the event and the change commit together.
 *
 * An event that no broker could accept is refused here, which rolls the state change back too: once committed, it would block
 * the relay, and with it every later event of this database.
 *
 * @deprecated for events of the registry in `@gp/contracts`: use `enqueueEvent`. This function does not check the payload, so an
 * event that breaks its contract is noticed only by the consumers, after the state change has been committed.
 */
export async function enqueue(db: Queryable, topic: string, key: string, payload: unknown, opts: EnqueueOptions = {}): Promise<void> {
  const { version = 1, partitionKey } = opts;
  if (payload === undefined) throw new Error(`outbox: payload for topic "${topic}" must not be undefined`);
  checkText('topic', topic, MAX_TOPIC_LENGTH);
  checkText('key', key, MAX_KEY_LENGTH);
  if (partitionKey !== undefined) checkText('partitionKey', partitionKey, MAX_KEY_LENGTH);
  if (!Number.isInteger(version) || version < 1) throw new Error('outbox: version must be a positive integer');
  const json = JSON.stringify(payload, bigintSafe);
  if (Buffer.byteLength(json) > MAX_PAYLOAD_BYTES) throw new Error(`outbox: payload for topic "${topic}" exceeds ${MAX_PAYLOAD_BYTES} bytes`);
  await db.query('insert into outbox(topic, msg_key, payload, version, partition_key) values ($1, $2, $3::jsonb, $4, $5)', [
    topic, key, json, version, partitionKey ?? null,
  ]);
}

export interface NewEvent {
  /** Name and version as in the event registry, for example `wallet.reservation.settled` and 1. */
  type: string;
  version: number;
  /** What the outbox row is about, to find it again (the bet, the entry). The partition key is not given: the registry derives it from the payload. */
  key: string;
  payload: unknown;
  /** The service that emits the event, as in the registry. */
  producer: string;
}

/**
 * Stores an event of the registry. Call inside the transaction of the state change.
 *
 * Checks it exactly as consumers will. A breach of the contract throws PlatformError(INTERNAL), so the request fails and nothing
 * is committed. The message names the event and the fields, never their values.
 */
export async function enqueueEvent(db: Queryable, { type, version, key, payload, producer }: NewEvent): Promise<void> {
  const breach = (why: string) => new PlatformError(ErrorCode.INTERNAL, `event ${type}@${version} breaks its contract: ${why}`);
  let json: unknown;
  try {
    json = JSON.parse(JSON.stringify(payload, bigintSafe)); // what will be delivered, not what the caller holds
  } catch {
    throw breach('payload is not JSON');
  }
  const checked = checkEvent({ type, version, producer, payload: json });
  if (!checked.ok) throw breach(checked.error);
  await enqueue(db, type, key, json, { version, partitionKey: checked.partitionKey });
}

const COLUMNS = 'id, topic, msg_key, payload, version, partition_key, created_at';
const toMessage = (r: any): OutboxMessage => ({
  id: Number(r.id), topic: r.topic, key: r.msg_key, payload: r.payload, version: r.version, partitionKey: r.partition_key ?? r.msg_key, createdAt: r.created_at,
});

export interface PublishedRef {
  id: number;
  topic: string;
}

interface BatchResult {
  published: PublishedRef[];
  /** Wrapped, because a publisher may reject with any value. */
  failure?: { error: unknown };
}

/** Publishes rows in order and stops at the first failure, at the deadline, or when told to. Rows already published stay marked. */
async function publishRows(c: Queryable, publisher: Publisher, rows: any[], deadline = Infinity, signal?: AbortSignal): Promise<BatchResult> {
  const published: PublishedRef[] = [];
  for (const r of rows) {
    if (signal?.aborted) break;
    if (published.length > 0 && Date.now() >= deadline) break;
    const message = toMessage(r);
    try {
      await publisher.publish(message);
    } catch (error) {
      return { published, failure: { error } };
    }
    await c.query('update outbox set published_at = now() where id = $1', [r.id]);
    published.push({ id: message.id, topic: message.topic });
  }
  return { published };
}

/**
 * Publishes up to `batch` unpublished events and returns how many were published. When a publish fails, the events before it
 * are committed as published and the publisher's error is thrown.
 *
 * Delivery is at-least-once: each event is published inside the claiming transaction and marked
 * published afterwards, so a crash or failed commit after a publish causes a re-publish. Consumers
 * MUST de-duplicate on message.id.
 *
 * The claiming connection and the row locks (`for update skip locked`) are held for every publish
 * round trip, so keep `batch` small and the publisher fast. Concurrent drainers never see the same
 * rows (skip locked), but there is NO order between what they publish: while one still sends rows 1-100, another sends
 * 101-200, also for the same key. Where order matters, use `drainExclusive`.
 */
export async function drain(pool: Pool, publisher: Publisher, batch = 100): Promise<number> {
  const { published, failure } = await withTx(pool, async (c) => {
    const { rows } = await c.query(`select ${COLUMNS} from outbox where published_at is null order by id limit $1 for update skip locked`, [batch]);
    return publishRows(c, publisher, rows);
  });
  if (failure) throw failure.error;
  return published.length;
}

/** Advisory locks are scoped to one database, and there is one outbox per database, so a constant is enough. */
const RELAY_LOCK_KEY = 727275;

export interface DrainExclusiveOptions {
  /** Most events in one transaction. Default 100. */
  batch?: number;
  /** After this long, no further event of the batch is started; the rest waits for the next call. Default 10 000. */
  maxBatchMs?: number;
  /**
   * The database ends the transaction, and frees the lock, when the holder leaves it idle this long. Must exceed the longest
   * time one publish can take. Default 60 000.
   */
  idleTimeoutMs?: number;
  /** Once aborted, no further event is started. What was published before is committed as published. */
  signal?: AbortSignal;
}

export interface ExclusiveDrain {
  /** False: another drainer holds the lock; nothing was read or published. */
  leader: boolean;
  published: PublishedRef[];
  /** True when there was more to read than this call took. */
  more: boolean;
  failure?: { error: unknown };
}

/**
 * Like `drain`, but at most one caller per database publishes at any time, so events leave in id order. Safe to call from any
 * number of instances: the others get `leader: false`.
 *
 * The advisory lock belongs to the same transaction as the row locks and the `published_at` updates. If the holder's
 * connection dies, all three end together, and the next caller starts at the first unpublished row. A process that keeps
 * publishing after its connection died sends the same rows in the same order as its successor, starting from the same row, so
 * the FIRST occurrence of each event is still in order; the others are duplicates.
 *
 * Id order is commit order for events that depend on each other, because their writers hold a common row lock (chain head,
 * reservation, player) while they enqueue. Events of concurrent transactions have no order to keep.
 *
 * A failed publish is reported in `failure`; database errors are thrown.
 */
export async function drainExclusive(pool: Pool, publisher: Publisher, opts: DrainExclusiveOptions = {}): Promise<ExclusiveDrain> {
  const { batch = 100, maxBatchMs = 10_000, idleTimeoutMs = 60_000, signal } = opts;
  return withTx(pool, async (c) => {
    await c.query("select set_config('idle_in_transaction_session_timeout', $1, true)", [String(idleTimeoutMs)]);
    // A statement of its own: the select below must take its snapshot after the lock, to see what the last holder committed.
    const lock = await c.query('select pg_try_advisory_xact_lock($1) as held', [RELAY_LOCK_KEY]);
    if (!lock.rows[0].held) return { leader: false, published: [], more: false };
    // Not `skip locked`: if someone runs a plain drain, waiting for its rows keeps the order.
    const { rows } = await c.query(`select ${COLUMNS} from outbox where published_at is null order by id limit $1 for update`, [batch]);
    const result = await publishRows(c, publisher, rows, Date.now() + maxBatchMs, signal);
    return { leader: true, more: rows.length === batch || result.published.length < rows.length, ...result };
  });
}

export interface OutboxLag {
  unpublished: number;
  /** Age of the oldest unpublished event by the database clock, null when there is none. */
  oldestAgeMs: number | null;
}

/** How far publishing is behind. Cheap while the backlog is small: only unpublished rows are indexed and read. */
export async function outboxLag(db: Queryable): Promise<OutboxLag> {
  const { rows } = await db.query(
    `select count(*)::text as n, (extract(epoch from clock_timestamp() - min(created_at)) * 1000)::float8 as age_ms from outbox where published_at is null`,
  );
  return { unpublished: Number(rows[0].n), oldestAgeMs: rows[0].age_ms === null ? null : Math.max(0, Math.round(rows[0].age_ms)) };
}

import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { assertQueryTimeout, transientDbCause, withClient, type MigrationSource, type Pool, type PoolClient } from '@gp/db';
import { fingerprint } from '@gp/idempotency';
import { PlatformError, eventsOnTopic, httpStatusFor, isEventName, parseEvent, type EventEnvelope, type EventName, type EventOf } from '@gp/contracts';
import { NonRetryableError, TransientError } from './errors';
import { TransactionControlError, transactionControlIn } from './sql-guard';
import { BrokerError, errorText, fullJitter, notify, sleep, withTimeout, type BackoffOptions, type Broker, type BrokerMessage, type SubscriptionIssue } from '@gp/broker';

export * from './errors';
export * from './rebuild';
export { TransactionControlError } from './sql-guard';

/** Add this to the migration sources of every service that consumes events. */
export const consumerMigrations: MigrationSource = {
  name: 'consumer',
  dir: fileURLToPath(new URL('../migrations', import.meta.url)),
};

/** The transaction of one event. Usable only while the handler runs. */
export interface Tx {
  /** Rejects with TransactionControlError for BEGIN, COMMIT, ROLLBACK, SAVEPOINT and the like. To undo everything, throw. */
  query(text: string, params?: unknown[]): Promise<{ rows: any[]; rowCount: number | null }>;
}

/**
 * Applies one event. Everything it writes must go through `tx`: only then does it commit together with the mark that the event
 * was processed. It must await all its queries, and must not end the transaction itself.
 */
export type EventHandler<N extends EventName> = (event: EventOf<N>, tx: Tx) => Promise<void>;
export type Handlers = { [N in EventName]?: EventHandler<N> };
type AnyHandler = (event: EventEnvelope, tx: Tx) => Promise<void>;

export type DeadLetterReason = 'malformed' | 'unknown_event' | 'invalid_payload' | 'id_conflict' | 'handler_failed';

interface Position { topic: string; partition: number; offset: string }
export interface ProcessedInfo extends Position { eventId: string; name: EventName }
export interface RetryInfo extends Position {
  message: string;
  attempt: number;
  /** True: an outage or contention, retried without limit. False: counts towards `maxAttempts`. */
  transient: boolean;
}
export interface DeadLetterInfo extends Position { id: string; eventId: string | null; reason: DeadLetterReason; error: string; attempts: number }

/** For metrics and alarms. Hooks get ids, positions and error messages, never payloads; what they throw is ignored. */
export interface ConsumerHooks {
  onProcessed?: (info: ProcessedInfo) => unknown;
  onDuplicate?: (info: ProcessedInfo) => unknown;
  onRetry?: (info: RetryInfo) => unknown;
  onDeadLetter?: (info: DeadLetterInfo) => unknown;
  /** Trouble with the broker connection or the group. The subscription recovers by itself. */
  onIssue?: (issue: SubscriptionIssue) => unknown;
}

export interface ConsumeOptions {
  /**
   * The consumer's own database, with `consumerMigrations` applied. Needs a connection for every partition worked on at the same
   * time. From `createTransportPool` (@gp/db): a pool without a client-side query timeout is refused.
   */
  pool: Pool;
  broker: Broker;
  /** The consumer group. Also the name under which processed events and dead letters are kept, so it must never change. */
  group: string;
  topics: string[];
  handlers: Handlers;
  /** Events on the topics that this consumer has no use for. Every registered one needs a handler or an entry here. */
  ignore?: EventName[];
  /** How often a handler is tried before the event is dead-lettered. Default 5. Outages do not count. */
  maxAttempts?: number;
  /** Wait between those attempts. Default up to 100 ms, doubling to at most 5 s. */
  backoff?: BackoffOptions;
  /** Longest time for one handler call. Default 30 000. Its transaction is then rolled back and the event tried again. */
  handlerTimeoutMs?: number;
  /** Default true. */
  fromBeginning?: boolean;
  hooks?: ConsumerHooks;
}

export interface ConsumerStatus {
  running: boolean;
  processed: number;
  duplicates: number;
  retries: number;
  deadLettered: number;
  lastProcessedAt: Date | null;
}

export interface Consumer {
  /** Resolves once the group has been joined. */
  ready(): Promise<void>;
  /** Finishes the event in hand and leaves the group. Idempotent. */
  stop(): Promise<void>;
  status(): ConsumerStatus;
  /** Messages the group has not processed yet. */
  lag(): Promise<bigint>;
}

class HandlerTimeoutError extends Error {}
class IdConflictError extends Error {}

/** Whether the same work can succeed later without any change to the event or the code. Looks through wrapped errors. */
function isTransient(e: unknown): boolean {
  for (let i = 0, x = e; x instanceof Error && i < 5; i++, x = x.cause) {
    if (x instanceof NonRetryableError) return false;
    if (x instanceof TransientError || x instanceof HandlerTimeoutError || transientDbCause(x) !== undefined) return true;
    if (x instanceof PlatformError && httpStatusFor(x.code) === 503) return true;
    if (x instanceof BrokerError && x.code === 'UNAVAILABLE') return true;
  }
  return false;
}

/** Like `withTx`, but leaves nothing behind when the handler or the connection hangs. */
async function inTransaction<T>(pool: Pool, handlerTimeoutMs: number, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  return withClient(pool, async (c, discard) => {
    try {
      await c.query('BEGIN');
      // If this process or its connection freezes, the database must end the transaction: until then it holds the event's row
      // in processed_events, and nobody else can process the event.
      await c.query("select set_config('idle_in_transaction_session_timeout', $1, true)", [String(handlerTimeoutMs)]);
      const result = await fn(c);
      const { command } = await c.query('COMMIT'); // of an aborted transaction, Postgres answers ROLLBACK, without an error
      if (command !== 'COMMIT') throw new Error('the transaction was rolled back instead of committed');
      return result;
    } catch (e) {
      // The handler may still be using the connection: close it instead of giving it back.
      if (e instanceof HandlerTimeoutError) discard(e);
      else await c.query('ROLLBACK').catch(discard);
      throw e;
    }
  });
}

/**
 * Checks that the mark is still there and was written by the transaction that is open now. If the handler has ended the
 * transaction in whatever way, COMMIT would succeed all the same, and the event would be lost, or half applied.
 */
async function assertMarkHeld(c: PoolClient, consumer: string, eventId: string, failed: unknown): Promise<void> {
  let held: boolean;
  try {
    held = (await c.query('select 1 from processed_events where consumer = $1 and event_id = $2 and xmin = pg_current_xact_id()::xid', [consumer, eventId])).rowCount === 1;
  } catch (e) {
    if ((e as { code?: unknown }).code !== '25P02') throw e; // in_failed_sql_transaction
    // With the hidden error as its cause, an outage is still recognised as one.
    throw new Error('the transaction was aborted: a handler must not swallow a failed statement', { cause: failed });
  }
  if (!held) throw new Error('the handler has ended the transaction of the event');
}

/** Marks the event as processed and runs the handler, both in the given transaction. */
async function apply(c: PoolClient, consumer: string, event: EventEnvelope, handler: AnyHandler, timeoutMs: number): Promise<'processed' | 'duplicate'> {
  const print = fingerprint({ type: event.type, version: event.version, key: event.key, occurredAt: event.occurredAt, payload: event.payload });
  // Waits if another member is processing the same event right now, and then sees whether it committed.
  const marked = await c.query('insert into processed_events (consumer, event_id, fingerprint) values ($1, $2, $3) on conflict do nothing', [consumer, event.id, print]);
  if (!marked.rowCount) {
    const { rows } = await c.query('select fingerprint from processed_events where consumer = $1 and event_id = $2', [consumer, event.id]);
    if (rows[0]?.fingerprint !== print) throw new IdConflictError('another event with this id was processed before');
    return 'duplicate';
  }
  let over = false;
  let refused: TransactionControlError | undefined;
  /** The first statement that failed: whatever happens later in the transaction follows from it. */
  let failed: { error: unknown } | undefined;
  const tx: Tx = {
    query: async (text, params) => {
      // Late queries of a handler must not run on a connection that belongs to someone else by then.
      if (over) throw new Error('the transaction of this event is over');
      if (typeof text !== 'string') throw new TypeError('tx.query takes the statement as a string'); // an object would get past the check
      const control = transactionControlIn(text);
      if (control) throw (refused = new TransactionControlError(control));
      try {
        return await c.query(text, params);
      } catch (error) {
        failed ??= { error };
        throw error;
      }
    },
  };
  try {
    await withTimeout((async () => handler(event, tx))(), timeoutMs, () => new HandlerTimeoutError(`handler took longer than ${timeoutMs} ms`));
  } catch (e) {
    // The handler has hidden a lock timeout or the like and then failed for another reason, usually because Postgres refuses every
    // further statement (25P02). The outage is what counts, unless the handler says that trying again is no use.
    if (e instanceof NonRetryableError || isTransient(e) || !failed || !isTransient(failed.error)) throw e;
    throw new TransientError(`${errorText(failed.error)} (hidden by the handler, which then failed: ${errorText(e)})`, { cause: failed.error });
  } finally {
    over = true;
  }
  if (refused) throw refused; // the handler has caught it, but it relied on something that did not happen
  await assertMarkHeld(c, consumer, event.id, failed?.error);
  return 'processed';
}

/** Postgres text cannot hold NUL. */
const storable = (s: string | null): string | null => s?.replaceAll('\0', '\uFFFD').slice(0, 1000) ?? null;

async function storeDeadLetter(pool: Pool, consumer: string, m: BrokerMessage, d: { reason: DeadLetterReason; error: string; eventId: string | null; attempts: number }): Promise<string | null> {
  // After a rebuild the same message can fail a second time although its dead letter was resolved: that opens it again.
  const { rows } = await pool.query(
    `insert into dead_letters as d (consumer, topic, partition, "offset", key, event_id, reason, raw, raw_hash, error, attempts)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) 
     on conflict (consumer, topic, partition, "offset", raw_hash) do update
       set resolved_at = null, replay_attempts = 0, reason = excluded.reason, error = excluded.error, attempts = excluded.attempts where d.resolved_at is not null
     returning id`,
    [consumer, m.topic, m.partition, m.offset, storable(m.key), d.eventId, d.reason, m.value, createHash('sha256').update(m.value ?? 'null').digest('hex'), storable(d.error), d.attempts],
  );
  return rows[0]?.id ?? null;
}

function checkHandlers({ group, topics, handlers, ignore = [] }: ConsumeOptions): void {
  const fail = (m: string): never => { throw new Error(`consumer ${group}: ${m}`); };
  if (!group) fail('group is required');
  const expected = new Set<string>();
  for (const topic of topics) {
    const names = eventsOnTopic(topic);
    if (names.length === 0) fail(`no registered event uses topic ${topic}`);
    names.forEach((n) => expected.add(n));
  }
  const handled = Object.keys(handlers).filter((n) => handlers[n as EventName] !== undefined);
  for (const n of [...handled, ...ignore]) if (!isEventName(n) || !expected.has(n)) fail(`${n} is not an event of the subscribed topics`);
  for (const n of ignore) if (handled.includes(n)) fail(`${n} is both handled and ignored`);
  const missing = [...expected].filter((n) => !handled.includes(n) && !ignore.includes(n as EventName));
  if (missing.length > 0) fail(`no handler for ${missing.join(', ')}: add one, or list the event in \`ignore\``);
}

/**
 * Consumes events with effectively-once effects over an at-least-once broker. For each message, one database transaction holds
 * the mark that the event was processed and everything the handler wrote; the broker offset is committed after it. A crash
 * between the two brings the message back, and the mark turns it into a no-op.
 *
 * A message that cannot be read, or whose handler keeps failing, goes to `dead_letters`, and the partition goes on. Outages and
 * contention are different: they block the partition until they pass, because an effect left out without notice would be wrong
 * for ever, while lag is visible and heals.
 *
 * Refuses to start when an event of the topics has neither a handler nor an entry in `ignore`.
 */
export async function consume(options: ConsumeOptions): Promise<Consumer> {
  checkHandlers(options);
  assertQueryTimeout(options.pool, `consumer ${options.group}`);
  const { pool, broker, group, topics, hooks = {}, maxAttempts = 5, backoff = { baseMs: 100, maxMs: 5_000 }, handlerTimeoutMs = 30_000 } = options;
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) throw new Error('maxAttempts must be a positive integer');
  if (!Number.isInteger(handlerTimeoutMs) || handlerTimeoutMs < 1) throw new Error('handlerTimeoutMs must be a positive integer'); // 0 would switch the database's limit off
  const handlers = options.handlers as Record<string, AnyHandler | undefined>;
  const stopping = new AbortController();
  const status: ConsumerStatus = { running: true, processed: 0, duplicates: 0, retries: 0, deadLettered: 0, lastProcessedAt: null };

  const deadLetter = async (m: BrokerMessage, d: { reason: DeadLetterReason; error: string; eventId: string | null; attempts: number }): Promise<void> => {
    const id = await storeDeadLetter(pool, group, m, d);
    if (id === null) return; // still open from an earlier delivery of the same message
    status.deadLettered++;
    notify(hooks.onDeadLetter, { id, topic: m.topic, partition: m.partition, offset: m.offset, ...d });
  };

  /** Resolves when the message is dealt with and its offset may be committed; rejects to get it delivered again. */
  const handle = async (m: BrokerMessage): Promise<void> => {
    const parsed = parseEvent(m.value, m);
    if (!parsed.ok) return deadLetter(m, { reason: parsed.reason, error: parsed.error, eventId: parsed.eventId, attempts: 0 });
    const { event, name } = parsed;
    const handler = handlers[name];
    if (!handler) return; // in `ignore`: checkHandlers has made sure
    const at = { topic: m.topic, partition: m.partition, offset: m.offset };
    for (let attempt = 1; ; attempt++) {
      try {
        const outcome = await inTransaction(pool, handlerTimeoutMs, (c) => apply(c, group, event, handler, handlerTimeoutMs));
        status[outcome === 'processed' ? 'processed' : 'duplicates']++;
        status.lastProcessedAt = new Date();
        notify(outcome === 'processed' ? hooks.onProcessed : hooks.onDuplicate, { ...at, eventId: event.id, name });
        return;
      } catch (e) {
        if (isTransient(e)) throw e; // the broker delivers it again, with its own backoff
        const conflict = e instanceof IdConflictError;
        if (conflict || e instanceof NonRetryableError || attempt >= maxAttempts) {
          return deadLetter(m, { reason: conflict ? 'id_conflict' : 'handler_failed', error: errorText(e), eventId: event.id, attempts: attempt });
        }
        status.retries++;
        notify(hooks.onRetry, { ...at, message: errorText(e), attempt, transient: false });
        await sleep(fullJitter(attempt - 1, backoff), stopping.signal);
        if (stopping.signal.aborted) throw e;
      }
    }
  };

  const subscription = await broker.subscribe({
    group, topics, handler: handle, fromBeginning: options.fromBeginning ?? true,
    onIssue: (issue) => {
      if (issue.stage === 'handler') {
        status.retries++;
        notify(hooks.onRetry, { topic: issue.topic!, partition: issue.partition!, offset: issue.offset!, message: issue.message, attempt: issue.attempt, transient: true });
      } else {
        notify(hooks.onIssue, issue);
      }
    },
  });

  return {
    ready: () => subscription.ready(),
    stop: async () => {
      stopping.abort();
      await subscription.stop();
      status.running = false;
    },
    status: () => ({ ...status }),
    lag: () => broker.lag(group, topics),
  };
}

export interface ReplayOptions {
  pool: Pool;
  group: string;
  handlers: Handlers;
  /** Only these dead letters; otherwise the oldest unresolved ones. */
  ids?: string[];
  /** Default 100. */
  limit?: number;
  /** A dead letter whose replay has failed this often is left out unless named in `ids`. Default 10. */
  maxReplayAttempts?: number;
  handlerTimeoutMs?: number;
}

export interface ReplayResult {
  /** Applied now, or found to have been applied before. */
  resolved: string[];
  failed: { id: string; error: string }[];
  /**
   * Open dead letters that have used up `maxReplayAttempts` and will be left out of further replays, oldest first, at most 1000.
   * They need a decision: remove the cause and name them in `ids`, or resolve them by hand. Empty when `ids` was given.
   */
  skipped: string[];
}

/**
 * Applies dead letters after their cause has been removed, oldest first, each in a transaction of its own that also marks it as
 * resolved. Every failure counts, outages too, so that rows which keep failing cannot keep newer ones from their turn. Safe to repeat and to run while the consumer works: an event that was applied meanwhile is not applied again. The
 * events come late, after others with the same key, so handlers must not depend on order here.
 */
export async function replayDeadLetters({ pool, group, handlers, ids, limit = 100, maxReplayAttempts = 10, handlerTimeoutMs = 30_000 }: ReplayOptions): Promise<ReplayResult> {
  const open = await pool.query(
    `select id from dead_letters where consumer = $1 and resolved_at is null and (id = any($2::bigint[]) or ($2::bigint[] is null and replay_attempts < $4))
     order by created_at, id limit $3`,
    [group, ids ?? null, limit, maxReplayAttempts],
  );
  const result: ReplayResult = { resolved: [], failed: [], skipped: [] };
  for (const { id } of open.rows as { id: string }[]) {
    try {
      const done = await inTransaction(pool, handlerTimeoutMs, async (c) => {
        const { rows } = await c.query('select topic, key, raw from dead_letters where id = $1 and resolved_at is null for update skip locked', [id]);
        if (rows.length === 0) return false; // another replay has it
        const parsed = parseEvent(rows[0].raw, { topic: rows[0].topic, key: rows[0].key });
        if (!parsed.ok) throw new Error(`${parsed.reason}: ${parsed.error}`);
        const handler = (handlers as Record<string, AnyHandler | undefined>)[parsed.name];
        if (!handler) throw new Error(`no handler for ${parsed.name}`);
        await apply(c, group, parsed.event, handler, handlerTimeoutMs);
        await c.query('update dead_letters set resolved_at = now() where id = $1', [id]);
        return true;
      });
      if (done) result.resolved.push(id);
    } catch (e) {
      result.failed.push({ id, error: errorText(e) });
      await pool.query('update dead_letters set replay_attempts = replay_attempts + 1 where id = $1 and resolved_at is null', [id]);
    }
  }
  if (!ids) {
    const { rows } = await pool.query(
      'select id from dead_letters where consumer = $1 and resolved_at is null and replay_attempts >= $2 order by created_at, id limit 1000',
      [group, maxReplayAttempts],
    );
    result.skipped = rows.map((r) => r.id);
  }
  return result;
}

/** $1 consumer, $2 age in ms. The mark of an event with an open dead letter stays: without it, a replay would apply the event again. */
export const PRUNE_PROCESSED_EVENTS_SQL = `
delete from processed_events p
where p.consumer = $1 and p.processed_at < now() - $2 * interval '1 millisecond'
  and not exists (select 1 from dead_letters d where d.consumer = p.consumer and d.event_id = p.event_id and d.resolved_at is null)`;

/**
 * Deletes marks older than `olderThanMs` and returns how many. The age must exceed the time for which an event can still come
 * again: topic retention and outbox history together (docs/runbooks/transport-operations.md).
 */
export async function pruneProcessedEvents(pool: Pool, group: string, olderThanMs: number): Promise<number> {
  if (!Number.isSafeInteger(olderThanMs) || olderThanMs < 1) throw new Error('olderThanMs must be a positive integer');
  return (await pool.query(PRUNE_PROCESSED_EVENTS_SQL, [group, olderThanMs])).rowCount ?? 0;
}

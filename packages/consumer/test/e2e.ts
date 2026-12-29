import { expect } from 'vitest';
import { createTestDatabase, type Pool, type TestDatabase } from '@gp/db';
import { outboxLag, outboxMigrations } from '@gp/outbox';
import { OutboxRelay } from '@gp/outbox-relay';
import type { Broker, BrokerMessage } from '@gp/broker';
import { until } from '@gp/broker/src/testing';
import { ErrorCode, PlatformError, activityDeltas, type PostEntryRequest } from '@gp/contracts';
import { HttpLedgerClient } from '@gp/ledger-client';
import { buildLedgerApp, ledgerMigrations } from '@gp/ledger';
import { consume, consumerMigrations, type Consumer, type Handlers } from '../src/index';

/**
 * The template for a service that keeps counters built from ledger events: a real ledger behind HTTP, its outbox, the relay, a
 * broker, and a consumer whose counters must in the end equal what the ledger itself answers.
 */

export const TOPIC = 'ledger.entry';

const COUNTER_TABLE = `create table player_activity (
  player_id text not null, currency text not null,
  staked numeric not null default 0, refunded numeric not null default 0, paid_out numeric not null default 0, deposited numeric not null default 0,
  entries int not null default 0, last_seq bigint not null default 0, disorder int not null default 0,
  primary key (player_id, currency))`;

/** Adds each entry to the counters of every player it touches. Additions commute, so entries of several players may come in any order. */
export const activityHandlers: Handlers = {
  'ledger.entry.posted@1': async ({ payload: e }, tx) => {
    // An entry of several players is keyed by its own id: it has no order relative to the others, so it is left out of the check.
    const orderedSeq = e.playerId === null ? 0 : e.seq;
    for (const [playerId, d] of activityDeltas(e)) {
      await tx.query(
        `insert into player_activity as a (player_id, currency, staked, refunded, paid_out, deposited, entries, last_seq) values ($1,$2,$3,$4,$5,$6,1,$7)
         on conflict (player_id, currency) do update set staked = a.staked + excluded.staked, refunded = a.refunded + excluded.refunded,
           paid_out = a.paid_out + excluded.paid_out, deposited = a.deposited + excluded.deposited, entries = a.entries + 1,
           disorder = a.disorder + (case when excluded.last_seq > 0 and excluded.last_seq < a.last_seq then 1 else 0 end), last_seq = greatest(a.last_seq, excluded.last_seq)`,
        [playerId, e.currency, d.staked.toString(), d.refunded.toString(), d.paidOut.toString(), d.deposited.toString(), orderedSeq],
      );
    }
  },
};

export interface World {
  ledgerDb: TestDatabase;
  consumerDb: TestDatabase;
  ledger: HttpLedgerClient;
  stop(): Promise<void>;
}

export async function createWorld(label: string): Promise<World> {
  const ledgerDb = await createTestDatabase(`${label}_ledger`, [outboxMigrations, ledgerMigrations]);
  const consumerDb = await createTestDatabase(`${label}_rules`, [consumerMigrations]);
  await consumerDb.pool.query(COUNTER_TABLE);
  const app = buildLedgerApp(ledgerDb.pool);
  const ledger = new HttpLedgerClient(await app.listen({ port: 0, host: '127.0.0.1' }), 15_000);
  return { ledgerDb, consumerDb, ledger, stop: async () => { await app.close(); await ledgerDb.drop(); await consumerDb.drop(); } };
}

// ---- workload ----

export const PLAYERS = Array.from({ length: 20 }, (_, i) => `player-${i}`);

/** Posts with the retry that the ledger client prescribes: the same key again when the outcome is unknown. */
async function post(ledger: HttpLedgerClient, idempotencyKey: string, kind: string, postings: [string, bigint][]): Promise<void> {
  const req: PostEntryRequest = { client: 'e2e', idempotencyKey, kind, currency: 'USD', postings: postings.map(([accountId, amount]) => ({ accountId, amount })) };
  for (let attempt = 0; ; attempt++) {
    try {
      await ledger.post(req);
      return;
    } catch (e) {
      if (!(e instanceof PlatformError) || e.code !== ErrorCode.LEDGER_UNAVAILABLE || attempt >= 20) throw e;
      await new Promise((r) => setTimeout(r, 50));
    }
  }
}
const cash = (p: string) => `player:${p}:cash`;
const reserved = (p: string) => `player:${p}:reserved`;

export const fund = (l: HttpLedgerClient) => Promise.all(PLAYERS.map((p) => post(l, `fund-${p}`, 'deposit', [['external:deposits', -1_000_000n], [cash(p), 1_000_000n]])));

const stake = (p: number, i: number) => BigInt(100 + p * 7 + i);
/** 200 postings at once: for each of the 20 players, 7 stakes and 3 deposits. */
export const openBets = (l: HttpLedgerClient) => Promise.all(PLAYERS.flatMap((p, pi) => Array.from({ length: 10 }, (_, i) => (i < 7
  ? post(l, `reserve-${p}-${i}`, 'reserve', [[cash(p), -stake(pi, i)], [reserved(p), stake(pi, i)]])
  : post(l, `deposit-${p}-${i}`, 'deposit', [['external:deposits', -BigInt(i)], [cash(p), BigInt(i)]])))));

/** Wins, losses, a refund and an expiry for each player, one stake left open, and transfers between two players. */
export const closeBets = (l: HttpLedgerClient) => Promise.all([
  ...PLAYERS.flatMap((p, pi) => [
    ...[0, 1, 2].map((i) => post(l, `close-${p}-${i}`, 'settle', [[reserved(p), -stake(pi, i)], ['house:wagers', stake(pi, i)], ['house:payouts', -stake(pi, i) * 2n], [cash(p), stake(pi, i) * 2n]])),
    post(l, `close-${p}-3`, 'settle', [[reserved(p), -stake(pi, 3)], ['house:wagers', stake(pi, 3)]]),
    post(l, `close-${p}-4`, 'refund', [[reserved(p), -stake(pi, 4)], [cash(p), stake(pi, 4)]]),
    post(l, `close-${p}-5`, 'expire', [[reserved(p), -stake(pi, 5)], [cash(p), stake(pi, 5)]]),
  ]),
  ...Array.from({ length: 10 }, (_, i) => post(l, `transfer-${i}`, 'transfer', [[cash(PLAYERS[i]!), -5n], [cash(PLAYERS[i + 10]!), 5n]])),
]);
/** Entries that the three steps above post. */
export const TOTAL_ENTRIES = 20 + 200 + 120 + 10;

// ---- parts of the pipeline ----

export interface Faults {
  /** Publish every n-th event twice. */
  duplicateEvery?: number;
  /** How many times a consumer "dies" after its database commit and before the offset commit. */
  crashAfterCommit?: number;
}

/** The broker as seen through faults that an at-least-once transport may show. */
export function faulty(inner: Broker, faults: Faults): Broker & { duplicated: number; crashed: number } {
  let published = 0;
  let delivered = 0;
  const self = {
    duplicated: 0,
    crashed: 0,
    createTopics: inner.createTopics.bind(inner),
    lag: inner.lag.bind(inner),
    close: inner.close.bind(inner),
    async publish(topic: string, key: string, e: Parameters<Broker['publish']>[2]) {
      await inner.publish(topic, key, e);
      if (faults.duplicateEvery && ++published % faults.duplicateEvery === 0) { self.duplicated++; await inner.publish(topic, key, e); }
    },
    subscribe: (o: Parameters<Broker['subscribe']>[0]) => inner.subscribe({
      ...o,
      handler: async (m: BrokerMessage) => {
        await o.handler(m);
        // The effect is committed; what follows is what the broker sees when the process dies here.
        if (++delivered % 11 === 0 && self.crashed < (faults.crashAfterCommit ?? 0)) { self.crashed++; throw new Error('consumer died before the offset commit'); }
      },
    }),
  };
  return self;
}

export const startRelay = (w: World, broker: Broker, errors: { count: number } = { count: 0 }): OutboxRelay => {
  const relay = new OutboxRelay({
    pool: w.ledgerDb.pool, broker, producer: 'ledger', batch: 25, pollIntervalMs: 5, backoff: { baseMs: 5, maxMs: 200 },
    hooks: { onError: () => { errors.count++; } },
  });
  relay.start();
  return relay;
};

export const startConsumer = (w: World, broker: Broker, group = 'activity'): Promise<Consumer> =>
  consume({ pool: w.consumerDb.pool, broker, group, topics: [TOPIC], handlers: activityHandlers, backoff: { baseMs: 1, maxMs: 20 } });

/** Ends the database connection of whichever relay is publishing right now. Resolves once it has hit one. */
export async function killPublishingRelay(ledgerPool: Pool): Promise<void> {
  await until(async () => (await ledgerPool.query(
    `select pg_terminate_backend(pid) from pg_locks where locktype = 'advisory' and granted and database = (select oid from pg_database where datname = current_database())`,
  )).rowCount! > 0, 'a relay in the middle of a batch');
}

export async function settled(w: World, broker: Broker, group = 'activity'): Promise<void> {
  await until(async () => (await outboxLag(w.ledgerDb.pool)).unpublished === 0, 'the outbox to be published', 90_000);
  await until(async () => (await broker.lag(group, [TOPIC]).catch(() => 1n)) === 0n, 'the consumer to catch up', 90_000);
}

/** The counters of the consumer equal the ledger's own answer for every player, and nothing was dead-lettered on the way. */
export async function expectCountersEqualLedger(w: World): Promise<void> {
  const { rows } = await w.consumerDb.pool.query('select * from player_activity order by player_id');
  expect(rows).toHaveLength(PLAYERS.length);
  const now = Date.now();
  for (const r of rows) {
    const truth = await w.ledger.activity({ playerId: r.player_id, currency: 'USD', from: new Date(now - 86_400_000), to: new Date(now + 86_400_000) });
    expect({ player: r.player_id, staked: BigInt(r.staked), refunded: BigInt(r.refunded), paidOut: BigInt(r.paid_out), deposited: BigInt(r.deposited), entries: r.entries })
      .toEqual({ player: r.player_id, staked: truth.staked, refunded: truth.refunded, paidOut: truth.paidOut, deposited: truth.deposited, entries: truth.entries });
    expect(truth.staked > 0n && truth.refunded > 0n && truth.paidOut > 0n && truth.deposited > 0n).toBe(true);
    expect(r.disorder, 'the entries of a player were applied in ledger order').toBe(0);
  }
  const count = async (sql: string) => Number((await w.consumerDb.pool.query(sql)).rows[0].n);
  expect(await count('select count(*) as n from dead_letters')).toBe(0);
  expect(await count('select count(*) as n from processed_events')).toBe(TOTAL_ENTRIES);
}

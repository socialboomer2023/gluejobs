import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { TestBroker, until } from '@gp/broker/testing';
import { consume, consumerMigrations } from '@gp/consumer';
import { createTestDatabase, type TestDatabase } from '@gp/db';
import { ledgerMigrations, buildLedgerApp } from '@gp/ledger';
import { HttpLedgerClient } from '@gp/ledger-client';
import { outboxMigrations } from '@gp/outbox';
import { OutboxRelay } from '@gp/outbox-relay';
import { ErrorCode } from '@gp/contracts';
import { Checks } from './checks';
import { ConfigStore } from './config';
import { Guard } from './errors';
import { COUNTERS_GROUP, COUNTERS_TOPICS, counterHandlers } from './handlers';
import { rulesMigrations } from './migrations';
import { BUCKET_MS, bucketStart } from './periods';
import { openForService, rebuildCounters } from './rebuild';
import { runRulesCli } from './rebuild-cli';
import { Reconciler } from './reconcile';
import { GLOBAL_RULES, forceServing, seedPlayer } from './testing';

let db: TestDatabase;
let ledgerDb: TestDatabase;
let app: ReturnType<typeof buildLedgerApp>;
let ledger: HttpLedgerClient;
let broker: TestBroker;
let relay: OutboxRelay;
let reconciler: Reconciler;
let configs: ConfigStore;
const drifts: string[] = [];
const guard = new Guard();
const start = () => consume({ pool: db.pool, broker, group: COUNTERS_GROUP, topics: COUNTERS_TOPICS, handlers: counterHandlers });
let consumer: Awaited<ReturnType<typeof start>>;
beforeAll(async () => {
  db = await createTestDatabase('rules_reconcile', [outboxMigrations, consumerMigrations, rulesMigrations]);
  ledgerDb = await createTestDatabase('rules_reconcile_ledger', [outboxMigrations, ledgerMigrations]);
  app = buildLedgerApp(ledgerDb.pool);
  ledger = new HttpLedgerClient(await app.listen({ port: 0, host: '127.0.0.1' }));
  broker = new TestBroker();
  await broker.createTopics([{ topic: 'ledger.entry' }, { topic: 'player' }]);
  relay = new OutboxRelay({ pool: ledgerDb.pool, broker, producer: 'ledger', pollIntervalMs: 5 });
  relay.start();
  consumer = await start();
  configs = new ConfigStore(db.pool, () => new Date());
  await configs.create({ scope: 'global', scopeKey: '*', version: 1, rules: GLOBAL_RULES, createdBy: 'ops' });
  reconciler = new Reconciler({ pool: db.pool, ledger, guard, lag: () => broker.lag(COUNTERS_GROUP, COUNTERS_TOPICS), attempts: 3, retryMs: 5, onDrift: (d) => drifts.push(d.playerId) });
});
afterAll(async () => {
  await Promise.all([relay?.stop(), consumer?.stop()]);
  await broker?.close(); await app?.close(); await db?.drop(); await ledgerDb?.drop();
});
let n = 0;
let player = '';
beforeEach(() => { player = `rc${++n}`; drifts.length = 0; });

const deposit = (amount: bigint, key = `d${++n}`) => ledger.post({ client: 'wallet', idempotencyKey: `deposit:${key}`, kind: 'deposit', currency: 'USD', postings: [{ accountId: 'external:deposits', amount: -amount }, { accountId: `player:${player}:cash`, amount }] });
const counted = async (amount: bigint) => until(async () => (await db.pool.query('select coalesce(sum(deposited), 0) as s from player_counters where player_id = $1', [player])).rows[0].s === String(amount), 'the deposit to be counted');
const today = () => ({ from: new Date(bucketStart(new Date()).getTime() - 4 * BUCKET_MS), to: new Date(bucketStart(new Date()).getTime() + 4 * BUCKET_MS) });
const findings = async () => (await db.pool.query('select differences from reconciliation_findings where player_id = $1', [player])).rows.map((r) => r.differences);
const caughtUp = () => until(async () => (await consumer.lag()) === 0n, 'the consumer to catch up');

describe('reconcilePlayer', () => {
  it('agrees with the ledger, also for a player without entries', async () => {
    await deposit(70n);
    await counted(70n);
    expect(await reconciler.reconcilePlayer(player, 'USD', today())).toEqual({ status: 'equal' });
    expect(await reconciler.reconcilePlayer('nobody', 'USD', today())).toEqual({ status: 'equal' });
    expect(await findings()).toEqual([]);
  });

  it('records a difference, reports it, and does not correct it', async () => {
    await deposit(70n);
    await counted(70n);
    await db.pool.query('update player_counters set deposited = 60, staked = 5 where player_id = $1', [player]);
    const differences = {
      deposited: { counter: '60', ledger: '70' }, staked: { counter: '5', ledger: '0' },
      wagered: { counter: '5', ledger: '0' }, netLoss: { counter: '5', ledger: '0' }, buckets: { counter: '1', ledger: '0' },
    };
    expect(await reconciler.reconcilePlayer(player, 'USD', today())).toEqual({ status: 'drift', differences });
    expect(await findings()).toEqual([differences]);
    expect(drifts).toEqual([player]);
    await counted(60n);
  });

  it('does not take events on their way for a difference', async () => {
    await consumer.stop();
    try {
      await deposit(5n);
      await until(async () => (await broker.lag(COUNTERS_GROUP, COUNTERS_TOPICS)) > 0n, 'the event to wait');
      expect(await reconciler.reconcilePlayer(player, 'USD', today())).toMatchObject({ status: 'behind' });
      expect(await findings()).toEqual([]);
    } finally { consumer = await start(); }
    await counted(5n);
  });

  it('refuses windows that do not consist of whole buckets, and passes an outage of the ledger on', async () => {
    const { from, to } = today();
    for (const w of [{ from: new Date(from.getTime() + 1), to }, { from: to, to: from }, { from: new Date(NaN), to }, { from: new Date(to.getTime() - 367 * 86_400_000), to }]) {
      await expect(reconciler.reconcilePlayer(player, 'USD', w)).rejects.toMatchObject({ code: ErrorCode.VALIDATION });
    }
    const away = new Reconciler({ pool: db.pool, ledger: new HttpLedgerClient('http://127.0.0.1:1'), guard, lag: async () => 0n });
    await expect(away.reconcilePlayer(player, 'USD', today())).rejects.toMatchObject({ code: ErrorCode.LEDGER_UNAVAILABLE });
  });
});

describe('rebuild', () => {
  const open = (o: object = {}) => openForService({ pool: db.pool, broker, ledger, reconciler, currencies: ['USD'], now: () => new Date(), ...o });
  const serving = async () => (await db.pool.query('select serving from service_state')).rows[0].serving;
  const checks = () => new Checks({ pool: db.pool, configs, ledger, guard, now: () => new Date() });
  const check = () => checks().checkDeposit({ depositId: `c${++n}`, playerId: player, currency: 'USD', currencyKind: 'real', amount: 1n });

  it('closes the service, counts everything again, and opens only after the comparison with the ledger', async () => {
    await deposit(33n);
    await counted(33n);
    await caughtUp();
    await seedPlayer(db.pool, player);
    await db.pool.query('update player_counters set deposited = 1000'); // the damage
    await forceServing(db.pool);
    await expect(open()).rejects.toThrow(/differ from the ledger/);

    await consumer.stop();
    const report = await rebuildCounters({ pool: db.pool, broker });
    expect(report.messagesToReplay).toBeGreaterThan(0n);
    expect((await db.pool.query('select 1 from player_counters')).rowCount).toBe(0);
    expect((await db.pool.query(`select 1 from ${report.copies[0]}`)).rowCount).toBeGreaterThan(0);
    await expect(check()).rejects.toMatchObject({ code: ErrorCode.RULES_UNAVAILABLE, detail: { cause: 'not_serving', retryable: true } });
    await expect(open()).rejects.toThrow(/has not read everything/);
    expect(await serving()).toBe(false);
    consumer = await start();
    await caughtUp();
    await counted(33n);
    await open();
    expect((await check()).verdict).toBe('allow');
  });

  it('a rebuild that cannot begin leaves the service closed and the counters as they were', async () => {
    await forceServing(db.pool);
    const before = (await db.pool.query('select count(*) as n from player_counters')).rows;
    await expect(rebuildCounters({ pool: db.pool, broker })).rejects.toThrow(/members/); // the consumer is running
    expect(await serving()).toBe(false);
    expect((await db.pool.query('select count(*) as n from player_counters')).rows).toEqual(before);
    await caughtUp();
    await open();
    expect(await serving()).toBe(true);
  });

  it('does not open over a rebuild that began meanwhile, over dead letters, or for a player whose entries never came', async () => {
    await forceServing(db.pool, false);
    await caughtUp();
    const racing = { find: ledger.find.bind(ledger), balances: async () => { await db.pool.query('update service_state set generation = generation + 1'); return []; } };
    await expect(open({ ledger: racing })).rejects.toThrow(/meanwhile/);
    await expect(open({ ledger: { balances: async () => [{ accountId: 'player:lost:cash', balance: 1n }, { accountId: 'house:wagers', balance: 1n }] } })).rejects.toThrow(/1 player/);
    await db.pool.query(`insert into dead_letters (consumer, topic, partition, "offset", reason, raw_hash, error, attempts) values ('rules-eligibility', 'player', 0, 0, 'malformed', 'h', 'e', 0)`);
    await expect(open()).rejects.toThrow(/dead letters/);
    await db.pool.query('update dead_letters set resolved_at = now()');
    expect(await serving()).toBe(false);
    broker.setAvailable(false);
    try { await expect(open()).rejects.toThrow(); } finally { broker.setAvailable(true); }
    await open();
    expect(await serving()).toBe(true);
  });

  it('the command shows what it would do unless told to do it', async () => {
    const run = async (...argv: string[]) => { const out: string[] = []; const code = await runRulesCli(argv, { pool: db.pool, broker, ledger, print: (l) => out.push(l) }); return { code, out: out.join('\n') }; };
    await forceServing(db.pool);
    for (const argv of [[], ['nonsense'], ['open'], ['rebuild', '--nonsense'], ['open', '--currency', 'usd']]) expect((await run(...argv)).code, argv.join(' ')).toBe(2);
    await consumer.stop();
    expect(await run('rebuild')).toMatchObject({ code: 0, out: expect.stringContaining('DRY RUN') });
    expect(await serving()).toBe(true);
    expect(await run('rebuild', '--execute')).toMatchObject({ code: 0, out: expect.stringContaining('CLOSED') });
    expect(await serving()).toBe(false);
    expect(await run('open', '--currency', 'USD')).toMatchObject({ code: 1, out: expect.stringContaining('NOT opened') });
    consumer = await start();
    await caughtUp();
    expect(await run('open', '--currency', 'USD')).toMatchObject({ code: 0 });
    expect(await serving()).toBe(true);
  });
});

import { expect } from 'vitest';
import { consumerMigrations } from '@gp/consumer';
import { createTestDatabase, createTransportPool, type TestDatabase } from '@gp/db';
import { buildLedgerApp, ledgerMigrations } from '@gp/ledger';
import { HttpLedgerClient } from '@gp/ledger-client';
import { outboxLag, outboxMigrations } from '@gp/outbox';
import { OutboxRelay } from '@gp/outbox-relay';
import type { Broker } from '@gp/broker';
import { until } from '@gp/broker/testing';
import { ErrorCode, PlatformError } from '@gp/contracts';
import { PlayerService, playerMigrations } from '@gp/player';
import { HttpRulesClient } from '@gp/rules-client';
import { Wallet, buildWalletApp, walletMigrations } from '@gp/wallet';
import {
  BUCKET_MS, COUNTERS_GROUP, COUNTERS_TOPICS, ELIGIBILITY_GROUP, ELIGIBILITY_TOPICS, RulesRuntime, bucketStart, buildRulesApp, openForService, rulesMigrations,
  type Rules, type RuntimeOptions,
} from '../src/index';
import { GLOBAL_RULES } from '../src/testing';

/** One instance of the rules service behind HTTP, on a port that a restarted instance can take over. */
export interface Instance { runtime: RulesRuntime; url: string; stop(): Promise<void> }

/** The real ledger, wallet, player and rules services, connected by HTTP and events as in production. */
export class World {
  /** Of the rules service. The ledger always uses the real time. */
  skewMs = 0;
  readonly now = (databaseTime: Date) => new Date(databaseTime.getTime() + this.skewMs);
  private seq = 0;
  private constructor(
    readonly dbs: { ledger: TestDatabase; wallet: TestDatabase; player: TestDatabase; rules: TestDatabase },
    readonly broker: Broker, readonly ledgerUrl: string, readonly ledger: HttpLedgerClient, readonly players: PlayerService,
    private readonly closers: (() => Promise<unknown>)[],
  ) {}

  static async create(label: string, broker: Broker, relays = 1): Promise<World> {
    const [ledger, wallet, player, rules] = await Promise.all([
      createTestDatabase(`${label}_l`, [outboxMigrations, ledgerMigrations]), createTestDatabase(`${label}_w`, [outboxMigrations, walletMigrations]),
      createTestDatabase(`${label}_p`, [outboxMigrations, playerMigrations]), createTestDatabase(`${label}_r`, [outboxMigrations, consumerMigrations, rulesMigrations]),
    ]);
    // Several files run at once, and the server has 100 connections.
    for (const d of [ledger, wallet, player, rules]) (d.pool.options as { max: number }).max = 4;
    await broker.createTopics([...COUNTERS_TOPICS, ...ELIGIBILITY_TOPICS].map((topic) => ({ topic, partitions: 4 })));
    const app = buildLedgerApp(ledger.pool, { closeGraceMs: 2_000 });
    const url = await app.listen({ port: 0, host: '127.0.0.1' });
    const running = [['ledger', ledger], ['player', player]].flatMap(([producer, db]) => Array.from({ length: relays }, () =>
      new OutboxRelay({ pool: (db as TestDatabase).pool, broker, producer: producer as string, batch: 25, pollIntervalMs: 5, backoff: { baseMs: 5, maxMs: 200 } })));
    running.forEach((r) => r.start());
    return new World({ ledger, wallet, player, rules }, broker, url, new HttpLedgerClient(url, 15_000), new PlayerService(player.pool), [
      ...running.map((r) => () => r.stop()), () => app.close(), ...[ledger, wallet, player, rules].map((d) => () => d.drop()),
    ]);
  }

  async stop(): Promise<void> { for (const close of this.closers) await close(); }

  async startRules(o: Partial<RuntimeOptions> = {}, port = 0): Promise<Instance> {
    const pool = createTransportPool(this.dbs.rules.url, { onError: () => undefined });
    (pool.options as { max: number }).max = 6;
    const runtime = new RulesRuntime({
      pool, broker: this.broker, ledger: this.ledger, now: this.now, closeAfterStop: [() => pool.end()],
      sweepIntervalMs: 20, applyIntervalMs: 20, freshnessIntervalMs: 10, ...o,
    });
    const app = buildRulesApp(runtime.service, { closeGraceMs: 2_000 });
    await runtime.start();
    const url = await app.listen({ port, host: '127.0.0.1' });
    await until(() => runtime.service.blocked() === null, 'fresh player data');
    return { runtime, url, stop: async () => { await app.close(); await runtime.stop(); } };
  }

  /** The global configuration, and the first opening of the service. */
  async open(i: Instance, rules: Rules = {}): Promise<void> {
    await i.runtime.service.createConfig({ scope: 'global', scopeKey: '*', version: 1, rules: { ...GLOBAL_RULES, ...rules }, createdBy: 'ops' });
    await openForService({ pool: this.dbs.rules.pool, broker: this.broker, ledger: this.ledger, reconciler: i.runtime.service.reconciler, currencies: ['USD'] });
  }

  configurePlayer(i: Instance, playerId: string, rules: Rules, version = 1) {
    return i.runtime.service.createConfig({ scope: 'player', scopeKey: playerId, version, rules, createdBy: 'ops' });
  }

  /** A wallet of its own that asks the given instance over HTTP. */
  wallet(i: { url: string }, timeoutMs = 10_000): Wallet {
    return new Wallet({ pool: this.dbs.wallet.pool, ledger: this.ledger, rules: new HttpRulesClient(i.url, timeoutMs) });
  }
  walletApp(i: { url: string }) { return buildWalletApp(this.wallet(i)); }

  /** A registered player whom the rules service knows. */
  async player(o: { jurisdiction?: string; kycLevel?: number } = {}): Promise<string> {
    const { id } = await this.players.create({ jurisdiction: o.jurisdiction ?? 'MT', kycLevel: o.kycLevel ?? 0 });
    await until(async () => (await this.dbs.rules.pool.query('select 1 from player_eligibility where player_id = $1 and kyc_level = $2 and jurisdiction is not null', [id, o.kycLevel ?? 0])).rowCount === 1, 'the player to arrive');
    return id;
  }
  id(prefix: string): string { return `${prefix}-${++this.seq}`; }

  /** Everything posted so far has been counted. */
  async settled(): Promise<void> {
    for (const db of [this.dbs.ledger, this.dbs.player]) await until(async () => (await outboxLag(db.pool)).unpublished === 0, 'the outbox to be published', 90_000);
    for (const [group, topics] of [[COUNTERS_GROUP, COUNTERS_TOPICS], [ELIGIBILITY_GROUP, ELIGIBILITY_TOPICS]] as const) {
      await until(async () => (await this.broker.lag(group, topics).catch(() => 1n)) === 0n, `${group} to catch up`, 90_000);
    }
  }

  /** The counters of every player equal the ledger, nothing was dead-lettered, and no authorization of a posted entry is left open. */
  async expectAgreement(i: Instance): Promise<void> {
    await this.settled();
    const end = bucketStart(new Date()).getTime() + BUCKET_MS;
    const summary = await i.runtime.service.reconciler.reconcileAll({ from: new Date(end - 86_400_000), to: new Date(end) });
    expect(summary).toEqual({ checked: expect.any(Number), drifted: [], behind: [] });
    expect(summary.checked).toBeGreaterThan(0);
    expect((await this.dbs.rules.pool.query('select * from dead_letters')).rows).toEqual([]);
    const open = (await this.dbs.rules.pool.query(`select bet_id from authorizations where verdict = 'allow' and released_at is null`)).rows.map((r) => r.bet_id);
    for (const id of open) expect(await this.ledger.find('wallet', `reserve:${id}`), id).toBeNull();
  }
}

/** Repeats a call with the same ids while the platform says that the outcome is open, as every caller must. */
export async function retrying<T>(call: () => Promise<T>): Promise<T> {
  const deadline = Date.now() + 90_000;
  for (;;) {
    try {
      return await call();
    } catch (e) {
      if (!(e instanceof PlatformError) || (e.code !== ErrorCode.RULES_UNAVAILABLE && e.code !== ErrorCode.LEDGER_UNAVAILABLE) || Date.now() > deadline) throw e;
      await new Promise((r) => setTimeout(r, 20));
    }
  }
}

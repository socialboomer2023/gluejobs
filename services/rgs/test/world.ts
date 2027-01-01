import { until, type TestBroker } from '@gp/broker/testing';
import type { Broker } from '@gp/broker';
import { consumerMigrations } from '@gp/consumer';
import { createTestDatabase, createTransportPool, type TestDatabase } from '@gp/db';
import type { FastifyInstance } from '@gp/http-kit';
import { HttpLedgerClient } from '@gp/ledger-client';
import { outboxLag, outboxMigrations } from '@gp/outbox';
import { OutboxRelay } from '@gp/outbox-relay';
import { DeterministicSeedSource, buildRngApp, createDrawService, rngMigrations, testSealKey, type DrawService } from '@gp/rng';
import { HttpRngClient } from '@gp/rng-client';
import { HttpWalletClient } from '@gp/wallet-client';
import { World, type Instance } from '../../rules/test/world';
import { RTP_GROUP, RTP_TOPICS, RgsRuntime, buildRgsApp, productionGames, rgsMigrations, type FailureInfo, type RuntimeOptions } from '../src/index';
import { ROULETTE_CONFIG, baccaratConfig, blackjackConfig, wheelConfig } from './kit';

/** An HTTP app that can be stopped and come back under its old address. */
export class Server {
  private app: FastifyInstance | undefined;
  url = '';
  constructor(private readonly build: () => FastifyInstance) {}
  async start(): Promise<void> {
    this.app = this.build();
    this.url = await this.app.listen({ port: this.url ? Number(new URL(this.url).port) : 0, host: '127.0.0.1' });
  }
  async stop(): Promise<void> { const app = this.app; this.app = undefined; await app?.close(); }
}

export interface RgsInstance { runtime: RgsRuntime; url: string; stop(): Promise<void> }

/** Every service of the platform for real: ledger, wallet, rules, player, RNG and the engine, connected by HTTP and events. */
export class Platform {
  /** Of the engine and the RNG service. */
  skewMs = 0;
  readonly failures: FailureInfo[] = [];
  private constructor(
    readonly base: World, readonly rules: Instance, readonly wallet: Server, readonly rng: Server, readonly draws: DrawService,
    readonly rgsDb: TestDatabase, readonly rngDb: TestDatabase, readonly broker: Broker, private readonly relay: OutboxRelay,
  ) {}

  static async create(label: string, broker: Broker | TestBroker): Promise<Platform> {
    const base = await World.create(label, broker);
    const rules = await base.startRules();
    await base.open(rules);
    const [rgsDb, rngDb] = await Promise.all([createTestDatabase(`${label}_g`, [outboxMigrations, consumerMigrations, rgsMigrations]), createTestDatabase(`${label}_n`, [rngMigrations])]);
    for (const d of [rgsDb, rngDb]) (d.pool.options as { max: number }).max = 4;
    const clock = { skewMs: () => 0 };
    const draws = await createDrawService({ now: () => new Date(Date.now() + clock.skewMs()), pool: rngDb.pool, seedSource: new DeterministicSeedSource(label), sealKey: testSealKey(7) });
    await broker.createTopics(['rgs.round', 'rgs.bet'].map((topic) => ({ topic, partitions: 4 })));
    const relay = new OutboxRelay({ pool: rgsDb.pool, broker, producer: 'rgs', batch: 25, pollIntervalMs: 5, backoff: { baseMs: 5, maxMs: 200 } });
    relay.start();
    const wallet = new Server(() => base.walletApp(rules));
    const rng = new Server(() => buildRngApp(draws));
    await Promise.all([wallet.start(), rng.start()]);
    const platform = new Platform(base, rules, wallet, rng, draws, rgsDb, rngDb, broker, relay);
    clock.skewMs = () => platform.skewMs;
    return platform;
  }

  async stop(): Promise<void> {
    await this.relay.stop();
    await Promise.all([this.wallet.stop(), this.rng.stop()]);
    await this.rules.stop();
    await this.draws.shutdown();
    await Promise.all([this.rgsDb.drop(), this.rngDb.drop()]);
    await this.base.stop();
  }

  async startEngine(o: Partial<RuntimeOptions> = {}): Promise<RgsInstance> {
    const pool = createTransportPool(this.rgsDb.url, { onError: () => undefined });
    (pool.options as { max: number }).max = 6;
    const runtime = new RgsRuntime({
      pool, broker: this.broker, games: productionGames(), rng: new HttpRngClient(this.rng.url, 2_000), wallet: new HttpWalletClient(this.wallet.url, 10_000), ledger: this.base.ledger,
      now: (t) => new Date(t.getTime() + this.skewMs), pollMs: 10, retry: { baseMs: 20, maxMs: 200 }, onFailure: (f) => this.failures.push(f), closeAfterStop: [() => pool.end()], ...o,
    });
    const app = buildRgsApp(runtime.service, { closeGraceMs: 2_000 });
    await runtime.start();
    const url = await app.listen({ port: 0, host: '127.0.0.1' });
    return { runtime, url, stop: async () => { await app.close(); await runtime.stop(); } };
  }

  /** The configuration and one table of each kind. */
  async setUp(i: RgsInstance): Promise<void> {
    await call(i, 'POST', '/v1/game-configs', { configKey: 'roulette', version: 1, gameId: 'european-roulette', gameVersion: '1.0.0', config: ROULETTE_CONFIG, createdBy: 'ops' });
    await call(i, 'POST', '/v1/tables', { tableId: 'live', configKey: 'roulette', mode: 'live', bettingWindowMs: 60_000, cadenceMs: 60_000, drawDeadlineMs: 60_000, actor: 'ops' });
    await call(i, 'POST', '/v1/tables', { tableId: 'solo', configKey: 'roulette', mode: 'instant', bettingWindowMs: 60_000, drawDeadlineMs: 60_000, actor: 'ops' });
  }

  /** A live table of blackjack whose shoe serves several rounds, and one for a single player. */
  async setUpHands(i: RgsInstance): Promise<void> {
    await call(i, 'POST', '/v1/platform/rtp-bounds', { version: 2, rtpFloorBps: 8500, rtpCeilingBps: 9995, loosen: true, createdBy: 'ops', reason: 'blackjack' });
    const make = async (configKey: string, game: object) => { const r = await call(i, 'POST', '/v1/game-configs', { configKey, version: 1, gameId: 'blackjack', gameVersion: '1.0.0', config: blackjackConfig(game), createdBy: 'ops' }); if (r.status !== 201) throw new Error(JSON.stringify(r.body)); };
    await make('bj-live', { decks: 4, seats: 5, maxHands: 3, shuffle: 'cut-card', cutCard: 45 });
    await make('bj-solo', { decks: 4, seats: 1, maxSeatsPerPlayer: 1, maxHands: 3 });
    await call(i, 'POST', '/v1/tables', { tableId: 'hands', configKey: 'bj-live', mode: 'live', bettingWindowMs: 60_000, cadenceMs: 60_000, drawDeadlineMs: 60_000, decisionMs: 60_000, actor: 'ops' });
    await call(i, 'POST', '/v1/tables', { tableId: 'hands-solo', configKey: 'bj-solo', mode: 'instant', bettingWindowMs: 60_000, drawDeadlineMs: 60_000, decisionMs: 60_000, actor: 'ops' });
  }

  /** A live table of baccarat whose shoe serves some rounds, and one for a single player. */
  async setUpShoes(i: RgsInstance): Promise<void> {
    const make = async (configKey: string, game: object) => { const r = await call(i, 'POST', '/v1/game-configs', { configKey, version: 1, gameId: 'baccarat', gameVersion: '1.0.0', config: baccaratConfig(game), createdBy: 'ops' }); if (r.status !== 201) throw new Error(JSON.stringify(r.body)); };
    await make('bac-live', { cutCard: 24, eitherPairPays: 5 });
    await make('bac-solo', { cutCard: null });
    await call(i, 'POST', '/v1/tables', { tableId: 'shoes', configKey: 'bac-live', mode: 'live', bettingWindowMs: 60_000, cadenceMs: 60_000, drawDeadlineMs: 60_000, actor: 'ops' });
    await call(i, 'POST', '/v1/tables', { tableId: 'shoes-solo', configKey: 'bac-solo', mode: 'instant', bettingWindowMs: 60_000, drawDeadlineMs: 60_000, actor: 'ops' });
  }

  /** A live table with a wheel. With `script`, which needs `developmentGames`, its draws are known. */
  async setUpWheel(i: RgsInstance, tableId: string, script?: object): Promise<void> {
    const r = await call(i, 'POST', '/v1/game-configs', { configKey: tableId, version: 1, gameId: script ? 'money-wheel-scripted' : 'money-wheel', gameVersion: '1.0.0', config: wheelConfig(script ? { script } : {}), createdBy: 'ops' });
    if (r.status !== 201) throw new Error(JSON.stringify(r.body));
    await call(i, 'POST', '/v1/tables', { tableId, configKey: tableId, mode: 'live', bettingWindowMs: 60_000, cadenceMs: 60_000, drawDeadlineMs: 60_000, actor: 'ops' });
  }

  async fund(playerId: string, amount: string): Promise<void> {
    const r = await fetch(`${this.wallet.url}/v1/deposits`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ playerId, currency: 'USD', amount, idempotencyKey: `fund-${playerId}` }) });
    if (r.status !== 201) throw new Error(await r.text());
  }
  async balance(playerId: string): Promise<{ cash: string; reserved: string }> { return (await fetch(`${this.wallet.url}/v1/players/${playerId}/balances/USD`)).json() as never; }

  /** Everything that the engine has announced has been counted. */
  async counted(): Promise<void> {
    await until(async () => (await outboxLag(this.rgsDb.pool)).unpublished === 0, 'the outbox of the engine', 90_000);
    await until(async () => (await this.broker.lag(RTP_GROUP, RTP_TOPICS).catch(() => 1n)) === 0n, 'the RTP consumer', 90_000);
  }

  /** The books of the whole platform: they balance, and nothing is reserved. */
  async books(): Promise<{ sum: bigint; reserved: bigint; wagers: bigint; payouts: bigint; auditOk: boolean }> {
    const all = [...(await this.base.ledger.balances('USD', 'player:')), ...(await this.base.ledger.balances('USD', 'house:')), ...(await this.base.ledger.balances('USD', 'external:'))];
    const of = (test: (id: string) => boolean) => all.filter((b) => test(b.accountId)).reduce((a, b) => a + b.balance, 0n);
    const audit = (await (await fetch(`${this.base.ledgerUrl}/v1/audit/USD`)).json()) as { chainOk: boolean; headMatches: boolean; currencyNetZero: boolean; balanceMismatches: unknown[] };
    return { sum: of(() => true), reserved: of((id) => id.endsWith(':reserved')), wagers: of((id) => id === 'house:wagers'), payouts: of((id) => id === 'house:payouts'), auditOk: audit.chainOk && audit.headMatches && audit.currencyNetZero && audit.balanceMismatches.length === 0 };
  }
}

export interface Answer { status: number; body: any }
export async function call(i: { url: string }, method: 'GET' | 'POST' | 'PATCH', path: string, body?: object): Promise<Answer> {
  const r = await fetch(`${i.url}${path}`, { method, ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) });
  return { status: r.status, body: await r.json() };
}

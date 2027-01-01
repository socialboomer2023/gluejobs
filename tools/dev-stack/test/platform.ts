import { InMemoryBroker } from '@gp/broker';
import { createTestDatabase, type TestDatabase } from '@gp/db';
import type { EnvSource } from '@gp/service-kit';
import { createServiceIdentity } from '@gp/http-kit';
import { EXAMPLE_WHEEL, type Kind, type Wheel } from '@gp/game-money-wheel';
import { DEFINITIONS, completeSecrets, environments, freePorts, seed, serviceKey, startAll, type AppService, type Ports, type SeedOptions, type SeedResult } from '../src/index';

/**
 * The whole platform as `npm run dev:stack` runs it: every service on a port of its own, over HTTP, with internal authentication, real
 * databases, and events through a broker. Only the operating system processes are missing. Its databases are gone afterwards.
 */
export async function startPlatform(label: string, o: { only?: Partial<Record<AppService, EnvSource>>; seed?: Pick<SeedOptions, 'windowMs' | 'pauseMs'> } = {}) {
  const dbs = new Map<string, TestDatabase>();
  const broker = new InMemoryBroker();
  const secrets = completeSecrets({});
  const log: string[] = [];
  let stack: Awaited<ReturnType<typeof startAll>> | undefined;
  const stop = async () => { await stack?.stop(); await broker.close(); await Promise.all([...dbs.values()].map((d) => d.drop())); };
  try {
    await Promise.all(DEFINITIONS.map(async (d) => { dbs.set(d.name, await createTestDatabase(`${label}_${d.name}`, d.migrations)); }));
    const ports: Ports = await freePorts();
    const envs = environments({ secrets, ports, broker: 'memory', nodeEnv: 'test', databaseUrl: (s) => dbs.get(s)!.url, common: { DB_POOL_MAX: '3', LOG_LEVEL: 'debug' }, only: o.only ?? {} });
    stack = await startAll(envs, broker, { logStream: { write: (l: string) => { log.push(l); } } });
    const people: SeedResult = await seed({ secrets, ports, envs, ...o.seed });
    /** A call as an operator, who configures games and audits rounds. */
    const operator = async (method: 'GET' | 'POST' | 'PATCH', path: string, body?: object) => {
      const r = await fetch(`http://127.0.0.1:${ports.rgs}${path}`, { method, headers: { ...createServiceIdentity('operator', serviceKey(secrets, 'operator')).headersFor('rgs')(), ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
      const answer = (await r.json()) as any;
      if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${JSON.stringify(answer)}`);
      return answer;
    };
    /** A table for one player at which every shoe begins with the given cards, seat and dealer in turn. Needs ALLOW_TEST_GAMES for the engine. */
    const scriptedTable = async (tableId: string, script: string) => {
      const limits = { exposureCap: '100000000', limits: { default: { min: '100', max: '50000' } } };
      await operator('POST', '/v1/game-configs', { configKey: tableId, version: 1, gameId: 'blackjack-scripted', gameVersion: '1.0.0', createdBy: 'test', config: { rtpBounds: { minBps: 9_000, maxBps: 9_975 }, currencies: { DEMO: limits }, game: { decks: 6, seats: 1, surrender: 'late', script: script.split(' ') } } });
      await operator('POST', '/v1/tables', { tableId, configKey: tableId, mode: 'instant', bettingWindowMs: 600_000, drawDeadlineMs: 60_000, decisionMs: 60_000, actor: 'test' });
    };
    /** A table of baccarat for one player at which every shoe begins with the given cards, the first of which says how many are burned. */
    const scriptedBaccarat = async (tableId: string, script: string) => {
      await operator('POST', '/v1/game-configs', { configKey: tableId, version: 1, gameId: 'baccarat-scripted', gameVersion: '1.0.0', createdBy: 'test', config: { currencies: { DEMO: { exposureCap: '100000000', limits: { default: { min: '100', max: '50000' } } } }, game: { eitherPairPays: 5, script: script.split(' ') } } });
      await operator('POST', '/v1/tables', { tableId, configKey: tableId, mode: 'instant', bettingWindowMs: 600_000, drawDeadlineMs: 60_000, actor: 'test' });
    };
    /** A live table with a wheel that always stops at `segment`, with further draws by purpose. Its rounds go on until it is closed. */
    const scriptedWheel = async (tableId: string, segment: Kind, script: object = {}, t: { windowMs?: number; pauseMs?: number; show?: Partial<Wheel['show']>; currency?: object } = {}) => {
      const game = { ...EXAMPLE_WHEEL, show: { ...EXAMPLE_WHEEL.show, ...t.show }, script: { top_slot_segment: [8], top_slot_multiplier: [0], wheel: [EXAMPLE_WHEEL.wheel.indexOf(segment)], ...script } };
      await operator('POST', '/v1/game-configs', { configKey: tableId, version: 1, gameId: 'money-wheel-scripted', gameVersion: '1.0.0', createdBy: 'test', config: { currencies: { DEMO: { exposureCap: '1000000000', maxWin: '50000000', limits: { default: { min: '100', max: '10000' } }, ...t.currency } }, game } });
      const windowMs = t.windowMs ?? 3_000;
      await operator('POST', '/v1/tables', { tableId, configKey: tableId, mode: 'live', bettingWindowMs: windowMs, cadenceMs: windowMs, drawDeadlineMs: 60_000, resultPauseMs: t.pauseMs ?? 500, actor: 'test' });
    };
    return { dbs, secrets, log, ports, envs, people, stop, operator, scriptedTable, scriptedBaccarat, scriptedWheel };
  } catch (e) { await stop(); throw e; }
}
export type Platform = Awaited<ReturnType<typeof startPlatform>>;

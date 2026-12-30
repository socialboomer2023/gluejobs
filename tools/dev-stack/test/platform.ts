import { InMemoryBroker } from '@gp/broker';
import { createTestDatabase, type TestDatabase } from '@gp/db';
import type { EnvSource } from '@gp/service-kit';
import { DEFINITIONS, completeSecrets, environments, freePorts, seed, startAll, type AppService, type Ports, type SeedOptions, type SeedResult } from '../src/index';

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
    return { dbs, secrets, log, ports, envs, people, stop };
  } catch (e) { await stop(); throw e; }
}
export type Platform = Awaited<ReturnType<typeof startPlatform>>;

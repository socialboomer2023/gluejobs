import { fork } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { InMemoryBroker } from '@gp/broker';
import { createTestDatabase, type TestDatabase } from '@gp/db';
import { ACCESS, startService, type EnvSource, type Running } from '@gp/service-kit';
import { DEFINITIONS, completeSecrets, environments, freePorts, startAll, type AppService } from '../src/index';

const dbs = new Map<string, TestDatabase>();
let envs: Record<AppService, EnvSource>;
let stack: Awaited<ReturnType<typeof startAll>>;
const broker = new InMemoryBroker();
const root = fileURLToPath(new URL('../../../', import.meta.url));

beforeAll(async () => {
  for (const d of DEFINITIONS) dbs.set(d.name, await createTestDatabase(`ep_${d.name}`, d.migrations));
  const ports = await freePorts();
  envs = environments({ secrets: completeSecrets({}), ports, broker: 'memory', nodeEnv: 'test', databaseUrl: (s) => dbs.get(s)?.url ?? 'postgres://x', common: { DB_POOL_MAX: '3', LOG_LEVEL: 'fatal' } });
  stack = await startAll(envs, broker);
});
afterAll(async () => { await stack?.stop(); await broker.close(); for (const d of dbs.values()) await d.drop(); });
/** Where the other services reach it. That of the gateway is not the one for players. */
const internal = (s: Running): string => (s.name === 'gateway' ? s.urls[0]! : s.url);
const byName = (n: string): Running => stack.running.find((r) => r.name === n)!;

describe('every service as it runs in production', () => {
  it('is alive, and says whether it is ready', async () => {
    for (const s of stack.running) {
      expect((await fetch(`${s.url}/health`)).status, s.name).toBe(200);
      expect([200, 503], s.name).toContain((await fetch(`${s.url}/ready`)).status);
    }
  });

  it('answers nobody who does not say who they are, on any route that anybody may use', async () => {
    for (const s of stack.running.filter((x) => x.name !== 'backoffice')) { // that one knows operators, not services
      const routes = new Set(Object.values(ACCESS[s.name as keyof typeof ACCESS]).flat());
      expect(routes.size, s.name).toBeGreaterThan(1);
      for (const r of routes) {
        const [method, pattern] = r!.split(' ') as [string, string];
        const res = await fetch(internal(s) + pattern.replace(/:\w+/g, 'x'), { method, ...(method === 'GET' || method === 'DELETE' ? {} : { headers: { 'content-type': 'application/json' }, body: '{}' }) });
        expect(res.status, `${s.name} ${r}`).toBe(401);
      }
    }
  });

  it('knows its callers: the wallet reads the ledger, and the ledger is not open to the RNG service', async () => {
    const { createServiceIdentity } = await import('@gp/http-kit');
    const ask = (who: AppService) => fetch(`${byName('ledger').url}/v1/balances/USD`, { headers: createServiceIdentity(who, envs[who].SERVICE_PRIVATE_KEY!).headersFor('ledger')() });
    expect((await ask('wallet')).status).toBe(200);
    expect((await ask('rng')).status).toBe(403);
  });

  it('every route on the access list exists', async () => {
    const { createServiceIdentity } = await import('@gp/http-kit');
    for (const s of stack.running.filter((x) => x.name !== 'backoffice')) {
      for (const [caller, routes] of Object.entries(ACCESS[s.name as keyof typeof ACCESS])) {
        if (caller === 'operator') continue;
        const headers = createServiceIdentity(caller, envs[caller as AppService].SERVICE_PRIVATE_KEY!).headersFor(s.name)();
        for (const r of routes!) {
          const [method, pattern] = r.split(' ') as [string, string];
          const res = await fetch(internal(s) + pattern.replace(/:\w+/g, 'x'), { method, headers: { ...headers, ...(method === 'GET' || method === 'DELETE' ? {} : { 'content-type': 'application/json' }) }, ...(method === 'GET' || method === 'DELETE' ? {} : { body: '{}' }) });
          const text = await res.text();
          expect(text, `${s.name} ${r}`).not.toContain('route not found');
          expect(res.status, `${s.name} ${r}`).not.toBe(403);
        }
      }
    }
  });
});

describe('configuration that only a developer may have', () => {
  it.each([
    ['rules', { AUTO_OPEN_CURRENCIES: 'DEMO' }, 'AUTO_OPEN_CURRENCIES'], ['ledger', { INTERNAL_AUTH: 'off' }, 'INTERNAL_AUTH'], ['ledger', { BROKER: 'memory' }, 'BROKER'], ['rng', { RNG_SEAL_KEY: 'short' }, 'RNG_SEAL_KEY'],
  ] as [AppService, EnvSource, string][])('%s in production with %j does not start', async (name, over, says) => {
    const def = DEFINITIONS.find((d) => d.name === name)!;
    await expect(startService(def, { ...envs[name], NODE_ENV: 'production', BROKER: 'kafka', KAFKA_BROKERS: 'localhost:1', ...over }, { broker })).rejects.toThrow(says);
  });
});

describe('the server of the web pages', () => {
  it('shows both pages, and ends when the stack is gone, however that happened', async () => {
    const { web } = await freePorts();
    const child = fork(join(root, 'tools/dev-stack/src/web.ts'), [], { execArgv: ['--import', 'tsx'], cwd: root, env: { ...process.env, NODE_ENV: 'development', GP_WEB_PORT: String(web) }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
    let text = '';
    child.stdout!.on('data', (d) => { text += d; });
    child.stderr!.on('data', (d) => { text += d; });
    const exit = once(child, 'exit');
    await Promise.race([once(child, 'message'), exit.then(() => { throw new Error(text); })]);
    expect(await (await fetch(`http://localhost:${web}/admin/`)).text()).toContain('Admin console');
    child.disconnect(); // all that a child sees of a parent that was killed
    expect((await exit)[0], text).toBe(0);
  });
});

describe('a service as a process of its own', () => {
  const start = (args: string[], env: EnvSource) => fork(join(root, 'services/ledger/src/main.ts'), args, { execArgv: ['--import', 'tsx'], cwd: root, env: { ...process.env, ...env } as NodeJS.ProcessEnv, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  const output = (c: ReturnType<typeof start>) => { let s = ''; c.stdout!.on('data', (d) => { s += d; }); c.stderr!.on('data', (d) => { s += d; }); return () => s; };

  it('starts, answers, and ends by itself on the message that also works on Windows', async () => {
    const child = start([], { ...envs.ledger, PORT: '0' });
    const text = output(child);
    const [message] = (await once(child, 'message')) as [{ ready: string; url: string }];
    expect(message.ready, text()).toBe('ledger');
    expect((await fetch(`${message.url}/health`)).status).toBe(200);
    child.send('shutdown');
    const [code] = await once(child, 'exit');
    expect(code, text()).toBe(0);
  });
  it('names the variable and not the value when it cannot start', async () => {
    const child = start([], { ...envs.ledger, PORT: 'hunter2' });
    const text = output(child);
    const [code] = await once(child, 'exit');
    expect(code).toBe(1);
    expect(text()).toContain('PORT');
    expect(text()).not.toContain('hunter2');
  });
  it('migrates only when told to', async () => {
    const child = start(['migrate'], { DATABASE_URL: dbs.get('ledger')!.url });
    const text = output(child);
    expect((await once(child, 'exit'))[0]).toBe(0);
    expect(text()).toContain('0 migration(s) applied');
  });
});

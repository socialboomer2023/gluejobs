import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { InMemoryBroker } from '@gp/broker';
import { createTestDatabase, type TestDatabase } from '@gp/db';
import type { PlatformError } from '@gp/contracts';
import { createApp, createServiceIdentity, generateServiceKey } from '@gp/http-kit';
import { outboxMigrations } from '@gp/outbox';
import { ACCESS, COMMON_ENV, ConfigError, Loop, SERVICES, Upstream, checkCommon, createLogger, defineService, integer, migrateService, path, pendingMigrations, readEnv, secretKey, startService, type EnvSource } from './index';

const KEYS = Object.fromEntries(['ledger', 'wallet', 'player'].map((n) => [n, generateServiceKey()]));
const publicKeys = JSON.stringify(Object.fromEntries(Object.entries(KEYS).map(([n, k]) => [n, k.publicKey])));
const lines: string[] = [];
const logStream = { write: (l: string) => { lines.push(l); } };
let db: TestDatabase;
let env: EnvSource;
beforeAll(async () => {
  db = await createTestDatabase('kit', [outboxMigrations]);
  env = { NODE_ENV: 'test', PORT: '0', DATABASE_URL: db.url, BROKER: 'memory', LOG_LEVEL: 'debug', DB_POOL_MAX: '3', SERVICE_PRIVATE_KEY: KEYS.player!.privateKey, SERVICE_PUBLIC_KEYS: publicKeys };
});
afterAll(async () => { await db.drop(); });
afterEach(() => { lines.length = 0; vi.unstubAllEnvs(); });

describe('configuration', () => {
  const read = (over: EnvSource) => { const e = readEnv({ ...COMMON_ENV, LIMIT: integer(1, 5).default('3'), SEAL: secretKey().optional() }, { ...env, ...over }); checkCommon(e); return e; };
  const problem = (over: EnvSource): string => { try { read(over); } catch (e) { expect(e).toBeInstanceOf(ConfigError); return (e as Error).message; } throw new Error('accepted'); };

  it('names what is wrong, all of it, and never a value', () => {
    const m = problem({ PORT: 'hunter2', DATABASE_URL: 'mysql://root:hunter2@x/y', LOG_LEVEL: 'hunter2', LIMIT: '99', SEAL: 'hunter2', SERVICE_PUBLIC_KEYS: 'hunter2' });
    for (const name of ['PORT', 'DATABASE_URL', 'LOG_LEVEL', 'LIMIT', 'SEAL', 'SERVICE_PUBLIC_KEYS']) expect(m).toContain(name);
    expect(m).not.toContain('hunter2');
    expect(problem({ PORT: undefined })).toContain('PORT: is required');
    expect(problem({ PORT: '' })).toContain('PORT: is required');
  });
  it('without NODE_ENV it is production, and so with a misspelt one', () => {
    for (const NODE_ENV of [undefined, 'dev', 'Test', 'production', 'staging']) {
      expect(problem({ NODE_ENV }), String(NODE_ENV)).toContain('BROKER: memory is refused');
      expect(problem({ NODE_ENV, BROKER: 'kafka', INTERNAL_AUTH: 'off' }), String(NODE_ENV)).toContain('INTERNAL_AUTH: off is refused');
      expect(() => read({ NODE_ENV, BROKER: 'kafka' })).not.toThrow();
    }
    expect(read({ INTERNAL_AUTH: 'off' }).INTERNAL_AUTH).toBe('off');
  });
  it('authentication is required unless switched off, and needs keys', () => {
    expect(read({}).INTERNAL_AUTH).toBe('required');
    expect(problem({ SERVICE_PRIVATE_KEY: undefined })).toContain('SERVICE_PRIVATE_KEY');
    expect(problem({ SERVICE_PUBLIC_KEYS: undefined })).toContain('SERVICE_PUBLIC_KEYS');
  });
  it('listens on this machine only, unless told otherwise', () => expect(read({}).HOST).toBe('127.0.0.1'));
});

describe('logs', () => {
  it('hold no secrets, queries, addresses, bodies and rows', () => {
    const log = createLogger('x', 'info', logStream);
    log.info({ password: 'S3CRET', card: { number: 'S3CRET', cvv: 'S3CRET' }, user: { email: 'S3CRET', token: 'S3CRET' }, body: { a: 'S3CRET' } }, 'one');
    log.info({ req: { method: 'GET', url: '/v1/realtime?ticket=S3CRET', headers: { cookie: 'S3CRET' }, ip: 'S3CRET' } }, 'two');
    log.error({ err: Object.assign(new Error('duplicate key'), { code: '23505', detail: 'Failing row contains (S3CRET)', parameters: ['S3CRET'] }) }, 'three');
    expect(lines).toHaveLength(3);
    expect(lines.join('')).not.toContain('S3CRET');
    expect(JSON.parse(lines[1]!).req).toEqual({ method: 'GET', path: '/v1/realtime' });
    expect(JSON.parse(lines[2]!).err).toMatchObject({ code: '23505', message: 'duplicate key' });
  });
});

describe('metrics', () => {
  it('are for those who may read them, also when the app does not know its callers; and a service may have none', async () => {
    const definition = (internal?: null) => defineService({ name: 'player', env: {}, migrations: [outboxMigrations], start: async (ctx) => { ctx.report('a_job', new Error('x')); return { app: createApp(ctx.publicAppOptions), ...(internal === null ? { internal } : {}) }; } });
    const monitor = generateServiceKey();
    const over = { SERVICE_PUBLIC_KEYS: JSON.stringify({ ...JSON.parse(publicKeys), monitor: monitor.publicKey }) };
    const s = await startService(definition(), { ...env, ...over }, { broker: new InMemoryBroker(), logStream });
    const headers = (name: string, key: string) => createServiceIdentity(name, key).headersFor('player')();
    expect((await fetch(`${s.url}/metrics`)).status).toBe(401);
    expect((await fetch(`${s.url}/metrics`, { headers: headers('wallet', KEYS.wallet!.privateKey) })).status).toBe(403);
    const r = await fetch(`${s.url}/metrics`, { headers: headers('monitor', monitor.privateKey) });
    expect(r.status).toBe(200);
    const text = await r.text();
    expect(text).toContain('gp_failures_total{operation="a_job"} 1');
    expect(text).toMatch(/gp_http_requests_total\{route="GET \/metrics",status="4xx"\} 2/);
    await s.stop();
    const none = await startService(definition(null), { ...env, ...over }, { broker: new InMemoryBroker(), logStream });
    expect((await fetch(`${none.url}/metrics`, { headers: headers('monitor', monitor.privateKey) })).status).toBe(404);
    await none.stop();
  });
});

describe('path', () => {
  it('encodes ids, so that they stay ids', () => {
    expect(path`/v1/players/${'a/../b?x=1#y'}/limits`).toBe('/v1/players/a%2F..%2Fb%3Fx%3D1%23y/limits');
    for (const id of ['', '.', '..', undefined as never]) expect(() => path`/v1/x/${id}/y`).toThrow('invalid id');
  });
});

describe('Upstream', () => {
  let answer: { status: number; body: string } = { status: 200, body: '{}' };
  const seen: { method?: string; url?: string; headers: Record<string, unknown> }[] = [];
  const server = createServer((req, res) => { seen.push({ method: req.method!, url: req.url!, headers: req.headers }); req.resume(); res.statusCode = answer.status; res.end(answer.body); });
  let up: Upstream;
  const failures: unknown[] = [];
  beforeAll(async () => {
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    up = new Upstream({ name: 'x', url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, headers: () => ({ 'x-me': 'me' }), timeoutMs: 500, onFailure: (f) => failures.push(f) });
  });
  afterAll(() => { server.close(); });
  const failing = async (status: number, body: unknown) => { answer = { status, body: typeof body === 'string' ? body : JSON.stringify(body) }; return up.call('GET', '/a').then(() => { throw new Error('no error'); }, (e: PlatformError) => ({ code: e.code, message: e.message, detail: e.detail })); };

  it('sends credentials, request id, query and body', async () => {
    answer = { status: 200, body: '{"a":1}' };
    expect(await up.call('POST', '/a', { body: { n: 5n }, query: { q: 'a b', none: undefined }, requestId: 'request-1' })).toEqual({ a: 1 });
    expect(seen.at(-1)).toMatchObject({ method: 'POST', url: '/a?q=a+b', headers: { 'x-me': 'me', 'x-request-id': 'request-1' } });
  });
  it('passes refusals on, without internals', async () => {
    expect(await failing(403, { error: { code: 'RULE_VIOLATION', message: 'no', detail: { rule: 'loss_limit', configVersion: 'global:*@3', accountId: 'player:1:cash' } } })).toEqual({ code: 'RULE_VIOLATION', message: 'no', detail: { rule: 'loss_limit' } });
  });
  it('a refusal of this service itself is an outage, not the fault of the caller', async () => {
    for (const [status, code] of [[401, 'UNAUTHENTICATED'], [403, 'FORBIDDEN'], [429, 'RATE_LIMITED'], [500, 'INTERNAL']] as const) {
      expect(await failing(status, { error: { code, message: 'secret text', detail: {} } }), code).toMatchObject({ code: 'UPSTREAM_UNAVAILABLE', message: 'the service is not available at the moment' });
    }
  });
  it('believes a code only with its own status', async () => {
    expect((await failing(500, { error: { code: 'NOT_FOUND', message: 'x', detail: {} } })).code).toBe('UPSTREAM_UNAVAILABLE');
    expect((await failing(404, '<html>')).code).toBe('UPSTREAM_UNAVAILABLE');
  });
  it('keeps the kind of an outage and whether it may help to repeat', async () => {
    expect(await failing(503, { error: { code: 'RULES_UNAVAILABLE', message: 'pg: secret', detail: { retryable: false, cause: 'x' } } })).toEqual({ code: 'RULES_UNAVAILABLE', message: 'the service is not available at the moment', detail: { retryable: false } });
  });
  it('gives up on redirects, silence and floods', async () => {
    expect((await failing(302, '')).code).toBe('UPSTREAM_UNAVAILABLE');
    expect((await failing(200, `"${'x'.repeat(1024 * 1024 + 10)}"`)).code).toBe('UPSTREAM_UNAVAILABLE');
    const dead = new Upstream({ name: 'y', url: 'http://127.0.0.1:1', headers: () => ({}) });
    await expect(dead.call('GET', '/')).rejects.toMatchObject({ code: 'UPSTREAM_UNAVAILABLE', detail: { retryable: true } });
    expect(failures.length).toBeGreaterThan(3);
  });
});

describe('a service', () => {
  const stopped: string[] = [];
  const def = defineService({
    name: 'player', env: { GREETING: COMMON_ENV.HOST }, migrations: [outboxMigrations],
    start: async (ctx) => {
      const app = createApp(ctx.appOptions);
      app.get('/v1/players/:id', async (req) => ({ greeting: ctx.env.GREETING, caller: req.caller }));
      app.get('/v1/unlisted', async () => ({}));
      const open = createApp(ctx.publicAppOptions);
      open.get('/hello', async () => ({ hi: true }));
      return { app, others: [{ app: open, port: 0 }], ready: async () => ({ ready: stopped.length === 0, reasons: ['busy'] }), stop: async () => { await ctx.pool.query('select 1'); stopped.push('service'); } };
    },
  });
  const get = async (url: string, headers: Record<string, string> = {}) => { const r = await fetch(url, { headers }); return { status: r.status, body: await r.json() as any, id: r.headers.get('x-request-id') }; };

  it('starts, authenticates its callers, answers for its health, and stops in order', async () => {
    const s = await startService(def, { ...env, GREETING: 'hello' }, { broker: new InMemoryBroker(), logStream });
    expect(await get(`${s.url}/health`)).toMatchObject({ status: 200 });
    expect(await get(`${s.url}/ready`)).toMatchObject({ status: 200, body: { ready: true } });
    expect(await get(`${s.url}/v1/players/1`)).toMatchObject({ status: 401 });
    const wallet = createServiceIdentity('wallet', KEYS.wallet!.privateKey).headersFor('player')();
    expect(await get(`${s.url}/v1/players/1`, wallet)).toMatchObject({ status: 403 }); // the wallet has no business here
    expect(await get(`${s.urls[0]}/hello`)).toMatchObject({ status: 200, id: expect.stringMatching(/^[0-9a-f-]{36}$/) });
    expect((await get(`${s.urls[0]}/hello`, { 'x-request-id': 'chosen-by-a-stranger' })).id).not.toBe('chosen-by-a-stranger');
    expect((await get(`${s.url}/health`, { 'x-request-id': 'from-the-gateway' })).id).toBe('from-the-gateway');
    await Promise.all([s.stop(), s.stop()]);
    expect(stopped).toEqual(['service']);
    await expect(fetch(`${s.url}/health`)).rejects.toThrow();
    expect(lines.some((l) => l.includes('"failure"'))).toBe(false);
  });
  it('does not start on a database that lacks migrations, and does not migrate by itself', async () => {
    const empty = await createTestDatabase('kit_empty', []);
    try {
      await empty.pool.query('drop table schema_migrations');
      const e = { ...env, DATABASE_URL: empty.url };
      await expect(startService(def, { ...e, GREETING: 'x' }, { logStream })).rejects.toThrow('run `migrate`');
      expect(await pendingMigrations(empty.pool, def.migrations)).toHaveLength(2);
      expect(await migrateService(def, e)).toHaveLength(2);
      expect(await migrateService(def, e)).toEqual([]);
      expect(await pendingMigrations(empty.pool, def.migrations)).toEqual([]);
    } finally { await empty.drop(); }
  });
  it('refuses to migrate while starting in production', async () => {
    await expect(startService(def, { ...env, GREETING: 'x', NODE_ENV: 'production', BROKER: 'kafka' }, { migrate: true, broker: new InMemoryBroker(), logStream })).rejects.toThrow('--migrate is refused');
  });
  it('leaves nothing running when it cannot start', async () => {
    const broken = defineService({ ...def, start: async (ctx) => { ctx.extraPool(1); throw new Error('no'); } });
    await expect(startService(broken, { ...env, GREETING: 'x' }, { broker: new InMemoryBroker(), logStream })).rejects.toThrow('no');
    // PostgreSQL ends a process a moment after its client has gone.
    await vi.waitFor(async () => expect((await db.pool.query(`select count(*)::int as n from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid()`)).rows[0].n).toBeLessThanOrEqual(1), 5_000);
  });
  it('a stop that hangs somewhere goes on with the rest', async () => {
    const s = await startService(defineService({ ...def, start: async (ctx) => ({ app: createApp(ctx.appOptions), stop: () => new Promise(() => undefined) }) }), { ...env, GREETING: 'x' }, { broker: new InMemoryBroker(), logStream, stopStepMs: 50 });
    await s.stop();
    expect(lines.filter((l) => l.includes('stop service'))).toHaveLength(1);
  });
});

describe('Loop', () => {
  it('goes on after a failure and stops when told', async () => {
    let n = 0;
    const errors: unknown[] = [];
    const l = new Loop(1, async () => { n++; throw new Error('x'); }, (e) => errors.push(e)).start();
    await vi.waitFor(() => expect(errors.length).toBeGreaterThan(2));
    await l.stop();
    const at = n;
    await new Promise((r) => setTimeout(r, 20));
    expect(n).toBe(at);
  });
});

it('the access list names services that exist, and lets nobody but the engine draw', () => {
  for (const callers of Object.values(ACCESS)) for (const c of Object.keys(callers)) expect(SERVICES).toContain(c);
  const drawers = Object.entries(ACCESS.rng).filter(([, r]) => r!.some((x) => x.startsWith('POST'))).map(([c]) => c);
  expect(drawers).toEqual(['rgs']);
});

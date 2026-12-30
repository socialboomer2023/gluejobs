import { once } from 'node:events';
import { connect } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { consumerMigrations } from '@gp/consumer';
import { createTestDatabase, createTransportPool, type TestDatabase } from '@gp/db';
import { outboxMigrations } from '@gp/outbox';
import { ErrorCode, PlatformError } from '@gp/contracts';
import { buildRulesApp } from './app';
import { rulesMigrations } from './migrations';
import { RulesService } from './service';
import { GLOBAL_RULES, forceServing, seedPlayer } from './testing';

let db: TestDatabase;
let app: ReturnType<typeof buildRulesApp>;
const logs: string[] = [];
const logger = { level: 'info', stream: { write: (l: string) => { logs.push(l); } } };
const ledger = { find: async () => null, activity: async () => { throw new PlatformError(ErrorCode.LEDGER_UNAVAILABLE, 'ledger unreachable'); } };
const now = new Date('2026-06-10T12:00:00Z');
let n = 0;
let player = '';
beforeAll(async () => {
  db = await createTestDatabase('rules_app', [outboxMigrations, consumerMigrations, rulesMigrations]);
  app = buildRulesApp(new RulesService({ pool: db.pool, ledger, lag: async () => 0n, now: () => now }), { logger });
  await forceServing(db.pool);
  expect((await call('POST', '/v1/configs', { scope: 'global', scopeKey: '*', version: 1, rules: GLOBAL_RULES, createdBy: 'ops' })).statusCode).toBe(201);
});
afterAll(async () => { await app?.close(); await db?.drop(); });
beforeEach(async () => { player = `a${++n}`; await seedPlayer(db.pool, player); });

const call = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object) => app.inject({ method, url, ...(payload ? { payload } : {}) });
const bet = (o: object = {}) => ({ betId: `${player}-b`, roundId: 'r', playerId: player, currency: 'USD', currencyKind: 'real', amount: '100', ...o });
const deposit = (o: object = {}) => ({ depositId: `${player}-d`, playerId: player, currency: 'USD', currencyKind: 'real', amount: '100', ...o });
const limit = (o: object = {}) => ({ currency: 'USD', kind: 'loss', period: 'day', amount: '50', actor: 'player', reason: 'my choice', ...o });

describe('checks', () => {
  it('answer 200 for an allowance, a denial and a replay', async () => {
    const first = await call('POST', '/v1/checks/bet', bet());
    expect([first.statusCode, first.json()]).toEqual([200, { id: `${player}-b`, kind: 'bet', playerId: player, currency: 'USD', amount: '100', verdict: 'allow', rule: null, reason: null, configVersion: 'global:*@1', realityCheckDue: false, replayed: false }]);
    expect((await call('POST', '/v1/checks/bet', bet())).json().replayed).toBe(true);
    await call('PUT', `/v1/players/${player}/limits`, limit());
    expect((await call('POST', '/v1/checks/bet', bet({ betId: `${player}-c` }))).json()).toMatchObject({ verdict: 'deny', rule: 'loss_limit' });
    expect((await call('POST', '/v1/checks/deposit', deposit())).json()).toMatchObject({ kind: 'deposit', verdict: 'allow' });
  });
  it('are typed errors otherwise; what can be repeated says when', async () => {
    await call('POST', '/v1/checks/bet', bet());
    const conflict = await call('POST', '/v1/checks/bet', bet({ amount: '1' }));
    expect([conflict.statusCode, conflict.json().error.code]).toEqual([409, 'IDEMPOTENCY_CONFLICT']);
    const unknown = await call('POST', '/v1/checks/bet', bet({ betId: 'u', playerId: 'nobody' }));
    expect([unknown.statusCode, unknown.headers['retry-after'], unknown.json().error]).toMatchObject([503, '1', { code: 'RULES_UNAVAILABLE', detail: { cause: 'player_unknown', retryable: true } }]);
  });
});

describe('request bodies', () => {
  it('are strict on every route', async () => {
    const session = (await call('POST', '/v1/sessions', { playerId: player })).json().id;
    const routes: ['POST' | 'PUT', string, Record<string, unknown>][] = [
      ['POST', '/v1/checks/bet', bet()], ['POST', '/v1/checks/deposit', deposit()], ['PUT', `/v1/players/${player}/limits`, limit()], ['POST', '/v1/sessions', { playerId: player }],
      ['POST', '/v1/configs', { scope: 'player', scopeKey: player, version: 1, rules: {}, createdBy: 'ops' }],
      ['POST', '/v1/reconciliations', { playerId: player, currency: 'USD', from: '2026-06-10T00:00:00Z', to: '2026-06-11T00:00:00Z' }],
    ];
    for (const [method, url, good] of routes) {
      const bad = [{ ...good, extra: 1 }, [], ...Object.keys(good).map((k) => { const b = { ...good }; delete b[k]; return b; })];
      for (const b of bad) {
        const res = await call(method, url, b);
        expect([res.statusCode, res.json().error.code], `${url} ${JSON.stringify(b)}`).toEqual([400, 'VALIDATION']);
      }
    }
    for (const url of [`/v1/sessions/${session}/reality-check`, `/v1/sessions/${session}/end`]) expect((await call('POST', url, { x: 1 })).statusCode).toBe(400);
  });
  it('are limited to 64 KiB, and malformed JSON is a typed error', async () => {
    const large = await call('POST', '/v1/checks/bet', bet({ betId: 'x'.repeat(65 * 1024) }));
    expect([large.statusCode, large.json().error.code]).toEqual([413, 'VALIDATION']);
    const broken = await app.inject({ method: 'POST', url: '/v1/checks/bet', headers: { 'content-type': 'application/json' }, payload: '{"betId":' });
    expect([broken.statusCode, broken.json().error.code]).toEqual([400, 'VALIDATION']);
  });
});

it('limits: set, read, withdraw', async () => {
  const url = `/v1/players/${player}/limits`;
  expect((await call('PUT', url, limit())).json()).toEqual({ outcome: 'applied', currency: 'USD', kind: 'loss', period: 'day', amount: '50', pending: null });
  const raised = await call('PUT', url, limit({ amount: null }));
  expect([raised.statusCode, raised.json()]).toEqual([202, { outcome: 'pending', currency: 'USD', kind: 'loss', period: 'day', amount: '50', pending: { amount: null, applyAfter: '2026-06-11T12:00:00.000Z' } }]);
  expect((await call('GET', url)).json().limits).toHaveLength(1);
  expect((await call('DELETE', `${url}/pending?currency=USD&kind=loss&period=day&actor=player&reason=no`)).json()).toMatchObject({ outcome: 'cancelled', pending: null });
  for (const query of ['', '?currency=USD&kind=loss&period=day&actor=player', '?currency=USD&currency=EUR&kind=loss&period=day&actor=a&reason=r', '?currency=USD&kind=loss&period=day&actor=a&reason=r&x=1']) {
    expect((await call('DELETE', `${url}/pending${query}`)).statusCode, query).toBe(400);
  }
});

it('sessions: start, read, acknowledge, end', async () => {
  const started = await call('POST', '/v1/sessions', { playerId: player });
  expect(started.statusCode).toBe(201);
  const { id } = started.json();
  expect((await call('POST', '/v1/sessions', { playerId: player })).statusCode).toBe(200);
  expect((await call('GET', `/v1/players/${player}/session`)).json()).toMatchObject({ session: { id, realityCheckDue: false } });
  expect((await call('POST', `/v1/sessions/${id}/reality-check`)).statusCode).toBe(200);
  expect((await call('POST', `/v1/sessions/${id}/end`)).json().endedAt).toBe(now.toISOString());
  expect((await call('GET', `/v1/players/${player}/session`)).json()).toEqual({ session: null });
  expect((await call('POST', '/v1/sessions/nope/end')).statusCode).toBe(404);
});

it('configurations: create, repeat, effective rules', async () => {
  const config = { scope: 'player', scopeKey: player, version: 1, rules: { betMax: '7' }, createdBy: 'ops', effectiveFrom: '2026-06-10T12:00:00.000Z' };
  expect((await call('POST', '/v1/configs', config)).statusCode).toBe(201);
  expect((await call('POST', '/v1/configs', config)).statusCode).toBe(200);
  expect((await call('POST', '/v1/configs', { ...config, version: 2, effectiveFrom: '2026-06-10T11:59:59.999Z' })).statusCode).toBe(400);
  expect((await call('GET', `/v1/configs/effective?playerId=${player}&jurisdiction=MT&currency=USD`)).json()).toMatchObject({ version: `global:*@1|player:${player}@1`, rules: { betMax: '7', jurisdictionAllowed: true } });
  expect((await call('GET', '/v1/configs/effective?currency=USD')).statusCode).toBe(400);
});

it('a floor is loosened only by a request that says so', async () => {
  const floor = (version: number, betMax: string, o: object = {}) => call('POST', '/v1/configs', { scope: 'jurisdiction', scopeKey: 'SE', version, rules: { floor: { betMax } }, createdBy: 'ops', ...o });
  expect((await floor(1, '100')).statusCode).toBe(201);
  const refused = await floor(2, '200');
  expect([refused.statusCode, refused.json().error.detail]).toEqual([400, { looser: ['betMax'] }]);
  expect((await floor(2, '200', { loosenFloor: 'yes' })).statusCode).toBe(400);
  expect((await floor(2, '200', { loosenFloor: true })).statusCode).toBe(201);
});

it('reconciliation passes an outage of the ledger on as such', async () => {
  const res = await call('POST', '/v1/reconciliations', { playerId: player, currency: 'USD', from: '2026-06-10T00:00:00Z', to: '2026-06-11T00:00:00Z' });
  expect([res.statusCode, res.json().error.code]).toEqual([503, 'LEDGER_UNAVAILABLE']);
});

it('closing does not wait for a client that never sends anything', async () => {
  const other = buildRulesApp(new RulesService({ pool: db.pool, ledger, lag: async () => 0n }), { closeGraceMs: 20 });
  const url = await other.listen({ port: 0, host: '127.0.0.1' });
  const socket = connect(Number(new URL(url).port), '127.0.0.1');
  socket.on('error', () => undefined);
  await once(socket, 'connect');
  await fetch(`${url}/health`);
  await other.close();
  socket.destroy();
});

it('health is about the process, readiness about whether checks are answered', async () => {
  expect((await call('GET', '/health')).json()).toEqual({ status: 'ok' });
  expect((await call('GET', '/ready')).json()).toEqual({ ready: true, reasons: [] });
  await forceServing(db.pool, false);
  try {
    const res = await call('GET', '/ready');
    expect([res.statusCode, res.json()]).toEqual([503, { ready: false, reasons: ['not_serving'] }]);
    expect((await call('GET', '/health')).statusCode).toBe(200);
  } finally { await forceServing(db.pool); }
});

it('logs name the cause of an outage and never the free text of a request', async () => {
  logs.length = 0;
  await call('PUT', `/v1/players/${player}/limits`, limit({ reason: 'gambling-debts' }));
  await call('PUT', `/v1/players/${player}/limits`, limit({ reason: 'gambling-debts', currency: 'bad' }));
  await call('POST', '/v1/checks/bet', bet({ playerId: 'nobody' }));
  const pool = createTransportPool('postgres://postgres@127.0.0.1:1/none');
  const away = buildRulesApp(new RulesService({ pool, ledger, lag: async () => 0n }), { logger });
  const res = await away.inject({ method: 'PUT', url: `/v1/players/${player}/limits`, payload: limit({ reason: 'gambling-debts' }) });
  expect([res.statusCode, res.headers['retry-after']]).toEqual([503, '1']);
  expect(res.body).not.toContain('127.0.0.1');
  await away.close(); await pool.end();
  expect(logs.join('')).toContain('ECONNREFUSED');
  expect(logs.join('')).not.toContain('gambling-debts');
});

it('a NUL in any text is a 400, never an outage', async () => {
  const x = 'a\u0000';
  const asks: [Parameters<typeof call>[0], string, object?][] = [
    ['POST', '/v1/checks/bet', bet({ betId: x })], ['POST', '/v1/checks/bet', bet({ roundId: x })], ['POST', '/v1/checks/bet', bet({ game: x })], ['POST', '/v1/checks/deposit', deposit({ depositId: x })],
    ['PUT', `/v1/players/${player}/limits`, limit({ reason: x })], ['PUT', `/v1/players/${player}/limits`, limit({ actor: x })], ['POST', '/v1/configs', { scope: 'global', scopeKey: '*', version: 2, rules: GLOBAL_RULES, createdBy: x }],
    ['POST', '/v1/configs', { scope: 'player', scopeKey: x, version: 1, rules: {}, createdBy: 'c' }], ['GET', '/v1/players/a%00/limits'], ['GET', '/v1/players/a%00/session'], ['POST', '/v1/sessions/a%00/end'], ['POST', '/v1/sessions/a%00/reality-check'],
    ['DELETE', `/v1/players/${player}/limits/pending?currency=USD&kind=loss&period=day&actor=a&reason=a%00`],
  ];
  for (const [method, url, body] of asks) {
    const res = await call(method, url, body);
    expect([res.statusCode, res.json().error.code], `${method} ${url} ${JSON.stringify(body)}`).toEqual([400, 'VALIDATION']);
  }
});

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ErrorCode, PlatformError } from '@gp/contracts';
import type { FastifyInstance } from '@gp/http-kit';
import { COMMON_ENV, readEnv } from '@gp/service-kit';
import { Kit, ORIGIN, type Call } from '../test/kit';
import { buildGatewayInternalApp, gatewayProcess } from './index';

let k: Kit;
let me: Awaited<ReturnType<Kit['register']>>;
let other: Awaited<ReturnType<Kit['register']>>;
beforeAll(async () => { k = await Kit.create('gateway_app'); me = await k.register(); other = await k.register(); });
afterAll(async () => { await k.app.close(); await k.db.drop(); });
const last = (): Call => k.behind.calls.at(-1)!;

const BET = { betKey: 'b1', currency: 'DEMO', amount: '100', selection: { type: 'red' } };
const ACTION = { seat: 0, turn: 0, action: 'hit', actionId: 'a1' };
const DEPOSIT = { depositKey: 'd1', currency: 'DEMO', amount: '500', cardToken: 'tok_x' };
const CARD = { number: '4242424242424242', expMonth: 1, expYear: 2090, cvv: '123' };
const LIMIT = { currency: 'DEMO', kind: 'loss', period: 'day', amount: '1000' };
/** Every route that acts for a player: method, URL, body. */
const ROUTES: ['GET' | 'POST' | 'PUT' | 'DELETE', string, object?][] = [
  ['POST', '/v1/auth/logout'], ['GET', '/v1/auth/sessions'], ['DELETE', '/v1/auth/sessions/x'], ['POST', '/v1/auth/password', { currentPassword: 'a', newPassword: 'b' }],
  ['GET', '/v1/me'], ['GET', '/v1/balances'], ['GET', '/v1/statement'], ['GET', '/v1/cashier'], ['POST', '/v1/cashier/card-tokens', CARD], ['POST', '/v1/deposits', DEPOSIT], ['GET', '/v1/deposits'], ['GET', '/v1/deposits/x'],
  ['GET', '/v1/tables'], ['GET', '/v1/tables/t/round'], ['GET', '/v1/tables/t/results'], ['GET', '/v1/tables/t/rules'], ['GET', '/v1/rounds/r'], ['POST', '/v1/rounds/r/bets', BET], ['POST', '/v1/instant-rounds', { roundKey: 'k', tableId: 't' }], ['POST', '/v1/rounds/r/play', { clientSeed: 'seed' }],
  ['POST', '/v1/rounds/r/actions', ACTION], ['GET', '/v1/rounds/r/hand'], ['GET', '/v1/bets/b'], ['GET', '/v1/history'], ['GET', '/v1/limits'], ['PUT', '/v1/limits', LIMIT], ['DELETE', '/v1/limits/pending?currency=DEMO&kind=loss&period=day'], ['POST', '/v1/self-exclusion', { days: 7, confirm: true }],
  ['GET', '/v1/play-session'], ['POST', '/v1/play-session'], ['POST', '/v1/play-session/s/reality-check'], ['POST', '/v1/play-session/s/end'],
];
const PUBLIC = ['GET /v1/config', 'POST /v1/auth/register', 'POST /v1/auth/login', 'POST /v1/auth/refresh', 'POST /v1/psp/webhooks'];

describe('who is asking', () => {
  it.each(ROUTES)('%s %s needs a login, and calls nobody without one', async (method, url, body) => {
    const before = k.behind.calls.length;
    for (const token of [undefined, 'nonsense']) expect((await k.request(method, url, { ...(body ? { body } : {}), ...(token ? { token } : {}) })).status).toBe(401);
    expect(k.behind.calls).toHaveLength(before);
  });
  it('the list above is complete: every other route is one of those that are meant to be open', async () => {
    const tree = k.app.printRoutes({ commonPrefix: false });
    const found: string[] = [];
    const stack: string[] = [];
    for (const line of tree.split('\n')) {
      const m = /^((?:[│ ] {3})*)[├└]── (\S+)(?: \(([^)]+)\))?/.exec(line);
      if (!m) continue;
      const depth = m[1]!.length / 4;
      stack.length = depth;
      stack[depth] = m[2]!;
      for (const method of m[3]?.split(', ') ?? []) found.push(`${method} ${stack.join('')}`);
    }
    const pattern = (url: string) => new RegExp(`^${url.split('?')[0]!.split('/').map((s) => (/^[a-z]$/.test(s) ? '[^/]+' : s)).join('/')}$`);
    const unlisted = found.filter((f) => !PUBLIC.includes(f) && !ROUTES.some(([method, url]) => f.startsWith(`${method} `) && pattern(url).test(f.slice(method.length + 1))));
    expect(found.length).toBe(ROUTES.length + PUBLIC.length);
    expect(unlisted.filter((f) => !/^\S+ \/v1\/auth\/sessions\/:sessionId$/.test(f))).toEqual([]);
  });
});

describe('a player acts only for themselves', () => {
  it('every call that carries a player carries the one of the session', async () => {
    k.behind.answers.set('rules GET', () => ({ session: { id: 's' } }));
    k.behind.answers.set('wallet GET /v1/currencies', () => ({ currencies: [{ code: 'DEMO', kind: 'real', exponent: 2, active: true }, { code: 'OLD', kind: 'real', exponent: 2, active: false }] }));
    k.behind.answers.set('ledger GET', () => ({ entries: [], next: null }));
    k.behind.calls.length = 0;
    for (const [method, url, body] of ROUTES.filter(([, u]) => !u.startsWith('/v1/auth/'))) {
      const n = k.behind.calls.length;
      const r = await k.request(method, url, { token: me.token, ...(body ? { body } : {}) });
      expect(r.status, `${method} ${url} ${JSON.stringify(r.body)}`).toBeLessThan(300);
      expect(k.behind.calls.length, url).toBeGreaterThan(n);
    }
    const text = JSON.stringify(k.behind.calls);
    expect(text).toContain(me.playerId);
    for (const c of k.behind.calls) {
      const named = [/\/players\/([^/]+)/.exec(c.path)?.[1], c.body?.playerId].filter(Boolean);
      for (const id of named) expect(id, JSON.stringify(c)).toBe(me.playerId);
    }
  });
  it.each([['POST', '/v1/deposits', DEPOSIT], ['POST', '/v1/rounds/r/bets', BET], ['PUT', '/v1/limits', LIMIT], ['POST', '/v1/self-exclusion', { days: 7, confirm: true }], ['POST', '/v1/cashier/card-tokens', CARD], ['POST', '/v1/instant-rounds', { roundKey: 'k', tableId: 't' }], ['POST', '/v1/rounds/r/play', { clientSeed: 's' }], ['POST', '/v1/rounds/r/actions', ACTION], ['POST', '/v1/play-session', {}]] as const)('%s %s with the id of somebody else is refused', async (method, url, body) => {
    const n = k.behind.calls.length;
    for (const extra of [{ playerId: other.playerId }, { actor: 'ops' }]) expect((await k.request(method, url, { token: me.token, body: { ...body, ...extra } })).status).toBe(400);
    expect(k.behind.calls).toHaveLength(n);
  });
  it('an id in a query is refused, and one in a path stays an id', async () => {
    for (const url of [`/v1/history?playerId=${other.playerId}`, `/v1/statement?playerId=${other.playerId}`, `/v1/limits/pending?currency=DEMO&kind=loss&period=day&playerId=${other.playerId}`]) {
      expect((await k.request(url.includes('pending') ? 'DELETE' : 'GET', url, { token: me.token })).status, url).toBe(400);
    }
    const evil = encodeURIComponent(`../../${other.playerId}/deposits`);
    await k.request('GET', `/v1/deposits/${evil}`, { token: me.token });
    expect(last().path).toBe(`/v1/players/${me.playerId}/deposits/${evil}`);
    expect((await k.request('GET', '/v1/deposits/%2e%2e', { token: me.token })).status).toBeGreaterThanOrEqual(400);
  });
  it('a round is asked for with the player who wants to see it', async () => {
    await k.request('GET', '/v1/rounds/r1', { token: me.token });
    expect(last()).toMatchObject({ service: 'rgs', method: 'GET', path: `/v1/players/${me.playerId}/rounds/r1` });
  });
  it('the rules of a round are asked for with the player who wants to see them', async () => {
    await k.request('GET', '/v1/tables/t/rules', { token: me.token });
    expect(last()).toEqual({ service: 'rgs', method: 'GET', path: '/v1/tables/t/rules' });
    await k.request('GET', '/v1/tables/t/rules?roundId=r1', { token: me.token });
    expect(last()).toEqual({ service: 'rgs', method: 'GET', path: '/v1/tables/t/rules', query: { roundId: 'r1', playerId: me.playerId } });
    for (const q of [`roundId=r1&playerId=${other.playerId}`, 'round=r1', 'roundId=']) expect((await k.request('GET', `/v1/tables/t/rules?${q}`, { token: me.token })).status, q).toBe(400);
  });
  it('the play session of another player cannot be confirmed or ended', async () => {
    k.behind.answers.set('rules GET', () => ({ session: { id: 'mine' } }));
    const n = () => k.behind.calls.filter((c) => c.method === 'POST' && c.path.startsWith('/v1/sessions/')).length;
    const before = n();
    for (const what of ['reality-check', 'end']) expect((await k.request('POST', `/v1/play-session/theirs/${what}`, { token: me.token })).status).toBe(404);
    expect(n()).toBe(before);
    expect((await k.request('POST', '/v1/play-session/mine/reality-check', { token: me.token })).status).toBe(200);
    k.behind.answers.set('rules GET', () => ({ session: null }));
    expect((await k.request('POST', '/v1/play-session/mine/end', { token: me.token })).status).toBe(404);
  });
});

describe('requests', () => {
  it('money is text in minor units, bodies are strict and small', async () => {
    const bad: [string, object][] = [
      ['/v1/deposits', { ...DEPOSIT, amount: 500 }], ['/v1/deposits', { ...DEPOSIT, amount: '0' }], ['/v1/deposits', { ...DEPOSIT, amount: '-5' }], ['/v1/deposits', { ...DEPOSIT, amount: '5.5' }], ['/v1/deposits', { ...DEPOSIT, currency: 'demo' }],
      ['/v1/rounds/r/bets', { ...BET, amount: '1e3' }], ['/v1/rounds/r/bets', { ...BET, payout: '9' }], ...[{ seat: -1 }, { seat: '0' }, { turn: 0.5 }, { action: 'Hit!' }, { actionId: '#1' }, { stake: '100' }].map((o): [string, object] => ['/v1/rounds/r/actions', { ...ACTION, ...o }]), ['/v1/self-exclusion', { days: 3, confirm: true }], ['/v1/self-exclusion', { days: 7 }],
    ];
    for (const [url, body] of bad) expect((await k.request('POST', url, { token: me.token, body })).status, JSON.stringify(body)).toBe(400);
    expect((await k.request('POST', '/v1/deposits', { token: me.token, body: { ...DEPOSIT, depositKey: 'x'.repeat(70_000) } })).status).toBe(413);
  });
  it('card details that do not fit are not repeated', async () => {
    const r = await k.request('POST', '/v1/cashier/card-tokens', { token: me.token, body: { ...CARD, number: 4242424242424242, holder: 'A Name' } });
    expect(r).toMatchObject({ status: 400, body: { error: { detail: { reason: 'card_details' } } } });
    expect(JSON.stringify(r.body)).not.toMatch(/4242|Name/);
  });
  it('the statement shows no internals', async () => {
    k.behind.answers.set('ledger GET', () => ({ entries: [{ id: 'e', seq: 7, client: 'backoffice', idempotencyKey: 'adjustment:1', kind: 'adjustment', ref: null, currency: 'DEMO', createdAt: 'now', cash: '5', reserved: '0', bonus: '0' }], next: '7' }));
    expect((await k.request('GET', '/v1/statement', { token: me.token })).body).toEqual({ entries: [{ id: 'e', kind: 'adjustment', ref: null, currency: 'DEMO', createdAt: 'now', cash: '5', reserved: '0' }], next: '7' });
  });
  it('refusals of a service arrive with their status', async () => {
    k.behind.answers.set('rgs POST /v1/rounds/closed', () => { throw new PlatformError(ErrorCode.INVALID_STATE, 'betting is closed', { reason: 'betting_closed' }); });
    expect(await k.request('POST', '/v1/rounds/closed/bets', { token: me.token, body: BET })).toMatchObject({ status: 409, body: { error: { code: 'INVALID_STATE', detail: { reason: 'betting_closed' } } } });
  });
  it('the exclusion is counted from the time of the database', async () => {
    await k.request('POST', '/v1/self-exclusion', { token: me.token, body: { days: 7, confirm: true } });
    expect(last().path).toBe(`/v1/players/${me.playerId}/self-exclusion`);
    expect(Math.abs(Date.parse(last().body.until) - Date.now() - 7 * 86_400_000 - 60_000)).toBeLessThan(5_000);
  });
  it('the notification of the provider is passed on exactly as it was signed', async () => {
    const payload = '{"id" : "evt_1",  "x":1}';
    const r = await k.app.inject({ method: 'POST', url: '/v1/psp/webhooks', headers: { 'content-type': 'application/json', 'x-psp-signature': 't=1,v1=ab' }, payload });
    expect(r.statusCode).toBe(200);
    expect(last()).toMatchObject({ service: 'cashier', path: '/v1/webhooks', body: { payload, signature: 't=1,v1=ab' } });
    expect((await k.app.inject({ method: 'POST', url: '/v1/psp/webhooks', payload: 'x' })).statusCode).toBe(401);
  });
});

describe('browsers', () => {
  it('pages of other sites get nothing, ours may ask', async () => {
    const evil = await k.request('GET', '/v1/config', { headers: { origin: 'https://evil.example' } });
    expect(evil.status).toBe(403);
    expect(evil.headers['access-control-allow-origin']).toBeUndefined();
    for (const o of ['null', 'https://play.example.com.evil.example', 'http://play.example.com', `${ORIGIN}:444`]) expect((await k.request('GET', '/v1/config', { headers: { origin: o } })).status, o).toBe(403);
    const ours = await k.request('OPTIONS', '/v1/deposits', { headers: { origin: ORIGIN, 'access-control-request-method': 'POST' } });
    expect(ours.status).toBe(204);
    expect(ours.headers).toMatchObject({ 'access-control-allow-origin': ORIGIN, 'access-control-allow-credentials': 'true', 'access-control-allow-headers': 'authorization, content-type' });
  });
  it('every answer has the headers that keep it out of trouble, errors too', async () => {
    for (const url of ['/v1/config', '/v1/me', '/nowhere']) {
      expect((await k.request('GET', url)).headers, url).toMatchObject({ 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; frame-ancestors 'none'", 'strict-transport-security': expect.any(String) });
    }
  });
  it('without TLS, which only development allows, the cookie has another name and says so', async () => {
    const app = k.newApp({ secureCookies: false, cookiePath: '/api/v1/auth' });
    const r = await k.login(me.username, undefined, app);
    expect(r.cookie).toMatch(/^gp_refresh=[\w-]{43}; Path=\/api\/v1\/auth; .*HttpOnly; SameSite=Strict$/);
    await app.close();
  });
});

describe('how often', () => {
  const status = async (app: FastifyInstance, n: number, url: string, o = {}) => { const s = []; for (let i = 0; i < n; i++) s.push((await k.request('GET', url, { app, ...o })).status); return s; };
  it('per address, and an address cannot be made up', async () => {
    const app = k.newApp({ limits: { address: { capacity: 3, perSecond: 0.001 } } });
    expect(await status(app, 4, '/v1/config')).toEqual([200, 200, 200, 429]);
    expect((await k.request('GET', '/v1/config', { app, headers: { 'x-forwarded-for': '1.2.3.4' } })).status).toBe(429);
    await app.close();
    const behind = k.newApp({ limits: { address: { capacity: 1, perSecond: 0.001 } } }, k.accounts, { trustedProxies: 1 });
    const via = async (xff: string) => (await k.request('GET', '/v1/config', { app: behind, headers: { 'x-forwarded-for': xff } })).status;
    expect([await via('1.1.1.1'), await via('2.2.2.2'), await via('9.9.9.9, 2.2.2.2')]).toEqual([200, 200, 429]); // only the last hop is ours
    await behind.close();
  });
  it('logins and changes have limits of their own', async () => {
    const app = k.newApp({ limits: { ...{ address: { capacity: 1e6, perSecond: 1e6 } }, login: { capacity: 2, perSecond: 0.001 }, money: { capacity: 2, perSecond: 0.001 } } });
    const s = [];
    for (let i = 0; i < 3; i++) s.push((await k.login('nobody.here', 'x', app)).status);
    expect(s).toEqual([401, 401, 429]);
    const d = [];
    for (let i = 0; i < 3; i++) d.push((await k.request('POST', '/v1/deposits', { app, token: me.token, body: DEPOSIT })).status);
    expect(d).toEqual([201, 201, 429]);
    expect((await k.request('GET', '/v1/tables', { app, token: me.token })).status).toBe(200);
    expect((await k.request('POST', '/v1/deposits', { app, token: other.token, body: DEPOSIT })).status).toBe(201);
    await app.close();
  });
});

it('the listener for the back office finds accounts', async () => {
  const app = buildGatewayInternalApp(k.accounts);
  expect((await app.inject(`/v1/accounts?q=${me.username}`)).json().accounts[0]).toMatchObject({ playerId: me.playerId });
  expect((await app.inject(`/v1/accounts/${me.playerId}`)).json().account).toMatchObject({ username: me.username, email: `${me.username}@example.com` });
  expect((await app.inject('/v1/accounts/nobody')).json()).toEqual({ account: null });
  expect((await app.inject('/v1/accounts')).statusCode).toBe(400);
  await app.close();
});

describe('configuration in production', () => {
  const env = {
    NODE_ENV: 'production', PORT: '0', INTERNAL_PORT: '0', DATABASE_URL: 'postgres://x', KAFKA_BROKERS: 'x:1', ...Object.fromEntries(['PLAYER', 'WALLET', 'LEDGER', 'RULES', 'RGS', 'CASHIER'].map((s) => [`${s}_URL`, 'http://x'])),
    PLAYER_JWT_KEY: 'x', ALLOWED_ORIGINS: ORIGIN, ADDRESS_PEPPER: 'x'.repeat(32), JURISDICTIONS: 'MT',
  };
  const check = (o: object) => () => gatewayProcess.check!(readEnv({ ...COMMON_ENV, ...gatewayProcess.env }, { ...env, ...o }) as never);
  it.each([[{ COOKIE_SECURE: 'false' }, 'COOKIE_SECURE'], [{ ALLOWED_ORIGINS: 'http://play.example.com' }, 'https'], [{ ALLOWED_ORIGINS: '*' }, 'ALLOWED_ORIGINS'], [{ ALLOWED_ORIGINS: `${ORIGIN}/` }, 'ALLOWED_ORIGINS'], [{ ALLOWED_ORIGINS: '' }, 'ALLOWED_ORIGINS'], [{ SCRYPT_LOG_N: '14' }, 'SCRYPT_LOG_N'], [{ JURISDICTIONS: 'Malta' }, 'JURISDICTIONS'], [{ ADDRESS_PEPPER: 'short' }, 'ADDRESS_PEPPER']])('%j does not start', (o, says) => { expect(check(o)).toThrow(says); });
  it('is fine otherwise', () => { expect(check({})).not.toThrow(); });
});

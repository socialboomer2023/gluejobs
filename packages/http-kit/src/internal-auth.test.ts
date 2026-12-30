import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, createServiceIdentity, generateServiceKey, internalAuth, SERVICE_TOKEN_HEADER, SERVICE_TOKEN_TTL_MS } from './index';

const keys = Object.fromEntries(['wallet', 'gateway', 'rogue'].map((n) => [n, generateServiceKey()])) as Record<string, { privateKey: string; publicKey: string }>;
const known = { wallet: keys.wallet!.publicKey, gateway: keys.gateway!.publicKey };
const T0 = Date.parse('2026-01-01T00:00:00Z');
let now = T0;
const clock = () => now;
const identity = (name: string, key = name) => createServiceIdentity(name, keys[key]!.privateKey, clock);

const build = () => {
  const app = createApp({ auth: internalAuth({ audience: 'ledger', publicKeys: known, allow: { wallet: ['POST /v1/entries', 'GET /v1/entries/:id'], gateway: ['GET /v1/entries/:id'], unkeyed: ['GET /v1/entries/:id'] }, now: clock }) });
  app.post('/v1/entries', async (req) => ({ caller: req.caller }));
  app.get('/v1/entries/:id', async (req) => ({ caller: req.caller }));
  app.get('/v1/secret', async () => ({ secret: true }));
  app.get('/health', async () => ({ status: 'ok' }));
  app.get('/ready', async () => ({ ready: true }));
  return app;
};
const ask = async (headers: Record<string, string>, url = '/v1/entries/1', method: 'GET' | 'POST' = 'GET') => {
  const r = await build().inject({ method, url, headers });
  return { status: r.statusCode, body: r.json() };
};
const token = (h: Record<string, string>) => h[SERVICE_TOKEN_HEADER]!;

afterEach(() => { now = T0; vi.unstubAllEnvs(); });

describe('internal authentication', () => {
  it('lets a known caller through on its routes and says who it is', async () => {
    const h = identity('wallet').headersFor('ledger')();
    expect(await ask(h, '/v1/entries', 'POST')).toEqual({ status: 200, body: { caller: 'wallet' } });
    expect(await ask(h)).toEqual({ status: 200, body: { caller: 'wallet' } });
  });

  it('refuses a caller on a route that is not on its list', async () => {
    const h = identity('gateway').headersFor('ledger')();
    expect((await ask(h)).status).toBe(200);
    expect(await ask(h, '/v1/entries', 'POST')).toMatchObject({ status: 403, body: { error: { code: 'FORBIDDEN' } } });
    expect((await ask(identity('wallet').headersFor('ledger')(), '/v1/secret')).status).toBe(403);
  });

  it('answers 404 for a route that does not exist, but only to a caller it knows', async () => {
    expect((await ask(identity('wallet').headersFor('ledger')(), '/nowhere')).status).toBe(404);
    expect((await ask({}, '/nowhere')).status).toBe(401);
  });

  const good = () => token(identity('wallet').headersFor('ledger')());
  const parts = () => good().split('.') as [string, string];
  const payload = (over: object) => Buffer.from(JSON.stringify({ iss: 'wallet', aud: 'ledger', iat: T0, exp: T0 + 60_000, ...over })).toString('base64url');
  const cases: Record<string, () => string | undefined> = {
    'no token': () => undefined,
    'an empty token': () => '',
    'text that is no token': () => 'abc',
    'three parts': () => `${good()}.x`,
    'another audience': () => token(identity('wallet').headersFor('rng')()),
    'a changed payload': () => `${payload({ iss: 'gateway' })}.${parts()[1]}`,
    'a longer life': () => `${payload({ exp: T0 + 9e9 })}.${parts()[1]}`,
    'a cut signature': () => good().slice(0, -4),
    'no signature': () => `${parts()[0]}.`,
    'the key of another service': () => token(identity('wallet', 'gateway').headersFor('ledger')()),
    'an unknown issuer': () => token(identity('rogue').headersFor('ledger')()),
    'an issuer that is a property of every object': () => token(createServiceIdentity('constructor', keys.rogue!.privateKey, clock).headersFor('ledger')()),
    'an issuer with rights and without a key': () => token(createServiceIdentity('unkeyed', keys.rogue!.privateKey, clock).headersFor('ledger')()),
    'an HMAC with the public key as secret': () => `${parts()[0]}.${createHmac('sha256', known.wallet).update(parts()[0]).digest('base64url')}`,
  };
  it.each(Object.keys(cases))('refuses %s', async (name) => {
    const t = cases[name]!();
    const r = await ask(t === undefined ? {} : { [SERVICE_TOKEN_HEADER]: t });
    expect(r).toMatchObject({ status: 401, body: { error: { code: 'UNAUTHENTICATED', detail: {} } } });
  });

  it('refuses a token before and after its time, with a little room for clocks that differ', async () => {
    const h = identity('wallet').headersFor('ledger')();
    now = T0 + SERVICE_TOKEN_TTL_MS + 29_000;
    expect((await ask(h)).status).toBe(200);
    now = T0 + SERVICE_TOKEN_TTL_MS + 31_000;
    expect((await ask(h)).status).toBe(401);
    now = T0 - 31_000;
    expect((await ask(h)).status).toBe(401);
  });

  it('refuses a token that was issued for longer than allowed, even with a good signature', async () => {
    const { sign, createPrivateKey } = await import('node:crypto');
    const p = payload({ exp: T0 + 3_600_000 });
    const s = sign(null, Buffer.from(p), createPrivateKey({ key: Buffer.from(keys.wallet!.privateKey, 'base64'), format: 'der', type: 'pkcs8' })).toString('base64url');
    expect((await ask({ [SERVICE_TOKEN_HEADER]: `${p}.${s}` })).status).toBe(401);
  });

  it('makes a new token before the old one runs out', () => {
    const headers = identity('wallet').headersFor('ledger');
    const first = token(headers());
    now = T0 + 10_000;
    expect(token(headers())).toBe(first);
    now = T0 + SERVICE_TOKEN_TTL_MS - 5_000;
    expect(token(headers())).not.toBe(first);
  });

  it('keeps health and readiness open, and nothing that looks like them', async () => {
    expect((await ask({}, '/health')).status).toBe(200);
    expect((await ask({}, '/ready')).status).toBe(200);
    expect((await ask({}, '/health', 'POST')).status).toBe(401);
    expect((await ask({}, '/ready/../v1/secret')).status).toBe(401);
  });

  it('checks before it reads the body', async () => {
    const r = await build().inject({ method: 'POST', url: '/v1/entries', headers: { 'content-type': 'application/json' }, payload: '{broken' });
    expect(r.statusCode).toBe(401);
  });

  it('refuses keys that are not Ed25519, and a list for a caller nobody can be', async () => {
    const { generateKeyPairSync } = await import('node:crypto');
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
    expect(() => createServiceIdentity('x', rsa.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64'))).toThrow('Ed25519');
    expect(() => internalAuth({ audience: 'x', publicKeys: { a: rsa.publicKey.export({ format: 'der', type: 'spki' }).toString('base64') }, allow: {} })).toThrow('Ed25519');
    expect(() => createServiceIdentity('x', 'garbage')).toThrow('Ed25519');
  });
});

describe('an app must decide about authentication', () => {
  it.each(['production', 'staging', 'Development', '', undefined])('NODE_ENV %s: not without a decision', (env) => {
    vi.stubEnv('NODE_ENV', env);
    expect(() => createApp()).toThrow('auth');
    expect(() => createApp({ auth: 'off' })).toThrow('auth');
    expect(() => createApp({ auth: 'public' })).not.toThrow();
    expect(() => createApp({ auth: internalAuth({ audience: 'x', publicKeys: {}, allow: {} }) })).not.toThrow();
  });
  it.each(['test', 'development'])('NODE_ENV %s: open for tests', (env) => {
    vi.stubEnv('NODE_ENV', env);
    expect(() => createApp()).not.toThrow();
    expect(() => createApp({ auth: 'off' })).not.toThrow();
  });
});

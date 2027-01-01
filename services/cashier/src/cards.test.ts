import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PassThrough } from 'node:stream';
import { createHmac } from 'node:crypto';
import { createLogger, loggerOptions } from '@gp/service-kit';
import { Kit, CARD, details } from '../test/kit';
import { SandboxProvider, TEST_CARDS, WEBHOOK_TOLERANCE_MS, Webhooks, buildCashierApp, cashierProcess, passesLuhn, signWebhook } from './index';
import type { FastifyInstance } from '@gp/http-kit';
import { ConfigError, readEnv, COMMON_ENV } from '@gp/service-kit';

const SECRET = 'webhook-secret-of-at-least-32-characters';
let k: Kit;
let app: FastifyInstance;
let webhooks: Webhooks;
const log: string[] = [];
beforeAll(async () => {
  k = await Kit.create('cashier_cards');
  const stream = new PassThrough();
  stream.on('data', (d) => log.push(String(d)));
  webhooks = new Webhooks({ pool: k.db.pool, secret: SECRET, provider: 'sandbox', deposits: k.deposits });
  app = buildCashierApp({ deposits: k.deposits, vault: k.sandbox, webhooks, mode: 'sandbox', wallet: k.books.wallet, currencies: new Map([['DEMO', { provider: 'sandbox', min: 100n, max: 100_000n }]]) }, { logger: loggerOptions('cashier', 'debug', stream) as never });
});
afterAll(async () => { await app.close(); await k.db.drop(); });
const post = async (url: string, payload: unknown) => { const r = await app.inject({ method: 'POST', url, payload: payload as object }); return { status: r.statusCode, body: r.json(), text: r.body }; };
const tokenize = (card: object) => post('/v1/card-tokens', { playerId: 'p1', ...details(CARD.approve), ...card });

/** Real-looking numbers: valid check digit, of the ranges that banks use, and not on the list. */
const REAL_LOOKING = ['4111111111111111', '4532015112830366', '5425233430109903', '378282246310005', '6011111111111117', '4242424242424259'];

describe('cards', () => {
  it('the test cards are well formed, and the check digit is checked', () => {
    for (const c of TEST_CARDS) expect(passesLuhn(c.number), c.number).toBe(true);
    for (const n of REAL_LOOKING) expect(passesLuhn(n), n).toBe(true);
    expect(passesLuhn('4242424242424243')).toBe(false);
  });
  it('a test card becomes a token that shows only what may be shown', async () => {
    const r = await tokenize({});
    expect(r.status).toBe(201);
    expect(r.body).toEqual({ token: expect.stringMatching(/^tok_[\w-]{32}$/), card: { brand: 'visa', last4: '4242', expMonth: 12, expYear: 2090 } });
  });
  it.each(REAL_LOOKING)('%s could be a real card: refused with a clear message, and not repeated', async (number) => {
    const r = await tokenize({ number });
    expect(r).toMatchObject({ status: 400, body: { error: { code: 'VALIDATION', detail: { reason: 'not_a_test_card' } } } });
    expect(r.body.error.message).toContain('test cards');
    expect(r.text).not.toContain(number.slice(0, 8));
  });
  it.each([
    [{ number: '4242424242424243' }, 'card_number'], [{ number: '' }, 'card_number'], [{ number: '4242' }, 'card_number'], [{ number: '4242424242424242x' }, 'card_number'], [{ number: 4242424242424242 }, 'card_details'],
    [{ cvv: '12' }, 'cvv'], [{ cvv: '1234' }, 'cvv'], [{ cvv: 'abc' }, 'cvv'], [{ cvv: undefined }, 'card_details'], [{ expMonth: 13 }, 'expiry'], [{ expMonth: 0 }, 'expiry'], [{ expYear: 2020 }, 'expiry'], [{ expMonth: 1.5 }, 'expiry'],
    [{ holder: 'secret name' }, 'card_details'],
  ])('refuses %j', async (change, reason) => {
    const r = await tokenize(change);
    expect(r).toMatchObject({ status: 400, body: { error: { detail: { reason } } } });
    expect(Object.keys(r.body.error.detail)).toEqual(['reason']);
  });
  it('a card is good to the end of its month', async () => {
    const now = new Date();
    expect((await tokenize({ expMonth: now.getUTCMonth() + 1, expYear: now.getUTCFullYear() })).status).toBe(201);
    const before = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
    expect((await tokenize({ expMonth: before.getUTCMonth() + 1, expYear: before.getUTCFullYear() })).status).toBe(400);
  });

  it('neither number nor security code is in the database, the log or an answer', async () => {
    const cvv = '731';
    for (const number of [...TEST_CARDS.map((c) => c.number), ...REAL_LOOKING]) {
      const t = await tokenize({ number, cvv });
      if (t.status === 201) await post('/v1/deposits', { playerId: 'p1', depositKey: k.id('key'), currency: 'DEMO', amount: '500', cardToken: t.body.token });
      await k.settle();
    }
    const tables = (await k.query(`select table_name as t from information_schema.tables where table_schema = 'public'`)).map((r) => r.t);
    expect(tables).toContain('sandbox_cards');
    let dump = '';
    for (const t of tables) dump += JSON.stringify(await k.query(`select * from "${t}"`));
    expect(dump.length).toBeGreaterThan(5_000);
    expect(log.length).toBeGreaterThan(10);
    for (const [where, text] of [['database', dump], ['log', log.join('')]] as const) {
      for (const number of [...TEST_CARDS.map((c) => c.number), ...REAL_LOOKING]) {
        // A form counts only as a token of its own: the same twelve digits inside a longer number (a timing, an id) are no card number.
        for (const form of [number, number.slice(0, 12), number.replace(/(.{4})(?=.)/g, '$1 ')]) expect(new RegExp(`(?<![\\d.])${form}(?!\\d)`).test(text), `${form} in the ${where}`).toBe(false);
      }
      expect(/"(cvv|cvc)"|"731"/i.test(text), where).toBe(false);
    }
    const columns = (await k.query(`select column_name as c from information_schema.columns where table_schema = 'public'`)).map((r) => r.c).join(' ');
    expect(columns).not.toMatch(/pan|cvv|cvc|card_number/);
  });
});

describe('the sandbox stays in development', () => {
  it('neither provider nor vault start in production, whichever way that is said', () => {
    const o = { pool: k.db.pool, paymentsMode: 'sandbox', nodeEnv: 'test' };
    expect(() => new SandboxProvider(o)).not.toThrow();
    for (const nodeEnv of ['production', 'staging', 'Test', '']) expect(() => new SandboxProvider({ ...o, nodeEnv }), nodeEnv).toThrow(ConfigError);
    for (const paymentsMode of ['none', 'live', '']) expect(() => new SandboxProvider({ ...o, paymentsMode }), paymentsMode).toThrow(ConfigError);
    vi.stubEnv('NODE_ENV', 'production');
    expect(() => new SandboxProvider(o)).toThrow('production');
    vi.unstubAllEnvs();
  });
  it('the service refuses the configuration, and without a provider takes no deposits', async () => {
    const env = { PORT: '0', DATABASE_URL: k.db.url, LEDGER_URL: 'http://x', RULES_URL: 'http://x', WALLET_URL: 'http://x', KAFKA_BROKERS: 'x:1' };
    const check = (e: object) => cashierProcess.check!(readEnv({ ...COMMON_ENV, ...cashierProcess.env }, { ...env, ...e }) as never);
    expect(() => check({ NODE_ENV: 'production', PAYMENTS_MODE: 'sandbox' })).toThrow('PAYMENTS_MODE');
    expect(() => check({ PAYMENTS_MODE: 'sandbox' })).toThrow('PAYMENTS_MODE');
    expect(() => check({ NODE_ENV: 'production' })).not.toThrow();
    expect(() => check({ NODE_ENV: 'development', PAYMENTS_MODE: 'sandbox' })).not.toThrow();
    const closed = buildCashierApp({ deposits: k.cashier({ provider: null }), vault: null, webhooks: null, mode: 'none', wallet: k.books.wallet, currencies: new Map([['DEMO', { provider: 'sandbox', min: 1n, max: 2n }]]) });
    expect((await closed.inject('/v1/config')).json()).toEqual({ mode: 'none', currencies: [], testCards: [] });
    for (const [url, payload] of [['/v1/card-tokens', { playerId: 'p1', ...details(CARD.approve) }], ['/v1/deposits', { playerId: 'p1', depositKey: 'k', currency: 'DEMO', amount: '1', cardToken: 'tok_0123456789' }], ['/v1/webhooks', { payload: '{}', signature: 'x' }]] as const) {
      const r = await closed.inject({ method: 'POST', url, payload });
      expect([r.statusCode, r.json().error.code], url).toEqual([503, 'PAYMENTS_UNAVAILABLE']);
    }
    await closed.close();
  });
  it('gives one refund per charge, of the whole amount', async () => {
    const token = await k.token('p2');
    const c = await k.sandbox.charge({ key: 'charge:x', playerId: 'p2', token, amount: 500n, currency: 'DEMO' });
    if (c.status !== 'succeeded') throw new Error(c.status);
    expect(await k.sandbox.refund({ key: 'r1', chargeRef: c.ref, amount: 501n })).toEqual({ status: 'refused' });
    expect(await k.sandbox.refund({ key: 'r1', chargeRef: c.ref, amount: 500n })).toEqual({ status: 'succeeded' });
    expect(await k.sandbox.refund({ key: 'r1', chargeRef: c.ref, amount: 500n })).toEqual({ status: 'succeeded' });
    expect(await k.sandbox.refund({ key: 'r2', chargeRef: c.ref, amount: 500n })).toEqual({ status: 'refused' });
    await expect(k.sandbox.charge({ key: 'charge:x', playerId: 'p2', token, amount: 501n, currency: 'DEMO' })).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    expect(await k.sandbox.charge({ key: 'charge:y', playerId: 'p3', token, amount: 5n, currency: 'DEMO' })).toEqual({ status: 'declined', code: 'unknown_card' });
  });
});

describe('notifications of the provider', () => {
  const now = () => Date.now() + k.skewMs;
  let n = 0;
  const event = (chargeKey: string, id = `evt_${++n}`) => JSON.stringify({ id, type: 'charge.succeeded', chargeKey });
  const send = (payload: string, signature = signWebhook(SECRET, payload, now())) => post('/v1/webhooks', { payload, signature });

  it('wakes the deposit, which asks the provider itself', async () => {
    const q = await k.request(CARD.processing);
    const slow = k.cashierWith({ pendingPollMs: 3_600_000, expireMs: 86_400_000 });
    const d = await slow.create(q);
    k.skewMs += 6_000;
    expect(await slow.runDue(100)).toBe(0);
    const p = event(`charge:${d.depositId}`);
    expect((await send(p)).body).toEqual({ received: true, duplicate: false });
    expect(await slow.runDue(100)).toBe(1);
    expect((await k.deposits.get(q.playerId, d.depositId)).state).toBe('CREDITED');
    expect((await send(p)).body).toEqual({ received: true, duplicate: true });
  });
  it('makes no work a second time', async () => {
    const slow = k.cashierWith({ pendingPollMs: 3_600_000, expireMs: 86_400_000 });
    const d = await slow.create(await k.request(CARD.processing));
    const p = event(`charge:${d.depositId}`);
    await send(p);
    expect(await slow.runDue(100)).toBe(1); // still not decided
    expect((await send(p)).body.duplicate).toBe(true);
    expect(await slow.runDue(100)).toBe(0);
    await k.settle(slow);
  });
  it('is not believed: a lie about success credits nobody', async () => {
    const d = await k.deposits.create(await k.request(CARD.declined));
    expect((await send(event(`charge:${d.depositId}`))).status).toBe(200);
    await k.settle();
    expect((await k.deposits.get(d.playerId, d.depositId)).state).toBe('DECLINED');
    expect(k.books.balance(d.playerId)).toBe(0n);
  });
  it('refuses a wrong, changed, missing, old or future signature', async () => {
    const p = event('charge:none');
    const good = signWebhook(SECRET, p, now());
    const t = Math.floor(now() / 1000);
    const cases = {
      'another secret': signWebhook('x'.repeat(40), p, now()), 'another body': signWebhook(SECRET, `${p} `, now()), none: '', 'no time': good.replace(/^t=\d+,/, ''), 'changed time': good.replace(/^t=\d+/, `t=${t - 1}`),
      'body alone': `t=${t},v1=${createHmac('sha256', SECRET).update(p).digest('hex')}`, old: signWebhook(SECRET, p, now() - WEBHOOK_TOLERANCE_MS - 2_000), future: signWebhook(SECRET, p, now() + WEBHOOK_TOLERANCE_MS + 2_000),
    };
    for (const [name, s] of Object.entries(cases)) expect((await send(p, s)).status, name).toBe(401);
    expect((await send(p, good)).status).toBe(200);
  });
  it('refuses what it does not understand, and ignores what is about something else', async () => {
    for (const p of ['nonsense', '[]', '{}', '{"id":"a b","type":"x","chargeKey":"y"}']) expect((await send(p)).status, p).toBe(400);
    for (const key of ['other', 'charge:', "charge:'; drop table deposits", 'charge:00000000-0000-4000-8000-000000000000']) expect((await send(event(key))).status, key).toBe(200);
  });
});

it('the HTTP API is strict', async () => {
  const q = { playerId: 'p1', depositKey: 'k', currency: 'DEMO', amount: '500', cardToken: 'tok_0123456789' };
  for (const bad of [{ ...q, state: 'CREDITED' }, { ...q, amount: 500 }, { ...q, amount: '-5' }, { ...q, amount: '5.0' }, { ...q, playerId: 'a b' }, {}, []]) expect((await post('/v1/deposits', bad)).status, JSON.stringify(bad)).toBe(400);
  expect((await app.inject('/v1/players/p1/deposits/nothing')).statusCode).toBe(404);
  expect((await post('/v1/deposits', { ...q, depositKey: 'x'.repeat(70_000) })).status).toBe(413);
  expect(createLogger('x', 'silent')).toBeDefined();
});

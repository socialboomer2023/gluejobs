import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildWalletApp } from './app';
import { createPool } from '@gp/db';
import { ErrorCode, PlatformError, type RulesClient } from '@gp/contracts';
import { allowAllRulesForTests } from './testing';
import { Wallet } from './wallet';
import { startHarness, type Harness } from './testkit';

let h: Harness;
let app: ReturnType<typeof buildWalletApp>;
beforeAll(async () => { h = await startHarness(); app = buildWalletApp(h.wallet); });
afterAll(async () => { await app.close(); await h.stop(); });

const post = (url: string, payload: unknown) => app.inject({ method: 'POST', url, payload: payload as object });

describe('wallet HTTP', () => {
  it('runs deposit, reserve, settle and balance end to end', async () => {
    expect((await post('/v1/deposits', { playerId: 'w1', currency: 'USD', amount: '1000', idempotencyKey: 'd1' })).statusCode).toBe(201);
    expect((await post('/v1/deposits', { playerId: 'w1', currency: 'USD', amount: '1000', idempotencyKey: 'd1' })).statusCode).toBe(200);
    const reserved = await post('/v1/reservations', { betId: 'b1', roundId: 'r1', playerId: 'w1', currency: 'USD', amount: '100' });
    expect(reserved.statusCode).toBe(201);
    expect(reserved.json()).toMatchObject({ state: 'RESERVED', amount: '100' });
    const settled = await post('/v1/reservations/b1/settle', { payout: '250' });
    expect(settled.json()).toMatchObject({ state: 'SETTLED', payout: '250' });
    const bal = await app.inject({ method: 'GET', url: '/v1/players/w1/balances/USD' });
    expect(bal.json()).toEqual({ cash: '1150', reserved: '0' });
  });

  it('returns typed errors', async () => {
    const overdraw = await post('/v1/reservations', { betId: 'b2', roundId: 'r2', playerId: 'w1', currency: 'USD', amount: '99999' });
    expect(overdraw.statusCode).toBe(409);
    expect(overdraw.json().error.code).toBe('INSUFFICIENT_FUNDS');
    const bad = await post('/v1/reservations', { betId: 'b3', roundId: 'r3', playerId: 'w1', currency: 'USD', amount: '-5' });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.code).toBe('VALIDATION');
    const missing = await post('/v1/reservations/nope/settle', { payout: '0' });
    expect(missing.statusCode).toBe(404);
    expect(missing.json().error.code).toBe('NOT_FOUND');
  });

  it('answers 503 LEDGER_UNAVAILABLE with retryable when the wallet is busy', async () => {
    await post('/v1/deposits', { playerId: 'wb', currency: 'USD', amount: '100', idempotencyKey: 'wbd' });
    await post('/v1/reservations', { betId: 'wb1', roundId: 'wbr', playerId: 'wb', currency: 'USD', amount: '10' });
    const pool = createPool(h.walletDb.url, { lockTimeoutMs: 300, onError: () => undefined });
    const busyApp = buildWalletApp(new Wallet({ pool, ledger: h.ledger, rules: allowAllRulesForTests, allowTestRules: true }));
    const holder = await h.walletDb.pool.connect();
    try {
      await holder.query('begin');
      await holder.query("select * from reservations where bet_id = 'wb1' for update");
      const res = await busyApp.inject({ method: 'POST', url: '/v1/reservations/wb1/settle', payload: { payout: '0' } });
      expect(res.statusCode).toBe(503);
      expect(res.json().error).toMatchObject({ code: ErrorCode.LEDGER_UNAVAILABLE, detail: { retryable: true } });
      await holder.query('rollback');
    } finally {
      holder.release();
      await busyApp.close();
      await pool.end();
    }
  });

  it('forwards app options, so unexpected errors reach an injected logger', async () => {
    const lines: string[] = [];
    const broken = buildWalletApp({ balance: async () => { throw new Error('db is down'); } } as unknown as Wallet, { logger: { level: 'error', stream: { write: (l: string) => { lines.push(l); } } } });
    try {
      const res = await broken.inject({ method: 'GET', url: '/v1/players/p/balances/USD' });
      expect(res.statusCode).toBe(500);
      expect(res.body).not.toContain('db is down');
      expect(lines.join('')).toContain('db is down');
    } finally { await broken.close(); }
  });

  it('accepts only canonical int64 amounts, positive for stakes and non-negative for payouts', async () => {
    const expect400 = async (url: string, payload: object) => {
      const res = await post(url, payload);
      expect(res.statusCode, `${url} ${JSON.stringify(payload)}`).toBe(400);
      expect(res.json().error.code).toBe('VALIDATION');
    };
    const over = '9223372036854775808';
    for (const amount of ['0', '-0', '007', '-1', '+1', '1.5', '1e3', '', 'abc', ' 1', over, '1'.repeat(500), 5]) {
      await expect400('/v1/deposits', { playerId: 'amt', currency: 'USD', amount, idempotencyKey: 'amt' });
      await expect400('/v1/reservations', { betId: 'amt', roundId: 'amt', playerId: 'amt', currency: 'USD', amount });
    }
    for (const payout of ['007', '-1', '-0', '1.5', '', 'abc', over, 0]) {
      await expect400('/v1/reservations/amt/settle', { payout });
      await expect400('/v1/rounds/amt/settle', { results: [{ betId: 'amt', payout }] });
    }
    expect((await post('/v1/reservations/amt/settle', { payout: '0' })).statusCode).toBe(404); // zero is a valid payout
    expect((await post('/v1/deposits', { playerId: 'amt', currency: 'GC', amount: '9223372036854775807', idempotencyKey: 'amt-max' })).statusCode).toBe(201);
  });

  it('answers 409 when a replay or a close contradicts what already happened', async () => {
    const conflict = async (url: string, payload: object, code: string) => {
      const res = await post(url, payload);
      expect(res.statusCode, url).toBe(409);
      expect(res.json().error.code).toBe(code);
    };
    const deposit = { playerId: 'c1', currency: 'USD', amount: '1000', idempotencyKey: 'd-c1' };
    expect((await post('/v1/deposits', deposit)).statusCode).toBe(201);
    await conflict('/v1/deposits', { ...deposit, amount: '1001' }, 'IDEMPOTENCY_CONFLICT');
    expect((await post('/v1/reservations', { betId: 'cb1', roundId: 'cr1', playerId: 'c1', currency: 'USD', amount: '100' })).statusCode).toBe(201);
    expect((await post('/v1/reservations/cb1/settle', { payout: '50' })).statusCode).toBe(200);
    await conflict('/v1/reservations/cb1/settle', { payout: '60' }, 'IDEMPOTENCY_CONFLICT');
    await conflict('/v1/reservations/cb1/refund', {}, 'INVALID_STATE');
    expect((await app.inject({ method: 'GET', url: '/v1/players/c1/balances/USD' })).json()).toEqual({ cash: '950', reserved: '0' });
  });

  it('answers 403 to a denial and 503 to an outage of the rules, for deposits and bets', async () => {
    const replies = async (rules: RulesClient) => {
      const gated = buildWalletApp(new Wallet({ pool: h.walletDb.pool, ledger: h.ledger, rules, allowTestRules: true }));
      const res = [
        await gated.inject({ method: 'POST', url: '/v1/deposits', payload: { playerId: 'gx', currency: 'USD', amount: '5', idempotencyKey: 'gx' } }),
        await gated.inject({ method: 'POST', url: '/v1/reservations', payload: { betId: 'gx', roundId: 'r', playerId: 'gx', currency: 'USD', amount: '5' } }),
      ];
      await gated.close();
      return res.map((r) => [r.statusCode, r.json().error.code, r.headers['retry-after'], r.json().error.detail.rule]);
    };
    const deny = async () => ({ allowed: false as const, rule: 'x_limit', reason: 'no', configVersion: 'v' });
    expect(await replies({ checkBet: deny, checkDeposit: deny })).toEqual(Array(2).fill([403, 'RULE_VIOLATION', undefined, 'x_limit']));
    const away = async () => { throw new PlatformError(ErrorCode.RULES_UNAVAILABLE, 'away', { retryable: true }); };
    expect(await replies({ checkBet: away, checkDeposit: away })).toEqual(Array(2).fill([503, 'RULES_UNAVAILABLE', '1', undefined]));
  });

  it('rejects a malformed JSON body with 400 VALIDATION', async () => {
    const res = await app.inject({ method: 'POST', url: '/v1/reservations/b1/settle', headers: { 'content-type': 'application/json' }, payload: '{"payout":' });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION');
  });

  it('rejects an invalid playerId with 400 VALIDATION', async () => {
    const res = await post('/v1/reservations', { betId: 'b4', roundId: 'r4', playerId: 'bad:id', currency: 'USD', amount: '10' });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION');
  });

  it('settles and refunds whole rounds via the round endpoints', async () => {
    await post('/v1/deposits', { playerId: 'w2', currency: 'USD', amount: '1000', idempotencyKey: 'd-w2' });
    await post('/v1/deposits', { playerId: 'w3', currency: 'USD', amount: '1000', idempotencyKey: 'd-w3' });
    expect((await post('/v1/reservations', { betId: 'rb1', roundId: 'rr1', playerId: 'w2', currency: 'USD', amount: '100' })).statusCode).toBe(201);
    expect((await post('/v1/reservations', { betId: 'rb2', roundId: 'rr1', playerId: 'w3', currency: 'USD', amount: '200' })).statusCode).toBe(201);
    const settled = await post('/v1/rounds/rr1/settle', { results: [{ betId: 'rb1', payout: '300' }, { betId: 'rb2', payout: '0' }] });
    expect(settled.statusCode).toBe(200);
    expect(settled.json().bets).toHaveLength(2);
    expect(settled.json().bets.every((b: { state: string }) => b.state === 'SETTLED')).toBe(true);
    expect((await app.inject({ method: 'GET', url: '/v1/players/w2/balances/USD' })).json()).toEqual({ cash: '1200', reserved: '0' });
    expect((await app.inject({ method: 'GET', url: '/v1/players/w3/balances/USD' })).json()).toEqual({ cash: '800', reserved: '0' });

    expect((await post('/v1/reservations', { betId: 'rb3', roundId: 'rr2', playerId: 'w2', currency: 'USD', amount: '50' })).statusCode).toBe(201);
    expect((await app.inject({ method: 'GET', url: '/v1/players/w2/balances/USD' })).json()).toEqual({ cash: '1150', reserved: '50' });
    const refunded = await post('/v1/rounds/rr2/refund', {});
    expect(refunded.statusCode).toBe(200);
    expect(refunded.json().bets).toHaveLength(1);
    expect(refunded.json().bets[0].state).toBe('REFUNDED');
    expect((await app.inject({ method: 'GET', url: '/v1/players/w2/balances/USD' })).json()).toEqual({ cash: '1200', reserved: '0' });
  });
});

it.each<[string, 'GET' | 'POST', string, object?]>([
  ['a deposit key', 'POST', '/v1/deposits', { playerId: 'w1', currency: 'USD', amount: '1', idempotencyKey: 'a\u0000' }], ['a bet id', 'POST', '/v1/reservations', { betId: 'a\u0000', roundId: 'r', playerId: 'w1', currency: 'USD', amount: '1' }],
  ['a game', 'POST', '/v1/reservations', { betId: 'nul', roundId: 'r', playerId: 'w1', currency: 'USD', amount: '1', game: 'a\u0000' }], ['the path of a settlement', 'POST', '/v1/reservations/a%00/settle', { payout: '0' }], ['the path of a refund', 'POST', '/v1/reservations/a%00/refund'],
  ['a round', 'POST', '/v1/rounds/a%00/refund'], ['the path of a balance', 'GET', '/v1/players/a%00/balances/USD'], ['a currency', 'GET', '/v1/players/a/balances/U%00'],
])('a NUL in %s is a 400, never an outage', async (_what, method, url, payload) => {
  const res = await app.inject({ method, url, ...(payload ? { payload } : {}) });
  expect([res.statusCode, res.json().error.code]).toEqual([400, 'VALIDATION']);
});

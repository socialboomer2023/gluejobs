import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildWalletApp } from './app';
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

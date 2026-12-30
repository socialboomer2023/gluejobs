import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ErrorCode, PlatformError } from '@gp/contracts';
import { buildWalletApp, type Wallet } from '@gp/wallet';
import { startHarness, type Harness } from '../../../services/wallet/src/testkit';
import { HttpWalletClient, MAX_RESPONSE_BYTES } from './index';

const bet = { betId: 'b1', roundId: 'r1', playerId: 'p1', currency: 'USD', amount: 500n, game: 'european-roulette', ttlMs: 60_000 };

describe('against the real wallet', () => {
  let h: Harness;
  let app: ReturnType<typeof buildWalletApp>;
  let client: HttpWalletClient;
  beforeAll(async () => {
    h = await startHarness();
    app = buildWalletApp(h.wallet);
    client = new HttpWalletClient(await app.listen({ port: 0, host: '127.0.0.1' }));
    await h.wallet.deposit({ playerId: 'p1', currency: 'USD', amount: 10_000n, idempotencyKey: 'd1' });
  });
  afterAll(async () => { await app?.close(); await h?.stop(); });

  it('reserves, settles and refunds, each of them repeatable', async () => {
    const reserved = { betId: 'b1', roundId: 'r1', playerId: 'p1', currency: 'USD', amount: 500n, state: 'RESERVED', payout: null, realityCheckDue: false };
    expect(await client.reserve(bet)).toEqual(reserved);
    expect(await client.reserve(bet)).toEqual(reserved);
    expect(await client.settle('b1', 700n)).toEqual({ ...reserved, state: 'SETTLED', payout: 700n });
    expect(await client.settle('b1', 700n)).toMatchObject({ state: 'SETTLED', payout: 700n });
    await client.reserve({ ...bet, betId: 'b2' });
    expect(await client.refund('b2')).toMatchObject({ state: 'REFUNDED', payout: null });
    expect(await client.refund('b2')).toMatchObject({ state: 'REFUNDED' });
    expect(await h.wallet.balance('p1', 'USD')).toEqual({ cash: 10_200n, reserved: 0n });
    // A repeated reservation is answered with what has become of the bet.
    expect(await client.reserve(bet)).toMatchObject({ state: 'SETTLED' });
  });

  it('passes refusals through with their code and detail', async () => {
    await expect(client.settle('b1', 1n)).rejects.toMatchObject({ code: ErrorCode.IDEMPOTENCY_CONFLICT });
    await expect(client.refund('b1')).rejects.toMatchObject({ code: ErrorCode.INVALID_STATE, detail: { state: 'SETTLED' } });
    await expect(client.refund('unknown')).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
    await expect(client.reserve({ ...bet, betId: 'b3', amount: 1_000_000n })).rejects.toMatchObject({ code: ErrorCode.INSUFFICIENT_FUNDS });
    await expect(client.reserve({ ...bet, betId: 'b4', currency: 'XXX' })).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
    await expect(client.reserve({ ...bet, betId: 'b 5' })).rejects.toMatchObject({ code: ErrorCode.VALIDATION });
  });
});

describe('a denial by the rules', () => {
  it.each([ErrorCode.RULE_VIOLATION, ErrorCode.CURRENCY_INACTIVE] as const)('%s passes through', async (code) => {
    const app = buildWalletApp({ reserve: async () => { throw new PlatformError(code, 'no', { rule: 'bet_max' }); } } as unknown as Wallet);
    const client = new HttpWalletClient(await app.listen({ port: 0, host: '127.0.0.1' }));
    await expect(client.reserve(bet)).rejects.toMatchObject({ code, detail: { rule: 'bet_max' } });
    await app.close();
  });
});

describe('fails closed', () => {
  const good = { betId: 'b1', roundId: 'r1', playerId: 'p1', currency: 'USD', amount: '500', state: 'RESERVED', payout: null, expiresAt: '2026-01-01T00:00:00.000Z' };
  let close: (() => Promise<void>) | undefined;
  afterEach(async () => { await close?.(); close = undefined; });
  const serve = async (status: number, body: string, delayMs?: number): Promise<HttpWalletClient> => {
    const server = createServer((_q, res) => { if (delayMs !== undefined) return; res.statusCode = status; res.end(body); });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    close = () => new Promise((r) => { server.closeAllConnections(); server.close(() => r()); });
    return new HttpWalletClient(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, delayMs ?? 5000);
  };
  const err = (code: string, detail = {}, message = 'm') => JSON.stringify({ error: { code, message, detail } });
  const reserve = (c: HttpWalletClient) => c.reserve(bet);
  const settle = (c: HttpWalletClient) => c.settle('b1', 700n);
  const refund = (c: HttpWalletClient) => c.refund('b1');

  it.each<[string, number, string, (c: HttpWalletClient) => Promise<unknown>, boolean]>([
    ['not JSON', 200, '<html>', reserve, true], ['empty', 200, '', reserve, true], ['a bare null', 200, 'null', reserve, true],
    ['oversized', 200, `"${'x'.repeat(MAX_RESPONSE_BYTES)}"`, reserve, true],
    ['another bet', 200, JSON.stringify({ ...good, betId: 'b2' }), reserve, true], ['another round', 200, JSON.stringify({ ...good, roundId: 'r2' }), reserve, true],
    ['another player', 200, JSON.stringify({ ...good, playerId: 'p2' }), reserve, true], ['another currency', 200, JSON.stringify({ ...good, currency: 'EUR' }), reserve, true],
    ['another amount', 200, JSON.stringify({ ...good, amount: '501' }), reserve, true], ['an amount that is a number', 200, JSON.stringify({ ...good, amount: 500 }), reserve, true],
    ['a reservation that is only pending', 200, JSON.stringify({ ...good, state: 'PENDING' }), reserve, true], ['a rejected reservation', 200, JSON.stringify({ ...good, state: 'REJECTED' }), reserve, true],
    ['an unknown state', 200, JSON.stringify({ ...good, state: 'FINE' }), reserve, true],
    ['a settlement of another bet', 200, JSON.stringify({ ...good, betId: 'b2', state: 'SETTLED', payout: '700' }), settle, true],
    ['a settlement with another payout', 200, JSON.stringify({ ...good, state: 'SETTLED', payout: '70' }), settle, true], ['a settlement without payout', 200, JSON.stringify({ ...good, state: 'SETTLED' }), settle, true],
    ['a settlement that is a refund', 200, JSON.stringify({ ...good, state: 'REFUNDED', payout: '700' }), settle, true], ['a refund that is not one', 200, JSON.stringify(good), refund, true],
    ['a redirect', 302, '', reserve, true], ['5xx', 500, err('INTERNAL'), settle, true], ['a refusal with a 5xx', 500, err('INSUFFICIENT_FUNDS'), reserve, true],
    ['an unknown code', 409, err('SOMETHING'), reserve, true], ['a refusal under another status', 400, err('INSUFFICIENT_FUNDS'), reserve, true],
    ['a route that does not exist', 404, err('NOT_FOUND', {}, 'route not found'), refund, true], ['an unknown bet other than ours', 404, err('NOT_FOUND', {}, 'unknown bet b2'), settle, true],
    ['a route that does not exist, for a reservation', 404, err('NOT_FOUND', {}, 'route not found'), reserve, true],
  ])('%s is WALLET_UNAVAILABLE', async (_what, status, body, call, retryable) => {
    await expect(call(await serve(status, body))).rejects.toMatchObject({ code: ErrorCode.WALLET_UNAVAILABLE, detail: { retryable } });
  });

  it.each([ErrorCode.LEDGER_UNAVAILABLE, ErrorCode.RULES_UNAVAILABLE] as const)('keeps %s, which is as open as ours', async (code) => {
    await expect(reserve(await serve(503, err(code, { retryable: false, secret: 'x' })))).rejects.toMatchObject({ code, detail: { retryable: false } });
    await close?.();
    await expect(reserve(await serve(503, err(code)))).rejects.toMatchObject({ code, detail: { retryable: true } });
  });

  it('no answer in time, and nobody there', async () => {
    await expect(reserve(await serve(200, '', 50))).rejects.toMatchObject({ code: ErrorCode.WALLET_UNAVAILABLE, detail: { retryable: true } });
    await expect(reserve(new HttpWalletClient('http://127.0.0.1:1'))).rejects.toMatchObject({ code: ErrorCode.WALLET_UNAVAILABLE, detail: { retryable: true } });
  });

  it('refuses a senseless timeout', () => { for (const t of [0, -1, 1.5, NaN]) expect(() => new HttpWalletClient('http://x', t)).toThrow('timeoutMs'); });
});

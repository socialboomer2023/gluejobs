import { createServer, type Server, type ServerResponse, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { ErrorCode, RULES_CLIENT } from '@gp/contracts';
import { HttpRulesClient, MAX_RESPONSE_BYTES } from './index';

let server: Server | undefined;
afterEach(async () => { server?.closeAllConnections(); await new Promise<void>((ok) => (server ? server.close(() => ok()) : ok())); server = undefined; });
type Reply = (res: ServerResponse, req: IncomingMessage, body: string) => void;
const serve = async (reply: Reply, timeoutMs = 2000): Promise<HttpRulesClient> => {
  server = createServer((req, res) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => reply(res, req, b)); });
  await new Promise<void>((ok) => server!.listen(0, '127.0.0.1', ok));
  return new HttpRulesClient(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, timeoutMs);
};
const json = (status: number, body: unknown): Reply => (res) => { res.writeHead(status, { 'content-type': 'application/json' }).end(typeof body === 'string' ? body : JSON.stringify(body)); };

const bet = { betId: 'b1', roundId: 'r1', playerId: 'p1', currency: 'USD', currencyKind: 'real' as const, amount: 100n };
const deposit = { depositId: 'd1', playerId: 'p1', currency: 'USD', currencyKind: 'real' as const, amount: 100n };
const allow = { id: 'b1', kind: 'bet', playerId: 'p1', currency: 'USD', amount: '100', verdict: 'allow', rule: null, reason: null, configVersion: 'global:*@1', realityCheckDue: false, replayed: false };
const deny = { ...allow, verdict: 'deny', rule: 'loss_limit', reason: 'loss limit for the day reached' };

describe('verdicts', () => {
  it('are passed on, and the question arrives complete', async () => {
    const seen: [string | undefined, unknown][] = [];
    const c = await serve((res, req, body) => { seen.push([req.url, JSON.parse(body)]); json(200, req.url!.endsWith('bet') ? { ...allow, realityCheckDue: true } : { ...allow, id: 'd1', kind: 'deposit' })(res, req, body); });
    expect(await c.checkBet({ ...bet, game: 'slots' })).toEqual({ allowed: true, configVersion: 'global:*@1', realityCheckDue: true });
    expect(await c.checkDeposit(deposit)).toEqual({ allowed: true, configVersion: 'global:*@1', realityCheckDue: false });
    expect(seen).toEqual([['/v1/checks/bet', { ...bet, amount: '100', game: 'slots' }], ['/v1/checks/deposit', { ...deposit, amount: '100' }]]);
  });
  it('a denial names rule, reason and configuration', async () => {
    expect(await (await serve(json(200, deny))).checkBet(bet)).toEqual({ allowed: false, rule: 'loss_limit', reason: 'loss limit for the day reached', configVersion: 'global:*@1' });
  });
});

describe('anything else is no verdict', () => {
  const unavailable = async (c: HttpRulesClient, detail: object = {}) => {
    await expect(c.checkBet(bet)).rejects.toMatchObject({ code: ErrorCode.RULES_UNAVAILABLE, detail });
  };
  it.each<[string, Reply]>([
    ['not JSON', json(200, 'allow')], ['empty', json(200, '')], ['null', json(200, 'null')], ['a bare word', json(200, '"allow"')], ['no fields', json(200, {})],
    ['truncated', json(200, JSON.stringify(allow).slice(0, -1))],
    ['another bet', json(200, { ...allow, id: 'b2' })], ['another player', json(200, { ...allow, playerId: 'p2' })], ['another currency', json(200, { ...allow, currency: 'EUR' })], ['another amount', json(200, { ...allow, amount: '10' })], ['a deposit', json(200, { ...allow, kind: 'deposit' })],
    ['an unknown verdict', json(200, { ...allow, verdict: 'ALLOW' })], ['an allowance that names a rule', json(200, { ...allow, rule: 'loss_limit' })],
    ['a denial without a rule', json(200, { ...deny, rule: null })], ['a denial by an unknown rule', json(200, { ...deny, rule: 'x' })],
    ['an extra field', json(200, { ...allow, allowed: true })], ['oversized', json(200, `{"pad":"${'x'.repeat(MAX_RESPONSE_BYTES)}"}`)],
    ['a redirect', (res) => { res.writeHead(302, { location: '/v1/other' }).end(); }],
    ['201 instead of 200 with a wrong body', json(201, { ok: true })], ['201 with a complete allowance', json(201, allow)], ['202 with one', json(202, allow)], ['206 with one', json(206, allow)], ['204', (res) => { res.writeHead(204).end(); }],
  ])('%s', async (_name, reply) => { await unavailable(await serve(reply)); });

  it('server errors, with the retry advice of the server', async () => {
    const error = (code: string, detail: object = {}) => ({ error: { code, message: 'm', detail } });
    for (const [status, body, detail] of [
      [500, error('INTERNAL'), { status: 500, retryable: true }], [502, '<html>', { status: 502, retryable: true }],
      [503, error('RULES_UNAVAILABLE', { retryable: true, cause: 'not_serving' }), { status: 503, retryable: true, cause: 'not_serving' }],
      [503, error('RULES_UNAVAILABLE', { retryable: false, cause: 'invalid_configuration' }), { retryable: false }],
      [404, error('NOT_FOUND'), { status: 404, retryable: false }], [413, 'x', { retryable: false }], [403, error('RULE_VIOLATION'), { retryable: false }],
      [200, error('INTERNAL'), {}], [503, allow, {}], [400, allow, {}],
    ] as const) {
      await unavailable(await serve(json(status, body)), detail);
      server!.closeAllConnections(); await new Promise<void>((ok) => server!.close(() => ok())); server = undefined;
    }
  });
  it('no connection, a connection that is cut, and silence', async () => {
    await unavailable(new HttpRulesClient('http://127.0.0.1:1'), { retryable: true });
    await unavailable(await serve((res) => { res.destroy(); }), { retryable: true });
    server!.close(); server = undefined;
    await unavailable(await serve(() => undefined, 50), { retryable: true });
  });
  it('silence in the middle of the answer', async () => {
    await unavailable(await serve((res) => { res.writeHead(200); res.write('{"id":'); }, 50), { retryable: true });
  });
});

it('a conflict and an invalid question pass through: they are the fault of the caller', async () => {
  const c = await serve(json(409, { error: { code: 'IDEMPOTENCY_CONFLICT', message: 'bet id reused', detail: { id: 'b1' } } }));
  await expect(c.checkBet(bet)).rejects.toMatchObject({ code: ErrorCode.IDEMPOTENCY_CONFLICT, message: 'bet id reused', detail: { id: 'b1' } });
  server!.closeAllConnections(); server!.close();
  const d = await serve(json(400, { error: { code: 'VALIDATION', message: 'x'.repeat(1000), detail: [] } }));
  await expect(d.checkDeposit(deposit)).rejects.toMatchObject({ code: ErrorCode.VALIDATION, message: 'x'.repeat(200), detail: {} });
});

it('says what it is, so that the wallet can tell it from a stand-in', () => { expect(new HttpRulesClient('http://x')[RULES_CLIENT]).toBe(true); });

it('refuses an unusable timeout', () => { for (const t of [0, -1, NaN, 1.5, Infinity]) expect(() => new HttpRulesClient('http://x', t)).toThrow(/timeoutMs/); });

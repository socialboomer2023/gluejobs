import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '@gp/db';
import { outboxMigrations } from '@gp/outbox';
import { HttpLedgerClient } from '@gp/ledger-client';
import { ErrorCode, requestToJson } from '@gp/contracts';
import { postEntry } from './ledger';
import { buildLedgerApp } from './app';
import { ledgerMigrations } from './migrations';

let db: TestDatabase;
let app: ReturnType<typeof buildLedgerApp>;
let client: HttpLedgerClient;

beforeAll(async () => {
  db = await createTestDatabase('ledger_http', [outboxMigrations, ledgerMigrations]);
  app = buildLedgerApp(db.pool);
  const url = await app.listen({ port: 0, host: '127.0.0.1' });
  client = new HttpLedgerClient(url);
});
afterAll(async () => { await app.close(); await db.drop(); });

const dep = (k: string, amount: bigint) => ({
  client: 'http', idempotencyKey: k, kind: 'deposit', currency: 'USD',
  postings: [{ accountId: 'external:deposits', amount: -amount }, { accountId: 'player:h1:cash', amount }],
});

describe('ledger HTTP + client', () => {
  it('posts, replays, finds and reads balances over HTTP with bigint fidelity', async () => {
    const big = 9_007_199_254_740_993n;
    const first = await client.post(dep('big', big));
    expect(first.replayed).toBe(false);
    expect((await client.post(dep('big', big))).replayed).toBe(true);
    expect((await client.find('http', 'big'))?.id).toBe(first.entry.id);
    expect(await client.find('http', 'nope')).toBeNull();
    expect(await client.balance('USD', 'player:h1:cash')).toBe(big);
    expect(await client.balances('USD', 'player:h1')).toEqual([{ accountId: 'player:h1:cash', balance: big }]);
  });

  it('maps ledger errors back to platform error codes', async () => {
    await expect(client.post({ ...dep('ov', 1n), postings: [{ accountId: 'player:h1:cash', amount: -(10n ** 18n) }, { accountId: 'house:wagers', amount: 10n ** 18n }] }))
      .rejects.toMatchObject({ code: ErrorCode.INSUFFICIENT_FUNDS });
    await client.post(dep('conf', 5n));
    await expect(client.post({ ...dep('conf', 1n) })).rejects.toMatchObject({ code: ErrorCode.IDEMPOTENCY_CONFLICT });
    await expect(client.post({ ...dep('bad', 1n), currency: 'usd' })).rejects.toMatchObject({ code: ErrorCode.VALIDATION });
  });

  it('fails closed when the ledger is unreachable', async () => {
    const dead = new HttpLedgerClient('http://127.0.0.1:1', 500);
    await expect(dead.post(dep('x', 1n))).rejects.toMatchObject({ code: ErrorCode.LEDGER_UNAVAILABLE });
  });

  it('serves the audit report', async () => {
    const res = await app.inject({ method: 'GET', url: '/v1/audit/USD' });
    expect(res.json()).toMatchObject({ chainOk: true, currencyNetZero: true, balanceMismatches: [] });
  });

  it('returns 201 on first post and 200 on replay', async () => {
    const payload = requestToJson(dep('status', 3n) as any);
    const a = await app.inject({ method: 'POST', url: '/v1/entries', payload });
    const b = await app.inject({ method: 'POST', url: '/v1/entries', payload });
    expect(a.statusCode).toBe(201);
    expect(b.statusCode).toBe(200);
    expect(b.json().replayed).toBe(true);
  });

  it('rejects invalid currency/account/prefix with 400', async () => {
    for (const url of ['/v1/balances/usd/player:x:cash', '/v1/balances/USD/not-an-account', '/v1/balances/usd', '/v1/balances/USD?prefix=a&prefix=b', `/v1/balances/USD?prefix=${'a'.repeat(101)}`, '/v1/audit/usd', '/v1/entries/lookup?client=a&client=b&key=k', '/v1/entries/lookup?client=a&key=k&key=j']) {
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode, url).toBe(400);
      expect(res.json().error.code).toBe('VALIDATION');
    }
  });

  it('rejects text Postgres cannot store faithfully with 400, and the audit stays clean', async () => {
    for (const bad of ['a\ud800b', 'a\u0000b']) {
      for (const field of ['client', 'idempotencyKey', 'kind', 'ref']) {
        const res = await app.inject({ method: 'POST', url: '/v1/entries', payload: { ...requestToJson(dep('unsafe', 3n)), [field]: bad } });
        expect(res.statusCode, field).toBe(400);
        expect(res.json().error.code).toBe('VALIDATION');
      }
    }
    for (const url of ['/v1/entries/lookup?client=http&key=a%00b', '/v1/entries/lookup?client=a%00b&key=k']) {
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode, url).toBe(400);
      expect(res.json().error.code).toBe('VALIDATION');
    }
    expect((await client.post(dep('reserve:legit_1.a-b', 3n))).replayed).toBe(false);
    expect((await app.inject({ method: 'GET', url: '/v1/audit/USD' })).json()).toMatchObject({ chainOk: true, balanceMismatches: [] });
  });

  it('forwards app options, so unexpected errors reach an injected logger', async () => {
    const lines: string[] = [];
    const broken = buildLedgerApp({ query: async () => { throw new Error('db is down'); } } as unknown as TestDatabase['pool'], { logger: { level: 'error', stream: { write: (l: string) => { lines.push(l); } } } });
    try {
      const res = await broken.inject({ method: 'GET', url: '/v1/balances/USD/house:wagers' });
      expect(res.statusCode).toBe(500);
      expect(res.body).not.toContain('db is down');
      expect(lines.join('')).toContain('db is down');
    } finally { await broken.close(); }
  });

  it('lookup miss carries detail.resource=entry; unknown route does not', async () => {
    const a = await app.inject({ method: 'GET', url: '/v1/entries/lookup?client=http&key=zzz' });
    expect(a.statusCode).toBe(404);
    expect(a.json().error.detail).toEqual({ resource: 'entry' });
    const b = await app.inject({ method: 'GET', url: '/v2/whatever' });
    expect(b.json().error.detail).toEqual({});
  });
});

describe('audit serialisation', () => {
  it('serialises bigint mismatch amounts as strings', async () => {
    const t = await createTestDatabase('ledger_http_audit', [outboxMigrations, ledgerMigrations]);
    const a = buildLedgerApp(t.pool);
    try {
      await postEntry(t.pool, dep('a1', 100n));
      await t.pool.query("update balances set balance = balance + 1 where account_id = 'player:h1:cash'");
      const res = await a.inject({ method: 'GET', url: '/v1/audit/USD' });
      expect(res.statusCode).toBe(200);
      expect(res.json().balanceMismatches).toEqual([{ accountId: 'player:h1:cash', expected: '100', actual: '101' }]);
    } finally { await a.close(); await t.drop(); }
  });
});

it('a NUL in any text is a 400, never an outage', async () => {
  const x = 'a\u0000';
  const body = requestToJson(dep('nul', 1n)) as Record<string, unknown>;
  for (const over of [{ client: x }, { idempotencyKey: x }, { kind: x }, { ref: x }, { currency: x }]) expect((await app.inject({ method: 'POST', url: '/v1/entries', payload: { ...body, ...over } })).statusCode, JSON.stringify(over)).toBe(400);
  for (const url of ['/v1/entries/lookup?client=a%00&idempotencyKey=k', '/v1/entries/lookup?client=a&idempotencyKey=k%00', '/v1/balances/U%00/player:a:cash', '/v1/balances/USD/a%00', '/v1/balances/U%00', '/v1/players/a%00/activity', '/v1/audit/U%00']) expect((await app.inject({ method: 'GET', url })).statusCode, url).toBe(400);
});

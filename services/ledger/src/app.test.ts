import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '@gp/db';
import { outboxMigrations } from '@gp/outbox';
import { HttpLedgerClient } from '@gp/ledger-client';
import { ErrorCode } from '@gp/contracts';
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
    await expect(client.post({ ...dep('big', 1n) })).rejects.toMatchObject({ code: ErrorCode.IDEMPOTENCY_CONFLICT });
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
});

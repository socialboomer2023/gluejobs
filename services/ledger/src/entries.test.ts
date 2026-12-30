import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '@gp/db';
import { createServiceIdentity, generateServiceKey, internalAuth, type FastifyInstance } from '@gp/http-kit';
import { outboxMigrations } from '@gp/outbox';
import { buildLedgerApp } from './app';
import { postEntry } from './ledger';
import { ledgerMigrations } from './migrations';

let db: TestDatabase;
beforeAll(async () => { db = await createTestDatabase('ledger_entries', [outboxMigrations, ledgerMigrations]); });
afterAll(async () => { await db.drop(); });

const post = (key: string, kind: string, currency: string, postings: [string, bigint][], ref?: string) =>
  postEntry(db.pool, { client: 'wallet', idempotencyKey: key, kind, currency, ...(ref ? { ref } : {}), postings: postings.map(([accountId, amount]) => ({ accountId, amount })) });

describe('GET /v1/players/:playerId/entries', () => {
  let app: FastifyInstance;
  beforeAll(async () => {
    app = buildLedgerApp(db.pool);
    await post('d1', 'deposit', 'USD', [['external:deposits', -900n], ['player:p1:cash', 900n]]);
    await post('d2', 'deposit', 'USD', [['external:deposits', -50n], ['player:p2:cash', 50n]]);
    await post('r1', 'reserve', 'USD', [['player:p1:cash', -100n], ['player:p1:reserved', 100n]], 'round-1');
    await post('c1', 'settle', 'USD', [['player:p1:reserved', -100n], ['house:wagers', 100n], ['house:payouts', -200n], ['player:p1:cash', 200n]], 'round-1');
    await post('e1', 'deposit', 'EUR', [['external:deposits', -7n], ['player:p1:cash', 7n]]);
  });
  afterAll(() => app.close());
  const get = async (q: string, player = 'p1') => { const r = await app.inject(`/v1/players/${player}/entries${q}`); return { status: r.statusCode, body: r.json() }; };

  it('lists what happened to the accounts of one player, newest first', async () => {
    const { status, body } = await get('');
    expect(status).toBe(200);
    expect(body.entries.map((e: any) => [e.kind, e.currency, e.ref, e.cash, e.reserved, e.bonus])).toEqual([
      ['deposit', 'EUR', null, '7', '0', '0'], ['settle', 'USD', 'round-1', '200', '-100', '0'], ['reserve', 'USD', 'round-1', '-100', '100', '0'], ['deposit', 'USD', null, '900', '0', '0'],
    ]);
    expect(Object.keys(body.entries[0]).sort()).toEqual(['bonus', 'cash', 'client', 'createdAt', 'currency', 'id', 'idempotencyKey', 'kind', 'ref', 'reserved', 'seq']);
    expect(body.next).toBeNull();
    expect((await get('', 'nobody')).body).toEqual({ entries: [], next: null });
  });
  it('gives pages, of one currency if asked', async () => {
    const first = (await get('?limit=2')).body;
    const second = (await get(`?limit=2&before=${first.next}`)).body;
    expect([...first.entries, ...second.entries].map((e: any) => e.idempotencyKey)).toEqual(['e1', 'c1', 'r1', 'd1']);
    expect(second.next).toBeNull();
    expect((await get('?currency=USD')).body.entries).toHaveLength(3);
  });
  it.each(['?limit=0', '?limit=101', '?limit=x', '?before=0', '?before=-1', '?before=1;drop', '?currency=usd', '?limit=1&limit=2', '?other=1'])('refuses %s', async (q) => { expect((await get(q)).status).toBe(400); });
  it('refuses an id that is not one', async () => { expect((await get('', 'a:cash')).status).toBe(400); });
});

describe('who may post what', () => {
  const names = ['wallet', 'cashier', 'backoffice', 'rgs'];
  const keys = Object.fromEntries(names.map((n) => [n, generateServiceKey()]));
  let app: FastifyInstance;
  beforeAll(() => {
    app = buildLedgerApp(db.pool, { auth: internalAuth({ audience: 'ledger', publicKeys: Object.fromEntries(names.map((n) => [n, keys[n]!.publicKey])), allow: Object.fromEntries(names.map((n) => [n, ['POST /v1/entries']])) }) });
  });
  afterAll(() => app.close());
  let n = 0;
  const entry = async (caller: string, client: string, kind: string, from = 'house:adjustments') => (await app.inject({
    method: 'POST', url: '/v1/entries', headers: createServiceIdentity(caller, keys[caller]!.privateKey).headersFor('ledger')(),
    payload: { client, kind, currency: 'USD', idempotencyKey: `who-${++n}`, postings: [{ accountId: from, amount: '-5' }, { accountId: 'player:p9:cash', amount: '5' }] },
  })).statusCode;

  it('nobody posts under the name of another client', async () => {
    expect(await entry('backoffice', 'backoffice', 'adjustment')).toBe(201);
    expect(await entry('backoffice', 'wallet', 'adjustment')).toBe(403);
    expect(await entry('wallet', 'backoffice', 'adjustment')).toBe(403);
  });
  it('and each only its own kinds: a manual credit cannot pose as a deposit or a win', async () => {
    for (const kind of ['deposit', 'settle', 'deposit_refund', 'anything']) expect(await entry('backoffice', 'backoffice', kind), kind).toBe(403);
    expect(await entry('wallet', 'wallet', 'deposit', 'external:deposits')).toBe(201);
    expect(await entry('wallet', 'wallet', 'adjustment')).toBe(403);
    expect(await entry('cashier', 'cashier', 'deposit')).toBe(403);
    expect(await entry('rgs', 'rgs', 'settle')).toBe(403);
  });
  it('an adjustment moves money only between a player and the house account for it', async () => {
    expect(await entry('backoffice', 'backoffice', 'adjustment', 'house:payouts')).toBe(403);
    expect(await entry('backoffice', 'backoffice', 'adjustment', 'player:p1:cash')).toBe(403);
  });
});

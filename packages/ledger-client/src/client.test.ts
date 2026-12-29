import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createTestDatabase, type TestDatabase } from '@gp/db';
import { outboxMigrations } from '@gp/outbox';
import { ErrorCode } from '@gp/contracts';
import { buildLedgerApp } from '../../../services/ledger/src/app';
import { ledgerMigrations } from '../../../services/ledger/src/migrations';
import { HttpLedgerClient } from './index';

type Handler = (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => void;
let handler: Handler = (_q, r) => r.end();
let server: Server;
let base: string;
beforeAll(async () => {
  server = createServer((q, r) => handler(q, r));
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((ok) => server.close(() => ok())));

const reply = (status: number, body: string, type = 'application/json'): Handler => (_q, r) => { r.writeHead(status, { 'content-type': type }); r.end(body); };
const req = { client: 'c', idempotencyKey: 'k', kind: 'deposit', currency: 'USD', postings: [{ accountId: 'external:deposits', amount: -1n }, { accountId: 'player:p:cash', amount: 1n }] };

describe('HttpLedgerClient fails closed', () => {
  const bad: Array<[string, Handler]> = [
    ['200 not json', reply(200, 'not json')],
    ['200 {}', reply(200, '{}')],
    ['200 truncated json', reply(200, '{"entry":{"id":"a"')],
    ['500 non-json', reply(500, 'oops', 'text/plain')],
  ];
  for (const [name, h] of bad) {
    it(`post: ${name}`, async () => {
      handler = h;
      await expect(new HttpLedgerClient(base).post(req)).rejects.toMatchObject({ code: ErrorCode.LEDGER_UNAVAILABLE });
    });
    it(`find: ${name}`, async () => {
      handler = h;
      await expect(new HttpLedgerClient(base).find('c', 'k')).rejects.toMatchObject({ code: ErrorCode.LEDGER_UNAVAILABLE });
    });
    it(`balance/balances: ${name}`, async () => {
      handler = h;
      await expect(new HttpLedgerClient(base).balance('USD', 'house:wagers')).rejects.toMatchObject({ code: ErrorCode.LEDGER_UNAVAILABLE });
      await expect(new HttpLedgerClient(base).balances('USD', '')).rejects.toMatchObject({ code: ErrorCode.LEDGER_UNAVAILABLE });
    });
  }

  describe('malformed entry inside a valid envelope', () => {
    const goodEntry = () => ({
      id: 'e1', seq: 1, client: 'c', idempotencyKey: 'k', kind: 'deposit', ref: null, currency: 'USD',
      postings: [{ accountId: 'external:deposits', amount: '-1' }, { accountId: 'player:p:cash', amount: '1' }],
      prevHash: 'a'.repeat(64), hash: 'b'.repeat(64), createdAt: '2026-01-01T00:00:00.000Z',
    });
    const cases: Array<[string, (e: any) => void]> = [
      ['missing hash', (e) => { delete e.hash; }],
      ['createdAt garbage', (e) => { e.createdAt = 'garbage'; }],
      ['amount empty string', (e) => { e.postings[0].amount = ''; }],
      ['amount number', (e) => { e.postings[0].amount = 1; }],
    ];
    for (const [name, mut] of cases) {
      it(`post/find reject: ${name}`, async () => {
        const e = goodEntry();
        mut(e);
        handler = reply(200, JSON.stringify({ entry: e, replayed: false }));
        await expect(new HttpLedgerClient(base).post(req)).rejects.toMatchObject({ code: ErrorCode.LEDGER_UNAVAILABLE });
        await expect(new HttpLedgerClient(base).find('c', 'k')).rejects.toMatchObject({ code: ErrorCode.LEDGER_UNAVAILABLE });
      });
    }
    it('valid entry is accepted', async () => {
      handler = reply(200, JSON.stringify({ entry: goodEntry(), replayed: false }));
      const r = await new HttpLedgerClient(base).post(req);
      expect(r.entry.postings[1]!.amount).toBe(1n);
    });
  });

  it('malformed balance shapes', async () => {
    const c = new HttpLedgerClient(base);
    handler = reply(200, '{"balance":"abc"}');
    await expect(c.balance('USD', 'house:wagers')).rejects.toMatchObject({ code: ErrorCode.LEDGER_UNAVAILABLE });
    handler = reply(200, '{"balances":[{"accountId":"a","balance":"1.5"}]}');
    await expect(c.balances('USD', '')).rejects.toMatchObject({ code: ErrorCode.LEDGER_UNAVAILABLE });
    handler = reply(200, '{"balances":"x"}');
    await expect(c.balances('USD', '')).rejects.toMatchObject({ code: ErrorCode.LEDGER_UNAVAILABLE });
  });

  it('body-read abort/timeout -> LEDGER_UNAVAILABLE', async () => {
    handler = (_q, r) => { r.writeHead(200, { 'content-type': 'application/json' }); r.write('{"balance":'); /* never ends */ };
    await expect(new HttpLedgerClient(base, 200).balance('USD', 'house:wagers')).rejects.toMatchObject({ code: ErrorCode.LEDGER_UNAVAILABLE });
  });

  for (const code of ['toString', 'constructor', '__proto__', 'hasOwnProperty', 'WHATEVER']) {
    it(`unknown error code ${code} -> LEDGER_UNAVAILABLE`, async () => {
      handler = reply(409, JSON.stringify({ error: { code, message: 'm', detail: {} } }));
      await expect(new HttpLedgerClient(base).post(req)).rejects.toMatchObject({ code: ErrorCode.LEDGER_UNAVAILABLE });
    });
  }

  const typed = (status: number, code: string, detail: object = {}) => reply(status, JSON.stringify({ error: { code, message: 'm', detail } }));
  const everyCall = (c: HttpLedgerClient): Array<[string, () => Promise<unknown>]> => [
    ['post', () => c.post(req)], ['find', () => c.find('c', 'k')], ['balance', () => c.balance('USD', 'house:wagers')], ['balances', () => c.balances('USD', '')],
  ];

  it('every 5xx is LEDGER_UNAVAILABLE, whatever typed code it carries', async () => {
    for (const [status, code] of [[500, 'INTERNAL'], [500, 'INSUFFICIENT_FUNDS'], [502, 'VALIDATION'], [503, 'NOT_FOUND']] as const) {
      handler = typed(status, code, { resource: 'entry' });
      for (const [name, call] of everyCall(new HttpLedgerClient(base))) {
        await expect(call(), `${name} ${status} ${code}`).rejects.toMatchObject({ code: ErrorCode.LEDGER_UNAVAILABLE, detail: { status, code } });
      }
    }
  });

  it('NOT_FOUND on post/balance/balances is LEDGER_UNAVAILABLE, even one that names an entry', async () => {
    for (const detail of [{}, { resource: 'entry' }]) {
      handler = typed(404, 'NOT_FOUND', detail);
      for (const [name, call] of everyCall(new HttpLedgerClient(base)).filter(([n]) => n !== 'find')) {
        await expect(call(), name).rejects.toMatchObject({ code: ErrorCode.LEDGER_UNAVAILABLE });
      }
    }
  });

  it('passes through the 4xx codes callers act on, and no others', async () => {
    for (const [status, code] of [[400, 'VALIDATION'], [409, 'INSUFFICIENT_FUNDS'], [409, 'IDEMPOTENCY_CONFLICT']] as const) {
      handler = typed(status, code);
      await expect(new HttpLedgerClient(base).post(req)).rejects.toMatchObject({ code });
    }
    handler = typed(400, 'INTERNAL');
    await expect(new HttpLedgerClient(base).post(req)).rejects.toMatchObject({ code: ErrorCode.LEDGER_UNAVAILABLE });
  });

  it('known error code is preserved', async () => {
    handler = reply(409, JSON.stringify({ error: { code: 'INSUFFICIENT_FUNDS', message: 'm', detail: {} } }));
    await expect(new HttpLedgerClient(base).post(req)).rejects.toMatchObject({ code: ErrorCode.INSUFFICIENT_FUNDS });
  });

  it('find: only entry-not-found yields null; route 404 is an error', async () => {
    const c = new HttpLedgerClient(base);
    handler = reply(404, JSON.stringify({ error: { code: 'NOT_FOUND', message: 'entry not found', detail: { resource: 'entry' } } }));
    expect(await c.find('c', 'k')).toBeNull();
    handler = reply(404, JSON.stringify({ error: { code: 'NOT_FOUND', message: 'route not found', detail: {} } }));
    await expect(c.find('c', 'k')).rejects.toMatchObject({ code: ErrorCode.LEDGER_UNAVAILABLE });
  });
});

describe('retry of an ambiguous post', () => {
  let db: TestDatabase;
  let app: ReturnType<typeof buildLedgerApp>;
  let url: string;
  beforeAll(async () => {
    db = await createTestDatabase('ledger_retry', [outboxMigrations, ledgerMigrations]);
    app = buildLedgerApp(db.pool);
    url = await app.listen({ port: 0, host: '127.0.0.1' });
  });
  afterAll(async () => { await app.close(); await db.drop(); });

  it('same key after a cut-off (applied) attempt replays', async () => {
    // Proxy that forwards the request to the real ledger, then drops the response.
    let first = true;
    const proxy = createServer((q, r) => {
      const chunks: Buffer[] = [];
      q.on('data', (d) => chunks.push(d));
      q.on('end', async () => {
        const upstream = await fetch(`${url}${q.url}`, { method: q.method, headers: { 'content-type': 'application/json' }, body: Buffer.concat(chunks) });
        const text = await upstream.text();
        if (first) { first = false; r.socket?.destroy(); return; }
        r.writeHead(upstream.status, { 'content-type': 'application/json' });
        r.end(text);
      });
    });
    await new Promise<void>((ok) => proxy.listen(0, '127.0.0.1', ok));
    const pc = new HttpLedgerClient(`http://127.0.0.1:${(proxy.address() as AddressInfo).port}`);
    try {
      const r = { ...req, idempotencyKey: 'retry-1' };
      await expect(pc.post(r)).rejects.toMatchObject({ code: ErrorCode.LEDGER_UNAVAILABLE });
      expect((await new HttpLedgerClient(url).find('c', 'retry-1'))).not.toBeNull(); // it was applied
      const again = await pc.post(r);
      expect(again.replayed).toBe(true);
    } finally { await new Promise<void>((ok) => proxy.close(() => ok())); }
  });
});

describe('activity', () => {
  const q = { playerId: 'p', currency: 'USD', from: new Date('2026-01-01T00:00:00Z'), to: new Date('2026-01-02T00:00:00Z') };
  const good = {
    playerId: 'p', currency: 'USD', from: '2026-01-01T00:00:00.000Z', to: '2026-01-02T00:00:00.000Z', staked: '5', refunded: '0', paidOut: '0', deposited: '0',
    entries: 1, byKind: [{ kind: 'reserve', entries: 1 }], firstAt: '2026-01-01T10:00:00.000Z', lastAt: '2026-01-01T10:00:00.000Z',
  };
  const ask = (body: string, status = 200) => { handler = reply(status, body); return new HttpLedgerClient(base).activity(q); };

  it('returns a valid answer with bigint amounts and dates', async () => {
    let url = '';
    handler = (r, s) => { url = r.url!; reply(200, JSON.stringify(good))(r, s); };
    expect(await new HttpLedgerClient(base).activity(q)).toMatchObject({ staked: 5n, from: q.from, firstAt: new Date('2026-01-01T10:00:00Z') });
    expect(new URL(url, base).searchParams.get('from')).toBe('2026-01-01T00:00:00.000Z');
  });

  it('fails closed on malformed answers, on answers to another question, and on outages', async () => {
    const other: object[] = [{ playerId: 'q' }, { currency: 'EUR' }, { from: '2025-12-31T00:00:00.000Z' }, { to: '2026-01-03T00:00:00.000Z' }, { staked: 5 }, { entries: 2 }, { extra: 1 }];
    for (const o of other) await expect(ask(JSON.stringify({ ...good, ...o })), JSON.stringify(o)).rejects.toMatchObject({ code: ErrorCode.LEDGER_UNAVAILABLE });
    for (const [body, status] of [['', 200], ['{}', 200], ['null', 200], ['x', 500], ['{"error":{"code":"NOT_FOUND"}}', 404]] as const) {
      await expect(ask(body, status)).rejects.toMatchObject({ code: ErrorCode.LEDGER_UNAVAILABLE });
    }
    await expect(new HttpLedgerClient('http://127.0.0.1:1', 500).activity(q)).rejects.toMatchObject({ code: ErrorCode.LEDGER_UNAVAILABLE });
  });

  it('passes a refusal through and rejects invalid dates before sending anything', async () => {
    await expect(ask('{"error":{"code":"VALIDATION","message":"invalid player id"}}', 400)).rejects.toMatchObject({ code: ErrorCode.VALIDATION });
    await expect(new HttpLedgerClient(base).activity({ ...q, from: new Date('x') })).rejects.toMatchObject({ code: ErrorCode.VALIDATION });
  });
});

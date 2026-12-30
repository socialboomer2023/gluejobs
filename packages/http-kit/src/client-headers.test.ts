import { once } from 'node:events';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, it } from 'vitest';
import { HttpLedgerClient } from '@gp/ledger-client';
import { HttpRngClient } from '@gp/rng-client';
import { HttpRulesClient } from '@gp/rules-client';
import { HttpWalletClient } from '@gp/wallet-client';

it('every internal client sends the headers it is given, fresh for each request, and its own content type', async () => {
  const seen: IncomingHttpHeaders[] = [];
  const server = createServer((req, res) => { seen.push(req.headers); req.resume(); res.statusCode = 503; res.end('{}'); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  let n = 0;
  const headers = () => ({ 'x-token': `t${++n}` });
  const question = { playerId: 'p', currency: 'USD', currencyKind: 'real' as const, amount: 1n };
  const calls: [Promise<unknown>, string | undefined][] = [
    [new HttpLedgerClient(url, 1000, headers).balance('USD', 'house:wagers'), undefined],
    [new HttpLedgerClient(url, 1000, headers).post({ client: 'c', idempotencyKey: 'k', kind: 'k', currency: 'USD', postings: [] }), 'application/json'],
    [new HttpRngClient(url, 1000, headers).commit('r'), 'application/json'],
    [new HttpRulesClient(url, 1000, headers).checkDeposit({ depositId: 'd', ...question }), 'application/json'],
    [new HttpWalletClient(url, 1000, headers).refund('b'), 'application/json'],
  ];
  for (const [call] of calls) await expect(call).rejects.toMatchObject({ name: 'PlatformError' });
  expect(seen.map((h) => h['x-token']).sort()).toEqual(['t1', 't2', 't3', 't4', 't5']);
  expect(seen.map((h) => h['content-type'] ?? '-').sort()).toEqual(calls.map(([, t]) => t ?? '-').sort());
  server.close();
});

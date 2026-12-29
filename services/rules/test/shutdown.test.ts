import { once } from 'node:events';
import { connect, type Socket } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Pool } from '@gp/db';
import type { CreateAppOptions, FastifyInstance } from '@gp/http-kit';
import { buildLedgerApp } from '@gp/ledger';
import { buildPlayerApp } from '@gp/player';
import { buildRngApp } from '@gp/rng';
import { buildWalletApp } from '@gp/wallet';
import { buildRulesApp } from '../src/index';

/** No request reaches a handler here, so the apps need nothing behind them. */
const factories: [string, (o?: CreateAppOptions) => FastifyInstance][] = [
  ['ledger', (o) => buildLedgerApp({} as Pool, o)], ['wallet', (o) => buildWalletApp({} as never, o)], ['player', (o) => buildPlayerApp({} as never, o)],
  ['rng', (o) => buildRngApp({} as never, o)], ['rules', (o) => buildRulesApp({} as never, o)],
];

describe.each(factories)('%s: a client that connects and never sends anything', (_name, build) => {
  let socket: Socket;
  let app: FastifyInstance;
  const listen = async (o?: CreateAppOptions) => {
    app = build(o);
    const url = await app.listen({ port: 0, host: '127.0.0.1' });
    const accepted = once(app.server, 'connection');
    socket = connect(Number(new URL(url).port), '127.0.0.1');
    socket.on('error', () => undefined);
    await accepted;
  };
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
  afterEach(() => { vi.useRealTimers(); socket.destroy(); });
  const closing = () => { let done = false; const closed = app.close().then(() => { done = true; }); return { closed, isDone: () => done }; };
  /** Lets the event loop turn often enough for sockets to be closed and for `close` to go on. */
  const turns = async () => { for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r)); };

  it('cannot hold up a shutdown for more than 20 seconds, without any option', async () => {
    await listen();
    const { closed, isDone } = closing();
    await turns();
    await vi.advanceTimersByTimeAsync(19_999);
    await turns();
    expect(isDone()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await closed;
  });

  it('nor for longer than the grace that is configured', async () => {
    vi.useRealTimers();
    await listen({ closeGraceMs: 50 });
    const started = performance.now();
    await app.close();
    expect(performance.now() - started).toBeLessThan(1_050);
  });
});

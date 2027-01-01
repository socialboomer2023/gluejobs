import { act, render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { vi } from 'vitest';
import type { Api } from '../src/shared/api';
import { SessionContext, type Session } from '../src/player/session';
import type { LiveOptions } from '../src/player/live';

/** The server as a page sees it: answers by `METHOD /path` without the query, or a function of the whole path and the body. */
export class Server {
  readonly calls: { method: string; path: string; body: any }[] = [];
  /** The live connections that pages have opened, the newest last. */
  readonly live: LiveOptions[] = [];
  /** How often a page has asked for the balance. */
  refreshes = 0;
  constructor(readonly answers: Record<string, unknown>) {}
  private readonly call = (method: string) => async (path: string, body?: unknown): Promise<any> => {
    this.calls.push({ method, path, body });
    const answer = this.answers[`${method} ${path.split('?')[0]}`];
    if (answer === undefined) throw new Error(`no answer to ${method} ${path}`);
    return structuredClone(typeof answer === 'function' ? await answer(path, body) : answer);
  };
  readonly api = { get: this.call('GET'), post: this.call('POST') } as unknown as Api;
  asked(method: string, path: string): { path: string; body: any }[] { return this.calls.filter((c) => c.method === method && c.path.split('?')[0] === path); }
  /** An event of the live connection, and whatever the page does about it. */
  async tell(channel: string, event: string, payload: object): Promise<void> {
    await act(async () => { this.live.at(-1)!.onEvent({ channel, seq: 0, event, payload, serverTime: new Date().toISOString() }); await vi.advanceTimersByTimeAsync(1); });
  }
  /** A page for a player who is logged in. Time is fake. */
  async open(page: ReactNode): Promise<void> {
    const currency = { currency: 'DEMO', kind: 'play', exponent: 2, cash: '5000', reserved: '0' };
    const session = { api: this.api, me: { playerId: 'p', status: 'active' }, balances: [currency], currency, choose() {}, refresh: async () => { this.refreshes++; }, logout: async () => undefined } as unknown as Session;
    render(<SessionContext.Provider value={session}>{page}</SessionContext.Provider>);
    await pass(1);
  }
}
export const pass = (ms: number): Promise<void> => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

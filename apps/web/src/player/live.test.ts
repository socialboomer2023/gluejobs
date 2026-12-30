import { afterEach, describe, expect, it, vi } from 'vitest';
import { Live, type LiveEvent } from './live';

class FakeSocket {
  static all: FakeSocket[] = [];
  sent: any[] = [];
  onclose: (() => void) | null = null;
  onmessage: ((m: { data: string }) => void) | null = null;
  closed = false;
  constructor(readonly url: string) { FakeSocket.all.push(this); }
  send(t: string) { this.sent.push(JSON.parse(t)); }
  close() { this.closed = true; this.onclose?.(); }
  say(m: object) { this.onmessage?.({ data: JSON.stringify(m) }); }
}
const start = (ticket = async () => 't') => {
  const seen: LiveEvent[] = [];
  const reloads: string[] = [];
  const states: string[] = [];
  const live = new Live({ ticket, url: (t) => `ws://x?ticket=${t}`, channels: ['me', 'table:a'], onEvent: (e) => seen.push(e), onReload: (c) => reloads.push(c), onState: (s) => states.push(s), socket: (u) => new FakeSocket(u) as unknown as WebSocket, delay: () => 1 }).start();
  return { live, seen, reloads, states };
};
const socket = (n: number) => vi.waitFor(() => { const s = FakeSocket.all[n]; if (!s) throw new Error('not yet'); return s; });
afterEach(() => { FakeSocket.all.length = 0; });

describe('the live connection', () => {
  it('goes on where it stopped, with a new ticket, and shows nothing twice', async () => {
    let n = 0;
    const { live, seen, reloads, states } = start(async () => `t${++n}`);
    const a = await socket(0);
    a.say({ type: 'hello', serverTime: '2026-01-01T00:00:00Z' });
    expect(a.sent).toEqual([{ type: 'subscribe', channel: 'me' }, { type: 'subscribe', channel: 'table:a' }]);
    a.say({ type: 'subscribed', channel: 'table:a', seq: 5 });
    a.say({ type: 'event', channel: 'table:a', seq: 6, event: 'x', payload: {} });
    a.say({ type: 'event', channel: 'table:a', seq: 6, event: 'x', payload: {} });
    a.close();
    const b = await socket(1);
    expect(b.url).toBe('ws://x?ticket=t2');
    b.say({ type: 'hello' });
    expect(b.sent).toContainEqual({ type: 'subscribe', channel: 'table:a', since: 6 });
    b.say({ type: 'subscribed', channel: 'table:a', seq: 6 });
    b.say({ type: 'event', channel: 'table:a', seq: 7, event: 'y', payload: {} });
    expect(seen.map((e) => e.seq)).toEqual([6, 7]);
    expect(reloads).toEqual(['table:a']);
    b.say({ type: 'resync', channel: 'table:a', seq: 99 });
    expect(reloads).toEqual(['table:a', 'table:a']);
    expect(states).toEqual(['live', 'connecting', 'live']);
    live.stop();
  });
  it('tries again when there is no ticket, and not after it was stopped', async () => {
    let n = 0;
    const { live } = start(async () => { if (++n < 3) throw new Error('offline'); return 't'; });
    const s = await socket(0);
    expect(n).toBe(3);
    live.stop();
    expect(s.closed).toBe(true);
    await new Promise((ok) => setTimeout(ok, 20));
    expect(FakeSocket.all).toHaveLength(1);
  });
});

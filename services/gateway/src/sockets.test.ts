import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WebSocket } from 'ws';
import { createApp } from '@gp/http-kit';
import type { StoredEvent } from './realtime';
import { Sockets, type SocketOptions } from './sockets';

// How much a socket takes at once differs between systems: on Linux the kernel swallows megabytes, on Windows a burst stays in the
// process. So the queue is a model here, and so is the time.

const LIMIT = 10_000;
const GRACE = 5_000;

/** A connection whose client reads as much as the test says. */
class FakeSocket extends EventEmitter {
  readonly OPEN = 1;
  readyState = 1;
  terminated = false;
  /** The most that was ever waiting. */
  peak = 0;
  readonly received: any[] = [];
  private readonly queue: { text: string; left: number; done?: (() => void) | undefined }[] = [];
  /** `reads`: at once and everything. */
  constructor(private readonly reads = false) { super(); }
  get bufferedAmount(): number { return this.queue.reduce((n, m) => n + m.left, 0); }
  send(text: string, done?: () => void): void {
    this.queue.push({ text, left: text.length, done });
    this.peak = Math.max(this.peak, this.bufferedAmount);
    if (this.reads) queueMicrotask(() => this.read(Infinity));
  }
  read(bytes: number): void {
    while (bytes > 0 && this.queue.length > 0) {
      const m = this.queue[0]!;
      const n = Math.min(bytes, m.left);
      m.left -= n;
      bytes -= n;
      if (m.left > 0) return;
      this.queue.shift();
      this.received.push(JSON.parse(m.text));
      m.done?.();
    }
  }
  events(): number[] { return this.received.filter((m) => m.type === 'event').map((m) => m.seq); }
  ping(): void { queueMicrotask(() => this.emit('pong')); }
  close(): void { this.end(); }
  terminate(): void { this.terminated = true; this.end(); }
  private end(): void { if (this.readyState === 3) return; this.readyState = 3; this.emit('close'); }
}

class Store {
  readonly events: StoredEvent[] = [];
  write(n: number, size = 1_000): void { for (let i = 0; i < n; i++) this.events.push({ seq: this.events.length + 1, type: 'round.locked', payload: { x: 'x'.repeat(size) } }); }
  heads = async (channels: string[]) => new Map(channels.includes('table:a') ? [['table:a', this.events.length]] : []);
  after = async (_channel: string, seq: number, limit: number) => this.events.filter((e) => e.seq > seq).slice(0, limit);
  alive = async (ids: string[]) => ids.map((sessionId) => ({ sessionId, accountId: 'a', playerId: 'p' }));
  redeem = async () => null;
  prune = async () => undefined;
}

const stops: (() => Promise<void>)[] = [];
afterEach(async () => { for (const s of stops.splice(0)) await s(); });
function world(o: Partial<SocketOptions> = {}) {
  const store = new Store();
  const time = { now: 1_000 };
  const errors: unknown[] = [];
  const sockets = new Sockets({ store, allowedOrigins: [], pollMs: 2, stallCheckMs: 2, heartbeatMs: 3_600_000, maxBufferedBytes: LIMIT, stallMs: GRACE, now: () => time.now, onError: (e) => errors.push(e), ...o });
  const app = createApp({ auth: 'public' });
  sockets.attach(app);
  stops.push(async () => { await app.close(); expect(errors).toEqual([]); });
  let n = 0;
  return {
    store, sockets,
    /** Lets the time pass in steps, with several looks at each. */
    pass: async (ms: number, each: () => void = () => undefined) => { for (let t = 0; t < ms; t += 500) { each(); time.now += 500; await new Promise((ok) => setTimeout(ok, 10)); } },
    join: async (reads = false) => {
      const ws = new FakeSocket(reads);
      await sockets.serve(ws as unknown as WebSocket, { sessionId: `s${++n}`, accountId: 'a', playerId: `p${n}` });
      ws.emit('message', JSON.stringify({ type: 'subscribe', channel: 'table:a' }), false);
      await vi.waitFor(() => { ws.read(LIMIT); expect(ws.received.some((m) => m.channel === 'table:a')).toBe(true); });
      return ws;
    },
  };
}
const upTo = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

describe('clients that read at different speeds', () => {
  it('a burst far above the limit reaches a client that reads, however little the system takes at once', async () => {
    const w = world();
    const ws = await w.join(true);
    w.store.write(1_000);
    await vi.waitFor(() => expect(ws.events()).toHaveLength(1_000));
    expect(ws.events()).toEqual(upTo(1_000));
    expect(ws.terminated).toBe(false);
  });
  it('a client that has read goes on at once, without waiting for the next look', async () => {
    const w = world({ pollMs: 3_600_000 });
    const ws = await w.join();
    w.store.write(100);
    w.sockets.wake();
    await vi.waitFor(() => { ws.read(LIMIT); expect(ws.events()).toEqual(upTo(100)); });
  });
  it('what waits for one client stays near the limit: the rest stays in the database', async () => {
    const w = world();
    const ws = await w.join();
    w.store.write(1_000);
    await w.pass(1_000);
    expect(ws.peak).toBeGreaterThan(LIMIT);
    expect(ws.peak).toBeLessThan(LIMIT + 2_000); // one message more
  });
  it('a slow client that goes on reading is not cut off, long after the grace, and gets everything once and in order', async () => {
    const w = world();
    const slow = await w.join();
    w.store.write(60);
    await w.pass(12 * GRACE, () => slow.read(700));
    expect(slow.terminated).toBe(false);
    expect(slow.events().length).toBeGreaterThan(50);
    await vi.waitFor(() => { slow.read(LIMIT); expect(slow.events()).toEqual(upTo(60)); });
  });
  it('a client that reads nothing is cut off after the grace and not before; the others notice nothing', async () => {
    const w = world();
    const [stalled, good] = [await w.join(), await w.join(true)];
    w.store.write(100);
    await w.pass(GRACE - 1_000);
    expect(stalled.terminated).toBe(false);
    await w.pass(2_000);
    expect(stalled.terminated).toBe(true);
    await vi.waitFor(() => expect(good.events()).toEqual(upTo(100)));
    expect(good.terminated).toBe(false);
    expect(w.sockets.size).toBe(1);
  });
  it('reading once does not buy more than one more grace, and sending something does not count as reading', async () => {
    const w = world();
    const ws = await w.join();
    w.store.write(100);
    await w.pass(GRACE - 1_000);
    ws.read(500);
    await w.pass(GRACE - 1_000, () => ws.emit('message', '{"type":"ping"}', false));
    expect(ws.terminated).toBe(false);
    await w.pass(2_000);
    expect(ws.terminated).toBe(true);
  });
  it('a client that has caught up has its whole grace again the next time', async () => {
    const w = world();
    const ws = await w.join();
    w.store.write(12);
    await w.pass(GRACE - 1_000);
    await vi.waitFor(() => { ws.read(LIMIT); expect(ws.events()).toHaveLength(12); });
    w.store.write(12);
    await w.pass(GRACE - 1_000);
    expect(ws.terminated).toBe(false);
  });
  it('a full client that still reads is not taken for dead because its ping waits behind the rest', async () => {
    const w = world({ heartbeatMs: 5 });
    const slow = await w.join();
    slow.ping = () => undefined; // the answer is far behind in the queue
    w.store.write(100);
    await w.pass(3_000, () => slow.read(700));
    expect(slow.terminated).toBe(false);
  });
});

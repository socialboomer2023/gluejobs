import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { z } from 'zod';
import { WebSocketServer, type WebSocket } from 'ws';
import { RateLimiter } from '@gp/auth-kit';
import { TABLE_ID_RE } from '@gp/contracts';
import type { FastifyInstance } from '@gp/http-kit';
import { Loop } from '@gp/service-kit';
import type { Identity } from './accounts';
import { playerChannel, type RealtimeStore } from './realtime';

export interface SocketOptions {
  store: Pick<RealtimeStore, 'redeem' | 'alive' | 'heads' | 'after' | 'prune'>;
  allowedOrigins: readonly string[];
  /** How often the tables are looked at for what other instances have written. Default 200. */
  pollMs?: number;
  /** A client that has not answered one ping when the next is due is gone. Default 20 000. */
  heartbeatMs?: number;
  /** How soon the sockets of an ended session are closed. Default 5 000. */
  sessionCheckMs?: number;
  /** The oldest is closed when there is one more. Default 5. */
  maxPerPlayer?: number;
  /** On this instance. Default 5 000. */
  maxConnections?: number;
  /** When more than this waits for a client, it gets no further events until it has read. They stay in the database. Default 256 KiB. */
  maxBufferedBytes?: number;
  /** A client is cut off when that much waits for it and it has taken nothing for this long. Default 10 000. */
  stallMs?: number;
  /** How often that is looked at. Default 1 000. */
  stallCheckMs?: number;
  /** Monotonic, in ms. */
  now?: () => number;
  /** Messages from one client. */
  rate?: { capacity: number; perSecond: number };
  onError?: (e: unknown) => unknown;
}

const PATH = '/v1/realtime';
const PAGE = 200;
const MAX_CHANNELS = 10;
const seq = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
/** `me` is the channel of the player who is logged in. There is no way to name that of another one. */
const channel = z.union([z.literal('me'), z.string().refine((c) => c.startsWith('table:') && TABLE_ID_RE.test(c.slice(6)))]);
const ClientMessage = z.discriminatedUnion('type', [
  z.object({ type: z.literal('subscribe'), channel, /** The last number that the client has. Without it: from now on. */ since: seq.optional() }).strict(),
  z.object({ type: z.literal('unsubscribe'), channel }).strict(),
  z.object({ type: z.literal('ping') }).strict(),
]);

/** Close codes of our own. */
export const CLOSE = { sessionEnded: 4401, replaced: 4409, flood: 4429, away: 1001 } as const;

interface Connection {
  ws: WebSocket;
  me: Identity;
  /** Per channel (its real name) the last number that was sent. */
  cursors: Map<string, number>;
  answered: boolean;
  since: number;
  /** While more waits than allowed: the least that has waited since then, and when the client last took something. */
  full: { least: number; at: number } | null;
}

/**
 * The live connection to browsers. What is sent comes from the table of events and not from the consumer directly: each connection has
 * a cursor per channel and gets what follows it. So nothing is lost or repeated between catching up and following, and an instance
 * that did not consume an event sends it as well.
 *
 * The same cursors keep a slow client from filling our memory: it is not sent more than it can take, and goes on from its cursor when it
 * has read. A burst alone never ends a connection, because how much of it the system takes at once says nothing about the client. Only
 * who takes nothing at all for `stallMs` is cut off.
 */
export class Sockets {
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024, perMessageDeflate: false });
  private readonly open = new Set<Connection>();
  private readonly loops: Loop[];
  private readonly floods: RateLimiter;
  private readonly now: () => number;
  private closing = false;
  private looking: Promise<void> | undefined;
  private lookAgain = false;

  constructor(private readonly o: SocketOptions) {
    this.floods = new RateLimiter(o.rate ?? { capacity: 30, perSecond: 5 });
    this.now = o.now ?? (() => performance.now());
    const fail = (e: unknown) => { o.onError?.(e); };
    this.loops = [
      new Loop(o.pollMs ?? 200, () => this.look(), fail),
      new Loop(o.heartbeatMs ?? 20_000, async () => this.beat(), fail),
      new Loop(o.stallCheckMs ?? 1_000, async () => this.cutStalled(), fail),
      new Loop(o.sessionCheckMs ?? 5_000, () => this.checkSessions(), fail),
      new Loop(60_000, () => o.store.prune(), fail),
    ];
  }

  get size(): number { return this.open.size; }

  /** Takes over the upgrades of the app, and closes the sockets before the app closes: its server would wait for them. */
  attach(app: FastifyInstance): void {
    app.server.on('upgrade', (req, socket, head) => { this.upgrade(req, socket, head).catch((e) => { this.o.onError?.(e); refuse(socket, 503); }); });
    app.addHook('preClose', () => this.stop());
    for (const l of this.loops) l.start();
  }

  private async upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    socket.on('error', () => socket.destroy());
    const url = new URL(req.url ?? '/', 'http://x');
    if (url.pathname !== PATH) return refuse(socket, 404);
    if (this.closing || this.open.size >= (this.o.maxConnections ?? 5_000)) return refuse(socket, 503);
    if (req.headers.origin !== undefined && !this.o.allowedOrigins.includes(req.headers.origin)) return refuse(socket, 403);
    const me = await this.o.store.redeem((url.searchParams.get('ticket') ?? '').slice(0, 200));
    if (!me) return refuse(socket, 401);
    if (this.closing || socket.destroyed) return refuse(socket, 503);
    this.wss.handleUpgrade(req, socket, head, (ws) => { this.serve(ws, me).catch((e) => { this.o.onError?.(e); ws.terminate(); }); });
  }

  /** A socket whose player is known. */
  async serve(ws: WebSocket, me: Identity): Promise<void> {
    const c: Connection = { ws, me, cursors: new Map(), answered: true, since: performance.now(), full: null };
    const others = [...this.open].filter((x) => x.me.playerId === me.playerId).sort((a, b) => a.since - b.since);
    this.open.add(c);
    ws.on('error', () => ws.terminate());
    ws.on('close', () => { this.open.delete(c); });
    ws.on('pong', () => { c.answered = true; });
    let work: Promise<unknown> = Promise.resolve();
    ws.on('message', (data, binary) => {
      if (this.floods.take(me.sessionId) > 0) { ws.close(CLOSE.flood, 'too many messages'); return; }
      // One after the other, in the order in which they came.
      work = work.then(() => this.message(c, binary ? null : String(data))).catch((e) => { this.o.onError?.(e); ws.terminate(); });
    });
    for (const old of others.slice(0, Math.max(0, others.length + 1 - (this.o.maxPerPlayer ?? 5)))) old.ws.close(CLOSE.replaced, 'too many connections');
    this.send(c, { type: 'hello', serverTime: new Date().toISOString() });
    work = work.then(() => this.subscribe(c, 'me', undefined));
    await work;
  }

  private real(c: Connection, name: string): string { return name === 'me' ? playerChannel(c.me.playerId) : name; }
  private shown(name: string): string { return name.startsWith('player:') ? 'me' : name; }

  private async message(c: Connection, text: string | null): Promise<void> {
    let raw: unknown;
    try { raw = JSON.parse(text ?? ''); } catch { raw = undefined; }
    const m = ClientMessage.safeParse(raw);
    if (!m.success) return this.send(c, { type: 'error', code: 'VALIDATION', message: 'not understood' });
    if (m.data.type === 'ping') return this.send(c, { type: 'pong', serverTime: new Date().toISOString() });
    if (m.data.type === 'unsubscribe') { c.cursors.delete(this.real(c, m.data.channel)); return this.send(c, { type: 'unsubscribed', channel: m.data.channel }); }
    await this.subscribe(c, m.data.channel, m.data.since);
  }

  private async subscribe(c: Connection, name: string, since: number | undefined): Promise<void> {
    const real = this.real(c, name);
    if (!c.cursors.has(real) && c.cursors.size >= MAX_CHANNELS) return this.send(c, { type: 'error', code: 'VALIDATION', message: 'too many channels' });
    const head = (await this.o.store.heads([real])).get(real) ?? 0;
    let from = head;
    let lost = false;
    if (since !== undefined && since !== head) {
      const [first] = since < head ? await this.o.store.after(real, since, 1) : [];
      if (first?.seq === since + 1) from = since; else lost = true;
    }
    c.cursors.set(real, from);
    this.send(c, { type: 'subscribed', channel: name, seq: from, serverTime: new Date().toISOString() });
    // Events in between are gone, or the numbers are not ours: the client has to load the state anew.
    if (lost) this.send(c, { type: 'resync', channel: name, seq: head });
    if (from < head) await this.look();
  }

  /** Something has been written, probably. */
  wake(): void { void this.look().catch((e) => this.o.onError?.(e)); }

  /** Sends every connection what follows its cursors. Only one run at a time; a call during a run is followed by another one. */
  private look(): Promise<void> {
    if (this.looking) { this.lookAgain = true; return this.looking; }
    return (this.looking = (async () => {
      do { this.lookAgain = false; await this.pass(); } while (this.lookAgain && !this.closing);
    })().finally(() => { this.looking = undefined; }));
  }

  private async pass(): Promise<void> {
    const channels = new Set([...this.open].flatMap((c) => [...c.cursors.keys()]));
    if (channels.size === 0) return;
    for (const [name, head] of await this.o.store.heads([...channels])) {
      for (;;) {
        const behind = [...this.open].filter((c) => (c.cursors.get(name) ?? Infinity) < head && !this.isFull(c)); // each gets at least one event below
        if (behind.length === 0) break;
        const events = await this.o.store.after(name, Math.min(...behind.map((c) => c.cursors.get(name) ?? head)), PAGE);
        if (events.length === 0) { for (const c of behind) if (c.cursors.has(name)) this.lost(c, name, head); break; }
        const serverTime = new Date().toISOString();
        for (const e of events) {
          let text: string | undefined;
          for (const c of behind) {
            const at = c.cursors.get(name); // may have been changed or removed while we were reading
            if (at === undefined || at >= e.seq || this.isFull(c)) continue;
            if (at < e.seq - 1) { this.lost(c, name, e.seq - 1); }
            text ??= JSON.stringify({ type: 'event', channel: this.shown(name), seq: e.seq, event: e.type, payload: e.payload, serverTime });
            c.cursors.set(name, e.seq);
            this.sendText(c, text);
          }
        }
      }
    }
  }

  private lost(c: Connection, name: string, seqNow: number): void {
    c.cursors.set(name, seqNow);
    this.send(c, { type: 'resync', channel: this.shown(name), seq: seqNow });
  }

  private send(c: Connection, message: object): void { this.sendText(c, JSON.stringify(message)); }
  private sendText(c: Connection, text: string): void {
    if (c.ws.readyState !== c.ws.OPEN) return;
    if (!this.isFull(c)) c.full = null; // it has read since: what it has to beat begins anew
    c.ws.send(text, () => { if (c.full && !this.isFull(c)) { c.full = null; this.wake(); } });
    if (this.isFull(c)) c.full ??= { least: c.ws.bufferedAmount, at: this.now() };
  }
  private isFull(c: Connection): boolean { return c.ws.bufferedAmount > (this.o.maxBufferedBytes ?? 256 * 1024); }

  /** Progress is a queue shorter than ever since it became too long. What we add to it meanwhile, such as an answer, is none. */
  private cutStalled(): void {
    for (const c of this.open) {
      const waiting = c.ws.bufferedAmount;
      if (!this.isFull(c)) c.full = null;
      else if (!c.full || waiting < c.full.least) c.full = { least: waiting, at: this.now() };
      else if (this.now() - c.full.at >= (this.o.stallMs ?? 10_000)) c.ws.terminate();
    }
  }

  private beat(): void {
    for (const c of this.open) {
      // A ping would wait behind everything else. Whether this client still reads, `cutStalled` sees.
      if (this.isFull(c)) { c.answered = true; continue; }
      if (!c.answered) { c.ws.terminate(); continue; }
      c.answered = false;
      c.ws.ping();
    }
  }

  private async checkSessions(): Promise<void> {
    if (this.open.size === 0) return;
    const now = [...this.open];
    const alive = new Set((await this.o.store.alive([...new Set(now.map((c) => c.me.sessionId))])).map((s) => s.sessionId));
    for (const c of now) if (!alive.has(c.me.sessionId)) c.ws.close(CLOSE.sessionEnded, 'the session has ended');
  }

  /** Says goodbye, waits a second for the answers, and cuts the rest. */
  async stop(): Promise<void> {
    this.closing = true;
    await Promise.all(this.loops.map((l) => l.stop()));
    for (const c of this.open) c.ws.close(CLOSE.away, 'the server restarts');
    for (let i = 0; i < 50 && this.open.size > 0; i++) await new Promise((ok) => setTimeout(ok, 20));
    for (const c of this.open) c.ws.terminate();
    this.wss.close();
  }
}

const REASONS: Record<number, string> = { 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 503: 'Service Unavailable' };
function refuse(socket: Duplex, status: number): void {
  if (!socket.destroyed) socket.end(`HTTP/1.1 ${status} ${REASONS[status]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
}

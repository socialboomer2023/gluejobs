export interface LiveEvent { channel: string; seq: number; event: string; payload: any; serverTime: string }
export interface LiveOptions {
  /** A ticket for one connection. */
  ticket: () => Promise<string>;
  url: (ticket: string) => string;
  channels: readonly string[];
  onEvent: (e: LiveEvent) => void;
  /** Events were missed: load the state again. Also after the first connection of a channel. */
  onReload: (channel: string) => void;
  onState: (s: 'live' | 'connecting') => void;
  /** Milliseconds by which the clock of the server is ahead of ours. */
  onClock?: (offset: number) => void;
  socket?: (url: string) => WebSocket;
  delay?: (attempt: number) => number;
}

/** Stays connected, and after an interruption goes on where it stopped. */
export class Live {
  private ws: WebSocket | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private stopped = false;
  private attempt = 0;
  /** The last number that was seen, per channel. */
  private readonly last = new Map<string, number>();
  constructor(private readonly o: LiveOptions) {}

  start(): this { void this.connect(); return this; }
  stop(): void { this.stopped = true; clearTimeout(this.timer); this.ws?.close(); }

  private again(): void {
    if (this.stopped) return;
    this.o.onState('connecting');
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.connect(), (this.o.delay ?? ((n) => Math.min(10_000, 500 * 2 ** n)))(this.attempt++));
  }

  private async connect(): Promise<void> {
    let ws: WebSocket;
    try { ws = (this.o.socket ?? ((u) => new WebSocket(u)))(this.o.url(await this.o.ticket())); } catch { return this.again(); }
    if (this.stopped) return ws.close();
    this.ws = ws;
    ws.onclose = () => { if (this.ws === ws) this.again(); };
    ws.onmessage = (m) => { this.message(ws, JSON.parse(String(m.data))); };
  }

  private message(ws: WebSocket, m: any): void {
    if (m.serverTime) this.o.onClock?.(Date.parse(m.serverTime) - Date.now());
    if (m.type === 'hello') {
      this.attempt = 0;
      this.o.onState('live');
      for (const channel of this.o.channels) { const since = this.last.get(channel); ws.send(JSON.stringify({ type: 'subscribe', channel, ...(since === undefined ? {} : { since }) })); }
    } else if (m.type === 'subscribed') {
      if (!this.last.has(m.channel)) { this.last.set(m.channel, m.seq); this.o.onReload(m.channel); }
    } else if (m.type === 'resync') { this.last.set(m.channel, m.seq); this.o.onReload(m.channel); } else if (m.type === 'event') {
      if (m.seq <= (this.last.get(m.channel) ?? 0)) return; // seen before
      this.last.set(m.channel, m.seq);
      this.o.onEvent(m);
    }
  }
}

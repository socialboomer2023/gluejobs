import { connect } from 'node:net';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { InMemoryBroker } from '@gp/broker';
import { consume, type Consumer } from '@gp/consumer';
import { EVENTS, EVENT_NAMES, type EventName } from '@gp/contracts';
import type { FastifyInstance } from '@gp/http-kit';
import { CLOSE, REALTIME_GROUP, REALTIME_IGNORED, REALTIME_TOPICS, RealtimeStore, Sockets, realtimeHandlers, type SocketOptions } from '../src/index';
import { Kit, ORIGIN } from './kit';

let k: Kit;
const broker = new InMemoryBroker();
let consumer: Consumer;
/** Woken by the consumer, like the instance that it runs in. */
const instances = new Set<Sockets>();
const apps: FastifyInstance[] = [];
const clients: Client[] = [];

beforeAll(async () => {
  k = await Kit.create('gateway_realtime');
  await broker.createTopics([...new Set(EVENT_NAMES.map((n) => EVENTS[n].topic))].map((topic) => ({ topic, partitions: 2 })));
  consumer = await consume({ pool: k.db.pool, broker, group: REALTIME_GROUP, topics: REALTIME_TOPICS, ignore: REALTIME_IGNORED, handlers: realtimeHandlers(() => instances.forEach((s) => s.wake())) });
});
afterEach(async () => { for (const c of clients.splice(0)) c.ws.terminate(); for (const a of apps.splice(0)) await a.close(); instances.clear(); });
afterAll(async () => { await consumer.stop(); await broker.close(); await k.app.close(); await k.db.drop(); });

/** An instance of the gateway with a port. `woken`: whether it hears of new events at once, or has to look for them. */
async function instance(o: Partial<SocketOptions> = {}, woken = true) {
  const store = new RealtimeStore(k.db.pool, k.accounts);
  const app = k.newApp({ realtime: store });
  const errors: unknown[] = [];
  const sockets = new Sockets({ store, allowedOrigins: [ORIGIN], pollMs: 20, onError: (e) => errors.push(e), ...o });
  sockets.attach(app);
  if (woken) instances.add(sockets);
  apps.push(app);
  await app.listen({ port: 0, host: '127.0.0.1' });
  const port = (app.server.address() as AddressInfo).port;
  const ticket = async (token: string) => (await k.request('POST', '/v1/realtime/ticket', { token, app })).body.ticket as string;
  return { app, sockets, port, ticket, errors, connect: async (token: string) => { const c = new Client(port, await ticket(token)); await c.opened; return c; } };
}

class Client {
  readonly ws: WebSocket;
  readonly messages: any[] = [];
  readonly opened: Promise<unknown>;
  /** Close code, or the status of the refusal. */
  readonly ended: Promise<number>;
  constructor(port: number, ticket: string, headers: Record<string, string> = { origin: ORIGIN }, path = '/v1/realtime') {
    this.ws = new WebSocket(`ws://127.0.0.1:${port}${path}?ticket=${ticket}`, { headers });
    clients.push(this);
    this.ended = new Promise((ok) => { this.ws.on('close', ok); this.ws.on('unexpected-response', (_q, r) => { ok(r.statusCode!); this.ws.terminate(); }); });
    this.opened = new Promise((ok) => { this.ws.on('open', ok); });
    this.ws.on('error', () => undefined);
    this.ws.on('message', (d) => this.messages.push(JSON.parse(String(d))));
  }
  send(m: unknown): void { this.ws.send(typeof m === 'string' ? m : JSON.stringify(m)); }
  async next(test: (m: any) => boolean): Promise<any> { return vi.waitFor(() => { const m = this.messages.find(test); expect(m, JSON.stringify(this.messages.slice(-3))).toBeDefined(); return m; }, { timeout: 5_000, interval: 5 }); }
  async subscribe(channel: string, since?: number): Promise<any> { const n = this.messages.length; this.send({ type: 'subscribe', channel, ...(since === undefined ? {} : { since }) }); return this.next((m) => m.type === 'subscribed' && m.channel === channel && this.messages.indexOf(m) >= n); }
  events(channel?: string): any[] { return this.messages.filter((m) => m.type === 'event' && (channel === undefined || m.channel === channel)); }
}

let outbox = 0;
async function publish(name: EventName, payload: object, occurredAt = new Date()): Promise<string> {
  const def = EVENTS[name];
  const key = def.key(payload as never);
  const id = `${def.producer}:${++outbox}`;
  await broker.publish(def.topic, key, { id, type: name.split('@')[0]!, version: Number(name.split('@')[1]), key, occurredAt: occurredAt.toISOString(), producer: def.producer, payload });
  return id;
}
const at = '2026-01-01T00:00:00.000Z';
const pinned = { gameVersion: '1.0.0', configKey: 'roulette', configVersion: 1 };
const ref = (tableId: string, roundId = 'r1') => ({ roundId, tableId, gameId: 'european-roulette' });
const lock = (tableId: string, roundId = 'r1') => publish('rgs.round.locked@1', { ...ref(tableId, roundId), lockedAt: at });
const settledBet = (playerId: string, payout = '200') => publish('rgs.bet.settled@1', { betId: 'b1', ...ref('live'), ...pinned, playerId, currency: 'DEMO', betType: 'red', amount: '100', payout, settledAt: at });

describe('the ticket', () => {
  it('opens one socket, once', async () => {
    const i = await instance();
    const { token } = await k.register();
    const t = await i.ticket(token);
    const a = new Client(i.port, t);
    await a.opened;
    expect(await a.next((m) => m.type === 'hello')).toMatchObject({ serverTime: expect.any(String) });
    expect(await new Client(i.port, t).ended).toBe(401);
    const all = await i.ticket(token);
    const race = [1, 2, 3, 4].map(() => new Client(i.port, all));
    await vi.waitFor(async () => expect(race.filter((c) => c.ws.readyState === WebSocket.OPEN)).toHaveLength(1));
  });
  it('is worthless after 30 seconds, after a logout, and when it is made up', async () => {
    const i = await instance();
    const { token } = await k.register();
    const old = await i.ticket(token);
    k.skewMs += 31_000;
    expect(await new Client(i.port, old).ended).toBe(401);
    const t = await i.ticket(token);
    await k.request('POST', '/v1/auth/logout', { token });
    expect(await new Client(i.port, t).ended).toBe(401);
    for (const x of ['', 'x', 'x'.repeat(5_000)]) expect(await new Client(i.port, x).ended).toBe(401);
    expect(await k.db.pool.query('select ticket_hash from realtime_tickets').then((r) => JSON.stringify(r.rows))).not.toContain(old);
  });
  it('does not help a page of another site, nor on another path', async () => {
    const i = await instance();
    const { token } = await k.register();
    expect(await new Client(i.port, await i.ticket(token), { origin: 'https://evil.example' }).ended).toBe(403);
    expect(await new Client(i.port, await i.ticket(token), { origin: ORIGIN }, '/v1/other').ended).toBe(404);
  });
});

describe('who gets what', () => {
  it('a table is for everybody, bets, balances and deposits only for their player', async () => {
    const i = await instance();
    const [p, q] = [await k.register(), await k.register()];
    const [a, b] = [await i.connect(p.token), await i.connect(q.token)];
    await a.subscribe('table:live');
    await b.subscribe('table:live');
    await b.next((m) => m.type === 'subscribed' && m.channel === 'me');
    await a.next((m) => m.type === 'subscribed' && m.channel === 'me');
    await publish('rgs.round.opened@1', { ...ref('live'), ...pinned, sequence: 7, mode: 'live', drawMode: 'standard', openedAt: at, closesAt: at });
    await publish('rgs.round.resolved@1', { ...ref('live'), ...pinned, results: { number: 17 }, outcomeHash: 'a'.repeat(64), resolvedAt: at });
    await settledBet(p.playerId);
    await publish('ledger.entry.posted@1', { id: randomUUID(), seq: 1, client: 'wallet', idempotencyKey: 'close:b1', kind: 'settle', ref: 'r1', currency: 'DEMO', playerId: p.playerId, createdAt: at, postings: [{ accountId: `player:${p.playerId}:reserved`, amount: '-100' }, { accountId: 'house:wagers', amount: '100' }, { accountId: 'house:payouts', amount: '-200' }, { accountId: `player:${p.playerId}:cash`, amount: '200' }] });
    await publish('cashier.deposit.state_changed@1', { depositId: randomUUID(), playerId: p.playerId, currency: 'DEMO', amount: '500', from: 'AUTHORIZED', to: 'CREDITED', reason: null, changedAt: at });
    await vi.waitFor(() => expect(a.events()).toHaveLength(5));
    await vi.waitFor(() => expect(b.events()).toHaveLength(2));
    expect(a.events('table:live').map((m) => [m.seq, m.event, m.payload])).toEqual([
      [1, 'round.opened', { roundId: 'r1', sequence: 7, openedAt: at, closesAt: at, configKey: 'roulette', configVersion: 1 }], [2, 'round.resolved', { roundId: 'r1', results: { number: 17 }, resolvedAt: at }],
    ]);
    expect(Object.fromEntries(a.events('me').map((m) => [m.event, m.payload]))).toMatchObject({
      'bet.settled': { betId: 'b1', payout: '200', amount: '100' }, 'balance.changed': { currency: 'DEMO', kind: 'settle', cash: '200', reserved: '-100' }, 'deposit.changed': { state: 'CREDITED', amount: '500' },
    });
    expect(JSON.stringify(b.messages)).not.toContain(p.playerId);
    expect(JSON.stringify(b.messages)).not.toContain('b1');
  });
  it('the cards of a table are for everybody, those of a round for one player only for that player', async () => {
    const i = await instance();
    const [p, q] = [await k.register(), await k.register()];
    const [a, b] = [await i.connect(p.token), await i.connect(q.token)];
    for (const c of [a, b]) for (const t of ['table:cards', 'table:alone', 'me']) await c.subscribe(t);
    const view = { version: 0, phase: 'playing', commitment: 'c'.repeat(64), dealer: { cards: ['9D'], hidden: 1, total: 9, soft: false, blackjack: false }, seats: [{ seat: 0, turn: 0, active: 0, insured: null, decideBy: at, hands: [{ cards: ['TH', '6S'], total: 16, soft: false, state: 'playing', doubled: false, result: null }] }] };
    await publish('rgs.hand.dealt@1', { ...ref('cards'), playerId: null, view, dealtAt: at });
    await publish('rgs.hand.action@1', { ...ref('cards'), playerId: null, seat: 0, hand: 0, action: 'stand', automatic: true, view: { ...view, version: 1 }, actedAt: at });
    await publish('rgs.hand.dealt@1', { ...ref('alone'), playerId: p.playerId, view, dealtAt: at });
    await publish('rgs.hand.action@1', { ...ref('alone'), playerId: p.playerId, seat: 0, hand: 0, action: 'hit', automatic: false, view: { ...view, version: 1 }, actedAt: at });
    await vi.waitFor(() => expect(a.events()).toHaveLength(4));
    await vi.waitFor(() => expect(b.events()).toHaveLength(2));
    expect(b.events().map((m) => [m.channel, m.event, m.payload])).toEqual([
      ['table:cards', 'hand.dealt', { roundId: 'r1', hand: view }], ['table:cards', 'hand.action', { roundId: 'r1', seat: 0, action: 'stand', automatic: true, hand: { ...view, version: 1 } }],
    ]);
    expect(a.events('me').map((m) => [m.event, m.payload.roundId, m.payload.tableId])).toEqual([['hand.dealt', 'r1', 'alone'], ['hand.action', 'r1', 'alone']]);
    expect(a.events('table:alone')).toEqual([]);
  });
  it('a round for one player is that player\'s business from beginning to end', async () => {
    const i = await instance();
    const [p, q] = [await k.register(), await k.register()];
    const [a, b] = [await i.connect(p.token), await i.connect(q.token)];
    for (const c of [a, b]) for (const t of ['table:own', 'table:shared', 'me']) await c.subscribe(t);
    const story = async (tableId: string, playerId: string | null, o: { mode: string; drawMode: string }) => {
      const r = { ...ref(tableId, `${tableId}-1`), playerId };
      await publish('rgs.round.opened@2', { ...r, ...pinned, sequence: 1, ...o, openedAt: at, closesAt: at });
      await publish('rgs.round.locked@2', { ...r, lockedAt: at });
      await publish('rgs.round.resolved@2', { ...r, ...pinned, results: { dealer: { cards: ['9D', 'TS'] } }, outcomeHash: 'a'.repeat(64), resolvedAt: at });
      await publish('rgs.round.settled@2', { ...r, settledAt: at, totals: [] });
      await publish('rgs.round.voided@2', { ...r, reason: 'operator', voidedAt: at });
    };
    await story('own', p.playerId, { mode: 'instant', drawMode: 'fair' });
    await story('shared', null, { mode: 'live', drawMode: 'standard' });
    // From an engine that does not say yet whose round it is: that it is somebody's own can be seen, so nobody is told.
    await publish('rgs.round.opened@1', { ...ref('own', 'own-old'), ...pinned, sequence: 2, mode: 'instant', drawMode: 'fair', openedAt: at, closesAt: at });
    await publish('rgs.round.opened@1', { ...ref('shared', 'shared-last'), ...pinned, sequence: 2, mode: 'live', drawMode: 'standard', openedAt: at, closesAt: at });
    for (const c of [a, b]) await c.next((m) => m.payload?.roundId === 'shared-last');
    await vi.waitFor(() => expect(a.events('me')).toHaveLength(5));
    await new Promise((ok) => setTimeout(ok, 200)); // for what must not come
    const all = ['round.opened', 'round.locked', 'round.resolved', 'round.settled', 'round.voided'];
    expect(a.events('me').map((m) => m.event)).toEqual(all);
    for (const m of a.events('me')) expect(m.payload).toMatchObject({ roundId: 'own-1', tableId: 'own' });
    for (const c of [a, b]) {
      expect(c.events('table:own')).toEqual([]);
      // Two rounds can overtake each other on their way to the channel; the events of one keep their order.
      await vi.waitFor(() => expect(c.events('table:shared')).toHaveLength(6));
      expect(c.events('table:shared').filter((m) => m.payload.roundId === 'shared-1').map((m) => m.event)).toEqual(all);
    }
    expect(b.events('me')).toEqual([]);
    expect(JSON.stringify([...b.messages, ...a.events('table:shared')])).not.toMatch(new RegExp(`own-|${p.playerId}`));
  });
  it('a round that shares a shoe tells everybody at the table what the cards are bound to, before the first bet', async () => {
    const i = await instance();
    const a = await i.connect((await k.register()).token);
    await a.subscribe('table:shoe');
    const shoe = { roundId: 'shoe-1', start: 9, commitment: 'c'.repeat(64), preparing: false };
    await publish('rgs.round.opened@3', { ...ref('shoe', 'shoe-2'), playerId: null, ...pinned, sequence: 2, mode: 'live', drawMode: 'standard', openedAt: at, closesAt: at, shoe });
    expect((await a.next((m) => m.event === 'round.opened')).payload).toEqual({ roundId: 'shoe-2', sequence: 2, openedAt: at, closesAt: at, configKey: 'roulette', configVersion: 1, shoe });
  });
  it('a wheel that has stopped at a bonus tells everybody at the table so much, and its end when there is one', async () => {
    const i = await instance();
    const a = await i.connect((await k.register()).token);
    await a.subscribe('table:wheel');
    const r = { ...ref('wheel', 'wheel-1'), playerId: null, ...pinned };
    const known = { topSlot: { segment: 'pachinko', multiplier: 5 }, wheel: { index: 10, segment: 'pachinko' }, topSlotHit: true };
    await publish('rgs.round.bonus@1', { ...r, results: known, announcedAt: at, bonusAt: '2026-01-01T00:00:09.000Z' });
    await publish('rgs.round.resolved@2', { ...r, results: { ...known, bonus: { type: 'pachinko' } }, outcomeHash: 'a'.repeat(64), resolvedAt: at });
    await a.next((m) => m.event === 'round.resolved');
    expect(a.events('table:wheel').map((m) => [m.event, m.payload])).toEqual([['round.bonus', { roundId: 'wheel-1', results: known, bonusAt: '2026-01-01T00:00:09.000Z' }], ['round.resolved', { roundId: 'wheel-1', results: { ...known, bonus: { type: 'pachinko' } }, resolvedAt: at }]]);
  });
  it('the channel of somebody else cannot be named', async () => {
    const i = await instance();
    const [p, q] = [await k.register(), await k.register()];
    const b = await i.connect(q.token);
    for (const channel of [`player:${p.playerId}`, 'player:', '', 'table:', 'table:A B', 'everything', 'table:x:y']) b.send({ type: 'subscribe', channel });
    await vi.waitFor(() => expect(b.messages.filter((m) => m.type === 'error')).toHaveLength(7));
    await settledBet(p.playerId);
    await settledBet(q.playerId, '7');
    await b.next((m) => m.event === 'bet.settled');
    expect(b.events().map((m) => m.payload.payout)).toEqual(['7']);
  });
  it('refuses nonsense and goes on', async () => {
    const i = await instance();
    const c = await i.connect((await k.register()).token);
    for (const m of ['nonsense', '[]', '{}', { type: 'bet' }, { type: 'subscribe', channel: 'me', extra: 1 }, { type: 'subscribe', channel: 'me', since: -1 }]) c.send(m);
    await vi.waitFor(() => expect(c.messages.filter((m) => m.type === 'error')).toHaveLength(6));
    for (let n = 0; n < 12; n++) c.send({ type: 'subscribe', channel: `table:t${n}` });
    await c.next((m) => m.message === 'too many channels');
    c.send({ type: 'ping' });
    await c.next((m) => m.type === 'pong');
    c.ws.send('x'.repeat(5_000));
    expect(await c.ended).toBe(1009);
  });
});

describe('coming back', () => {
  it('gets what it missed, in order, once, and goes on from there', async () => {
    const i = await instance();
    const { token } = await k.register();
    const a = await i.connect(token);
    await a.subscribe('table:back');
    await lock('back', 'r1');
    const seen = (await a.next((m) => m.event === 'round.locked')).seq;
    a.ws.terminate();
    for (let n = 2; n <= 451; n++) await lock('back', `r${n}`);
    const b = await i.connect(token);
    await b.subscribe('table:back', seen);
    await lock('back', 'r452');
    await vi.waitFor(() => expect(b.events()).toHaveLength(451), { timeout: 10_000 });
    // Rounds have their own partitions, so that two of them can overtake each other on their way to the channel. The channel has one order.
    expect(b.events().map((m) => m.payload.roundId).sort()).toEqual(Array.from({ length: 451 }, (_, n) => `r${n + 2}`).sort());
    expect(b.events().map((m) => m.seq)).toEqual(Array.from({ length: 451 }, (_, n) => n + 2));
    expect(b.messages.some((m) => m.type === 'resync')).toBe(false);
  });
  it('and those who are further on are told nothing twice', async () => {
    const i = await instance({ pollMs: 3_600_000 }, false); // looks only when it is told to
    const { token } = await k.register();
    const written = (n: number) => vi.waitFor(async () => expect((await k.db.pool.query(`select 1 from realtime_events where channel = 'table:calm'`)).rowCount).toBe(n));
    const a = await i.connect(token);
    await a.subscribe('table:calm');
    for (let n = 1; n <= 20; n++) await lock('calm', `r${n}`);
    await written(20);
    i.sockets.wake();
    await vi.waitFor(() => expect(a.events()).toHaveLength(20));
    await lock('calm', 'r21');
    await written(21);
    const b = await i.connect(token);
    await b.subscribe('table:calm', 3); // now both are behind, by one event and by eighteen
    await vi.waitFor(() => expect([a.events('table:calm').at(-1).seq, b.events('table:calm').at(-1)?.seq]).toEqual([21, 21]));
    expect(a.events().map((m) => m.seq)).toEqual(Array.from({ length: 21 }, (_, n) => n + 1));
    expect(b.events().map((m) => m.seq)).toEqual(Array.from({ length: 18 }, (_, n) => n + 4));
  });
  it('is told to load everything anew when that is gone, or its number is not one of ours', async () => {
    const i = await instance();
    const { token } = await k.register();
    for (let n = 1; n <= 5; n++) await lock('gone', `r${n}`);
    await vi.waitFor(async () => expect((await k.db.pool.query(`select 1 from realtime_events where channel = 'table:gone'`)).rowCount).toBe(5));
    await k.db.pool.query(`delete from realtime_events where channel = 'table:gone' and seq <= 3`);
    const c = await i.connect(token);
    await c.subscribe('table:gone', 1);
    expect(await c.next((m) => m.type === 'resync')).toMatchObject({ channel: 'table:gone', seq: 5 });
    await c.subscribe('table:gone', 3);
    await vi.waitFor(() => expect(c.events().map((m) => m.seq)).toEqual([4, 5]));
    await c.subscribe('table:gone', 99);
    await vi.waitFor(() => expect(c.messages.filter((m) => m.type === 'resync')).toHaveLength(2));
    await c.subscribe('table:gone', 5);
    await lock('gone', 'r6');
    await vi.waitFor(() => expect(c.events().map((m) => m.seq)).toEqual([4, 5, 6]));
  });
  it('an event that is delivered twice is told once, and one from long ago not at all', async () => {
    const i = await instance();
    const c = await i.connect((await k.register()).token);
    await c.subscribe('table:twice');
    const payload = { ...ref('twice'), lockedAt: at };
    const e = { id: 'rgs:900001', type: 'rgs.round.locked', version: 1, key: 'r1', occurredAt: new Date().toISOString(), producer: 'rgs', payload };
    await broker.publish('rgs.round', 'r1', e);
    await broker.publish('rgs.round', 'r1', e);
    await publish('rgs.round.voided@1', { ...ref('twice'), reason: 'operator', voidedAt: at }, new Date(Date.now() - 2 * 3_600_000));
    await lock('twice', 'r1');
    await vi.waitFor(() => expect(c.events().map((m) => [m.seq, m.event])).toEqual([[1, 'round.locked'], [2, 'round.locked']]));
  });
  it('another instance, which did not consume the event, tells it too', async () => {
    const [i, j] = [await instance(), await instance({}, false)];
    const { token } = await k.register();
    const [a, b] = [await i.connect(token), await j.connect(token)];
    await a.subscribe('table:both');
    await b.subscribe('table:both');
    await Promise.all(Array.from({ length: 40 }, (_, n) => lock('both', `r${n}`)));
    for (const c of [a, b]) await vi.waitFor(() => expect(c.events().map((m) => m.seq)).toEqual(Array.from({ length: 40 }, (_, n) => n + 1)));
  });
});

describe('bad company', () => {
  it('a client that does not read is cut off, the others are not', async () => {
    const i = await instance({ maxBufferedBytes: 20_000, stallMs: 500, stallCheckMs: 20 });
    const [p, q] = [await k.register(), await k.register()];
    const good = await i.connect(q.token);
    await good.subscribe('table:slow');
    // A client of our own that stops reading right after the handshake.
    const socket = connect(i.port, '127.0.0.1');
    socket.on('error', () => undefined);
    socket.write(`GET /v1/realtime?ticket=${await i.ticket(p.token)} HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`);
    await vi.waitFor(() => expect(i.sockets.size).toBe(2));
    const text = Buffer.from(JSON.stringify({ type: 'subscribe', channel: 'table:slow' }));
    socket.write(Buffer.concat([Buffer.from([0x81, 0x80 | text.length, 0, 0, 0, 0]), text]));
    socket.pause();
    await new Promise((ok) => setTimeout(ok, 50));
    let n = 0;
    // The system takes some of it, how much differs. Written until nothing goes through any more; see sockets.test.ts for the exact rule.
    await k.db.pool.query(`insert into realtime_channels values ('table:slow', 0) on conflict do nothing`);
    while (i.sockets.size === 2 && n < 60_000) {
      await k.db.pool.query(`with s as (update realtime_channels set last_seq = last_seq + 200 where channel = 'table:slow' returning last_seq) insert into realtime_events (channel, seq, type, payload) select 'table:slow', s.last_seq - 200 + g, 'round.locked', jsonb_build_object('x', repeat('x', 5000)) from s, generate_series(1, 200) g`);
      n += 200;
      i.sockets.wake();
      await new Promise((ok) => setTimeout(ok, 5));
    }
    expect(i.sockets.size).toBe(1);
    await vi.waitFor(() => expect(good.events()).toHaveLength(n), { timeout: 10_000 });
    socket.destroy();
  });
  it('a flood of messages ends the connection', async () => {
    const i = await instance({ rate: { capacity: 10, perSecond: 1 } });
    const c = await i.connect((await k.register()).token);
    for (let n = 0; n < 50; n++) c.send({ type: 'ping' });
    expect(await c.ended).toBe(CLOSE.flood);
    expect(c.messages.filter((m) => m.type === 'pong').length).toBeLessThanOrEqual(10);
  });
  it('the oldest connection of a player makes room for a sixth', async () => {
    const i = await instance();
    const { token } = await k.register();
    const all: Client[] = [];
    for (let n = 0; n < 6; n++) all.push(await i.connect(token));
    expect(await all[0]!.ended).toBe(CLOSE.replaced);
    await vi.waitFor(() => expect(i.sockets.size).toBe(5));
    expect(all[1]!.ws.readyState).toBe(WebSocket.OPEN);
  });
  it('whoever does not answer a ping is gone', async () => {
    const i = await instance({ heartbeatMs: 400 });
    const { token } = await k.register();
    const alive = await i.connect(token);
    const dead = new Client(i.port, await i.ticket(token));
    (dead.ws as unknown as { _autoPong: boolean })._autoPong = false;
    await dead.opened;
    expect(await dead.ended).toBe(1006);
    expect(alive.ws.readyState).toBe(WebSocket.OPEN);
  });
});

describe('the end', () => {
  it('of a session closes its sockets, and only those', async () => {
    const i = await instance({ sessionCheckMs: 20 });
    const [p, q] = [await k.register(), await k.register()];
    const [a, b] = [await i.connect(p.token), await i.connect(q.token)];
    await k.request('POST', '/v1/auth/logout', { token: p.token });
    expect(await a.ended).toBe(CLOSE.sessionEnded);
    expect(b.ws.readyState).toBe(WebSocket.OPEN);
    // An operator blocks the account: told by an event.
    await publish('player.status_changed@1', { playerId: q.playerId, from: 'active', to: 'blocked', reason: 'fraud', actor: 'ops', selfExcludedUntil: null });
    expect(await b.ended).toBe(CLOSE.sessionEnded);
    expect((await k.request('GET', '/v1/auth/sessions', { token: q.token })).status).toBe(401);
  });
  it('of an exclusion does not log the player out', async () => {
    const i = await instance({ sessionCheckMs: 20 });
    const p = await k.register();
    const c = await i.connect(p.token);
    await publish('player.status_changed@1', { playerId: p.playerId, from: 'active', to: 'self_excluded', reason: 'player request', actor: 'player', selfExcludedUntil: at });
    await c.next((m) => m.event === 'player.status');
    expect((await k.request('GET', '/v1/auth/sessions', { token: p.token })).status).toBe(200);
  });
  it('of the server is announced, and nobody can hold it up', async () => {
    const i = await instance();
    const { token } = await k.register();
    const polite = await i.connect(token);
    const deaf = connect(i.port, '127.0.0.1');
    deaf.on('error', () => undefined);
    deaf.write(`GET /v1/realtime?ticket=${await i.ticket(token)} HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`);
    await vi.waitFor(() => expect(i.sockets.size).toBe(2));
    const t = performance.now();
    await i.app.close();
    expect(performance.now() - t).toBeLessThan(5_000);
    expect(await polite.ended).toBe(CLOSE.away);
    expect(i.errors).toEqual([]);
    deaf.destroy();
  });
});

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_CARDS } from '@gp/cashier';
import { createServiceIdentity } from '@gp/http-kit';
import { serviceKey, smoke, until, webOrigins, type Login, type Ports } from '../src/index';
import { startPlatform, type Platform } from './platform';

let platform: Platform;
let dbs: Platform['dbs'];
let secrets: Platform['secrets'];
let log: string[];
let ports: Ports;
let people: Platform['people'];
let origin: string;
/** Whatever must not turn up anywhere. */
const confidential: string[] = [];

beforeAll(async () => {
  platform = await startPlatform('e2e', { only: { cashier: { SANDBOX_PROCESSING_MS: '500' }, rgs: { ALLOW_TEST_GAMES: 'true' } }, seed: { windowMs: 3_000, pauseMs: 500 } });
  ({ dbs, secrets, log, ports, people } = platform);
  origin = webOrigins(ports)[0]!;
}, 60_000);
afterAll(async () => { await platform?.stop(); }, 60_000);

const http = async (port: keyof Ports, method: string, path: string, token?: string, body?: object, headers: Record<string, string> = {}) => {
  const r = await fetch(`http://127.0.0.1:${ports[port]}${path}`, { method, headers: { origin, ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, body: (await r.json().catch(() => null)) as any, cookie: r.headers.get('set-cookie') ?? '' };
};
const operatorCall = async (service: 'ledger', path: string) => (await fetch(`http://127.0.0.1:${ports[service]}${path}`, { headers: createServiceIdentity('operator', serviceKey(secrets, 'operator')).headersFor(service)() })).json() as any;
let n = 0;
async function register() {
  const username = `e2e.player${++n}`;
  const password = `the password of player ${n}`;
  let r!: Awaited<ReturnType<typeof http>>;
  // All of them come from one address, which may not register as often as it likes.
  await until(async () => { r = await http('gateway', 'POST', '/v1/auth/register', undefined, { username, email: `${username}@example.com`, password, ageConfirmed: true }); return r.status !== 429; }, 'the address to be let in again');
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  confidential.push(password, r.body.accessToken, /gp_refresh=([^;]+)/.exec(r.cookie)![1]!, `${username}@example.com`);
  const get = async (path: string): Promise<any> => (await http('gateway', 'GET', path, r.body.accessToken)).body;
  // The rules hear of a new player through an event. Until then they refuse with a 503 that can be repeated.
  await until(async () => (await http('gateway', 'GET', '/v1/play-session', r.body.accessToken)).status === 200, 'the rules to know the player');
  return {
    username, password, token: r.body.accessToken as string, playerId: r.body.playerId as string, get,
    cash: async () => BigInt((await get('/v1/balances')).balances.find((b: any) => b.currency === 'DEMO').cash),
    /** Until it is decided. */
    deposit: async (amount: string, number = '4242424242424242') => {
      const card = await http('gateway', 'POST', '/v1/cashier/card-tokens', r.body.accessToken, { number, expMonth: 11, expYear: 2088, cvv: '739' });
      const d = await http('gateway', 'POST', '/v1/deposits', r.body.accessToken, { depositKey: randomUUID(), currency: 'DEMO', amount, cardToken: card.body.token });
      expect(d.status, JSON.stringify(d.body)).toBe(201);
      let now = d.body;
      await until(async () => { now = await get(`/v1/deposits/${d.body.depositId}`); return !['CREATED', 'AUTHORIZING', 'AUTHORIZED'].includes(now.state); }, 'the deposit');
      return now;
    },
  };
}
const enter = async (who: Login) => { const r = await http('backoffice', 'POST', '/v1/auth/login', undefined, who); confidential.push(r.body.token); return r.body.token as string; };

describe('the platform', () => {
  it('registration, deposit, roulette, credit by an operator: everybody sees the same balance', async () => {
    confidential.push(people.admin!.password, people.approver!.password, people.player!.password);
    const lines: string[] = [];
    await smoke({
      gateway: `http://127.0.0.1:${ports.gateway}`, backoffice: `http://127.0.0.1:${ports.backoffice}`, origin, admin: people.admin!, approver: people.approver!, say: (l) => lines.push(l),
      ledgerAudit: (c) => operatorCall('ledger', `/v1/audit/${c}`),
    });
    expect(lines).toHaveLength(8);
    expect(lines[3]).toContain('played a hand of blackjack');
    expect(lines[4]).toContain('played a round of baccarat');
    expect(lines[5]).toContain('bet on everything at the money wheel');
    expect(lines[6]).toContain('added 12.34 alone and 200.00 with a second person');
  }, 180_000);

  it('an exclusion holds everywhere: no deposit, no bet, and a credit only as an exception', async () => {
    const p = await register();
    expect((await p.deposit('5000')).state).toBe('CREDITED');
    const x = await http('gateway', 'POST', '/v1/self-exclusion', p.token, { days: 7, confirm: true });
    expect(x.body.status).toBe('self_excluded');
    let d: any;
    await until(async () => { d = await p.deposit('100'); return d.state === 'DECLINED'; }, 'the exclusion to arrive at the rules');
    expect(d.reason).toMatch(/^rules:(player_status|self_exclusion)$/);
    let round: any;
    await until(async () => { round = (await p.get('/v1/tables/roulette-live/round')).round; return round.state === 'OPEN' && round.bettingMsLeft > 1_000; }, 'a round');
    const bet = await http('gateway', 'POST', `/v1/rounds/${round.roundId}/bets`, p.token, { betKey: randomUUID(), currency: 'DEMO', amount: '100', selection: { type: 'red' } });
    expect(bet).toMatchObject({ status: 403, body: { error: { code: 'RULE_VIOLATION' } } });
    const admin = await enter(people.admin!);
    const adjust = (o: object) => http('backoffice', 'POST', `/v1/players/${p.playerId}/adjustments`, admin, { currency: 'DEMO', amount: '100', direction: 'credit', reasonCode: 'goodwill', note: 'end to end test', idempotencyKey: randomUUID(), ...o });
    expect(await adjust({})).toMatchObject({ status: 403, body: { error: { detail: { rule: 'override_required' } } } });
    expect((await adjust({ overrideReason: 'a winning from before' })).body.state).toBe('EXECUTED');
    expect((await adjust({ direction: 'debit', amount: '50' })).body.state).toBe('EXECUTED');
    expect((await adjust({ direction: 'debit', amount: '6000' })).body).toMatchObject({ state: 'FAILED', failure: 'insufficient_funds' });
    expect((await http('gateway', 'POST', '/v1/auth/login', undefined, { identifier: p.username, password: p.password })).status).toBe(200); // looking is allowed
  }, 60_000);

  it('a deposit is refunded by two people, and the money leaves the player', async () => {
    const p = await register();
    const d = await p.deposit('3000');
    const [admin, approver] = [await enter(people.admin!), await enter(people.approver!)];
    const r = await http('backoffice', 'POST', `/v1/players/${p.playerId}/deposits/${d.depositId}/refund`, admin, { note: 'the player asked for it', idempotencyKey: randomUUID() });
    expect(r.body).toMatchObject({ state: 'PENDING', amount: '3000' });
    const done = await http('backoffice', 'POST', `/v1/requests/${r.body.requestId}/approve`, approver, {});
    expect(done.body.request.state).toBe('EXECUTED');
    expect(await p.cash()).toBe(0n);
    expect((await p.get(`/v1/deposits/${d.depositId}`))).toMatchObject({ state: 'REFUNDED', refund: { state: 'done' } });
    expect((await p.get('/v1/statement')).entries.map((e: any) => e.kind)).toEqual(['deposit_refund', 'deposit']);
  }, 30_000);

  it('a processing card is credited later, and a deposit limit counts deposits but no credits by operators', async () => {
    const p = await register();
    const put = await http('gateway', 'PUT', '/v1/limits', p.token, { currency: 'DEMO', kind: 'deposit', period: 'day', amount: '1000' });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    // Not the one from above: what one operator may do alone counts for the whole day.
    const admin = await enter(people.approver!);
    expect((await http('backoffice', 'POST', `/v1/players/${p.playerId}/adjustments`, admin, { currency: 'DEMO', amount: '5000', direction: 'credit', reasonCode: 'goodwill', note: 'end to end test', idempotencyKey: randomUUID() })).body.state).toBe('EXECUTED');
    expect((await p.deposit('1000', '4000000000000077')).state).toBe('CREDITED');
    expect(await p.deposit('100')).toMatchObject({ state: 'DECLINED', reason: 'rules:deposit_limit' });
    expect(await p.cash()).toBe(6_000n);
  }, 40_000);

  it('one player gets nowhere with what belongs to another', async () => {
    const [a, b] = [await register(), await register()];
    const d = await a.deposit('1000');
    for (const path of [`/v1/deposits/${d.depositId}`, `/v1/players/${a.playerId}/balances/DEMO`, `/v1/bets/${randomUUID()}`]) expect((await http('gateway', 'GET', path, b.token)).status, path).toBe(404);
    expect((await b.get('/v1/deposits')).deposits).toEqual([]);
    await http('gateway', 'POST', '/v1/play-session', a.token, {});
    const { session } = await a.get('/v1/play-session');
    expect((await http('gateway', 'POST', `/v1/play-session/${session.id}/end`, b.token, {})).status).toBe(404);
    const { token } = (await http('gateway', 'POST', '/v1/cashier/card-tokens', a.token, { number: '4242424242424242', expMonth: 11, expYear: 2088, cvv: '739' })).body;
    expect(await http('gateway', 'POST', '/v1/deposits', b.token, { depositKey: 'k', currency: 'DEMO', amount: '500', cardToken: token })).toMatchObject({ status: 400, body: { error: { detail: { reason: 'unknown_card' } } } });
  }, 30_000);

  it('an operator who blocks a player ends the sessions', async () => {
    const p = await register();
    const approver = await enter(people.approver!); // support may do that
    expect((await http('backoffice', 'PUT', `/v1/players/${p.playerId}/status`, approver, { status: 'blocked', reason: 'end to end test' })).body.status).toBe('blocked');
    await until(async () => (await http('gateway', 'GET', '/v1/me', p.token)).status === 401, 'the session to end');
    expect((await http('gateway', 'POST', '/v1/auth/login', undefined, { identifier: p.username, password: p.password })).status).toBe(403);
    const page = (await http('backoffice', 'GET', `/v1/players/${p.playerId}`, approver)).body;
    expect(page).toMatchObject({ player: { status: 'blocked' }, account: { username: p.username }, unavailable: [] });
  }, 30_000);
});

describe('blackjack', () => {
  const act = (token: string, roundId: string, turn: number, action: string, o: object = {}) => http('gateway', 'POST', `/v1/rounds/${roundId}/actions`, token, { seat: 0, turn, action, actionId: randomUUID(), ...o });
  /** A hand at a table with known cards, dealt. */
  const dealt = async (p: Awaited<ReturnType<typeof register>>, tableId: string, amount = '1000') => {
    const r = await http('gateway', 'POST', '/v1/instant-rounds', p.token, { roundKey: randomUUID(), tableId });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const { roundId } = r.body;
    expect((await http('gateway', 'POST', `/v1/rounds/${roundId}/bets`, p.token, { betKey: randomUUID(), currency: 'DEMO', amount, selection: { seat: 0 } })).status).toBe(201);
    expect((await http('gateway', 'POST', `/v1/rounds/${roundId}/play`, p.token, { clientSeed: 'mine' })).body.state).toBe('PLAYING');
    return roundId as string;
  };
  const verified = async (roundId: string) => {
    let v: any;
    await until(async () => { v = await platform.operator('POST', `/v1/audit/rounds/${roundId}/verify`, {}); return v.finished; }, 'the round to be finished');
    expect(v).toMatchObject({ ok: true, problems: [], unchecked: [] });
  };

  it('split, double and insurance move real money through wallet, rules and ledger, and the round verifies', async () => {
    // Eights against a six: 8 and 3, 8 and T; the dealer has 6, T and T.
    await platform.scriptedTable('bj-split', '8S 6D 8H TD 3S TC TH 2C 9S 4C');
    await platform.scriptedTable('bj-insured', 'TS AD 9H KD');
    const p = await register();
    expect((await p.deposit('10000')).state).toBe('CREDITED');
    const roundId = await dealt(p, 'bj-split');
    const split = await act(p.token, roundId, 0, 'split');
    expect(split.body, JSON.stringify(split.body)).toMatchObject({ round: { state: 'PLAYING', play: { hand: { seats: [{ active: 0, hands: [{ cards: ['8S', '3S'] }, { cards: ['8H', 'TH'] }] }] } } } });
    expect((await act(p.token, roundId, 1, 'double')).status).toBe(200);
    expect(await p.cash()).toBe(7_000n);
    const end = await act(p.token, roundId, 2, 'stand');
    expect(end.body.round.results).toMatchObject({ dealer: { cards: ['6D', 'TD', 'TC'] }, seats: [{ hands: [{ result: 'win', doubled: true, total: 20 }, { result: 'win' }] }] });
    await until(async () => (await p.cash()) === 13_000n, 'the winnings');
    await verified(roundId);

    const insured = await dealt(p, 'bj-insured');
    expect((await act(p.token, insured, 0, 'insurance')).body.round.results.dealer.blackjack).toBe(true);
    await until(async () => (await p.cash()) === 13_000n, 'insurance to even it out');
    await verified(insured);
    const { items } = await p.get('/v1/history');
    expect(items.map((b: any) => [b.betType, b.amount, b.payout])).toEqual([['insurance', '500', '1500'], ['main', '1000', '0'], ['double', '1000', '2000'], ['split', '1000', '2000'], ['main', '1000', '2000']]);
    expect((await p.get('/v1/statement?limit=100')).entries.reduce((a: bigint, e: any) => a + BigInt(e.cash), 0n)).toBe(13_000n);
  }, 60_000);

  it('a limit and an exclusion that come between the deal and a double stop the double, not the hand', async () => {
    await platform.scriptedTable('bj-double', '5S 6D 6H TD 9S TC');
    for (const how of ['limit', 'exclusion'] as const) {
      const p = await register();
      expect((await p.deposit('10000')).state).toBe('CREDITED');
      const roundId = await dealt(p, 'bj-double');
      if (how === 'limit') expect((await http('gateway', 'PUT', '/v1/limits', p.token, { currency: 'DEMO', kind: 'wager', period: 'day', amount: '1500' })).status).toBe(200);
      else {
        expect((await http('gateway', 'POST', '/v1/self-exclusion', p.token, { days: 7, confirm: true })).body.status).toBe('self_excluded');
        await until(async () => (await p.deposit('100')).state === 'DECLINED', 'the exclusion to arrive at the rules');
      }
      const refused = await act(p.token, roundId, 0, 'double');
      expect(refused, how).toMatchObject({ status: 403, body: { error: { code: 'RULE_VIOLATION' } } });
      expect(refused.body.error.detail.rule).toMatch(how === 'limit' ? /^wager_limit$/ : /^(player_status|self_exclusion)$/);
      // What was dealt is played to its end: 11 and a nine.
      expect((await act(p.token, roundId, 0, 'hit')).body.round.play.hand.seats[0]).toMatchObject({ turn: 1, hands: [{ total: 20, doubled: false }] });
      expect((await act(p.token, roundId, 1, 'stand')).body.round.state).toMatch(/SETTLING|SETTLED/);
      await verified(roundId);
      await until(async () => (await http('gateway', 'GET', `/v1/rounds/${roundId}/hand`, p.token)).body.seats[0].stakes[0].payout === '2000', 'the payout');
    }
  }, 60_000);

  it('nobody but the player can see a round for one player, while it is played and afterwards', async () => {
    await platform.scriptedTable('bj-spy', '5S 9D 6H 8D 4S TC');
    const [a, b] = [await register(), await register()];
    expect((await a.deposit('10000')).state).toBe('CREDITED');
    const { ticket } = (await http('gateway', 'POST', '/v1/realtime/ticket', b.token, {})).body;
    const heard: any[] = [];
    const socket = new WebSocket(`ws://127.0.0.1:${ports.gateway}/v1/realtime?ticket=${ticket}`, { headers: { origin } } as never);
    socket.addEventListener('message', (m) => heard.push(JSON.parse(String(m.data))));
    try {
      await until(async () => heard.some((m) => m.type === 'hello'), 'the live connection');
      for (const channel of ['table:bj-spy', 'table:blackjack-live']) socket.send(JSON.stringify({ type: 'subscribe', channel }));
      await until(async () => heard.filter((m) => m.type === 'subscribed' && m.channel.startsWith('table:')).length === 2, 'the subscriptions');

      /** What B gets for everything that can be asked about the round, and A for the round itself. */
      const look = async (roundId: string, betId: string | undefined, state: RegExp) => {
        for (const path of [`/v1/rounds/${roundId}`, `/v1/rounds/${roundId}/hand`, ...(betId ? [`/v1/bets/${betId}`] : [])]) {
          const r = await http('gateway', 'GET', path, b.token);
          expect([path, r.status, r.body.error?.code]).toEqual([path, 404, 'NOT_FOUND']);
        }
        expect(await http('gateway', 'GET', `/v1/rounds/${roundId}`, a.token)).toMatchObject({ status: 200, body: { roundId, state: expect.stringMatching(state) } });
      };
      const { roundId } = (await http('gateway', 'POST', '/v1/instant-rounds', a.token, { roundKey: randomUUID(), tableId: 'bj-spy' })).body;
      await look(roundId, undefined, /^OPEN$/);
      const bet = { betKey: randomUUID(), currency: 'DEMO', amount: '1000', selection: { seat: 0 } };
      expect((await http('gateway', 'POST', `/v1/rounds/${roundId}/bets`, b.token, bet)).status).toBe(404);
      const placed = await http('gateway', 'POST', `/v1/rounds/${roundId}/bets`, a.token, bet);
      expect(placed.status).toBe(201);
      expect((await http('gateway', 'POST', `/v1/rounds/${roundId}/play`, b.token, { clientSeed: 'theirs' })).status).toBe(404);
      expect((await http('gateway', 'POST', `/v1/rounds/${roundId}/play`, a.token, { clientSeed: 'mine' })).body.state).toBe('PLAYING');
      await look(roundId, placed.body.betId, /^PLAYING$/);
      expect((await act(b.token, roundId, 0, 'stand')).status).toBe(404);
      expect((await act(a.token, roundId, 0, 'stand')).status).toBe(200);
      await verified(roundId);
      await look(roundId, placed.body.betId, /^SETTLED$/);
      expect((await http('gateway', 'GET', '/v1/tables/bj-spy/round', b.token)).status).toBe(404);
      expect((await b.get('/v1/history')).items).toEqual([]);

      // Events of rounds are on one topic. When a later round at the live table has ended, those of A's round have long been told.
      const after = heard.length;
      await until(async () => heard.slice(after).filter((m) => m.event === 'round.opened').length >= 2, 'rounds at the live table', 60_000);
      expect(heard.filter((m) => m.type === 'event' && m.channel === 'table:bj-spy')).toEqual([]);
      expect(JSON.stringify(heard)).not.toContain(roundId);
      const live = heard.filter((m) => m.event === 'round.opened').at(-1).payload.roundId;
      const seen = await Promise.all([a, b].map((p) => http('gateway', 'GET', `/v1/rounds/${live}`, p.token)));
      for (const r of seen) { expect(r).toMatchObject({ status: 200, body: { roundId: live, mode: 'live' } }); expect(JSON.stringify(r.body)).not.toMatch(new RegExp(`${a.playerId}|${b.playerId}|playerId`)); }
    } finally { socket.close(); }
  }, 90_000);

  it('at a live table two players sit next to each other, and neither can play for the other', async () => {
    const [a, b] = [await register(), await register()];
    for (const p of [a, b]) expect((await p.deposit('10000')).state).toBe('CREDITED');
    let round: any;
    await until(async () => { round = (await a.get('/v1/tables/blackjack-live/round')).round; return round.state === 'OPEN' && round.bettingMsLeft > 1_500; }, 'a round', 60_000);
    const sit = (p: typeof a, seat: number) => http('gateway', 'POST', `/v1/rounds/${round.roundId}/bets`, p.token, { betKey: randomUUID(), currency: 'DEMO', amount: '200', selection: { seat } });
    expect((await sit(a, 1)).status).toBe(201);
    expect(await sit(b, 1)).toMatchObject({ status: 403, body: { error: { detail: { rule: 'seat_taken' } } } });
    expect((await sit(b, 3)).status).toBe(201);
    let hand: any;
    await until(async () => { hand = (await a.get(`/v1/rounds/${round.roundId}/hand`)); return hand.round.play.hand !== null; }, 'the deal');
    expect(hand.round.play.taken).toEqual([1, 3]);
    expect(JSON.stringify(hand)).not.toContain(b.playerId);
    expect((await act(b.token, round.roundId, 0, 'stand', { seat: 1 })).status).toBe(404);
    // Each on their own clock: both stand as long as there is something to decide.
    for (const [p, seat] of [[a, 1], [b, 3]] as const) {
      for (;;) {
        const h = await p.get(`/v1/rounds/${round.roundId}/hand`);
        const free = h.seats[0].legal.filter((x: any) => x.stake === null).map((x: any) => x.action);
        if (free.length === 0) { if (h.round.state === 'PLAYING' && h.round.play.hand.phase === 'insurance') { await act((p === a ? b : a).token, round.roundId, 0, 'no_insurance', { seat: p === a ? 3 : 1 }); continue; } break; }
        const turn = h.round.play.hand.seats.find((s: any) => s.seat === seat).turn;
        expect((await act(p.token, round.roundId, turn, free.includes('stand') ? 'stand' : 'no_insurance', { seat })).status).toBe(200);
      }
    }
    await verified(round.roundId);
    const { results } = (await a.get(`/v1/rounds/${round.roundId}`));
    // Whoever watches sees the whole table, but not who sits there or for how much.
    const watched = await (await register()).get(`/v1/rounds/${round.roundId}`);
    expect(watched).toMatchObject({ results, play: { taken: [1, 3], hand: { seats: [{ seat: 1 }, { seat: 3 }] } } });
    expect(JSON.stringify(watched)).not.toMatch(new RegExp(`${a.playerId}|${b.playerId}|"(playerId|stakes?|amount|payout)"`));
    expect(results.seats.map((s: any) => s.seat)).toEqual([1, 3]);
  }, 90_000);
});

describe('baccarat', () => {
  const place = (token: string, roundId: string, type: string, amount = '1000') => http('gateway', 'POST', `/v1/rounds/${roundId}/bets`, token, { betKey: randomUUID(), currency: 'DEMO', amount, selection: { type } });
  const verified = async (roundId: string) => {
    let v: any;
    await until(async () => { v = await platform.operator('POST', `/v1/audit/rounds/${roundId}/verify`, {}); return v.finished; }, 'the round to be finished');
    expect(v).toMatchObject({ ok: true, problems: [], unchecked: [] });
  };
  const open = async (token: string, tableId: string): Promise<string> => { const r = await http('gateway', 'POST', '/v1/instant-rounds', token, { roundKey: randomUUID(), tableId }); expect(r.status, JSON.stringify(r.body)).toBe(200); return r.body.roundId; };

  it('every bet moves real money as the cards say, commission included, and the round verifies', async () => {
    // One card is burned. Player 5 and a ten; banker 4, who stands against a ten: 5 to 4. Then the banker with 7 to 6, and a tie with two pairs.
    await platform.scriptedBaccarat('bac-player', 'AS 2S 2H TD 3H 4D KS');
    await platform.scriptedBaccarat('bac-banker', 'AS 2S 3H TD 3D 7D');
    await platform.scriptedBaccarat('bac-tie', 'AS 2S 3H KD 3D KC 6D');
    const p = await register();
    expect((await p.deposit('20000')).state).toBe('CREDITED');
    let cash = 20_000n;
    const play = async (tableId: string, expected: Record<string, bigint>, result: object) => {
      const roundId = await open(p.token, tableId);
      for (const type of Object.keys(expected)) expect((await place(p.token, roundId, type)).status, type).toBe(201);
      expect((await http('gateway', 'POST', `/v1/rounds/${roundId}/play`, p.token, { clientSeed: 'mine' })).body.results).toMatchObject(result);
      cash += Object.values(expected).reduce((a, b) => a + b - 1_000n, 0n);
      await until(async () => (await p.cash()) === cash, `the payouts of ${tableId}`);
      await verified(roundId);
    };
    await play('bac-player', { player: 2_000n, banker: 0n, tie: 0n }, { player: { cards: ['2H', '3H', 'KS'], total: 5 }, banker: { cards: ['TD', '4D'], total: 4 }, winner: 'player' });
    await play('bac-banker', { player: 0n, banker: 1_950n }, { player: { total: 6 }, banker: { total: 7 }, winner: 'banker', playerPair: true });
    await play('bac-tie', { player: 1_000n, banker: 1_000n, tie: 9_000n, player_pair: 12_000n, banker_pair: 12_000n, either_pair: 6_000n }, { player: { total: 6 }, banker: { cards: ['KD', 'KC', '6D'], total: 6 }, winner: 'tie', playerPair: true, bankerPair: true });
  }, 60_000);

  it('limits and an exclusion hold for it', async () => {
    const p = await register();
    expect((await p.deposit('10000')).state).toBe('CREDITED');
    const roundId = await open(p.token, 'baccarat-solo');
    expect(await place(p.token, roundId, 'banker', '130')).toMatchObject({ status: 400, body: { error: { detail: { reason: 'a stake on the banker must be a multiple of 20' } } } });
    expect(await place(p.token, roundId, 'player', '50')).toMatchObject({ status: 403, body: { error: { detail: { rule: 'bet_min' } } } });
    expect((await http('gateway', 'PUT', '/v1/limits', p.token, { currency: 'DEMO', kind: 'wager', period: 'day', amount: '1500' })).status).toBe(200);
    expect((await place(p.token, roundId, 'player')).status).toBe(201);
    expect(await place(p.token, roundId, 'banker')).toMatchObject({ status: 403, body: { error: { detail: { rule: 'wager_limit' } } } });
    expect((await http('gateway', 'POST', '/v1/self-exclusion', p.token, { days: 7, confirm: true })).body.status).toBe('self_excluded');
    await until(async () => (await p.deposit('100')).state === 'DECLINED', 'the exclusion to arrive at the rules');
    expect(await place(p.token, roundId, 'player', '100')).toMatchObject({ status: 403, body: { error: { code: 'RULE_VIOLATION' } } });
  }, 60_000);

  it('nobody but the player can see a round for one player, and nobody at all a card of the live table that is still to come', async () => {
    const [a, b] = [await register(), await register()];
    for (const p of [a, b]) expect((await p.deposit('10000')).state).toBe('CREDITED');
    const { ticket } = (await http('gateway', 'POST', '/v1/realtime/ticket', b.token, {})).body;
    const heard: any[] = [];
    const socket = new WebSocket(`ws://127.0.0.1:${ports.gateway}/v1/realtime?ticket=${ticket}`, { headers: { origin } } as never);
    socket.addEventListener('message', (m) => heard.push(JSON.parse(String(m.data))));
    try {
      await until(async () => heard.some((m) => m.type === 'hello'), 'the live connection');
      for (const channel of ['table:baccarat-solo', 'table:baccarat-live']) socket.send(JSON.stringify({ type: 'subscribe', channel }));
      await until(async () => heard.filter((m) => m.type === 'subscribed' && m.channel.startsWith('table:')).length === 2, 'the subscriptions');
      const roundId = await open(a.token, 'baccarat-solo');
      const theirs = async (betId?: string) => {
        for (const path of [`/v1/rounds/${roundId}`, `/v1/rounds/${roundId}/hand`, ...(betId ? [`/v1/bets/${betId}`] : []), '/v1/tables/baccarat-solo/round', '/v1/tables/baccarat-solo/results']) expect((await http('gateway', 'GET', path, b.token)).status, path).toBe(404);
      };
      await theirs();
      expect((await place(b.token, roundId, 'player')).status).toBe(404);
      const placed = await place(a.token, roundId, 'player');
      expect((await http('gateway', 'POST', `/v1/rounds/${roundId}/play`, b.token, { clientSeed: 'theirs' })).status).toBe(404);
      expect((await http('gateway', 'POST', `/v1/rounds/${roundId}/play`, a.token, { clientSeed: 'mine' })).body.results.winner).toMatch(/player|banker|tie/);
      await verified(roundId);
      await theirs(placed.body.betId);

      // The live table, from the announcement of a round to its result.
      let live: any;
      await until(async () => { live = (await a.get('/v1/tables/baccarat-live/round')).round; return live.state === 'OPEN' && !live.shoe.preparing && live.bettingMsLeft > 1_500; }, 'a round that takes bets', 60_000);
      for (const [p, type] of [[a, 'banker'], [b, 'player']] as const) expect((await place(p.token, live.roundId, type)).status).toBe(201);
      const before = JSON.stringify([live, await b.get(`/v1/rounds/${live.roundId}`), await b.get('/v1/tables/baccarat-live/results')]);
      await until(async () => heard.some((m) => m.event === 'round.resolved' && m.payload.roundId === live.roundId), 'the result', 60_000);
      const announced = heard.find((m) => m.event === 'round.opened' && m.payload.roundId === live.roundId);
      if (announced) expect(announced.payload.shoe).toMatchObject({ commitment: live.shoe.commitment, start: live.shoe.start, preparing: false });
      await verified(live.roundId);
      const after = await b.get(`/v1/rounds/${live.roundId}`);
      expect(after).toMatchObject({ draws: [], shoe: { finished: false, commitment: live.shoe.commitment } });
      expect((await b.get('/v1/tables/baccarat-live/results')).results.at(-1)).toMatchObject({ roundId: live.roundId, results: after.results });
      // What the engine knows, and nobody else does.
      const { rows: [{ value: order }, { value: salt }] } = await dbs.get('rgs')!.pool.query('select value from round_draws where round_id = $1 order by idx', [live.shoe.roundId]);
      const coming = (order as number[]).slice(after.results.shoe.end, after.results.shoe.end + 6).join();
      const said = JSON.stringify([before, after, heard]);
      expect(said).not.toContain(coming);
      expect(said).not.toContain(salt);
      expect(said).not.toMatch(new RegExp(`${a.playerId}|${roundId}`));
      expect(heard.filter((m) => m.type === 'event' && m.channel === 'table:baccarat-solo')).toEqual([]);
    } finally { socket.close(); }
  }, 120_000);
});

describe('the money wheel', () => {
  const place = (token: string, roundId: string, type: string, amount = '1000', more: object = {}) => http('gateway', 'POST', `/v1/rounds/${roundId}/bets`, token, { betKey: randomUUID(), currency: 'DEMO', amount, selection: { type, ...more } });
  const quick = { show: { spinMs: 400, repeatMs: 100, bonusMs: { coin_flip: 200, target_hunt: 200, pachinko: 200, grand_wheel: 200 } } };
  const openRound = async (token: string, tableId: string, leftMs = 1_500): Promise<any> => {
    let r: any;
    await until(async () => { r = (await http('gateway', 'GET', `/v1/tables/${tableId}/round`, token)).body.round; return r?.state === 'OPEN' && r.bettingMsLeft > leftMs; }, `a round at ${tableId}`, 60_000);
    return r;
  };
  const closeTable = (tableId: string) => platform.operator('PATCH', `/v1/tables/${tableId}`, { status: 'closed', actor: 'test' });
  const ended = async (token: string, roundId: string): Promise<any> => { let r: any; await until(async () => { r = (await http('gateway', 'GET', `/v1/rounds/${roundId}`, token)).body; return r.finishedAt !== null; }, 'the end of the round', 60_000); return r; };
  const verified = async (roundId: string) => expect(await platform.operator('POST', `/v1/audit/rounds/${roundId}/verify`, {})).toMatchObject({ ok: true, finished: true, problems: [], unchecked: [] });

  it('a number and every bonus move real money as the wheel says, the most that can be won included, and the rounds verify', async () => {
    const row = Array.from({ length: 16 }, (_, i) => i);
    const cells = Array.from({ length: 48 }, (_, i) => i);
    await Promise.all([
      platform.scriptedWheel('w-five', 'number_5', { top_slot_segment: [2], top_slot_multiplier: [5] }, quick),
      platform.scriptedWheel('w-coin', 'coin_flip', { coin_red: [0], coin_blue: [10], coin_side: [1] }, quick),
      platform.scriptedWheel('w-hunt', 'target_hunt', { hunt_grid: [cells], hunt_target: [47], top_slot_segment: [5], top_slot_multiplier: [1] }, quick),
      platform.scriptedWheel('w-puck', 'pachinko', { pachinko_slots: [row], pachinko_drop: [14, 15, 13] }, quick),
      platform.scriptedWheel('w-grand', 'grand_wheel', { grand_spin: [9, 17, 0] }, { ...quick, currency: { maxWin: '1000000', limits: { default: { min: '100', max: '1000' } } } }),
    ]);
    const p = await register();
    expect((await p.deposit('50000')).state).toBe('CREDITED');
    let cash = 50_000n;
    const play = async (tableId: string, type: string, pays: bigint, gets = 1_000n * (pays + 1n)) => {
      const { roundId } = await openRound(p.token, tableId);
      await closeTable(tableId);
      for (const t of [type, type === 'number_1' ? 'number_2' : 'number_1']) expect((await place(p.token, roundId, t)).status).toBe(201);
      const r = await ended(p.token, roundId);
      expect(r.results, tableId).toMatchObject({ wheel: { segment: type }, multiplier: Number(pays) });
      cash += gets - 2_000n;
      await until(async () => (await p.cash()) === cash, `the payouts of ${tableId}`);
      await verified(roundId);
      return roundId;
    };
    await play('w-five', 'number_5', 50n);
    await play('w-coin', 'coin_flip', 100n);
    await play('w-hunt', 'target_hunt', 750n);
    await play('w-puck', 'pachinko', 260n);
    const capped = await play('w-grand', 'grand_wheel', 1_200n, 1_000_000n);
    const { items } = (await http('gateway', 'GET', '/v1/history?limit=5', p.token)).body;
    expect(items.find((b: any) => b.roundId === capped && b.betType === 'grand_wheel')).toMatchObject({ payout: '1000000', fullPayout: '1201000' });
    expect((await http('gateway', 'GET', '/v1/tables/w-grand/rules', p.token)).body).toMatchObject({ maxWin: { DEMO: '1000000' }, lowest: expect.arrayContaining([expect.objectContaining({ betType: 'grand_wheel', stake: '1000' })]) });
  }, 90_000);

  it('limits and an exclusion hold for it, between rounds too', async () => {
    const p = await register();
    expect((await p.deposit('10000')).state).toBe('CREDITED');
    await platform.scriptedWheel('w-limits', 'number_2', {}, { ...quick, windowMs: 12_000 });
    const { roundId } = await openRound(p.token, 'w-limits', 8_000);
    expect(await place(p.token, roundId, 'pachinko', '50')).toMatchObject({ status: 403, body: { error: { detail: { rule: 'bet_min' } } } });
    expect(await place(p.token, roundId, 'target_hunt', '1000', { pick: 4 })).toMatchObject({ status: 400 });
    expect((await http('gateway', 'PUT', '/v1/limits', p.token, { currency: 'DEMO', kind: 'wager', period: 'day', amount: '1500' })).status).toBe(200);
    expect((await place(p.token, roundId, 'number_2')).status).toBe(201);
    expect(await place(p.token, roundId, 'number_1')).toMatchObject({ status: 403, body: { error: { detail: { rule: 'wager_limit' } } } });
    expect((await http('gateway', 'POST', '/v1/self-exclusion', p.token, { days: 7, confirm: true })).body.status).toBe('self_excluded');
    await until(async () => (await p.deposit('100')).state === 'DECLINED', 'the exclusion to arrive at the rules');
    await ended(p.token, roundId);
    expect((await http('gateway', 'GET', '/v1/history', p.token)).body.items.filter((b: any) => b.state !== 'REJECTED'), 'a bet made before is played and paid').toMatchObject([{ state: 'SETTLED', payout: '3000' }]);
    const next = await openRound(p.token, 'w-limits', 8_000);
    await closeTable('w-limits');
    expect(await place(p.token, next.roundId, 'number_2', '100')).toMatchObject({ status: 403, body: { error: { code: 'RULE_VIOLATION' } } });
  }, 90_000);

  it('nobody learns the wheel before betting has ended, nor the bonus before it is drawn, from any answer, message or outbox', async () => {
    const [a, b] = [await register(), await register()];
    expect((await a.deposit('10000')).state).toBe('CREDITED');
    const { ticket } = (await http('gateway', 'POST', '/v1/realtime/ticket', b.token, {})).body;
    const heard: any[] = [];
    const socket = new WebSocket(`ws://127.0.0.1:${ports.gateway}/v1/realtime?ticket=${ticket}`, { headers: { origin } } as never);
    socket.addEventListener('message', (m) => heard.push(JSON.parse(String(m.data))));
    try {
      await until(async () => heard.some((m) => m.type === 'hello'), 'the live connection');
      socket.send(JSON.stringify({ type: 'subscribe', channel: 'table:w-secret' }));
      await platform.scriptedWheel('w-secret', 'target_hunt', { hunt_target: [47] }, { windowMs: 3_000, show: { ...quick.show, spinMs: 3_000 } });
      const { roundId, drawPlan } = await openRound(a.token, 'w-secret');
      await closeTable('w-secret');
      expect(drawPlan.map((d: any) => d.spec.purpose)).toEqual(['top_slot_segment', 'top_slot_multiplier', 'wheel']);
      expect((await place(a.token, roundId, 'target_hunt')).status).toBe(201);
      const look = async () => { const [round, table, results] = await Promise.all([b.get(`/v1/rounds/${roundId}`), b.get('/v1/tables/w-secret/round'), b.get('/v1/tables/w-secret/results')]); return { round, all: [round, table, results] }; };
      const logged = async () => (await dbs.get('rng')!.pool.query('select count(*)::int as n from draw_log where round_id = $1', [roundId])).rows[0].n as number;
      const seen: string[] = [];
      for (;;) {
        const { round, all } = await look();
        if (seen.at(-1) !== round.state) seen.push(round.state);
        if (round.state === 'OPEN') { expect(JSON.stringify(all)).not.toMatch(/"wheel":\{|topSlotHit/); if ((await look()).round.state === 'OPEN') expect(await logged()).toBe(0); }
        if (round.state === 'BONUS') {
          expect(round).toMatchObject({ draws: [], results: null, bonus: { results: { wheel: { segment: 'target_hunt' } } } });
          expect(JSON.stringify(all)).not.toMatch(/"grid"|"target"/);
          if (Date.now() < Date.parse(round.bonus.drawsFrom) - 300) expect(await logged(), 'the bonus exists nowhere').toBe(3);
        }
        if (round.finishedAt !== null) break;
        await new Promise((ok) => setTimeout(ok, 50));
      }
      expect(seen).toContain('BONUS');
      const own = () => heard.filter((m) => m.type === 'event' && m.payload.roundId === roundId);
      await until(async () => own().some((m) => m.event === 'round.settled'), 'all messages');
      expect(own().map((m) => m.event)).toEqual(['round.opened', 'round.locked', 'round.bonus', 'round.resolved', 'round.settled']);
      const [, , bonus, resolved] = own();
      expect(bonus.payload).toMatchObject({ results: { wheel: { segment: 'target_hunt' } }, bonusAt: expect.any(String) });
      expect(JSON.stringify(bonus)).not.toMatch(/grid|"target":/);
      expect(Date.parse(resolved.payload.resolvedAt)).toBeGreaterThanOrEqual(Date.parse(bonus.payload.bonusAt));
      expect(JSON.stringify(heard)).not.toContain(a.playerId);
      await verified(roundId);
    } finally { socket.close(); }
  }, 90_000);

  it('players cannot call a round off, nor ask an operator\'s route for one that runs', async () => {
    const p = await register();
    const { roundId } = await openRound(p.token, 'wheel-live');
    for (const path of ['stuck', 'stuck/confirm', 'void']) expect((await http('gateway', 'POST', `/v1/rounds/${roundId}/${path}`, p.token, { actor: 'me', reason: 'I lost' })).status).toBe(404);
    await expect(platform.operator('POST', `/v1/rounds/${roundId}/stuck`, { actor: 'anna', reason: 'x' })).rejects.toThrow('not_stuck');
    const headers = createServiceIdentity('gateway', serviceKey(secrets, 'gateway')).headersFor('rgs')();
    expect((await http('rgs', 'POST', `/v1/rounds/${roundId}/stuck`, undefined, { actor: 'a', reason: 'b' }, headers)).status).toBe(403);
  }, 120_000);
});

describe('from outside', () => {
  it('no internal service answers without a token of a service, nor with one of a player', async () => {
    const { token } = await register();
    for (const [port, path] of [['ledger', '/v1/balances/DEMO'], ['wallet', '/v1/currencies'], ['player', '/v1/players?externalRef=x'], ['rng', '/v1/audit'], ['rules', '/v1/configs/effective'], ['rgs', '/v1/tables'], ['cashier', '/v1/config'], ['gatewayInternal', '/v1/accounts?q=e2e']] as const) {
      for (const headers of [{}, { authorization: `Bearer ${token}` }, { 'x-gp-service-token': token }] as Record<string, string>[]) expect((await http(port, 'GET', path, undefined, undefined, headers)).status, port).toBe(401);
    }
  });
  it('the gateway cannot configure games, even with its own key', async () => {
    const headers = createServiceIdentity('gateway', serviceKey(secrets, 'gateway')).headersFor('rgs')();
    expect((await http('rgs', 'GET', '/v1/tables', undefined, undefined, headers)).status).toBe(200);
    expect((await http('rgs', 'POST', '/v1/platform/rtp-bounds', undefined, { version: 3, rtpFloorBps: 0, rtpCeilingBps: 10_000, loosen: true, createdBy: 'x', reason: 'x' }, headers)).status).toBe(403);
  });
});

it('the metrics tell what has happened, and nothing about anybody', async () => {
  const all = new Map<string, string>();
  for (const [s, port] of [['ledger', 'ledger'], ['wallet', 'wallet'], ['player', 'player'], ['rng', 'rng'], ['rules', 'rules'], ['rgs', 'rgs'], ['cashier', 'cashier'], ['gateway', 'gatewayInternal'], ['backoffice', 'backofficeInternal']] as const) {
    const r = await fetch(`http://127.0.0.1:${ports[port]}/metrics`, { headers: createServiceIdentity('monitor', serviceKey(secrets, 'monitor')).headersFor(s)() });
    expect(r.status, s).toBe(200);
    all.set(s, await r.text());
  }
  expect(all.get('gateway')).toMatch(/gp_logins_total\{outcome="ok"\} [1-9]/);
  expect(all.get('gateway')).toMatch(/gp_realtime_connections \d/);
  expect(all.get('cashier')).toMatch(/gp_deposits_total\{state="CREDITED"\} [1-9][\s\S]*|gp_deposits_total\{state="DECLINED"\} [1-9]/);
  expect(all.get('backoffice')).toMatch(/gp_admin_logins_total\{outcome="ok"\} [1-9]/);
  for (const state of ['PENDING', 'APPROVED', 'EXECUTED', 'FAILED']) expect(all.get('backoffice')).toMatch(new RegExp(`gp_admin_requests_total\\{kind="adjustment",state="${state}"\\} [1-9]`));
  for (const [s, text] of all) {
    // Ids, names and addresses would give each player a line of their own.
    expect(text, s).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-|@|e2e\.player|demo\.|smoke\.|127\.0\.0\.1/);
    for (const m of new Set([...text.matchAll(/^(gp_\w+?)(?:_bucket|_sum|_count)?(?=\{| )/gm)].map((x) => x[1]!))) expect(text.split('\n').filter((l) => new RegExp(`^${m}(\\{| )`).test(l)).length, `${s} ${m}`).toBeLessThan(120);
  }
});

it('at the end: the books balance, nothing was lost on the way, and nothing confidential is in a database or a log', async () => {
  for (const currency of ['DEMO', 'FUN']) expect(await operatorCall('ledger', `/v1/audit/${currency}`)).toMatchObject({ chainOk: true, headMatches: true, currencyNetZero: true, balanceMismatches: [] });
  const dead: string[] = [];
  let dump = '';
  for (const [name, db] of dbs) {
    const tables = (await db.pool.query(`select table_name as t from information_schema.tables where table_schema = 'public'`)).rows.map((r) => r.t as string);
    if (tables.includes('dead_letters')) dead.push(...(await db.pool.query('select * from dead_letters')).rows.map((r) => `${name}: ${JSON.stringify(r)}`));
    // The address is the account itself: it belongs into this one table, and nowhere else.
    for (const t of tables) dump += JSON.stringify((await db.pool.query(`select * from "${t}"${name === 'gateway' && t === 'accounts' ? ' where false' : ''}`)).rows);
  }
  expect(dead).toEqual([]);
  const logs = log.join('');
  expect(log.length).toBeGreaterThan(200);
  expect(dump.length).toBeGreaterThan(50_000);
  expect(confidential.length).toBeGreaterThan(20);
  for (const secret of [...confidential, ...TEST_CARDS.map((c) => c.number), '4111111111111111', ...Object.values(secrets)]) {
    expect(logs.includes(secret), `in the logs: ${secret.slice(0, 6)}...`).toBe(false);
    expect(dump.includes(secret), `in a database: ${secret.slice(0, 6)}...`).toBe(false);
  }
  expect(logs).not.toMatch(/ticket=|"cvv"|"739"/);
  // Two alarms belong to it. A player who has just registered is not known to the rules for some milliseconds, and requests wait for
  // that. And the exclusion can arrive between the charge and the credit of a deposit, which is then refunded.
  const errors = log.filter((l) => JSON.parse(l).level >= 50 && !/"code":"RULES_UNAVAILABLE"|"operation":"credit".*"code":"RULE_VIOLATION"/.test(l));
  expect(errors).toEqual([]);
});

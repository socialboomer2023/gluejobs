import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { EVENTS, EVENT_NAMES, EVENT_TOPICS, eventDefinition, eventsOnTopic, parseEvent, playerIdsOf, solePlayerIdOf, type EventName } from './events';
import { isIsoInstant } from './time';

const PLAYER = '6f1c2f0e-3f43-4a0c-9d0a-0d8f3c1b2a11';
const ENTRY = '11111111-2222-4333-8444-555555555555';
const at = '2026-12-29T10:00:00.123Z';
const bet = { betId: 'b:1', roundId: 'r.1', playerId: 'p1', currency: 'USD', amount: '500' };

const round = { roundId: 'r.1', tableId: 'table-1', gameId: 'european-roulette' };
const rgsBet = { ...round, betId: 'b:1', gameVersion: '1.0.0', configKey: 'roulette-std', configVersion: 3, playerId: 'p1', currency: 'USD', betType: 'straight', amount: '500' };

const view = {
  version: 1, phase: 'playing', commitment: 'b'.repeat(64), dealer: { cards: ['9D'], hidden: 1, total: 9, soft: false, blackjack: false },
  seats: [{ seat: 0, turn: 1, active: 0, insured: null, decideBy: at, hands: [{ cards: ['TH', '6S'], total: 16, soft: false, state: 'playing', doubled: false, result: null }] }],
};

const payloads: Record<EventName, Record<string, any>> = {
  'ledger.entry.posted@1': {
    id: ENTRY, seq: 7, client: 'wallet', idempotencyKey: 'reserve:b1', kind: 'reserve', ref: 'r1', currency: 'USD', playerId: 'p1', createdAt: at,
    postings: [{ accountId: 'player:p1:cash', amount: '-500' }, { accountId: 'player:p1:reserved', amount: '500' }],
  },
  'wallet.reservation.pending@1': { ...bet, payout: null, state: 'PENDING' },
  'wallet.reservation.reserved@1': { ...bet, payout: null, state: 'RESERVED' },
  'wallet.reservation.settled@1': { ...bet, payout: '0', state: 'SETTLED' },
  'wallet.reservation.refunded@1': { ...bet, payout: null, state: 'REFUNDED' },
  'wallet.reservation.expired@1': { ...bet, payout: null, state: 'EXPIRED', stakeReturned: true },
  'wallet.reservation.rejected@1': { ...bet, payout: null, state: 'REJECTED' },
  'player.created@1': { playerId: PLAYER, jurisdiction: 'US-NJ' },
  'player.kyc_level_set@1': { playerId: PLAYER, level: 2 },
  'rules.limit_changed@1': { playerId: 'p1', currency: 'USD', limit: 'loss', period: 'day', change: 'raise_requested', from: '500', to: null, effectiveAt: at, configVersion: 'global@1' },
  'player.status_changed@1': { playerId: PLAYER, from: 'active', to: 'self_excluded', reason: 'asked', actor: 'player', selfExcludedUntil: at },
  'cashier.deposit.state_changed@1': { depositId: '1b4e28ba-2fa1-41d2-883f-0016d3cca427', playerId: PLAYER, currency: 'USD', amount: '500', from: 'AUTHORIZED', to: 'CREDITED', reason: null, changedAt: at },
  'backoffice.adjustment.executed@1': { requestId: '1b4e28ba-2fa1-41d2-883f-0016d3cca427', playerId: PLAYER, currency: 'USD', amount: '500', direction: 'credit', reasonCode: 'goodwill', selfApproved: false, autoApproved: true, executedAt: at },
  'rgs.round.opened@1': { ...round, gameVersion: '1.0.0', configKey: 'roulette-std', configVersion: 3, sequence: 12, mode: 'live', drawMode: 'standard', openedAt: at, closesAt: at },
  'rgs.round.locked@1': { ...round, lockedAt: at },
  'rgs.round.resolved@1': { ...round, gameVersion: '1.0.0', configKey: 'roulette-std', configVersion: 3, results: { number: 17 }, outcomeHash: 'a'.repeat(64), resolvedAt: at },
  'rgs.round.settled@1': { ...round, settledAt: at, totals: [{ currency: 'USD', bets: 2, wagered: '700', paid: '0' }] },
  'rgs.round.voided@1': { ...round, reason: 'draw_timeout', voidedAt: at },
  'rgs.round.opened@2': { ...round, playerId: null, gameVersion: '1.0.0', configKey: 'roulette-std', configVersion: 3, sequence: 12, mode: 'live', drawMode: 'standard', openedAt: at, closesAt: at },
  'rgs.round.opened@3': {
    ...round, playerId: null, gameVersion: '1.0.0', configKey: 'baccarat-std', configVersion: 3, sequence: 12, mode: 'live', drawMode: 'standard', openedAt: at, closesAt: at,
    shoe: { roundId: 'r.0', start: 9, commitment: 'c'.repeat(64), preparing: false },
  },
  'rgs.round.bonus@1': { ...round, playerId: null, gameVersion: '1.0.0', configKey: 'wheel', configVersion: 1, results: { wheel: { index: 3, segment: 'coin_flip' } }, announcedAt: at, bonusAt: at },
  'rgs.round.locked@2': { ...round, playerId: null, lockedAt: at },
  'rgs.round.resolved@2': { ...round, playerId: null, gameVersion: '1.0.0', configKey: 'roulette-std', configVersion: 3, results: { number: 17 }, outcomeHash: 'a'.repeat(64), resolvedAt: at },
  'rgs.round.settled@2': { ...round, playerId: null, settledAt: at, totals: [{ currency: 'USD', bets: 2, wagered: '700', paid: '0' }] },
  'rgs.round.voided@2': { ...round, playerId: null, reason: 'draw_timeout', voidedAt: at },
  'rgs.hand.dealt@1': { ...round, playerId: null, view, dealtAt: at },
  'rgs.hand.action@1': { ...round, playerId: null, seat: 0, hand: 0, action: 'hit', automatic: false, view, actedAt: at },
  'rgs.bet.placed@1': { ...rgsBet, acceptedAt: at },
  'rgs.bet.settled@1': { ...rgsBet, payout: '0', settledAt: at },
  'rgs.bet.voided@1': { ...rgsBet, voidedAt: at },
};
const envelope = (name: EventName, payload: Record<string, any> = payloads[name]): Record<string, any> => {
  const [type, version] = name.split('@');
  return { id: `${EVENTS[name].producer}:42`, type, version: Number(version), key: name.startsWith('rgs.round.') ? payload.roundId : payload.playerId ?? payload.id ?? payload.roundId, occurredAt: at, producer: EVENTS[name].producer, payload: structuredClone(payload) };
};
const parse = (v: unknown) => parseEvent(JSON.stringify(v));
const reason = (v: unknown) => { const r = parse(v); return r.ok ? 'ok' : r.reason; };

describe('isIsoInstant', () => {
  it('accepts UTC instants and refuses everything else, impossible dates included', () => {
    for (const ok of ['2026-12-29T10:00:00Z', '2026-12-29T10:00:00.1Z', '2024-02-29T23:59:59.999Z']) expect(isIsoInstant(ok), ok).toBe(true);
    for (const bad of ['2026-02-30T00:00:00Z', '2025-02-29T00:00:00Z', '2026-01-01T24:00:00Z', '2026-13-01T00:00:00Z', '2026-12-29', '2026-12-29T10:00:00',
      '2026-12-29T10:00:00+00:00', '2026-12-29T10:00:00.1234Z', ' 2026-12-29T10:00:00Z', '', 5, null, undefined, new Date()]) expect(isIsoInstant(bad), String(bad)).toBe(false);
  });
});

describe('event registry', () => {
  it('has one topic per aggregate, so that the events of one bet or player share a partition', () => {
    expect(EVENT_TOPICS.sort()).toEqual(['backoffice.adjustment', 'cashier.deposit', 'ledger.entry', 'player', 'rgs.bet', 'rgs.round', 'rules.limit', 'wallet.reservation']);
    expect(eventsOnTopic('player')).toEqual(['player.created@1', 'player.kyc_level_set@1', 'player.status_changed@1']);
    expect(eventDefinition('player.created', 1)?.producer).toBe('player');
    expect(eventDefinition('player.created', 2)).toBeUndefined();
    expect(eventDefinition('constructor', 1)).toBeUndefined();
  });

  it('derives the player of an entry only when there is exactly one', () => {
    const p = (...ids: string[]) => ids.map((accountId) => ({ accountId }));
    expect(solePlayerIdOf(p('player:a:cash', 'player:a:reserved', 'house:wagers'))).toBe('a');
    expect(solePlayerIdOf(p('player:a:cash', 'player:b:cash'))).toBeNull();
    expect(solePlayerIdOf(p('house:wagers', 'house:payouts'))).toBeNull();
    expect(playerIdsOf(p('player:b:cash', 'player:a:cash', 'player:b:bonus', 'pot:player'))).toEqual(['b', 'a']);
  });
});

describe('events of the game engine', () => {
  it('keys rounds by round and bets by player, who may bet in many rounds', () => {
    for (const n of eventsOnTopic('rgs.round')) expect(EVENTS[n].key(payloads[n] as never), n).toBe('r.1');
    for (const n of eventsOnTopic('rgs.bet')) expect(EVENTS[n].key(payloads[n] as never), n).toBe('p1');
    expect([eventsOnTopic('rgs.round').length, eventsOnTopic('rgs.bet').length]).toEqual([14, 3]);
  });
  it('a round says whose it is: a live one is everybody\'s, one on demand has a player', () => {
    const opened = (o: object) => reason(envelope('rgs.round.opened@2', { ...payloads['rgs.round.opened@2'], ...o }));
    expect([opened({}), opened({ mode: 'instant', drawMode: 'fair', playerId: 'p1' })]).toEqual(['ok', 'ok']);
    expect([opened({ mode: 'instant', drawMode: 'fair' }), opened({ playerId: 'p1' })]).toEqual(['invalid_payload', 'invalid_payload']);
  });
  it('a round that goes on with a shoe has its commitment from the beginning, and only a new shoe has none yet', () => {
    const p = payloads['rgs.round.opened@3'] as Record<string, any>;
    const opened = (shoe: object, o: object = {}) => reason(envelope('rgs.round.opened@3', { ...p, shoe: { ...p.shoe, ...shoe }, ...o }));
    const fresh = { roundId: 'r.1', start: 0, commitment: null, preparing: true };
    expect([opened({}), opened(fresh)]).toEqual(['ok', 'ok']);
    for (const bad of [{ commitment: null }, { commitment: 'x' }, { preparing: true }, { roundId: 'r.1' }, { start: 0 }, { start: -1 }, { next: '5C' }]) expect(opened(bad), JSON.stringify(bad)).toBe('invalid_payload');
    for (const bad of [{ commitment: 'c'.repeat(64) }, { start: 1 }, { roundId: 'r.0' }, { preparing: false }]) expect(opened({ ...fresh, ...bad }), JSON.stringify(bad)).toBe('invalid_payload');
    expect([opened({}, { playerId: 'p1' }), opened({}, { mode: 'instant' })]).toEqual(['invalid_payload', 'invalid_payload']);
  });
  it('cannot carry a card that is still hidden', () => {
    for (const n of ['rgs.hand.dealt@1', 'rgs.hand.action@1'] as const) {
      expect(reason(envelope(n, { ...payloads[n], view: { ...view, dealer: { ...view.dealer, cards: ['9D', 'AS'] } } })), n).toBe('invalid_payload');
      expect(reason(envelope(n, { ...payloads[n], view: { ...view, next: '5C' } })), n).toBe('invalid_payload');
    }
  });
  it.each<[EventName, Record<string, unknown>]>([
    ['rgs.hand.action@1', { action: 'peek at the next card' }], ['rgs.hand.action@1', { seat: -1 }], ['rgs.hand.dealt@1', { playerId: 'no player' }],
    ['rgs.bet.placed@1', { amount: '0' }], ['rgs.bet.settled@1', { payout: '-1' }], ['rgs.bet.settled@1', { payout: '1.5' }], ['rgs.bet.placed@1', { configVersion: 0 }],
    ['rgs.round.voided@1', { reason: 'because I say so' }], ['rgs.round.opened@1', { mode: 'other' }], ['rgs.round.opened@1', { sequence: 0 }],
    ['rgs.round.bonus@1', { playerId: 'p1' }], ['rgs.round.bonus@1', { results: null }], ['rgs.round.bonus@1', { bonusAt: 'soon' }],
    ['rgs.round.resolved@1', { outcomeHash: 'A'.repeat(64) }], ['rgs.round.resolved@1', { results: 17 }],
    ['rgs.round.settled@1', { totals: [{ currency: 'USD', bets: 1, wagered: '1', paid: '1', player: 'p1' }] }],
    ...(['rgs.round.settled@1', 'rgs.round.settled@2'] as const).map((n): [EventName, Record<string, unknown>] => [n, { totals: [{ currency: 'USD', bets: 1, wagered: '1', paid: '0' }, { currency: 'USD', bets: 1, wagered: '1', paid: '0' }] }]),
  ])('refuses %s with %j', (name, change) => {
    expect(reason(envelope(name, { ...payloads[name], ...change }))).toBe('invalid_payload');
  });
});

describe('parseEvent', () => {
  it.each(EVENT_NAMES)('accepts a valid %s and returns it unchanged', (name) => {
    const e = envelope(name);
    expect(parse(e)).toEqual({ ok: true, name, event: e });
    expect(parseEvent(Buffer.from(JSON.stringify(e)), { topic: EVENTS[name].topic, key: e.key })).toMatchObject({ ok: true });
  });

  it.each(EVENT_NAMES)('refuses %s with a missing or an unknown payload field', (name) => {
    for (const k of Object.keys(payloads[name])) {
      const e = envelope(name);
      delete e.payload[k];
      expect(reason(e), k).toBe('invalid_payload');
    }
    const extra = envelope(name);
    extra.payload.extra = 1;
    expect(reason(extra)).toBe('invalid_payload');
  });

  it('refuses an envelope with a missing, unknown or malformed field', () => {
    for (const k of ['id', 'type', 'version', 'key', 'occurredAt', 'producer']) {
      const e = envelope('player.created@1');
      delete e[k];
      expect(reason(e), k).toBe('malformed');
    }
    const cases: [string, unknown][] = [['id', '42'], ['id', 'player:0'], ['id', 'player:x'], ['id', 42], ['version', '1'], ['version', 0], ['version', 1.5],
      ['key', ''], ['key', 'k'.repeat(201)], ['occurredAt', '2026-02-30T00:00:00Z'], ['producer', ''], ['extra', 1]];
    for (const [k, v] of cases) expect(reason({ ...envelope('player.created@1'), [k]: v }), `${k}=${String(v)}`).toBe('malformed');
    expect(parseEvent('{"__proto__":{"a":1},"id":"player:1"}').ok).toBe(false);
  });

  it('reports unknown types and versions as such, with the event id', () => {
    expect(parse({ ...envelope('player.created@1'), version: 2 })).toMatchObject({ ok: false, reason: 'unknown_event', eventId: 'player:42' });
    expect(reason({ ...envelope('player.created@1'), type: 'toString' })).toBe('unknown_event');
  });

  it('refuses an event from another producer, on another topic, or under another key', () => {
    expect(reason({ ...envelope('player.created@1'), producer: 'wallet' })).toBe('malformed');
    expect(reason({ ...envelope('player.created@1'), id: 'wallet:42' })).toBe('malformed');
    expect(reason({ ...envelope('player.created@1'), key: 'someone-else' })).toBe('invalid_payload');
    const e = envelope('player.created@1');
    const raw = JSON.stringify(e);
    expect(parseEvent(raw, { topic: 'ledger.entry', key: e.key })).toMatchObject({ ok: false, reason: 'malformed' });
    expect(parseEvent(raw, { topic: 'player', key: 'x' })).toMatchObject({ ok: false, reason: 'malformed' });
    expect(parseEvent(raw, { topic: 'player', key: null })).toMatchObject({ ok: false, reason: 'malformed' });
  });

  it('refuses ledger entries that break the invariants of the ledger', () => {
    const cases: Record<string, (p: any) => void> = {
      'amount as number': (p) => { p.postings[0].amount = -500; },
      'amount padded': (p) => { p.postings[0].amount = '-0500'; },
      'amount decimal': (p) => { p.postings[0].amount = '-500.0'; },
      'amount zero': (p) => { p.postings[0].amount = '0'; p.postings[1].amount = '0'; },
      'amount out of range': (p) => { p.postings[0].amount = '-9223372036854775808'; p.postings[1].amount = '9223372036854775808'; },
      'amount huge': (p) => { p.postings[0].amount = '9'.repeat(10_000); },
      unbalanced: (p) => { p.postings[1].amount = '499'; },
      'one posting': (p) => { p.postings.pop(); },
      'duplicate account': (p) => { p.postings[1].accountId = 'player:p1:cash'; },
      'bad account': (p) => { p.postings[1].accountId = 'player:p1:gold'; },
      'other player': (p) => { p.playerId = 'p2'; },
      'player missing although there is one': (p) => { p.playerId = null; },
      'player named although there are two': (p) => { p.postings[1].accountId = 'player:p2:cash'; },
      'bad currency': (p) => { p.currency = 'usd'; },
      'bad key text': (p) => { p.idempotencyKey = 'a b'; },
      'seq zero': (p) => { p.seq = 0; },
      'extra posting field': (p) => { p.postings[0].note = 'x'; },
    };
    for (const [name, mutate] of Object.entries(cases)) {
      const e = envelope('ledger.entry.posted@1');
      mutate(e.payload);
      expect(reason(e), name).toBe('invalid_payload');
    }
  });

  it('keys an entry of several players by the entry id', () => {
    const p = { ...payloads['ledger.entry.posted@1'], playerId: null, postings: [{ accountId: 'player:a:cash', amount: '-1' }, { accountId: 'player:b:cash', amount: '1' }] };
    const e = { ...envelope('ledger.entry.posted@1', p), key: ENTRY };
    expect(reason(e)).toBe('ok');
    expect(reason({ ...e, key: 'a' })).toBe('invalid_payload');
  });

  it('refuses limit changes and KYC levels that make no sense', () => {
    const limit = payloads['rules.limit_changed@1'];
    for (const bad of [{ to: '-1' }, { to: '1.5' }, { to: 5 }, { limit: 'win' }, { period: 'year' }, { change: 'raised' }, { effectiveAt: 'soon' }, { configVersion: '' }]) {
      expect(reason(envelope('rules.limit_changed@1', { ...limit, ...bad })), JSON.stringify(bad)).toBe('invalid_payload');
    }
    expect(reason(envelope('rules.limit_changed@1', { ...limit, from: null, to: '0' }))).toBe('ok');
    for (const level of [-1, 6, 1.5, '2', null]) expect(reason(envelope('player.kyc_level_set@1', { playerId: PLAYER, level })), String(level)).toBe('invalid_payload');
  });

  it('refuses reservations whose state or payout does not fit the type', () => {
    expect(reason(envelope('wallet.reservation.reserved@1', { ...payloads['wallet.reservation.reserved@1'], state: 'SETTLED' }))).toBe('invalid_payload');
    expect(reason(envelope('wallet.reservation.reserved@1', { ...payloads['wallet.reservation.reserved@1'], payout: '5' }))).toBe('invalid_payload');
    expect(reason(envelope('wallet.reservation.settled@1', { ...payloads['wallet.reservation.settled@1'], payout: null }))).toBe('invalid_payload');
    expect(reason(envelope('wallet.reservation.settled@1', { ...payloads['wallet.reservation.settled@1'], payout: '-1' }))).toBe('invalid_payload');
    expect(reason(envelope('wallet.reservation.settled@1', { ...payloads['wallet.reservation.settled@1'], amount: '0' }))).toBe('invalid_payload');
  });

  it('refuses bytes that are not JSON text', () => {
    for (const raw of [null, '', 'null', '[]', '1', '{', Buffer.from([0xff, 0xfe, 0x00]), Buffer.alloc(0), '['.repeat(200_000)]) {
      expect(parseEvent(raw)).toMatchObject({ ok: false, reason: 'malformed' });
    }
    const raw = Buffer.from(JSON.stringify(envelope('player.status_changed@1')).replace('asked', 'as\u00e9d'), 'latin1');
    expect(parseEvent(raw), 'invalid UTF-8 inside a string is not replaced silently').toMatchObject({ ok: false, reason: 'malformed' });
  });

  it('never repeats a value of the message in the error', () => {
    const e = envelope('player.status_changed@1');
    e.payload.to = 'SECRET-1';
    e.payload.reason = 'SECRET-2'.repeat(100);
    e.payload['SECRET-3'] = 1;
    const r = parse(e);
    expect(r.ok).toBe(false);
    expect(JSON.stringify(r)).not.toContain('SECRET');
    expect(r).toMatchObject({ error: expect.stringContaining('to') });
  });

  it('never throws, whatever it is given', () => {
    fc.assert(fc.property(fc.oneof(fc.json(), fc.string()), (s) => { expect(parseEvent(s).ok).toBe(false); }), { numRuns: 300 });
    fc.assert(fc.property(fc.uint8Array({ maxLength: 200 }), (b) => { expect(parseEvent(b).ok).toBe(false); }), { numRuns: 300 });
    fc.assert(fc.property(fc.constantFrom(...EVENT_NAMES), fc.string(), fc.jsonValue(), (name, k, v) => {
      const e = envelope(name);
      Object.defineProperty(e.payload, k, { value: v, enumerable: true, configurable: true, writable: true });
      expect(typeof parse(e).ok).toBe('boolean');
    }), { numRuns: 300 });
  });
});

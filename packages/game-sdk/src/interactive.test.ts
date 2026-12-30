import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { GameContractError, GameRegistry, foldPlay, parseGameConfig, planOf, resolveChecked, resolvePlay, type InteractiveGame, type LoggedAction, type PlacedBet, type PlayInput } from './index';

type State = { seats: { seat: number; betId: string; amount: string; raise: string | null; cards: number[]; over: boolean }[] };

/** Take cards for as long as you like, or raise once; an even sum pays double. */
const even: InteractiveGame<{ seats: number }, { seat: number }, State> = {
  id: 'even-sum', version: '1.0.0', rulesVersion: 'test', kind: 'interactive', testOnly: true,
  configSchema: z.object({ seats: z.number().int().min(1).max(3) }).strict(),
  validateBet: ({ selection }) => { const s = z.object({ seat: z.number().int().min(0) }).strict().safeParse(selection); return s.success ? { ok: true, betType: 'main', position: `seat:${s.data.seat}`, selection: s.data } : { ok: false, reason: 'no seat' }; },
  plan: () => [{ kind: 'shuffle', purpose: 'cards', n: 12 }],
  maxExposure: (bets) => bets.reduce((a, b) => a + b.amount * 2n, 0n),
  rtpModel: () => [{ betType: 'main', returned: 9n, staked: 10n }],
  liability: (b) => b.amount * 4n,
  seatOf: (b) => b.selection.seat,
  seats: ({ seats }) => seats,
  seatsPerPlayer: () => 1,
  maxDecisions: 14,
  singlePlayer: ({ seats }) => (seats === 1 ? null : 'one seat only'),
  commitment: (draws) => String(draws.length).padStart(64, 'a'),
  begin: ({ draws }, bets) => ({ seats: bets.map((b) => ({ seat: b.selection.seat, betId: b.betId, amount: String(b.amount), raise: null, cards: [(draws[0]!.value as number[])[b.selection.seat]!], over: false })) }),
  waiting: (_c, s) => s.seats.filter((x) => !x.over).map((x) => x.seat),
  legalActions: (_c, s, seat) => { const x = s.seats.find((y) => y.seat === seat)!; return [{ action: 'more', hand: 0, stake: null }, { action: 'enough', hand: 0, stake: null }, ...(x.raise ? [] : [{ action: 'raise', hand: 0, stake: { betType: 'raise', amount: BigInt(x.amount) } }])]; },
  apply: ({ draws }, s, seat, action, betId) => ({ seats: s.seats.map((x) => (x.seat !== seat ? x : action === 'enough' ? { ...x, over: true } : action === 'raise' ? { ...x, raise: betId! } : { ...x, cards: [...x.cards, (draws[0]!.value as number[])[x.cards.length * 3 + seat]!] })) }),
  autoAction: () => 'enough',
  publicView: () => ({ phase: 'done', dealer: { cards: [], hidden: 0, total: 0, soft: false, blackjack: false }, seats: [] }),
  resolve: (_c, s) => ({ results: {}, display: {}, end: 12, finished: true, payouts: s.seats.flatMap((x) => { const won = x.cards.reduce((a, b) => a + b, 0) % 2 === 0; const pay = won ? BigInt(x.amount) * 2n : 0n; return [{ betId: x.betId, payout: pay }, ...(x.raise ? [{ betId: x.raise, payout: pay }] : [])]; }) }),
};
const config = parseGameConfig(even, { currencies: { USD: { exposureCap: '1000', limits: { default: { min: '1', max: '100' } } } }, game: { seats: 3 } });
const order = [3, 4, 5, 1, 0, 2, 6, 7, 8, 9, 10, 11];
const main = (seat: number): PlacedBet<any> => ({ betId: `b${seat}`, betType: 'main', amount: 10n, selection: { seat } });
const raise: PlacedBet<any> = { betId: 'b0:1', betType: 'raise', amount: 10n, selection: {} };
const input = (over: Partial<PlayInput> = {}): PlayInput => ({ roundId: 'r', config, plan: planOf(even, 'r', config), draws: [{ purpose: 'cards', drawSeq: 0, value: order }], start: 0, bets: [main(0), main(2)], extras: [], actions: [], ...over });
const act = (seat: number, action: string, betId: string | null = null): LoggedAction => ({ seat, action, betId });
const whole = input({ extras: [raise], actions: [act(0, 'raise', 'b0:1'), act(2, 'enough'), act(0, 'more'), act(0, 'enough')] });

describe('a game with decisions', () => {
  it('is the fold of its log, with the hash of the state after each action', () => {
    const before = foldPlay(even, input());
    expect(before).toMatchObject({ waiting: [0, 2], hashes: [], state: { seats: [{ cards: [3] }, { cards: [5] }] } });
    const p = foldPlay(even, whole);
    expect(p.waiting).toEqual([]);
    expect(p.hashes).toHaveLength(4);
    expect(new Set([before.hash, ...p.hashes]).size).toBe(5);
    expect(p.hash).toBe(p.hashes[3]);
    expect(foldPlay(even, { ...whole, actions: whole.actions.slice(0, 2) }).hash).toBe(p.hashes[1]);
    expect(resolvePlay(even, whole)).toMatchObject({ payouts: [{ betId: 'b0', payout: 20n }, { betId: 'b2', payout: 0n }, { betId: 'b0:1', payout: 20n }], end: 12, finished: true });
  });
  it.each<[string, PlayInput]>([
    ['an action that is not legal', input({ actions: [act(0, 'cheat')] })],
    ['an action of a seat that nobody has', input({ actions: [act(1, 'more')] })],
    ['an action of a seat that has finished', input({ actions: [act(0, 'enough'), act(0, 'more')] })],
    ['a stake that was not taken', input({ actions: [act(0, 'raise')] })],
    ['a stake that is not known', input({ actions: [act(0, 'raise', 'b0:1')] })],
    ['a stake of another amount', input({ extras: [{ ...raise, amount: 9n }], actions: [act(0, 'raise', 'b0:1')] })],
    ['a stake of another kind', input({ extras: [{ ...raise, betType: 'main' }], actions: [act(0, 'raise', 'b0:1')] })],
    ['a stake where none belongs', input({ extras: [raise], actions: [act(0, 'more', 'b0:1')] })],
    ['a stake used twice', input({ extras: [raise], actions: [act(0, 'raise', 'b0:1'), act(2, 'raise', 'b0:1')] })],
    ['draws that are not those of the plan', input({ draws: [{ purpose: 'cards', drawSeq: 0, value: [1, 2] }] })],
    ['two stakes on one seat', input({ bets: [main(0), { ...main(0), betId: 'x' }] })],
    ['no bets', input({ bets: [] })],
  ])('refuses %s', (_what, i) => { expect(() => foldPlay(even, i)).toThrow(GameContractError); });

  it('is not resolved before all have decided, nor with a stake that belongs to no action', () => {
    expect(() => resolvePlay(even, input())).toThrow(/decided/);
    expect(() => resolvePlay(even, { ...whole, extras: [raise, { ...raise, betId: 'b0:2' }] })).toThrow(/stake/);
  });
  it.each<[string, Partial<typeof even>]>([
    ['pays a stake twice', { resolve: (c, s) => { const r = even.resolve(c, s); return { ...r, payouts: [...r.payouts, r.payouts[0]!] }; } }],
    ['forgets a stake', { resolve: (c, s) => { const r = even.resolve(c, s); return { ...r, payouts: r.payouts.slice(1) }; } }],
    ['pays more than declared for a stake', { resolve: (c, s) => { const r = even.resolve(c, s); return { ...r, payouts: r.payouts.map((p) => ({ ...p, payout: 21n })) }; } }],
    ['pays more than declared for the seat', { liability: () => 39n }],
    ['gives another answer when asked again', { begin: (() => { let n = 0; return (c: any, b: any) => ({ ...even.begin(c, b), n: n++ }) as never; })() }],
    ['goes back in the shoe', { resolve: (c, s) => ({ ...even.resolve(c, s), end: -1 }) }],
    ['has amounts in its state', { begin: (c, b) => ({ ...even.begin(c, b), n: 1n }) as never }],
    ['proposes something illegal by itself', { autoAction: () => 'nothing' }],
  ])('a game that %s is not believed', (_what, broken) => { expect(() => { const g = { ...even, ...broken }; foldPlay(g, input()); resolvePlay(g, whole); }).toThrow(GameContractError); });

  it('has no result without its players', () => { expect(() => resolveChecked(even, whole, whole.plan, whole.draws)).toThrow('decide'); });
  it('is registered like any other, and a test game only in tests', () => {
    expect(() => new GameRegistry([even])).toThrow('test game');
    expect(new GameRegistry([even], { allowTestGames: true }).get('even-sum', '1.0.0').kind).toBe('interactive');
  });
});

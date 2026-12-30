import { z } from 'zod';
import type { HandResult, HandState } from '@gp/contracts';
import type { BetCheck, InteractiveGame, LegalAction, PlacedBet, PlanDraw, PlayContext, PublicPlay } from '@gp/game-sdk';
import { fingerprint } from '@gp/idempotency';
import { cardOf, isNatural, totalOf, valueOf } from './cards';
import { blackjackRtp } from './rtp';
import { BLACKJACK_RETURN, RulesSchema, shoeSize, stakeUnit, strideOf, type Rules } from './rules';

export type Action = 'hit' | 'stand' | 'double' | 'split' | 'surrender' | 'insurance' | 'no_insurance';
export type BlackjackSelection = { seat: number };
type Context = Pick<PlayContext<Rules>, 'config' | 'draws' | 'start'>;

interface Stake { betId: string; amount: string }
interface Hand {
  cards: string[];
  state: HandState;
  doubled: boolean;
  /** What lies on it: the first stake or that of the split, and that of the double. */
  stakes: Stake[];
  /** From a split, and if so from that of aces. */
  split: 'no' | 'yes' | 'aces';
}
interface Seat {
  seat: number;
  /** Cards taken from the column of the seat. */
  taken: number;
  first: Stake;
  /** Null: not asked, or not answered yet. */
  insured: boolean | null;
  insurance: Stake | null;
  /** From left to right, the order in which they are played. */
  hands: Hand[];
}
export interface BlackjackState { seats: Seat[] }

// ---- the shoe ----

const orderOf = (draws: readonly PlanDraw[]): number[] => draws[0]!.value as number[];
/**
 * The shoe is dealt in rows, one card for each seat and the last for the dealer, whether a seat is taken or not. So a seat's cards depend on
 * the shoe and on its own decisions, and the dealer's on the shoe alone.
 */
const cardAt = ({ config, draws, start }: Context, column: number, row: number): string => cardOf(orderOf(draws)[start + row * strideOf(config) + column]!);
const rowsOf = ({ config, start }: Context): number => Math.floor((shoeSize(config) - start) / strideOf(config));

const dealerCard = (c: Context, row: number): string => cardAt(c, c.config.seats, row);
const dealerHasBlackjack = (c: Context): boolean => isNatural([dealerCard(c, 0), dealerCard(c, 1)]);
/** What the dealer has in the end. `draws`: there is a hand to play against. */
function dealerHand(c: Context, draws: boolean): string[] {
  const cards = [dealerCard(c, 0), dealerCard(c, 1)];
  for (;;) {
    const { total, soft } = totalOf(cards);
    if (!draws || total > 17 || (total === 17 && !(soft && c.config.dealerHitsSoft17))) return cards;
    cards.push(dealerCard(c, cards.length));
  }
}

// ---- where a round stands ----

const asksForInsurance = (c: Context): boolean => c.config.insurance && valueOf(dealerCard(c, 0)) === 1;
function phaseOf(c: Context, s: BlackjackState): PublicPlay['phase'] {
  if (asksForInsurance(c) && s.seats.some((x) => x.insured === null)) return 'insurance';
  if (c.config.dealerPeek && dealerHasBlackjack(c)) return 'done';
  return s.seats.some((x) => activeOf(x) !== null) ? 'playing' : 'done';
}
const activeOf = (s: Seat): number | null => { const i = s.hands.findIndex((h) => h.state === 'playing'); return i < 0 ? null : i; };
const seatIn = (s: BlackjackState, seat: number): Seat => s.seats.find((x) => x.seat === seat)!;

// ---- decisions ----

const oneCardOnly = (r: Rules, h: Hand): boolean => h.split === 'aces' && !r.hitSplitAces;
const canSplit = (c: Context, s: Seat, h: Hand): boolean =>
  h.cards.length === 2 && valueOf(h.cards[0]!) === valueOf(h.cards[1]!) && s.hands.length < c.config.maxHands && rowsOf(c) - s.taken >= 2 && (h.split !== 'aces' || c.config.resplitAces);
function canDouble(c: Context, s: Seat, h: Hand): boolean {
  if (h.cards.length !== 2 || rowsOf(c) - s.taken < 1 || oneCardOnly(c.config, h) || (h.split !== 'no' && !c.config.doubleAfterSplit)) return false;
  const { total, soft } = totalOf(h.cards);
  return c.config.double === 'any' || (!soft && total <= 11 && total >= (c.config.double === '9-11' ? 9 : 10));
}

function decisions(c: Context, state: BlackjackState, seat: number): LegalAction[] {
  const s = seatIn(state, seat);
  const amount = BigInt(s.first.amount);
  if (phaseOf(c, state) === 'insurance') return [{ action: 'no_insurance', hand: 0, stake: null }, { action: 'insurance', hand: 0, stake: { betType: 'insurance', amount: amount / 2n } }];
  const hand = activeOf(s)!;
  const h = s.hands[hand]!;
  const free = (action: Action): LegalAction => ({ action, hand, stake: null });
  return [
    free('stand'),
    ...(rowsOf(c) - s.taken >= 1 && !oneCardOnly(c.config, h) ? [free('hit')] : []),
    ...(canDouble(c, s, h) ? [{ action: 'double', hand, stake: { betType: 'double', amount } }] : []),
    ...(canSplit(c, s, h) ? [{ action: 'split', hand, stake: { betType: 'split', amount } }] : []),
    ...(c.config.surrender === 'late' && s.hands.length === 1 && h.cards.length === 2 ? [free('surrender')] : []),
  ];
}

/** What a hand is after it has got a card. */
function stateAfter(r: Rules, h: Pick<Hand, 'cards' | 'doubled' | 'split'>): HandState {
  const { total } = totalOf(h.cards);
  if (total > 21) return 'bust';
  if (r.fiveCardCharlie && h.cards.length === 5) return 'charlie';
  if (h.split === 'no' && isNatural(h.cards)) return 'blackjack';
  return total === 21 || h.doubled ? 'stood' : 'playing';
}

function act(c: Context, state: BlackjackState, seat: number, action: string, betId: string | null): BlackjackState {
  const old = seatIn(state, seat);
  const s: Seat = { ...old, hands: old.hands.map((h) => ({ ...h })) };
  const next = (): string => cardAt(c, seat, s.taken++);
  if (action === 'insurance' || action === 'no_insurance') {
    s.insured = action === 'insurance';
    if (betId !== null) s.insurance = { betId, amount: (BigInt(s.first.amount) / 2n).toString() };
  } else {
    const at = activeOf(s)!;
    const h = s.hands[at]!;
    const stake = betId === null ? [] : [{ betId, amount: s.first.amount }];
    if (action === 'stand') h.state = 'stood';
    else if (action === 'surrender') h.state = 'surrendered';
    else if (action === 'split') {
      const split = valueOf(h.cards[0]!) === 1 ? 'aces' : 'yes';
      const two = h.cards.map((card, i): Hand => ({ cards: [card, next()], state: 'playing', doubled: false, stakes: i === 0 ? h.stakes : stake, split }));
      s.hands.splice(at, 1, ...two.map((x) => ({ ...x, state: stateAfter(c.config, x) })));
    } else {
      Object.assign(h, { cards: [...h.cards, next()], doubled: action === 'double', stakes: [...h.stakes, ...stake] });
      h.state = stateAfter(c.config, h);
    }
    // A split ace that gets no further card has nothing to decide, unless it can be split again.
    for (const x of s.hands) if (x.state === 'playing' && oneCardOnly(c.config, x) && !canSplit(c, s, x)) x.state = 'stood';
  }
  return { seats: state.seats.map((x) => (x.seat === seat ? s : x)) };
}

// ---- the end ----

interface Ending { dealer: string[]; blackjack: boolean; result(h: Hand, s: Seat): HandResult; payouts: { betId: string; payout: bigint }[] }

function endOf(c: Context, state: BlackjackState): Ending {
  const blackjack = dealerHasBlackjack(c);
  const dealer = dealerHand(c, !blackjack && state.seats.some((s) => s.hands.some((h) => h.state === 'stood')));
  const { total } = totalOf(dealer);
  const isFirst = (h: Hand, s: Seat): boolean => h.stakes[0]!.betId === s.first.betId;
  const returnsLater = c.config.lostToDealerBlackjack === 'original-only';
  const result = (h: Hand, s: Seat): HandResult => {
    if (blackjack) return h.state === 'blackjack' ? 'push' : isFirst(h, s) || !returnsLater ? 'lose' : 'push';
    if (h.state === 'bust' || h.state === 'blackjack' || h.state === 'charlie') return h.state;
    if (h.state === 'surrendered') return 'surrender';
    const own = totalOf(h.cards).total;
    return total > 21 || own > total ? 'win' : own === total ? 'push' : 'lose';
  };
  const [num, den] = BLACKJACK_RETURN[c.config.blackjackPays];
  const exact = (n: bigint, d: bigint): bigint => { if (n % d !== 0n) throw new Error('a payout is not a whole number'); return n / d; };
  const pay: Record<HandResult, (n: bigint) => bigint> = { win: (n) => n * 2n, charlie: (n) => n * 2n, push: (n) => n, lose: () => 0n, bust: () => 0n, surrender: (n) => exact(n, 2n), blackjack: (n) => exact(n * num, den) };
  const payouts = state.seats.flatMap((s) => [
    ...s.hands.flatMap((h) => h.stakes.map(({ betId, amount }) => ({
      betId, payout: blackjack && returnsLater && betId !== s.first.betId ? BigInt(amount) : pay[result(h, s)](BigInt(amount)),
    }))),
    ...(s.insurance ? [{ betId: s.insurance.betId, payout: blackjack ? BigInt(s.insurance.amount) * 3n : 0n }] : []),
  ]);
  return { dealer, blackjack, result, payouts };
}

function view(c: Context, state: BlackjackState): PublicPlay {
  const phase = phaseOf(c, state);
  const end = phase === 'done' ? endOf(c, state) : null;
  const dealer = end?.dealer ?? [dealerCard(c, 0)];
  return {
    phase,
    dealer: { cards: dealer, hidden: end === null && c.config.dealerPeek ? 1 : 0, ...totalOf(dealer), blackjack: end?.blackjack ?? false },
    seats: state.seats.map((s) => ({
      seat: s.seat, active: phase === 'playing' ? activeOf(s) : null, insured: s.insured,
      hands: s.hands.map((h) => ({ cards: h.cards, ...totalOf(h.cards), state: h.state, doubled: h.doubled, result: end?.result(h, s) ?? null })),
    })),
  };
}

const Selection = z.object({ seat: z.number().int().min(0).max(6) }).strict();
function validateBet({ selection, amount }: { selection: unknown; amount: bigint }, rules: Rules): BetCheck<BlackjackSelection> {
  const s = Selection.safeParse(selection);
  if (!s.success || s.data.seat >= rules.seats) return { ok: false, reason: `a selection is a seat from 0 to ${rules.seats - 1}` };
  if (amount % stakeUnit(rules) !== 0n) return { ok: false, reason: `a stake must be a multiple of ${stakeUnit(rules)}` };
  const seat = s.data.seat + 0;
  return { ok: true, betType: 'main', position: `seat:${seat}`, selection: { seat } };
}

/** Stake included, for each kind of stake the most that it can return. */
function mostFor(bet: PlacedBet<unknown>, rules: Rules): bigint {
  if (bet.betType === 'insurance') return bet.amount * 3n;
  const [num, den] = bet.betType === 'main' ? BLACKJACK_RETURN[rules.blackjackPays] : [2n, 1n];
  return (bet.amount * num) / den;
}

/** SHA-256 over the canonical JSON of `{ order, protocol, salt }`. */
export const SHOE_PROTOCOL = 'gp-shoe-v1';
export const shoeCommitment = (order: readonly number[], salt: string): string => fingerprint({ protocol: SHOE_PROTOCOL, order, salt });

export const blackjack: InteractiveGame<Rules, BlackjackSelection, BlackjackState> = {
  id: 'blackjack',
  version: '1.0.0',
  rulesVersion: 'blackjack-rules-1',
  kind: 'interactive',
  configSchema: RulesSchema as z.ZodType<Rules, z.ZodTypeDef, unknown>,
  validateBet,
  plan: (_round, rules) => [{ kind: 'shuffle', purpose: 'shoe', n: shoeSize(rules) }, { kind: 'bytes', purpose: 'shoe-salt', n: 32 }],
  maxExposure: (bets, rules) => bets.reduce((a, b) => a + mostFor(b, rules), 0n),
  /** All hands doubled and won. Every other way to the end costs less, blackjack and insurance too. */
  liability: ({ amount }, r) => amount * 2n * BigInt(Math.max(2, r.maxHands * (r.doubleAfterSplit ? 2 : 1))),
  rtpModel: (rules) => blackjackRtp(rules).model,
  seatOf: (bet) => bet.selection.seat,
  seats: (rules) => rules.seats,
  seatsPerPlayer: (rules) => rules.maxSeatsPerPlayer,
  /**
   * Insurance, three splits, and for each of four hands 19: an ace counts at least 1, so nobody decides on a hand of more than 20 cards, and
   * it begins with two. Real hands stay far below.
   */
  maxDecisions: 1 + 3 + 4 * 19,
  singlePlayer: (r) => (r.seats !== 1 ? 'a table for one player has one seat' : r.shuffle !== 'every-round' ? 'a table for one player shuffles for every round' : null),
  commitment: (draws) => shoeCommitment(orderOf(draws), draws[1]!.value as string),
  begin: (c, bets) => ({
    seats: [...bets].sort((a, b) => a.selection.seat - b.selection.seat).map(({ betId, amount, selection: { seat } }) => {
      const first = { betId, amount: amount.toString() };
      const h = { cards: [cardAt(c, seat, 0), cardAt(c, seat, 1)], doubled: false, stakes: [first], split: 'no' as const };
      return { seat, taken: 2, first, insured: null, insurance: null, hands: [{ ...h, state: stateAfter(c.config, h) }] };
    }),
  }),
  waiting: (c, s) => { const p = phaseOf(c, s); return p === 'done' ? [] : s.seats.filter((x) => (p === 'insurance' ? x.insured === null : activeOf(x) !== null)).map((x) => x.seat); },
  legalActions: decisions,
  apply: act,
  autoAction: (c, s) => (phaseOf(c, s) === 'insurance' ? 'no_insurance' : 'stand'),
  publicView: view,
  resolve: (c, s) => {
    const { dealer, seats } = view(c, s);
    const { payouts } = endOf(c, s);
    const rows = Math.max(dealer.cards.length, ...s.seats.map((x) => x.taken));
    const end = c.start + rows * strideOf(c.config);
    return {
      results: { dealer, seats, shoe: { start: c.start, end } }, display: { title: `Dealer ${dealer.blackjack ? 'blackjack' : dealer.total}` }, payouts,
      end, finished: c.config.cutCard === null || end >= c.config.cutCard,
    };
  },
};

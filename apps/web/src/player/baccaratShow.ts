import { CARD_MS, FLIP_MS, GESTURE_MS, PAY_MS, SHUFFLE_MS, enqueue, type BaseBeat, type Pose, type ShownCard, type Show as AnyShow } from './beats';
import { outcomeText, type Burn, type Deal, type Round, type Side } from './baccaratModel';

/** `total`: of the cards that lie face up, null without any. */
export interface ShownHand { cards: ShownCard[]; total: number | null }
export interface ShownTable {
  player: ShownHand;
  banker: ShownHand;
  burn: { card: ShownCard; count: number } | null;
  /** Once it has been seen. */
  result: Deal | null;
}
export interface Flight { side: Side | 'burn'; index: number }
export interface Beat extends BaseBeat { table: ShownTable | null; flying?: Flight }
export type Show = AnyShow<Round, Beat>;
export interface Options { /** No motion: always the table as it is. */ instant: boolean; solo: boolean; limit?: number }

const PAUSE_MS = 700;
const points = (card: string): number => ('TJQK'.includes(card[0]!) ? 0 : card[0] === 'A' ? 1 : Number(card[0]));
function totalOf(cards: readonly ShownCard[]): number | null {
  const up = cards.filter((c) => c !== null);
  return up.length === 0 ? null : up.reduce((a, c) => a + points(c), 0) % 10;
}
const empty = (): ShownTable => ({ player: { cards: [], total: null }, banker: { cards: [], total: null }, burn: null, result: null });
/** All of a round at once. */
export const shownOf = (deal: Deal, burn: Burn | null = null): ShownTable => ({ player: { cards: [...deal.player.cards], total: deal.player.total }, banker: { cards: [...deal.banker.cards], total: deal.banker.total }, burn: burn && { ...burn }, result: deal });

// ---- words ----

const NAMES: Record<string, string> = { A: 'an ace', T: 'a ten', J: 'a jack', Q: 'a queen', K: 'a king', 8: 'an 8' };
const burnText = ({ card, count }: Burn): string => `The first card is ${NAMES[card[0]!] ?? `a ${card[0]}`}: ${count} card${count === 1 ? ' is' : 's are'} burned`;
const resultSaid = (r: Round, deal: Deal): string => `${outcomeText(deal)}${r.shoe && deal.shoe.last ? '. That was the last round of this shoe' : ''}`;

/** The table as the round has it, with nothing left to move. */
export function rest(round: Round | null): Beat {
  const beat = (pose: Pose, say: string, table: ShownTable | null = null): Beat => ({ pose, say, ms: 0, table });
  if (!round) return beat('idle', 'Welcome to the table');
  if (round.deal) return beat('paying', resultSaid(round, round.deal), shownOf(round.deal, round.burn));
  if (round.state === 'VOIDED') return beat('idle', round.shoe?.preparing ? 'The shuffle is repeated' : 'This round was called off');
  if (round.shoe?.preparing) return round.burn ? beat('idle', burnText(round.burn), { ...empty(), burn: round.burn }) : beat('shuffling', 'Shuffling a new shoe');
  return round.state === 'OPEN' ? beat('idle', 'Place your bets') : beat('no-more-bets', 'No more bets');
}

// ---- beats ----

/** In the air a card is face down. It is turned with the beat that comes next, so that the next one flies meanwhile. */
function dealer() {
  const beats: Beat[] = [];
  const t = empty();
  const emit = (b: Omit<Beat, 'table'>): void => { beats.push({ ...b, table: structuredClone(t) }); };
  const fly = (side: Side, card: string, pose: Pose, say: string, ms: number): void => {
    const h = t[side];
    h.cards.push(null);
    emit({ pose, say, ms, flying: { side, index: h.cards.length - 1 } });
    h.cards[h.cards.length - 1] = card;
    h.total = totalOf(h.cards);
  };
  const burn = (b: Burn): void => {
    t.burn = { card: null, count: b.count };
    emit({ pose: 'dealing', say: 'The first card of the shoe is turned over', ms: CARD_MS, flying: { side: 'burn', index: 0 } });
    t.burn = { ...b };
    emit({ pose: 'playing', say: burnText(b), ms: PAUSE_MS });
  };
  return { beats, t, emit, fly, burn };
}

function dealBeats(round: Round, deal: Deal): Beat[] {
  const { beats, t, emit, fly, burn } = dealer();
  if (round.burn) burn(round.burn);
  for (const i of [0, 1]) for (const side of ['player', 'banker'] as const) fly(side, deal[side].cards[i]!, 'dealing', 'Dealing', CARD_MS);
  emit({ pose: 'waiting', say: `Player has ${t.player.total}, banker ${t.banker.total}${deal.natural ? ': a natural' : ''}`, ms: PAUSE_MS });
  for (const side of ['player', 'banker'] as const) {
    const third = deal[side].cards[2];
    if (third !== undefined) fly(side, third, 'playing', `${side === 'player' ? 'Player' : 'Banker'} draws a third card`, FLIP_MS);
  }
  t.result = deal;
  emit({ pose: 'paying', say: resultSaid(round, deal), ms: PAY_MS, paying: true });
  return beats;
}

export const START: Show = { round: null, now: rest(null), queue: [] };

/** Takes a report about the round in. */
export function follow(show: Show, round: Round | null, o: Options): Show {
  if (!round) return show;
  const known = show.round?.roundId === round.roundId ? show.round : null;
  const end = rest(round);
  const open = (known?.state ?? 'OPEN') === 'OPEN';
  // Whoever comes in the middle sees the table as it is.
  if (o.instant || (!show.round && round.state !== 'OPEN')) return { round, now: end, queue: [] };
  const fresh: Beat[] = [];
  const preparing = round.shoe?.preparing === true;
  if (!known && (preparing || (o.solo && round.state === 'OPEN'))) fresh.push({ pose: 'shuffling', say: preparing ? 'Shuffling a new shoe' : 'Place your bets', ms: SHUFFLE_MS, table: null });
  if (preparing && round.burn && !known?.burn) { const d = dealer(); d.burn(round.burn); fresh.push(...d.beats); }
  if (!o.solo && !preparing && open && round.state !== 'OPEN' && round.state !== 'VOIDED') fresh.push({ pose: 'no-more-bets', say: 'No more bets', ms: GESTURE_MS, table: null });
  if (round.deal && !known?.deal) fresh.push(...dealBeats(round, round.deal));
  return enqueue(show, round, fresh, end, { known: known !== null, limit: o.limit });
}

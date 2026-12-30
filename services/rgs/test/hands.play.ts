import { until } from '@gp/broker/testing';
import { valueOf } from '@gp/game-blackjack';
import { call, type Answer, type Platform, type RgsInstance } from './world';

/** Splits and doubles whenever that is possible at all, so that there is much to pay for. */
const choose = (legal: { action: string }[], hand: { cards: string[]; total: number }): string => {
  const may = (a: string) => legal.some((x) => x.action === a);
  if (may('insurance')) return hand.total % 2 === 0 ? 'insurance' : 'no_insurance';
  if (may('split') && valueOf(hand.cards[0]!) !== 10) return 'split';
  if (may('double') && hand.total >= 8 && hand.total <= 13) return 'double';
  return hand.total < 16 && may('hit') ? 'hit' : 'stand';
};

/** One player at one seat, until there is nothing left to decide. What is refused because a service is away is given up for something free. */
export async function playSeat(i: RgsInstance, roundId: string, playerId: string, seat: number, onAnswer: (action: string, a: Answer) => unknown = () => undefined): Promise<void> {
  const denied = new Set<string>();
  for (let n = 0; ; n++) {
    if (n > 200) throw new Error('a hand without an end');
    const own = (await call(i, 'GET', `/v1/players/${playerId}/rounds/${roundId}/hand`)).body;
    if (own.round.state !== 'PLAYING') { if (own.round.play.hand === null) { await new Promise((ok) => setTimeout(ok, 10)); continue; } return; }
    const legal = own.seats.find((s: any) => s.seat === seat).legal;
    const view = own.round.play.hand.seats.find((s: any) => s.seat === seat);
    if (legal.length === 0) { if (own.round.play.hand.phase === 'insurance') { await new Promise((ok) => setTimeout(ok, 10)); continue; } return; }
    const action = choose(legal.filter((a: any) => !denied.has(`${view.turn} ${a.action}`)), view.hands[view.active ?? 0]);
    const a = await call(i, 'POST', `/v1/rounds/${roundId}/actions`, { playerId, seat, turn: view.turn, action, actionId: `${view.turn}-${action}` });
    onAnswer(action, a);
    if (a.status !== 200) denied.add(`${view.turn} ${action}`);
  }
}

/** One round of the live table with a player on each seat, from the bets to the last payment. */
export async function playTable(w: Platform, i: RgsInstance, players: string[], onAnswer?: (action: string, a: Answer) => unknown, afterDeal: () => Promise<unknown> = async () => undefined): Promise<string> {
  let round: any;
  await until(async () => { ({ round } = (await call(i, 'GET', '/v1/tables/hands/round')).body); return round?.state === 'OPEN' && round.bettingMsLeft > 30_000; }, 'an open round', 60_000);
  const placed = await Promise.all(players.map((playerId, seat) => call(i, 'POST', `/v1/rounds/${round.roundId}/bets`, { playerId, betKey: 'b', currency: 'USD', amount: String(100 + 10 * seat), selection: { seat } })));
  if (placed.some((p) => p.status !== 201)) throw new Error(JSON.stringify(placed.map((p) => p.body)));
  w.skewMs += 61_000;
  await until(async () => (await call(i, 'GET', `/v1/rounds/${round.roundId}`)).body.play.hand !== null, 'the deal', 60_000);
  await afterDeal();
  await Promise.all(players.map((p, seat) => playSeat(i, round.roundId, p, seat, onAnswer)));
  return round.roundId;
}

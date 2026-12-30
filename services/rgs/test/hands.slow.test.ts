import { expect, it } from 'vitest';
import { simulate } from './hands.simulation';

/** `npm run test:slow`: some minutes. At least two million hands for the usual rules, and the rules that change how a hand is played. */
it.each<[string, object, number]>([
  ['six decks, S17, DAS', { decks: 6 }, 2_100_000],
  ['eight decks, H17, surrender, aces split again', { decks: 8, dealerHitsSoft17: true, surrender: 'late', resplitAces: true }, 500_000],
  ['no hole card, everything lost to a blackjack, doubles on 9 to 11', { decks: 6, dealerPeek: false, lostToDealerBlackjack: 'all', double: '9-11' }, 500_000],
  ['two decks, 6 to 5, no double after split, five cards win', { decks: 2, blackjackPays: '6:5', doubleAfterSplit: false, fiveCardCharlie: true }, 500_000],
])('%s: the player of the RTP model gets what the model says', async (name, rules, hands) => {
  const perShoe = (rules as { decks: number }).decks === 2 ? 5 : (rules as { decks: number }).decks * 5 - 5;
  const s = await simulate(rules, Math.ceil(hands / perShoe), perShoe, name);
  console.log(`${name}: ${s.hands} hands, ${(s.ev * 100).toFixed(4)} % +- ${(s.stdError * 100).toFixed(4)}, expected ${(s.expected.ev * 100).toFixed(4)} %, staked ${s.staked.toFixed(4)} of ${s.expected.staked?.toFixed(4)}`);
  expect(s.hands).toBeGreaterThanOrEqual(hands);
  expect(Math.abs(s.ev - s.expected.ev)).toBeLessThan(4 * s.stdError);
  expect(Math.abs(s.staked - s.expected.staked!)).toBeLessThan(0.003);
}, 3_600_000);

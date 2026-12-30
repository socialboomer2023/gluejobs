/** TEST ONLY: a shoe with given cards on top, and a player who follows the strategy of the RTP model. */
import { z } from 'zod';
import { CARD_RE } from '@gp/contracts';
import type { InteractiveGame, PlayContext, PublicPlay } from '@gp/game-sdk';
import { cardOf, valueOf } from './cards';
import { blackjack, type BlackjackSelection, type BlackjackState } from './game';
import { RulesSchema, shoeSize, type Rules } from './rules';
import type { RtpAnalysis } from './rtp';

type Scripted = Rules & { script: string[] };

/** The given cards first, then the others in the order in which they were drawn. */
export function stack(order: readonly number[], script: readonly string[]): number[] {
  const rest = [...order];
  const top = script.map((card) => { const i = rest.findIndex((n) => cardOf(n) === card); if (i < 0) throw new Error(`no ${card} left in the shoe`); return rest.splice(i, 1)[0]!; });
  return [...top, ...rest];
}
const rigged = <C extends Scripted>(c: PlayContext<C>): PlayContext<Rules> => ({ ...c, draws: [{ ...c.draws[0]!, value: stack(c.draws[0]!.value as number[], c.config.script) }, ...c.draws.slice(1)] });
const cards = z.array(z.string().regex(CARD_RE)).max(100);

/**
 * TEST ONLY: blackjack in which the first cards of every shoe are those of `script`, row by row. A registry refuses it unless test games are
 * allowed and NODE_ENV is `test` or `development`.
 */
export const scriptedBlackjack: InteractiveGame<Scripted, BlackjackSelection, BlackjackState> = {
  ...(blackjack as unknown as InteractiveGame<Scripted, BlackjackSelection, BlackjackState>),
  id: 'blackjack-scripted',
  rulesVersion: 'test',
  testOnly: true,
  configSchema: z.object({ script: cards }).passthrough().transform((v, ctx): Scripted => {
    const { script, ...rules } = v;
    const r = RulesSchema.safeParse(rules);
    if (!r.success) { r.error.issues.forEach((i) => ctx.addIssue(i)); return z.NEVER; }
    if (r.data.shuffle !== 'every-round') ctx.addIssue({ code: 'custom', message: 'a script needs a shoe for every round' });
    try { stack(Array.from({ length: shoeSize(r.data) }, (_, i) => i), script); } catch (e) { ctx.addIssue({ code: 'custom', message: String(e) }); }
    return { ...r.data, script };
  }) as unknown as z.ZodType<Scripted, z.ZodTypeDef, unknown>,
  begin: (c, bets) => blackjack.begin(rigged(c), bets),
  waiting: (c, s) => blackjack.waiting(rigged(c), s),
  legalActions: (c, s, seat) => blackjack.legalActions(rigged(c), s, seat),
  apply: (c, s, seat, action, betId) => blackjack.apply(rigged(c), s, seat, action, betId),
  autoAction: (c, s, seat) => blackjack.autoAction(rigged(c), s, seat),
  publicView: (c, s) => blackjack.publicView(rigged(c), s),
  resolve: (c, s) => blackjack.resolve(rigged(c), s),
};

/** What the player of the RTP model does at this point. Declines insurance. */
export function modelAction(model: RtpAnalysis, view: Pick<PublicPlay, 'phase' | 'dealer'> & { seats: { seat: number; active: number | null; hands: { cards: string[] }[] }[] }, seat: number, legal: readonly string[]): string {
  if (view.phase === 'insurance') return 'no_insurance';
  const s = view.seats.find((x) => x.seat === seat)!;
  const { cards: own } = s.hands[s.active!]!;
  return model.decide(own.map(valueOf), valueOf(view.dealer.cards[0]!), s.hands.length > 1 ? valueOf(own[0]!) : null, legal.includes('split'));
}

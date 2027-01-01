/** TEST ONLY: a shoe with given cards on top. */
import { z } from 'zod';
import { CARD_RE } from '@gp/contracts';
import type { GameDefinition } from '@gp/game-sdk';
import { stack } from '@gp/game-sdk/testing';
import { baccarat, type BaccaratSelection } from './game';
import { RulesSchema, shoeSize, type Rules } from './rules';

type Scripted = Rules & { script: string[] };
const { shoe: _none, ...plain } = baccarat;

/**
 * TEST ONLY: the single-player game with the cards of `script` on top of every shoe. The first of them is the one that says how many are
 * burned. A registry refuses it unless test games are allowed and NODE_ENV is `test` or `development`.
 */
export const scriptedBaccarat: GameDefinition<Scripted, BaccaratSelection> = {
  ...(plain as unknown as GameDefinition<Scripted, BaccaratSelection>),
  id: 'baccarat-scripted',
  rulesVersion: 'test',
  testOnly: true,
  configSchema: z.object({ script: z.array(z.string().regex(CARD_RE)).max(20) }).passthrough().transform((v, ctx): Scripted => {
    const { script, ...rules } = v;
    const r = RulesSchema.safeParse(rules);
    if (!r.success) { r.error.issues.forEach((i) => ctx.addIssue(i)); return z.NEVER; }
    if (r.data.cutCard !== null) ctx.addIssue({ code: 'custom', message: 'a script needs a shoe for every round' });
    try { stack(Array.from({ length: shoeSize(r.data) }, (_, i) => i), script); } catch (e) { ctx.addIssue({ code: 'custom', message: String(e) }); }
    return { ...r.data, script };
  }) as unknown as z.ZodType<Scripted, z.ZodTypeDef, unknown>,
  resolve: ({ roundId, bets, config }, draws) => baccarat.resolve({ roundId, bets, config }, [{ ...draws[0]!, value: stack(draws[0]!.value as number[], config.script) }, ...draws.slice(1)]),
};

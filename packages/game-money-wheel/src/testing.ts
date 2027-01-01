/** TEST ONLY: a wheel whose draws are known beforehand. */
import { z } from 'zod';
import { validateDrawValue, type DrawValue } from '@gp/contracts';
import type { GameDefinition, PlanDraw } from '@gp/game-sdk';
import { BONUS_GAMES } from './bonus';
import { moneyWheel, type WheelSelection } from './game';
import { BONUSES, WheelSchema, type Wheel } from './rules';

/** By purpose, one value for each draw with that name. What is not named is drawn. */
export type Script = Record<string, DrawValue[]>;
type Scripted = { rules: Wheel; script: Script };

const replaced = ({ script }: Scripted, draws: readonly PlanDraw[]): PlanDraw[] => draws.map((d) => ({ ...d, value: script[d.purpose]?.[d.drawSeq] ?? d.value }));
const fits = ({ rules, script }: Scripted): boolean => {
  const specs = [...moneyWheel.plan({ roundId: 'r' }, rules), ...BONUSES.flatMap((b) => BONUS_GAMES[b].plan(rules))];
  return Object.entries(script).every(([purpose, values]) => { const own = specs.filter((s) => s.purpose === purpose); return values.length <= own.length && values.every((v, i) => validateDrawValue(own[i]!, v)); });
};

/**
 * TEST ONLY: the same wheel, with the draws that `script` names replaced. Its configuration is `{ ...rules, script }`. A registry refuses it
 * unless test games are allowed and NODE_ENV is `test` or `development`.
 */
export const scriptedWheel: GameDefinition<any, WheelSelection> = {
  ...moneyWheel,
  id: 'money-wheel-scripted',
  rulesVersion: 'test',
  testOnly: true,
  configSchema: z.object({ script: z.record(z.array(z.union([z.number(), z.array(z.number()), z.string()]))) }).passthrough().transform((v, ctx) => {
    const { script, ...rest } = v;
    const r = WheelSchema.safeParse(rest);
    if (!r.success) { r.error.issues.forEach((i) => ctx.addIssue(i)); return z.NEVER; }
    if (!fits({ rules: r.data, script })) ctx.addIssue({ code: 'custom', path: ['script'], message: 'no draw can have these values' });
    return { ...r.data, script };
  }) as unknown as z.ZodType<any, z.ZodTypeDef, unknown>,
  resolve: (round, draws) => moneyWheel.resolve(round, replaced({ rules: round.config, script: round.config.script }, draws)),
  bonus: { ...moneyWheel.bonus!, after: (round, draws) => moneyWheel.bonus!.after(round, replaced({ rules: round.config, script: round.config.script }, draws)) },
};

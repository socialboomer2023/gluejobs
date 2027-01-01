/** TEST ONLY. */
import { cardOf } from './cards';

export * from './coin-flip';

/** The given cards first, then the others in the order in which they were drawn. */
export function stack(order: readonly number[], script: readonly string[]): number[] {
  const rest = [...order];
  const top = script.map((card) => { const i = rest.findIndex((n) => cardOf(n) === card); if (i < 0) throw new Error(`no ${card} left in the shoe`); return rest.splice(i, 1)[0]!; });
  return [...top, ...rest];
}

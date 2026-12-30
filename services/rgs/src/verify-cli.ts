import { parseArgs } from 'node:util';
import { errorText } from '@gp/broker';
import { isIsoInstant } from '@gp/contracts';
import type { Verification, Verifier } from './verify';

export const VERIFY_CLI_USAGE = `usage:
  --round <roundId>                  verify one round
  --from <instant> [--to <instant>]  verify every round opened in the period, for example 2026-12-01T00:00:00Z`;

/** The command behind scripts/verify-rounds.ts. Exit code: 0 everything is in order, 1 it is not or could not be checked, 2 wrong usage. */
export async function runVerifyCli(argv: string[], { verifier, print }: { verifier: Pick<Verifier, 'verifyRound' | 'verifyAll'>; print: (line: string) => void }): Promise<0 | 1 | 2> {
  let args: { round?: string; from?: string; to?: string };
  try { args = parseArgs({ args: argv, options: { round: { type: 'string' }, from: { type: 'string' }, to: { type: 'string' } } }).values; } catch { args = {}; }
  const { round, from, to } = args;
  if ((round === undefined) === (from === undefined) || (round !== undefined && to !== undefined) || [from, to].some((t) => t !== undefined && !isIsoInstant(t))) { print(VERIFY_CLI_USAGE); return 2; }
  const report = (v: Verification) => {
    for (const p of v.problems) print(`${v.roundId} ${v.state} ${p.code}: ${p.detail}`);
    if (v.unchecked.length > 0) print(`${v.roundId} ${v.state} unchecked: ${v.unchecked.join(', ')}`);
  };
  try {
    if (round !== undefined) {
      const v = await verifier.verifyRound(round);
      report(v);
      print(`${round}: ${v.ok ? 'ok' : 'NOT ok'}${v.finished ? '' : ', not finished'}`);
      return v.ok ? 0 : 1;
    }
    const s = await verifier.verifyAll({ from: new Date(from!), ...(to === undefined ? {} : { to: new Date(to) }), onRound: report });
    if (s.rounds === 0) { print('no rounds in this period'); return 1; }
    print(`${s.rounds} rounds: ${s.ok} ok, ${s.withProblems} with problems, ${s.unchecked} unchecked, ${s.unfinished} unfinished`);
    return s.withProblems + s.unchecked === 0 ? 0 : 1;
  } catch (e) {
    print(`FAILED: ${errorText(e)}`);
    return 1;
  }
}

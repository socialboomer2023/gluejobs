import { parseArgs } from 'node:util';
import { errorText, sleep } from '@gp/broker';
import { isIsoInstant } from '@gp/contracts';
import type { RtpDifference } from './rtp';
import { DEFAULT_OVERDUE_MS, type Verification, type Verifier } from './verify';

export const VERIFY_CLI_USAGE = `usage:
  --round <roundId>                  verify one round
  --from <instant> [--to <instant>]  verify every round opened in the period, for example 2026-12-01T00:00:00Z
  --overdue-minutes <n>              a round not finished this long after the end of betting is a failure (default ${DEFAULT_OVERDUE_MS / 60_000})
  --rtp                              compare the running RTP totals with all bets, too or alone`;

export interface VerifyCliDeps {
  verifier: Pick<Verifier, 'verifyRound' | 'verifyAll'>;
  print: (line: string) => void;
  /** For --rtp. */
  rtp?: () => Promise<RtpDifference[]>;
  /** The totals follow the bets a little later: only differences that last this long count. Default 60 000. */
  rtpPatienceMs?: number;
  rtpPauseMs?: number;
}

/** The command behind scripts/verify-rounds.ts. Exit code: 0 everything is in order, 1 it is not or could not be checked, 2 wrong usage. */
export async function runVerifyCli(argv: string[], deps: VerifyCliDeps): Promise<0 | 1 | 2> {
  const { verifier, print } = deps;
  let args: { round?: string; from?: string; to?: string; 'overdue-minutes'?: string; rtp?: boolean };
  try { args = parseArgs({ args: argv, options: { round: { type: 'string' }, from: { type: 'string' }, to: { type: 'string' }, 'overdue-minutes': { type: 'string' }, rtp: { type: 'boolean' } } }).values; } catch { args = {}; }
  const { round, from, to, rtp = false, 'overdue-minutes': minutes = String(DEFAULT_OVERDUE_MS / 60_000) } = args;
  const targets = [round, from].filter((x) => x !== undefined).length;
  if (targets > 1 || (targets === 0 && !rtp) || (to !== undefined && from === undefined) || [from, to].some((t) => t !== undefined && !isIsoInstant(t)) || !/^[1-9]\d{0,5}$/.test(minutes) || (rtp && !deps.rtp)) { print(VERIFY_CLI_USAGE); return 2; }
  const overdueMs = Number(minutes) * 60_000;
  const report = (v: Verification) => {
    for (const p of v.problems) print(`${v.roundId} ${v.state} ${p.code}: ${p.detail}`);
    if (v.unchecked.length > 0) print(`${v.roundId} ${v.state} unchecked: ${v.unchecked.join(', ')}`);
    if (v.overdueMs > overdueMs) print(`${v.roundId} ${v.state} overdue: not finished ${Math.floor(v.overdueMs / 60_000)} minutes after the end of betting`);
  };
  const one = async (roundId: string): Promise<boolean> => {
    const v = await verifier.verifyRound(roundId);
    report(v);
    print(`${roundId}: ${v.ok ? 'ok' : 'NOT ok'}${v.finished ? '' : ', not finished'}`);
    return v.ok && v.overdueMs <= overdueMs;
  };
  const many = async (): Promise<boolean> => {
    const s = await verifier.verifyAll({ from: new Date(from!), ...(to === undefined ? {} : { to: new Date(to) }), overdueMs, onRound: report });
    if (s.rounds === 0) { print('no rounds in this period'); return false; }
    print(`${s.rounds} rounds: ${s.ok} ok, ${s.withProblems} with problems, ${s.unchecked} unchecked, ${s.unfinished} unfinished, ${s.overdue.length} overdue`);
    return s.withProblems + s.unchecked + s.overdue.length === 0;
  };
  const totals = async (): Promise<boolean> => {
    const until = performance.now() + (deps.rtpPatienceMs ?? 60_000);
    let different = await deps.rtp!();
    while (different.length > 0 && performance.now() < until) { await sleep(deps.rtpPauseMs ?? 2_000); different = await deps.rtp!(); }
    const text = (t: RtpDifference['events']) => (t ? `${t.bets} bets, ${t.wagered} wagered, ${t.paid} paid` : 'nothing');
    for (const d of different) print(`rtp ${d.tableId} ${d.configKey}@${d.configVersion} ${d.currency}: the totals say ${text(d.events)}, the bets ${text(d.stored)}`);
    if (different.length === 0) print('the RTP totals agree with the bets');
    return different.length === 0;
  };
  try {
    const results = [...(round !== undefined ? [await one(round)] : from !== undefined ? [await many()] : []), ...(rtp ? [await totals()] : [])];
    return results.every(Boolean) ? 0 : 1;
  } catch (e) {
    print(`FAILED: ${errorText(e)}`);
    return 1;
  }
}

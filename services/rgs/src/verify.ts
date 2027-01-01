import { z } from 'zod';
import type { Pool } from '@gp/db';
import { ErrorCode, HOUSE_PAYOUTS, HOUSE_WAGERS, playerAccount, type LedgerClient, type LedgerEntry, type LoggedDraw } from '@gp/contracts';
import { foldPlay, resolveChecked, resolvePlay, resolveShoe, secondStage, showTime, type AnyInteractive, type GameDefinition, type JsonObject, type Outcome, type PlayInput } from '@gp/game-sdk';
import { fingerprint } from '@gp/idempotency';
import { verifyFairDraw } from '@gp/fair';
import { outcomeHashOf, payoutsHashOf } from './advance';
import { acceptedFacts, toBet, type Bet, type BetRow } from './bets';
import { readRoundEvents, verifyChain, type RoundEvent } from './chain';
import type { Configs, LoadedConfig, StoredConfig } from './configs';
import { parseInput, refuse, toRgsError } from './errors';
import { actionHashOf, clocksOf, paidBetOf, placedBetOf, plainDraws, storedDraws, type ActionRow, type StoredDraw } from './play';
import { pinnedRtp, platformReport, type PlatformRtp } from './platform';
import { readTime, type Clock } from './store';
import { goesOnWithShoe, preparesShoe, type RngPort, type Rounds, type RoundRow, type RoundState, type RoundView } from './rounds';

export type ProblemCode =
  /** The hash chain of the round is broken. */
  | 'chain'
  /** What is stored about the round differs from what its history says. */
  | 'history'
  /** The configuration is not the one that was stored. */
  | 'config'
  /** The RTP is outside the bounds of the platform, or the round names other bounds than those that were in force. */
  | 'rtp_bounds'
  /** The stored draws and the log of the RNG service, or the registered plan, differ. */
  | 'draw_log'
  /** The RNG service was asked for a draw before betting had ended: somebody may have known the result while it could be bet on. */
  | 'drawn_before_lock'
  /** A round without result for which the RNG service has made draws. */
  | 'voided_but_drawn'
  /** A fair round that was given up after its player had given the seed. Its result was determined then, and whoever voided it may have known it. */
  | 'voided_after_client_seed'
  /**
   * A round that went on with a shoe was called off: its cards existed, and whoever voided it may have known them. Without decisions no such
   * round is ever voided; with decisions only one on which nobody has bet. Also reported when two operators did it by the rules, because the
   * shoe was damaged: that is an incident.
   */
  | 'voided_with_cards'
  /** A round was called off after its first draws, when its first result was public. Two operators did it by the rules, or somebody did it without them: an incident in any case. */
  | 'voided_after_draw'
  /** The first draws lead to other further draws than those that were announced, or to none; or these were made in another order, or before their time; or the time to show the result is another one. */
  | 'bonus'
  /** The draws do not follow from the seeds of the round, or the seeds from the commitment. */
  | 'fairness'
  /** Resolving the round again gives another result, another payout, or none. */
  | 'outcome' | 'payout'
  /** The outcome does not match its own hash. */
  | 'outcome_hash'
  /** A bet of a finished round is not closed. */
  | 'unfinished_bet'
  /** A bet has won and is not paid, and never will be: the wallet has returned the stake, mostly because the reservation expired. */
  | 'unpaid_winner'
  /**
   * In games with decisions: the log of the actions is broken, or has something that was not legal, came too late, or was decided for a
   * player who still had time.
   */
  | 'actions'
  /** The cards do not follow from the shoe that was committed to, the shoe was used, dropped or told in another way than the rules say, or somebody has bet on a round that only prepared one. */
  | 'shoe'
  /** The exposure recorded for the round is below the worst case of its bets, or above the cap. */
  | 'exposure'
  /** The money did not move as the bets say. */
  | 'ledger';

export interface Verification {
  roundId: string;
  state: RoundState;
  /** False: only what has happened so far could be checked. */
  finished: boolean;
  /** How long after the end of betting the round is still not finished. 0 for a finished one. */
  overdueMs: number;
  /** Everything was checked and nothing is wrong. */
  ok: boolean;
  problems: { code: ProblemCode; detail: string }[];
  /** What could not be checked, because a service did not answer or this build lacks the version of the game. */
  unchecked: ('draw_log' | 'ledger' | 'resolution')[];
}

export interface LedgerRef { entryId: string; seq: number; kind: string; createdAt: string }
export interface AuditBundle {
  round: RoundView;
  config: StoredConfig & { config: JsonObject };
  /** The bounds of the platform that the round was opened under. */
  platformRtp: PlatformRtp | null;
  draws: { purpose: string; drawSeq: number; value: unknown; drawId: string }[];
  /** Null when the RNG service did not answer. */
  drawLog: LoggedDraw[] | null;
  bets: (Bet & { ledger: { reserve: LedgerRef | null; close: LedgerRef | null } | null })[];
  events: RoundEvent[];
  exposure: { currency: string; liability: string }[];
  verification: Verification;
  /** In games with decisions. */
  actions?: ActionRow[];
  /** In games with a shoe; `draws` and `drawLog` are then those of the shoe. True: it is still in use: its order is left out of `draws`, `drawLog` and `events`, also for auditors. */
  shoeWithheld?: boolean;
}

export interface VerifierDeps {
  pool: Pool;
  configs: Configs;
  rounds: Rounds;
  rng: Pick<RngPort, 'listDraws'>;
  ledger: Pick<LedgerClient, 'find'>;
  now: Clock;
  /** How far the clocks of the engine's database and of the RNG service may differ, and a clock be set back. Default CLOCK_TOLERANCE_MS. */
  clockToleranceMs?: number;
}

/** Default tolerance for differences between clocks, in ms. */
export const CLOCK_TOLERANCE_MS = 1000;

type Entries = Map<string, { reserve: LedgerEntry | null; close: LedgerEntry | null }>;
const same = (a: unknown, b: unknown): boolean => { try { return fingerprint(a) === fingerprint(b); } catch { return false; } };
const LEDGER_LOOKUPS = 8;
/** A round is verified again when it moved on meanwhile, up to this often. A finished one can still be told that its shoe is finished. */
const MOVING_RETRIES = 4;
/** A round that is not finished this long after the end of betting needs somebody to look at it. */
export const DEFAULT_OVERDUE_MS = 10 * 60_000;

/** What happens to a round at most once, in this order. */
const STEPS = ['opened', 'locked', 'drawing', 'dealing', 'draw_requested', 'drawn', 'bonus', 'bonus_drawn', 'dealt', 'played', 'resolved', 'settling', 'voided', 'settled', 'refunded'];
/** What can happen more than once or at different times: not before one step, and not after another. */
const AFTER: Record<string, { from: string; until?: string }> = {
  bet_accepted: { from: 'opened', until: 'locked' }, bet_settled: { from: 'settling', until: 'voided' }, bet_voided: { from: 'voided', until: 'settled' },
  bet_cancelled: { from: 'opened', until: 'settled' }, revealed: { from: 'locked' },
  shoe_finished: { from: 'resolved' },
};
/** A stake that follows an action is taken while the round is played. */
const AFTER_DEAL = { from: 'dealt', until: 'played' };
const isFurther = (e: RoundEvent): boolean => typeof e.data.parentBetId === 'string';

/**
 * Works a round out again from what is stored: the pinned configuration, the draws and the bets, and compares the result with the
 * stored outcome and payouts, the history of the round, the log of the RNG service and the entries of the ledger. Changes nothing.
 */
export class Verifier {
  private readonly tolerance: number;
  constructor(private readonly o: VerifierDeps) { this.tolerance = o.clockToleranceMs ?? CLOCK_TOLERANCE_MS; }

  async verifyRound(roundId: string): Promise<Verification> {
    return (await this.steady(roundId, async () => {
      const { round, bets } = await this.read(roundId);
      return { seen: round, verification: await this.check(round, bets, await this.logged(roundId), await this.entries(bets), await this.shoeLog(round)) };
    })).verification;
  }

  /** The parts of a round are read one after the other. If it moved on in between, what does not fit may be only that. */
  private async steady<T extends { seen: Pick<RoundRow, 'events_count'>; verification: Verification }>(roundId: string, look: () => Promise<T>): Promise<T> {
    for (let i = 0; ; i++) {
      const found = await look();
      if (found.verification.problems.length === 0 || i === MOVING_RETRIES) return found;
      const { rows: [now] } = await this.o.pool.query('select events_count from rounds where round_id = $1', [roundId]);
      if (now.events_count === found.seen.events_count) return found;
    }
  }

  private async read(roundId: string): Promise<{ round: RoundRow; bets: BetRow[] }> {
    const { rows: [round] } = (await this.o.pool.query('select * from rounds where round_id = $1', [parseInput(z.string(), roundId)])) as { rows: RoundRow[] };
    if (!round) return refuse(ErrorCode.NOT_FOUND, 'unknown round', { roundId });
    return { round, bets: (await this.o.pool.query('select * from bets where round_id = $1 order by seq', [roundId])).rows };
  }

  private async logged(roundId: string): Promise<LoggedDraw[] | null> {
    try { return await this.o.rng.listDraws(roundId); } catch { return null; }
  }

  /** Of the round that drew the shoe, when that is another one. */
  private async shoeLog(round: RoundRow): Promise<LoggedDraw[] | null> { return goesOnWithShoe(round) ? this.logged(round.shoe_round_id!) : []; }

  private async entries(bets: readonly BetRow[]): Promise<Entries | null> {
    const found: Entries = new Map();
    try {
      for (let i = 0; i < bets.length; i += LEDGER_LOOKUPS) {
        await Promise.all(bets.slice(i, i + LEDGER_LOOKUPS).map(async ({ bet_id: id }) => {
          const [reserve, close] = await Promise.all([this.o.ledger.find('wallet', `reserve:${id}`), this.o.ledger.find('wallet', `close:${id}`)]);
          found.set(id, { reserve, close });
        }));
      }
      return found;
    } catch { return null; }
  }

  private async check(round: RoundRow, bets: BetRow[], log: LoggedDraw[] | null, entries: Entries | null, shoeLog: LoggedDraw[] | null): Promise<Verification> {
    const problems: Verification['problems'] = [];
    const unchecked: Verification['unchecked'] = [];
    const problem = (code: ProblemCode, detail: string) => { problems.push({ code, detail }); };
    const events = await readRoundEvents(this.o.pool, round.round_id);
    for (const p of verifyChain(round.round_id, events, { count: round.events_count, hash: round.events_hash })) problem('chain', p);

    const draws = await storedDraws(this.o.pool, round.round_id);
    const recorded = await this.positions(round.round_id);
    this.checkHistory(round, bets, draws, events, (detail) => problem('history', detail));
    this.checkOrder(round, bets, recorded, events, (detail) => problem('history', detail));
    for (const d of log ?? []) if (this.tooEarly(round, d, events)) problem('drawn_before_lock', `draw ${d.purpose} ${d.drawSeq} was made before betting had ended`);

    if (round.state === 'VOIDED' && round.client_seed !== null) problem('voided_after_client_seed', 'the round was voided although its result was determined');
    if (round.state === 'VOIDED' && goesOnWithShoe(round) && (round.decision_ms === null || bets.some((b) => b.accepted_at !== null))) problem('voided_with_cards', `the round was voided although its cards existed${round.void_reason === 'shoe_damaged' ? ': called off as damaged, see operator_actions' : ''}`);
    if (round.state === 'VOIDED' && draws.length > 0) problem('voided_after_draw', `the round was voided although it had been drawn${round.void_reason === 'cannot_finish' ? ': called off because it could not be finished, see operator_actions' : ''}`);
    // The draws against the plan and the log of the RNG service.
    const further = goesOnWithShoe(round);
    if (log === null || shoeLog === null) unchecked.push('draw_log');
    else if (round.state === 'VOIDED') { if (log.length > 0) problem('voided_but_drawn', `the RNG service has ${log.length} draws for a voided round`); }
    else if (further) { if (log.length > 0) problem('draw_log', 'the RNG service has draws for a round that goes on with a shoe'); }
    else if (draws.length > 0 && !this.matchesLog(round, draws, recorded, log)) problem('draw_log', 'the draws of the round, its plan and the log of the RNG service differ');
    if (round.server_seed !== null && round.state !== 'VOIDED') {
      for (const [i, d] of draws.entries()) {
        const fair = round.draw_plan[i] !== undefined && verifyFairDraw({ serverSeedHex: round.server_seed, commitment: round.commitment!, clientSeed: round.client_seed, roundId: round.round_id, drawSeq: d.drawSeq, spec: round.draw_plan[i]!.spec, claimed: d.value });
        if (!fair) problem('fairness', `draw ${d.purpose} ${d.drawSeq} does not follow from the seeds`);
      }
    }

    // The result, worked out again.
    const { rows: [stored] } = await this.o.pool.query('select game_id, game_version, config, config_hash from game_configs where config_key = $1 and version = $2', [round.config_key, round.config_version]);
    const intact = stored !== undefined && stored.game_id === round.game_id && stored.game_version === round.game_version && fingerprint(stored.config) === stored.config_hash
      && stored.config_hash === events.find((e) => e.type === 'opened')?.data.configHash;
    if (!intact) problem('config', 'the configuration is damaged or missing, or not the one that the round was opened with');
    let conf: LoadedConfig | undefined;
    try { conf = await this.o.configs.load(this.o.pool, round.config_key, round.config_version, true); } catch (e) {
      const { detail } = toRgsError(e);
      if (detail.cause === 'game_not_available') unchecked.push('resolution');
      else if (detail.cause === 'invalid_configuration' || detail.cause === 'no_configuration') { if (intact) problem('config', 'the configuration cannot be read'); }
      else throw e;
    }
    await this.checkPlatform(round, events, conf, (detail) => problem('rtp_bounds', detail));
    if (round.outcome !== null && outcomeHashOf(round.outcome) !== round.outcome_hash) problem('outcome_hash', 'the stored outcome does not match its hash');
    const played = bets.filter((b) => b.accepted_at !== null);
    if (round.decision_ms !== null) await this.checkPlay(round, played, events, conf, shoeLog, problem);
    else if (round.shoe_round_id !== null) await this.checkDeal(round, bets, events, conf, shoeLog, problem);
    else if (round.outcome !== null && conf) {
      try {
        const again = resolveChecked(conf.game, { roundId: round.round_id, config: conf.config, bets: played.map(paidBetOf) }, round.draw_plan, plainDraws(draws));
        compare(round, played, again, problem);
        const showMs = showTime(conf.game, conf.config, again.results);
        if (showMs !== round.show_ms || (events.find((e) => e.type === 'resolved')?.data.showMs ?? 0) !== showMs) problem('bonus', `the result takes ${showMs} ms to be shown, stored are ${round.show_ms}`);
      } catch (e) { problem('outcome', `the round cannot be resolved again: ${reasonOf(e)}`); }
    }

    if (conf) this.checkStages(round, draws, events, conf, log, (detail) => problem('bonus', detail));

    if (round.finished_at !== null) for (const b of bets) if (b.closed_at === null) problem('unfinished_bet', `bet ${b.bet_id} is ${b.state}`);
    if (entries === null) unchecked.push('ledger');
    else for (const b of bets) {
      const e = entries.get(b.bet_id)!;
      if (b.closed_at === null && Number(b.payout ?? 0) > 0 && (e.close?.kind === 'expire' || e.close?.kind === 'refund')) problem('unpaid_winner', `bet ${b.bet_id} is owed ${b.payout}; the ledger has returned its stake (${e.close.kind})`);
      else for (const p of ledgerProblems(b, e)) problem('ledger', `bet ${b.bet_id}: ${p}`);
    }
    await this.checkExposure(round, bets, conf, (detail) => problem('exposure', detail));
    const now = await readTime(this.o.pool, this.o.now);

    return { roundId: round.round_id, state: round.state, finished: round.finished_at !== null, overdueMs: round.finished_at !== null ? 0 : Math.max(0, now.getTime() - round.closes_at.getTime()), ok: problems.length === 0 && unchecked.length === 0, problems, unchecked };
  }

  private async positions(roundId: string): Promise<{ log_seq: string; created_at: Date }[]> { return (await this.o.pool.query('select log_seq, created_at from round_draws where round_id = $1 order by idx', [roundId])).rows; }

  /**
   * What the first draws have led to, worked out again, against what was announced and when the further draws were made. That these are the
   * draws of the plan is the business of `matchesLog`. Only for games with a second stage.
   */
  private checkStages(round: RoundRow, draws: StoredDraw[], events: RoundEvent[], { game, config }: LoadedConfig, log: LoggedDraw[] | null, problem: (detail: string) => void): void {
    if (game.kind !== 'shared-round' || !game.bonus) { if (round.stage !== null) problem('this game has no second stage'); return; }
    if (draws.length === 0) { if (round.stage !== null) problem('further draws were announced without the first ones'); return; }
    let again: ReturnType<typeof secondStage>;
    try { again = secondStage(game, round.round_id, config, round.draw_plan, plainDraws(draws.slice(0, round.draw_plan.length))); } catch (e) { return problem(`the second stage cannot be worked out again: ${reasonOf(e)}`); }
    // A round that has just been drawn, or one that was called off before anything was announced.
    if (round.stage === null) { if (again !== null && round.state !== 'DRAWING' && round.state !== 'VOIDED') problem('the first draws lead to further ones, which were not made'); return; }
    if (again === null) return problem('the first draws decide the round, and there are further ones');
    if (!same({ results: again.results, display: again.display, plan: again.plan }, { ...round.stage, plan: round.stage_plan })) problem('the first draws lead to something else than was announced');
    const announced = events.find((e) => e.type === 'bonus')?.at.getTime();
    if (announced === undefined || round.stage_due_at!.getTime() !== announced + again.waitMs) problem('the further draws were not put off by the time that the rules say');
    let last = 0;
    for (const d of draws) {
      const l = log?.find((x) => x.drawId === d.drawId);
      if (!l) continue; // reported as `draw_log`, if there is a log
      if (l.seq <= last) problem(`draw ${d.purpose} ${d.drawSeq} was not made in its turn`);
      last = l.seq;
      if (draws.indexOf(d) >= round.draw_plan.length && Date.parse(l.createdAt) < round.stage_due_at!.getTime() - this.tolerance) problem(`draw ${d.purpose} ${d.drawSeq} was made before its time`);
    }
  }

  /** Whether the RNG service has logged exactly these draws, asked for as planned. */
  private matchesLog(round: Pick<RoundRow, 'draw_plan' | 'draw_mode'> & { stage_plan?: RoundRow['stage_plan'] }, draws: StoredDraw[], recorded: { log_seq: string }[], log: LoggedDraw[]): boolean {
    // While a round waits for its further draws, or between their request and their storage, only the first ones are there.
    const further = round.stage_plan ?? [];
    const waiting = draws.length === round.draw_plan.length;
    const plans = waiting ? round.draw_plan : [...round.draw_plan, ...further];
    const known = waiting ? log.filter((l) => !further.some((p) => p.spec.purpose === l.purpose)) : log;
    return known.length === draws.length && plans.length === draws.length && draws.every((d, i) => {
      const plan = plans[i]!;
      const l = log.find((x) => x.drawId === d.drawId);
      return l !== undefined && l.seq === Number(recorded[i]!.log_seq) && l.mode === round.draw_mode && l.purpose === plan.spec.purpose && l.drawSeq === plan.drawSeq && same(l.spec, plan.spec) && same(l.value, d.value) && d.purpose === l.purpose && d.drawSeq === l.drawSeq;
    });
  }

  /** The shoe of a round against the log of the RNG service, against what the round says about it, and how the table has used it. */
  private async checkShoe(round: RoundRow, shoeLog: LoggedDraw[] | null, problem: (code: ProblemCode, detail: string) => void): Promise<{ shoe: RoundRow; draws: StoredDraw[] }> {
    const { rows: [shoe] } = (await this.o.pool.query('select * from rounds where round_id = $1', [round.shoe_round_id])) as { rows: RoundRow[] };
    const draws = await storedDraws(this.o.pool, round.shoe_round_id!);
    if (goesOnWithShoe(round)) {
      if (shoeLog !== null && !this.matchesLog(shoe!, draws, await this.positions(shoe!.round_id), shoeLog)) problem('draw_log', 'the shoe and the log of the RNG service differ');
      if (shoe!.shoe_round_id !== shoe!.round_id || shoe!.table_id !== round.table_id || shoe!.shoe_commitment !== round.shoe_commitment || shoe!.config_key !== round.config_key || shoe!.config_version !== round.config_version) problem('shoe', 'the round goes on with a shoe that is not its own');
    }
    await this.checkShoeUse(round, shoe!, (detail) => problem('shoe', detail));
    return { shoe: shoe!, draws };
  }

  /** Where the round has ended in its shoe, and whether the shoe is finished with it. */
  private checkShoeEnd(round: RoundRow, shoe: RoundRow, events: RoundEvent[], again: { end: number; finished: boolean }, problem: (code: ProblemCode, detail: string) => void): void {
    if (again.end !== round.shoe_end) problem('shoe', `the round has used the shoe up to ${again.end}, stored is ${round.shoe_end}`);
    if (again.finished !== events.find((e) => e.type === 'resolved')?.data.shoeFinished || (again.finished && shoe.shoe_finished_at === null)) problem('shoe', 'whether the shoe is finished');
  }

  /** A round without decisions that is dealt from a shared shoe, or that has prepared one. */
  private async checkDeal(round: RoundRow, bets: BetRow[], events: RoundEvent[], conf: LoadedConfig | undefined, shoeLog: LoggedDraw[] | null, problem: (code: ProblemCode, detail: string) => void): Promise<void> {
    const preparing = preparesShoe(round);
    if (preparing && bets.length > 0) problem('shoe', 'there are bets on a round that only prepares a shoe');
    const { shoe, draws } = await this.checkShoe(round, shoeLog, problem);
    const game = conf?.game as GameDefinition | undefined;
    if (!conf || !game?.shoe) return;
    const cards = draws.map(({ drawId: _d, ...d }) => d);
    // Also before the round has its result: what it was opened with is what players rely on.
    if (round.shoe_commitment !== null && (cards.length === 0 || game.shoe.commitment(cards) !== round.shoe_commitment)) problem('shoe', 'the order of the shoe is not the one that was committed to');
    if (round.outcome === null) return;
    const played = preparing ? [] : bets.filter((b) => b.accepted_at !== null);
    try {
      const again = resolveShoe(game, { roundId: round.round_id, config: conf.config, bets: played.map(paidBetOf), start: preparing ? null : round.shoe_start! }, shoe.draw_plan, cards);
      compare(round, played, again, problem);
      this.checkShoeEnd(round, shoe, events, again, problem);
    } catch (e) { problem('outcome', `the round cannot be resolved again: ${reasonOf(e)}`); }
  }

  /** A round with decisions: its shoe, every action, and the result, worked out again. `played`: the accepted bets. */
  private async checkPlay(round: RoundRow, played: BetRow[], events: RoundEvent[], conf: LoadedConfig | undefined, shoeLog: LoggedDraw[] | null, problem: (code: ProblemCode, detail: string) => void): Promise<void> {
    const actions = await this.actions(round.round_id);
    let prev = '0'.repeat(64);
    for (const [i, a] of actions.entries()) {
      if (a.seq !== i + 1 || a.prev_hash !== prev) problem('actions', `action ${a.seq} does not follow the one before it`);
      if (actionHashOf(a) !== a.hash) problem('actions', `action ${a.seq} does not match its hash`);
      prev = a.hash;
    }
    if (actions.length !== round.actions_count || prev !== round.actions_hash) problem('actions', 'the log does not end where it should');

    const { shoe, draws } = await this.checkShoe(round, shoeLog, problem);
    if (round.dealt_at === null || !conf || conf.game.kind !== 'interactive') return;

    const { game, config } = conf;
    if (game.commitment(draws) !== round.shoe_commitment) problem('shoe', 'the order of the shoe is not the one that was committed to');
    const input: PlayInput = {
      roundId: round.round_id, config, plan: shoe.draw_plan, draws: draws.map(({ drawId: _d, ...d }) => d), start: round.shoe_start!,
      bets: played.filter((b) => b.parent_bet_id === null).map(placedBetOf), extras: played.filter((b) => b.parent_bet_id !== null).map(placedBetOf), actions: actions.map((a) => ({ seat: a.seat, action: a.action, betId: a.bet_id })),
    };
    try { this.checkActions(round, played, actions, game, input, events, (detail) => problem('actions', detail)); } catch (e) {
      problem('actions', `the actions cannot be repeated: ${reasonOf(e)}`);
      return;
    }
    if (round.outcome === null) return;
    try {
      const again = resolvePlay(game, input);
      if (!same({ results: again.results, display: again.display }, round.outcome)) problem('outcome', 'shoe and actions give another outcome');
      const payouts = new Map(again.payouts.map((p) => [p.betId, p.payout.toString()]));
      for (const b of played) if (payouts.get(b.bet_id) !== b.payout) problem('payout', `bet ${b.bet_id} is due ${payouts.get(b.bet_id)}, stored is ${b.payout}`);
      this.checkShoeEnd(round, shoe, events, again, problem);
    } catch (e) { problem('outcome', `the round cannot be resolved again: ${reasonOf(e)}`); }
  }

  /** Every action against the rules, the state that it led to, and the time that the seat had. */
  private checkActions(round: RoundRow, played: BetRow[], actions: ActionRow[], game: AnyInteractive, input: PlayInput, events: RoundEvent[], problem: (detail: string) => void): void {
    const stakes = new Map(played.map((b) => [b.bet_id, b]));
    const whole = foldPlay(game, input);
    for (let i = 0; i <= actions.length; i++) {
      const before = foldPlay(game, { ...input, actions: input.actions.slice(0, i) });
      const recorded = i === 0 ? events.find((e) => e.type === 'dealt')?.data.stateHash : actions[i - 1]!.state_hash;
      if (before.hash !== recorded) problem(i === 0 ? 'the first cards are others' : `action ${i} led to another state`);
      const a = actions[i];
      if (!a) break;
      const what = `action ${a.seq}, ${a.action} of seat ${a.seat},`;
      const clock = clocksOf(round, { game, input, actions, play: whole }, i).get(a.seat)!;
      const chosen = game.legalActions(before.context, before.state, a.seat).find((x) => x.action === a.action)!;
      if (a.turn !== clock.turn || a.hand !== chosen.hand) problem(`${what} is recorded for another turn or hand`);
      const stake = a.bet_id === null ? undefined : stakes.get(a.bet_id);
      if (stake ? stake.accepted_at!.getTime() !== a.at.getTime() || stake.created_at.getTime() !== a.requested_at.getTime() || stake.seat !== a.seat : a.requested_at.getTime() !== a.at.getTime()) problem(`${what} and its stake have different times`);
      const until = stake ? Math.max(clock.deadline.getTime(), a.requested_at.getTime() + round.stake_wait_ms!) : clock.deadline.getTime();
      if (a.automatic) {
        if (a.action !== game.autoAction(before.context, before.state, a.seat)) problem(`${what} is not what is done for an absent player`);
        if (!clock.away && a.at < clock.deadline) problem(`${what} was decided for a player who still had time`);
      } else if (clock.away || a.requested_at >= clock.deadline || a.at.getTime() >= until) problem(`${what} came after the time to decide`);
    }
    if (round.played_at !== null && whole.waiting.length > 0) problem('the round ended before all had decided');
    if (round.played_at === null && whole.waiting.length === 0) problem('the round goes on although all have decided');
  }

  /** Where the round began in the shoe, and whether the table changes shoes only when the rules say so. */
  private async checkShoeUse(round: RoundRow, shoe: RoundRow, problem: (detail: string) => void): Promise<void> {
    const { rows: [before] } = (await this.o.pool.query(
      `select r.*, (select data->'shoeFinished' from round_events e where e.round_id = r.round_id and e.type = 'resolved') as finished
       from rounds r where table_id = $1 and sequence < $2 and shoe_round_id is not null and state <> 'VOIDED' order by sequence desc limit 1`, [round.table_id, round.sequence],
    )) as { rows: (RoundRow & { finished: boolean | null })[] };
    if (goesOnWithShoe(round)) {
      if (before?.shoe_round_id !== round.shoe_round_id || before.shoe_end !== round.shoe_start) problem('the round did not begin where the round before it had ended');
      const told = shoe.shoe_finished_at;
      if (told !== null && round.state !== 'VOIDED' && (round.resolved_at === null || told < round.resolved_at)) problem('the order of the shoe was told while it was in use');
    } else {
      if (round.shoe_start !== 0) problem('a new shoe begins at its beginning');
      if (round.mode === 'live' && before && before.finished === false && before.config_key === round.config_key && before.config_version === round.config_version && !(await this.calledOff(before))) problem('the shoe before this one was given up before its cut card');
    }
  }

  /** A round on that shoe was voided because the shoe was damaged, which ends it. That round is reported itself, always. */
  private async calledOff(shoe: RoundRow): Promise<boolean> { return Boolean((await this.o.pool.query(`select 1 from rounds where shoe_round_id = $1 and table_id = $2 and void_reason = 'shoe_damaged' limit 1`, [shoe.shoe_round_id, shoe.table_id])).rowCount); }

  private async actions(roundId: string): Promise<ActionRow[]> { return (await this.o.pool.query('select * from round_actions where round_id = $1 order by seq', [roundId])).rows; }

  private async checkPlatform(round: RoundRow, events: RoundEvent[], conf: LoadedConfig | undefined, problem: (detail: string) => void): Promise<void> {
    const versions = await this.o.configs.platform.list();
    const own = versions.find((v) => v.version === round.rtp_bounds_version);
    if (!own) return problem('the round names no bounds of the platform');
    if (!same(pinnedRtp(own), events.find((e) => e.type === 'opened')?.data.rtpBounds)) problem('the bounds of the platform are not those that the round was opened under');
    const opened = round.opened_at.getTime();
    const next = versions.find((v) => v.version === own.version + 1);
    if (own.createdAt.getTime() > opened + this.tolerance || (next && next.createdAt.getTime() < opened - this.tolerance)) problem(`version ${own.version} of the bounds was not in force when the round was opened`);
    if (conf) for (const b of platformReport(conf.game, conf.config, own).betTypes) if (!b.ok) problem(`the RTP of ${b.betType}, ${b.returned}/${b.staked}${b.lowest ? `, or ${b.lowest.returned}/${b.lowest.staked} at a stake of ${b.lowest.stake} ${b.lowest.currency}` : ''}, is outside the bounds`);
  }

  private async checkExposure(round: RoundRow, bets: BetRow[], conf: LoadedConfig | undefined, problem: (detail: string) => void): Promise<void> {
    const worst = new Map<string, bigint>();
    for (const b of bets) if (b.accepted_at !== null || b.state === 'PENDING') worst.set(b.currency, (worst.get(b.currency) ?? 0n) + BigInt(b.exposure ?? b.max_payout));
    const { rows } = await this.o.pool.query('select currency, liability from round_exposure where round_id = $1', [round.round_id]);
    const recorded = new Map<string, bigint>(rows.map((r) => [r.currency, BigInt(r.liability)]));
    for (const [currency, amount] of worst) if ((recorded.get(currency) ?? 0n) < amount) problem(`the bets can win ${amount} ${currency}, recorded are ${recorded.get(currency) ?? 0n}`);
    if (conf) for (const [currency, amount] of recorded) if (amount > (conf.config.exposureCap(currency) ?? 0n)) problem(`${amount} ${currency} is above the cap`);
  }

  /** The rows against the events that were written together with them. */
  private checkHistory(round: RoundRow, bets: BetRow[], draws: { purpose: string; drawSeq: number; value: unknown; drawId: string }[], events: RoundEvent[], problem: (detail: string) => void): void {
    const one = (type: string): JsonObject | undefined => events.find((e) => e.type === type)?.data;
    const opened = one('opened');
    const facts = {
      roundId: round.round_id, tableId: round.table_id, gameId: round.game_id, gameVersion: round.game_version, rulesVersion: round.rules_version, configKey: round.config_key, configVersion: round.config_version,
      sequence: Number(round.sequence), mode: round.mode, drawMode: round.draw_mode, closesAt: round.closes_at.toISOString(), drawPlan: round.draw_plan, commitment: round.commitment,
      ...(round.decision_ms === null ? {} : { play: { decisionMs: round.decision_ms, stakeWaitMs: round.stake_wait_ms, shoe: { roundId: round.shoe_round_id, start: round.shoe_start, commitment: goesOnWithShoe(round) ? round.shoe_commitment : null } } }),
      ...(round.decision_ms !== null || round.shoe_round_id === null ? {} : { shoe: { roundId: round.shoe_round_id, start: round.shoe_start, commitment: goesOnWithShoe(round) ? round.shoe_commitment : null } }),
    };
    const { configHash: _hash, rtpBounds: _bounds, ...recorded } = opened ?? {}; // these two are checked on their own
    if (!same(recorded, facts)) problem('what the round was opened with');
    if (round.locked_at !== null && one('locked')?.clientSeed !== round.client_seed) problem('the lock or the client seed');
    if (round.server_seed !== null && one('revealed')?.serverSeed !== round.server_seed) problem('the server seed');
    const drawn = [one('drawn'), one('bonus_drawn')].flatMap((e) => (e?.draws ?? []) as JsonObject[]);
    if (!same(drawn.map(({ logSeq: _l, ...d }) => d), draws.map((d) => ({ ...d })))) problem('the draws');
    if (!same(one('bonus') ?? null, round.stage === null ? null : { ...round.stage, plan: round.stage_plan, drawsFrom: round.stage_due_at!.toISOString() })) problem('what the first draws have led to');
    const played = bets.filter((b) => b.accepted_at !== null);
    const resolved = one('resolved');
    if ((resolved?.outcomeHash ?? null) !== round.outcome_hash) problem('the outcome');
    if (resolved && (resolved.bets !== played.length || resolved.payoutsHash !== payoutsHashOf(played.map((b) => ({ betId: b.bet_id, payout: BigInt(b.payout ?? -1) }))))) problem('the payouts');
    const [dealt, end] = [one('dealt'), one('played')];
    if ((dealt?.commitment ?? null) !== (round.dealt_at === null ? null : round.shoe_commitment) || (dealt && dealt.start !== round.shoe_start)) problem('the deal');
    if (end ? end.actions !== round.actions_count || end.actionsHash !== round.actions_hash : round.played_at !== null) problem('the end of the decisions');
    if ((resolved?.shoeEnd ?? null) !== round.shoe_end) problem('the end of the round in the shoe');
    if ((resolved?.shoeCommitment ?? null) !== (preparesShoe(round) ? round.shoe_commitment : null)) problem('the commitment to the shoe');
    if ((one('voided')?.reason ?? null) !== round.void_reason) problem('the reason for voiding');
    if (round.finished_at !== null && !one(round.state === 'VOIDED' ? 'refunded' : 'settled')) problem('the end of the round');

    const accepted = new Map(events.filter((e) => e.type === 'bet_accepted').map((e) => [e.data.betId, e.data]));
    for (const b of played) {
      const said = accepted.get(b.bet_id);
      if (!same(said, acceptedFacts(b))) problem(`the acceptance of bet ${b.bet_id}`);
    }
    if (accepted.size !== played.length) problem('the number of accepted bets');
    const closed = new Map(events.filter((e) => /^bet_(settled|voided|cancelled)$/.test(e.type)).map((e) => [e.data.betId, e]));
    for (const b of bets) {
      const said = closed.get(b.bet_id);
      const expected = b.closed_at === null || b.state === 'REJECTED' ? undefined : `bet_${b.state.toLowerCase()}`;
      if (said?.type !== expected || (expected === 'bet_settled' && said!.data.payout !== b.payout)) problem(`the closing of bet ${b.bet_id}`);
    }
  }

  /**
   * By the position in the log of the RNG service, which needs no clock, and by the time, for which clocks may differ a little. A
   * round without a recorded release has only the time, and then every millisecond counts.
   */
  private tooEarly(round: RoundRow, draw: LoggedDraw, events: RoundEvent[]): boolean {
    if (round.void_reason === 'predrawn') return true;
    const ended = round.locked_at ?? events.find((e) => e.type === 'voided')?.at;
    if (!ended) return true; // betting is still open
    const release = events.find((e) => e.type === 'drawn')?.data.release as { afterSeq?: unknown } | undefined;
    const tolerance = release === undefined && round.state !== 'VOIDED' ? 0 : this.tolerance;
    return (release !== undefined && !(draw.seq > Number(release.afterSeq))) || Date.parse(draw.createdAt) < ended.getTime() - tolerance;
  }

  /** The order of the events and their times, and the times of the rows that were written together with them. */
  private checkOrder(round: RoundRow, bets: BetRow[], draws: { log_seq: string; created_at: Date }[], events: RoundEvent[], problem: (detail: string) => void): void {
    let step = -1;
    let latest = -Infinity;
    for (const e of events) {
      const rank = STEPS.indexOf(e.type);
      const allowed = e.type === 'bet_accepted' && isFurther(e) ? AFTER_DEAL : AFTER[e.type];
      if (rank >= 0) { if (rank <= step) problem(`event ${e.seq}, ${e.type}, is out of order`); step = Math.max(step, rank); }
      else if (!allowed) problem(`event ${e.seq} is of an unknown type`);
      else if (step < STEPS.indexOf(allowed.from) || (allowed.until !== undefined && step >= STEPS.indexOf(allowed.until))) problem(`event ${e.seq}, ${e.type}, is out of order`);
      if (e.at.getTime() < latest - this.tolerance) problem(`event ${e.seq} is dated before an earlier one`);
      latest = Math.max(latest, e.at.getTime());
    }
    const at = (type: string): number | undefined => events.find((e) => e.type === type)?.at.getTime();
    const agree = (what: string, row: Date | null, event: number | undefined) => { if (row?.getTime() !== event) problem(`the time of ${what}`); };
    agree('the opening', round.opened_at, at('opened'));
    agree('the lock', round.locked_at, at('locked'));
    agree('the first request for the draws', round.draw_requested_at, at('draw_requested'));
    agree('the deal', round.dealt_at, at('dealt'));
    agree('the end of the decisions', round.played_at, at('played'));
    agree('the result', round.resolved_at, at('resolved'));
    agree('the end of the shoe', round.shoe_finished_at, at('shoe_finished'));
    agree('the end of the round', round.finished_at, at(round.state === 'VOIDED' ? 'refunded' : 'settled'));
    if (round.locked_at !== null && round.draw_deadline_at?.getTime() !== round.locked_at.getTime() + round.draw_deadline_ms) problem('the deadline for the draw');
    const drawn = events.filter((e) => e.type === 'drawn' || e.type === 'bonus_drawn').flatMap((e) => (e.data.draws as JsonObject[]).map((d) => ({ position: String(d.logSeq), at: e.at.getTime() })));
    if (!same(drawn.map((d) => d.position), draws.map((d) => d.log_seq))) problem('the positions of the draws in the log');
    for (const [i, d] of draws.entries()) agree('the draws', d.created_at, drawn[i]?.at);
    const times = new Map(events.filter((e) => typeof e.data.betId === 'string').map((e) => [`${e.type === 'bet_accepted' ? 'accepted' : 'closed'} ${e.data.betId}`, e.at.getTime()]));
    for (const b of bets) {
      agree(`the acceptance of bet ${b.bet_id}`, b.accepted_at, times.get(`accepted ${b.bet_id}`));
      if (b.state !== 'REJECTED') agree(`the closing of bet ${b.bet_id}`, b.closed_at, times.get(`closed ${b.bet_id}`));
      if (b.accepted_at !== null && b.parent_bet_id === null && b.accepted_at >= round.closes_at) problem(`bet ${b.bet_id} was accepted after betting had ended`);
    }
  }

  async bundle(roundId: string): Promise<AuditBundle> {
    return (await this.steady(roundId, async () => { const { seen, bundle } = await this.collect(roundId); return { seen, bundle, verification: bundle.verification }; })).bundle;
  }

  private async collect(roundId: string): Promise<{ seen: RoundRow; bundle: AuditBundle }> {
    const { round, bets } = await this.read(roundId);
    const [log, shoeLog, entries, view, draws, events, { rows: exposure }, configs, platform] = await Promise.all([
      this.logged(roundId), this.shoeLog(round), this.entries(bets), this.o.rounds.view(this.o.pool, round, true), storedDraws(this.o.pool, round.shoe_round_id ?? roundId), readRoundEvents(this.o.pool, roundId),
      this.o.pool.query('select currency, liability::text from round_exposure where round_id = $1 order by currency', [roundId]), this.o.configs.list(round.config_key), this.o.configs.platform.list(),
    ]);
    const { rows: [raw] } = await this.o.pool.query('select config from game_configs where config_key = $1 and version = $2', [round.config_key, round.config_version]);
    const ref = (e: LedgerEntry | null): LedgerRef | null => (e ? { entryId: e.id, seq: e.seq, kind: e.kind, createdAt: e.createdAt.toISOString() } : null);
    // An auditor may know everything about the past, and nobody anything about cards that are still to come.
    const withheld = (view.play?.shoe ?? view.shoe)?.finished === false;
    const hide = <T extends { value: unknown }>(d: T): T => (withheld ? { ...d, value: null } : d);
    const shownLog = goesOnWithShoe(round) ? shoeLog : log;
    return { seen: round, bundle: {
      ...(view.play ? { actions: withheld ? (await this.actions(roundId)).map((a) => ({ ...a, state_hash: '' })) : await this.actions(roundId) } : {}), ...(view.play ?? view.shoe ? { shoeWithheld: withheld } : {}),
      round: view, config: { ...configs.find((c) => c.version === round.config_version)!, config: raw.config }, platformRtp: platform.map(pinnedRtp).find((p) => p.version === round.rtp_bounds_version) ?? null, draws: draws.map(hide), drawLog: shownLog?.map(hide) ?? null, events: withheld ? events.map((e) => (e.type === 'drawn' || e.type === 'dealt' ? { ...e, data: { withheld: true } } : e)) : events, exposure,
      bets: bets.map((b) => { const e = entries?.get(b.bet_id); return { ...toBet(b), ledger: e ? { reserve: ref(e.reserve), close: ref(e.close) } : null }; }),
      verification: await this.check(round, bets, log, entries, shoeLog),
    } };
  }

  /**
   * Verifies every round opened in [from, to), oldest first, and tells `onRound` about each. `overdue` names the rounds that are not
   * finished `overdueMs` after the end of betting.
   */
  async verifyAll(o: { from: Date; to?: Date; overdueMs?: number; onRound?: (v: Verification) => unknown; signal?: AbortSignal }): Promise<{ rounds: number; ok: number; withProblems: number; unchecked: number; unfinished: number; overdue: string[] }> {
    const sum = { rounds: 0, ok: 0, withProblems: 0, unchecked: 0, unfinished: 0, overdue: [] as string[] };
    let after = { at: o.from, id: '' };
    for (;;) {
      const { rows } = await this.o.pool.query('select round_id, opened_at from rounds where (opened_at, round_id) > ($1, $2) and ($3::timestamptz is null or opened_at < $3) order by opened_at, round_id limit 100', [after.at, after.id, o.to ?? null]);
      if (rows.length === 0) return sum;
      for (const r of rows) {
        if (o.signal?.aborted) return sum;
        const v = await this.verifyRound(r.round_id);
        sum.rounds++;
        if (v.ok) sum.ok++; else if (v.problems.length > 0) sum.withProblems++; else sum.unchecked++;
        if (!v.finished) sum.unfinished++;
        if (v.overdueMs > (o.overdueMs ?? DEFAULT_OVERDUE_MS)) sum.overdue.push(v.roundId);
        o.onRound?.(v);
      }
      const last = rows.at(-1)!;
      after = { at: last.opened_at, id: last.round_id };
    }
  }
}

/** The result of a round without decisions, worked out again, against what is stored. `played` in the order of the payouts. */
function compare(round: RoundRow, played: readonly BetRow[], again: Outcome, problem: (code: ProblemCode, detail: string) => void): void {
  if (!same({ results: again.results, display: again.display }, round.outcome)) problem('outcome', 'the draws give another outcome');
  again.payouts.forEach((p, i) => { if (played[i]!.payout !== p.payout.toString()) problem('payout', `bet ${p.betId} is due ${p.payout}, stored is ${played[i]!.payout}`); if ((p.full?.toString() ?? null) !== played[i]!.full_payout) problem('payout', `bet ${p.betId} would be due ${p.full ?? 'no more'} without the most that can be won, stored is ${played[i]!.full_payout}`); });
}
const reasonOf = (e: unknown): string => (e instanceof Error ? e.message.slice(0, 200) : 'unknown');

/** How the money of a bet should have moved, compared with what the ledger holds. */
function ledgerProblems(b: BetRow, { reserve, close }: { reserve: LedgerEntry | null; close: LedgerEntry | null }): string[] {
  const amount = BigInt(b.amount);
  const cash = playerAccount(b.player_id, 'cash');
  const reserved = playerAccount(b.player_id, 'reserved');
  const matches = (e: LedgerEntry, kinds: string[], postings: [string, bigint][]): boolean =>
    kinds.includes(e.kind) && e.ref === b.round_id && e.currency === b.currency && e.postings.length === postings.length && postings.every(([account, n]) => e.postings.some((p) => p.accountId === account && p.amount === n));
  const problems: string[] = [];
  const accepted = b.accepted_at !== null;
  if (accepted && !reserve) problems.push('the stake was never reserved');
  if (reserve && !matches(reserve, ['reserve'], [[cash, -amount], [reserved, amount]])) problems.push('the reservation is another one');
  if (close && !reserve) problems.push('closed without a reservation');
  if (b.state === 'CANCELLING' && close && ['refund', 'expire'].includes(close.kind)) return problems; // on its way back, and here already
  if (b.closed_at === null) { if (close) problems.push(`closed in the ledger (${close.kind}), and open here`); return problems; }
  if (reserve && !close) problems.push('the stake is still reserved');
  if (!close) return problems;
  const payout = BigInt(b.payout ?? 0);
  const expected: [string, bigint][] = b.state !== 'SETTLED' ? [[reserved, -amount], [cash, amount]] : [[reserved, -amount], [HOUSE_WAGERS, amount], ...(payout > 0n ? [[HOUSE_PAYOUTS, -payout], [cash, payout]] as [string, bigint][] : [])];
  if (!matches(close, b.state === 'SETTLED' ? ['settle'] : ['refund', 'expire'], expected)) problems.push('the closing entry is another one');
  return problems;
}

import { fingerprint } from '@gp/idempotency';
import { BET_TYPE_RE, DrawSpecSchema, validateDrawValue, type DrawSpec } from '@gp/contracts';
import type { GameConfig } from './config';
import type { AnyGame, AnyInteractive, JsonObject, LegalAction, LowestReturn, Outcome, PaidBet, Payout, PlacedBet, PlanDraw, PlayContext, Resolution } from './definition';

/** A game, or the draws given to it, broke the contract. Nothing may be paid on the strength of it. */
export class GameContractError extends Error {
  override name = 'GameContractError';
}
const breach = (game: AnyGame, what: string): never => { throw new GameContractError(`${game.id}@${game.version}: ${what}`); };

// ---- RTP ----

export interface RtpReport {
  /** Every bet type is within the bounds. */
  ok: boolean;
  minBps: number;
  maxBps: number;
  /** The RTP is `returned / staked`, exactly. `lowest`: where payouts are rounded down or cut, what the worst stake returns that the limits allow. */
  betTypes: { betType: string; returned: string; staked: string; ok: boolean; lowest?: { currency: string; stake: string; returned: string; staked: string } }[];
}

/**
 * Compares the exact theoretical RTP of every bet type with the bounds of the configuration, in integers. Where a game rounds payouts, or a
 * player can win no more than `maxWin`, no stake that the limits allow may return less than the lower bound either: otherwise small stakes would be a way around it.
 */
export function checkRtp(game: AnyGame, config: GameConfig): RtpReport {
  const { minBps, maxBps } = config.rtpBounds;
  const model = game.rtpModel(config.game);
  if (model.length === 0 || new Set(model.map((e) => e.betType)).size !== model.length) breach(game, 'the RTP model needs one entry per bet type');
  const betTypes = model.map(({ betType, returned, staked }) => {
    if (!BET_TYPE_RE.test(betType) || typeof returned !== 'bigint' || typeof staked !== 'bigint' || staked <= 0n || returned < 0n) breach(game, 'malformed RTP model');
    const enough = (r: { returned: bigint; staked: bigint }) => r.returned * 10_000n >= BigInt(minBps) * r.staked;
    const lowest = lowestOf(game, config, betType);
    return {
      betType, returned: returned.toString(), staked: staked.toString(), ok: enough({ returned, staked }) && returned * 10_000n <= BigInt(maxBps) * staked && (lowest === null || enough(lowest)),
      ...(lowest === null ? {} : { lowest: { currency: lowest.currency, stake: lowest.stake.toString(), returned: lowest.returned.toString(), staked: lowest.staked.toString() } }),
    };
  });
  return { ok: betTypes.every((b) => b.ok), minBps, maxBps, betTypes };
}

/** Over all currencies in which the bet is offered. */
function lowestOf(game: AnyGame, config: GameConfig, betType: string): (LowestReturn & { currency: string }) | null {
  let worst: (LowestReturn & { currency: string }) | null = null;
  for (const currency of Object.keys(config.json.currencies as JsonObject)) {
    const limits = config.limits(currency, betType);
    if (!limits) continue;
    const cap = config.maxWin(currency);
    // The more is staked, the less comes back of each unit: what is cut only grows.
    const cut = cap !== null && game.cappedReturn ? { stake: limits.max, ...game.cappedReturn(betType, limits.max, cap, config.game) } : null;
    for (const r of [game.lowestReturn?.(betType, limits, config.game), cut]) {
      if (!r) continue;
      if (r.staked <= 0n || r.returned < 0n) breach(game, 'malformed RTP model');
      if (worst === null || r.returned * worst.staked < worst.returned * r.staked) worst = { ...r, currency };
    }
  }
  return worst;
}

// ---- plan ----

export interface PlannedDraw {
  spec: DrawSpec;
  drawSeq: number;
}
/** Most draws of one round. */
export const MAX_PLAN = 100;

/** The game's draw plan for a round, checked, with the sequence numbers that the draw service will use. */
export function planOf(game: AnyGame, roundId: string, config: GameConfig): PlannedDraw[] { return numbered(game, game.plan({ roundId }, config.game)); }

function numbered(game: AnyGame, specs: unknown): PlannedDraw[] {
  if (!Array.isArray(specs) || specs.length < 1 || specs.length > MAX_PLAN) return breach(game, `a plan needs 1 to ${MAX_PLAN} draws`);
  const seen = new Map<string, number>();
  return specs.map((raw) => {
    const spec = DrawSpecSchema.safeParse(raw);
    if (!spec.success) return breach(game, 'a planned draw is invalid');
    const drawSeq = seen.get(spec.data.purpose) ?? 0;
    seen.set(spec.data.purpose, drawSeq + 1);
    return { spec: spec.data, drawSeq };
  });
}

// ---- second stage ----

/** The longest that a round may wait between its first and its further draws, and a result be shown in one piece. */
export const MAX_WAIT_MS = 120_000;
export interface PlannedStage {
  /** What the first draws have decided. */
  results: JsonObject;
  display: JsonObject;
  plan: PlannedDraw[];
  waitMs: number;
}

/** What the first draws of a round lead to, checked. Null: nothing, they decide it. Throws GameContractError. */
export function secondStage(game: AnyGame, roundId: string, config: GameConfig, plan: readonly PlannedDraw[], draws: readonly PlanDraw[]): PlannedStage | null {
  const bonus = game.kind === 'shared-round' ? game.bonus : undefined;
  assertDraws(game, plan, draws);
  if (!bonus) return null;
  const look = (): PlannedStage | null => {
    const s = bonus.after({ roundId, config: config.game }, draws);
    if (s === null) return null;
    if (!isPlainObject(s.results) || !isPlainObject(s.display) || holdsBigint([s.results, s.display])) return breach(game, 'malformed announcement');
    if (!isDuration(s.waitMs, Math.min(MAX_WAIT_MS, bonus.maxWaitMs(config.game)))) return breach(game, 'a second stage cannot wait so long');
    const further = numbered(game, s.plan);
    if (further.some((p) => plan.some((q) => q.spec.purpose === p.spec.purpose))) return breach(game, 'a further draw has the name of the first ones');
    return { results: s.results, display: s.display, plan: further, waitMs: s.waitMs };
  };
  const stage = look();
  if (fingerprint({ stage }) !== fingerprint({ stage: look() })) breach(game, 'the second stage differs when computed again');
  return stage;
}
const isDuration = (ms: unknown, most: number): boolean => Number.isSafeInteger(ms) && (ms as number) >= 0 && (ms as number) <= most;

/** How long it takes to show this result. */
export function showTime(game: AnyGame, config: GameConfig, results: JsonObject): number {
  const ms = game.kind === 'shared-round' ? game.showMs?.(results, config.game) ?? 0 : 0;
  return isDuration(ms, MAX_WAIT_MS * 10) ? ms : breach(game, 'a result cannot take so long');
}

// ---- resolution ----

const isPlainObject = (v: unknown): boolean => typeof v === 'object' && v !== null && !Array.isArray(v);
const holdsBigint = (v: unknown): boolean => typeof v === 'bigint' || (typeof v === 'object' && v !== null && Object.values(v).some(holdsBigint));

/**
 * Resolves a round and trusts neither side: the draws must be exactly those of the plan with possible values, and the game must pay
 * every bet exactly once, within the worst case that was reserved for it, and give the same answer when asked again. Throws
 * GameContractError otherwise. The payouts come in the order of the bets. `plan` is that of the first draws; those of a second stage follow
 * from them, and `draws` has both.
 */
export function resolveChecked(game: AnyGame, round: { roundId: string; config: GameConfig; bets: readonly PaidBet<any>[] }, plan: readonly PlannedDraw[], draws: readonly PlanDraw[]): Outcome {
  if (game.kind !== 'shared-round') return breach(game, 'the players have to decide');
  const { roundId, config, bets } = round;
  if (game.shoe?.serves(config.game)) return breach(game, 'the rounds share a shoe');
  const further = game.bonus ? secondStage(game, roundId, config, plan, draws.slice(0, plan.length))?.plan ?? [] : [];
  assertDraws(game, [...plan, ...further], draws);
  const outcome = twice(game, () => game.resolve({ roundId, config: config.game, bets: bets.map(anonymous) }, draws));
  return { results: outcome.results, display: outcome.display, payouts: payoutsFor(game, config, bets, outcome.payouts) };
}

/** Evaluates an outcome two times and refuses one that is malformed or differs. */
function twice<T extends Outcome>(game: AnyGame, evaluate: () => T): T {
  const once = (): { outcome: T; print: string } => {
    const outcome = evaluate() as T | undefined;
    if (!outcome || !isPlainObject(outcome.results) || !isPlainObject(outcome.display) || !Array.isArray(outcome.payouts) || holdsBigint([outcome.results, outcome.display])) return breach(game, 'malformed outcome');
    try { return { outcome, print: fingerprint({ ...outcome }) }; } catch { return breach(game, 'the outcome is not plain data'); }
  };
  const { outcome, print } = once();
  if (once().print !== print) breach(game, 'the outcome differs when computed again');
  return outcome;
}

/**
 * As `resolveChecked`, for a round that shares its shoe with others. `plan` and `draws` are those of the round that drew the shoe.
 * `start`: where this round begins in it; null for that round itself, which prepares the shoe and takes no bets.
 */
export function resolveShoe(game: AnyGame, round: { roundId: string; config: GameConfig; bets: readonly PaidBet<any>[]; start: number | null }, plan: readonly PlannedDraw[], draws: readonly PlanDraw[]): Resolution {
  const { roundId, config, bets, start } = round;
  const shoe = game.kind === 'shared-round' ? game.shoe : undefined;
  if (!shoe?.serves(config.game)) return breach(game, 'the rounds do not share a shoe');
  if (start === null && bets.length > 0) return breach(game, 'nobody can bet on a round that prepares a shoe');
  assertDraws(game, plan, draws);
  const r = twice(game, (): Resolution => (start === null ? { ...shoe.prepare({ roundId, config: config.game }, draws), payouts: [], finished: false } : shoe.resolve({ roundId, config: config.game, bets: bets.map(anonymous), start }, draws)));
  if (typeof r.finished !== 'boolean') breach(game, 'malformed outcome');
  if (!Number.isSafeInteger(r.end) || r.end <= (start ?? 0)) breach(game, 'a round uses no card');
  return { results: r.results, display: r.display, payouts: payoutsFor(game, config, bets, r.payouts), end: r.end, finished: r.finished };
}

function assertDraws(game: AnyGame, plan: readonly PlannedDraw[], draws: readonly PlanDraw[]): void {
  if (draws.length !== plan.length || !plan.every(({ spec, drawSeq }, i) => draws[i]!.purpose === spec.purpose && draws[i]!.drawSeq === drawSeq && validateDrawValue(spec, draws[i]!.value))) {
    breach(game, 'the draws are not those of the plan');
  }
}

/** A game does not learn whose bets they are. */
const anonymous = ({ betId, betType, amount, selection }: PaidBet<any>): PlacedBet<any> => ({ betId, betType, amount, selection });

/** The most that a bet can cost: what the game says, or what one player can get at most. */
export function worstCase(game: AnyGame, config: GameConfig, bet: PlacedBet<any>, currency: string): bigint {
  const most = game.maxExposure([bet], config.game);
  const cap = config.maxWin(currency);
  return cap !== null && cap < most ? cap : most;
}

/** Cuts what one player gets in one currency, so that the sum is the most that the configuration allows: bet after bet gets what is left. */
function cutWins(game: AnyGame, config: GameConfig, bets: readonly PaidBet<any>[], payouts: readonly Payout[]): Payout[] {
  const sums = new Map<string, bigint>();
  return payouts.map((p, i) => {
    const { payee } = bets[i]!;
    if (!payee) return Object.keys(config.json.currencies as JsonObject).some((c) => config.maxWin(c) !== null) ? breach(game, 'nobody knows whose bet it is, and there is a most that one player can win') : p;
    const cap = config.maxWin(payee.currency);
    if (cap === null) return p;
    const key = `${payee.currency}/${payee.player}`;
    const before = sums.get(key) ?? 0n;
    sums.set(key, before + p.payout);
    const left = before < cap ? cap - before : 0n;
    return p.payout <= left ? p : { betId: p.betId, payout: left, full: p.payout };
  });
}

/** One payout per bet, within its worst case, in the order of the bets. */
function payoutsFor(game: AnyGame, config: GameConfig, bets: readonly PaidBet<any>[], claimed: Outcome['payouts']): Payout[] {
  const paid = new Map<string, bigint>();
  for (const { betId, payout } of claimed) {
    if (paid.has(betId)) breach(game, 'a bet is paid twice');
    paid.set(betId, payout);
  }
  if (paid.size !== bets.length) breach(game, 'the payouts do not match the bets');
  return cutWins(game, config, bets, bets.map((bet) => {
    const payout = paid.get(bet.betId);
    if (typeof payout !== 'bigint' || payout < 0n) return breach(game, 'a bet has no valid payout');
    if (payout > game.maxExposure([bet], config.game)) return breach(game, 'a payout exceeds the declared worst case');
    return { betId: bet.betId, payout };
  }));
}

// ---- games with decisions ----

export interface LoggedAction {
  seat: number;
  action: string;
  /** The stake that was taken for it. */
  betId: string | null;
}
export interface PlayInput {
  roundId: string;
  config: GameConfig;
  /** That of the round which the draws belong to. */
  plan: readonly PlannedDraw[];
  draws: readonly PlanDraw[];
  start: number;
  /** The bets with which the round began, one per seat. */
  bets: readonly PlacedBet<any>[];
  /** The stakes that came later. */
  extras: readonly PlacedBet<any>[];
  /** In the order in which they were recorded. */
  actions: readonly LoggedAction[];
}
export interface Play {
  context: PlayContext<any>;
  state: any;
  /** Of the state after each action, and `hash` of the state now. They cover hidden cards of which there are few: keep them inside. */
  hashes: string[];
  hash: string;
  /** Seats that have to decide, ascending. */
  waiting: number[];
  /** Of the public view after the deal, and after each action. */
  phases: string[];
}

const sameAmount = (stake: LegalAction['stake'], bet: PlacedBet<any> | undefined): boolean => stake !== null && bet !== undefined && bet.betType === stake.betType && bet.amount === stake.amount;

/** Plays a round again from its log and refuses everything that the rules do not allow. Throws GameContractError. */
export function foldPlay(game: AnyInteractive, i: PlayInput): Play {
  assertDraws(game, i.plan, i.draws);
  const seats = i.bets.map((b) => game.seatOf(b));
  if (seats.length === 0 || new Set(seats).size !== seats.length) breach(game, 'a round needs one bet for each seat that plays');
  const context: PlayContext<any> = { roundId: i.roundId, config: i.config.game, draws: i.draws, start: i.start };
  const extras = new Map(i.extras.map((b) => [b.betId, b]));
  const run = () => {
    const used = new Set<string>();
    const print = (state: unknown): string => {
      if (holdsBigint(state)) breach(game, 'a state holds amounts as strings');
      try { return fingerprint(state); } catch { return breach(game, 'a state is not plain data'); }
    };
    let state = game.begin(context, i.bets);
    let hash = print(state);
    const hashes: string[] = [];
    const phases: string[] = [game.publicView(context, state).phase];
    for (const { seat, action, betId } of i.actions) {
      if (!game.waiting(context, state).includes(seat)) breach(game, `seat ${seat} has nothing to decide`);
      const legal = game.legalActions(context, state, seat).find((a) => a.action === action) ?? breach(game, `${action} is not legal for seat ${seat}`);
      if (betId === null ? legal.stake !== null : !sameAmount(legal.stake, extras.get(betId)) || used.has(betId)) breach(game, `${action} of seat ${seat} without its stake`);
      if (betId !== null) used.add(betId);
      state = game.apply(context, state, seat, action, betId);
      hashes.push((hash = print(state)));
      phases.push(game.publicView(context, state).phase);
    }
    const waiting = [...game.waiting(context, state)].sort((a, b) => a - b);
    for (const seat of waiting) {
      const auto = game.autoAction(context, state, seat);
      if (!game.legalActions(context, state, seat).some((a) => a.action === auto && a.stake === null)) breach(game, 'the automatic action is not legal');
    }
    return { context, state, hashes, hash, waiting, phases, used };
  };
  const { used: _u, ...play } = run();
  if (run().hash !== play.hash) breach(game, 'the state differs when worked out again');
  return play;
}

/** Resolves a round in which all have decided, and trusts the game as little as `resolveChecked`. Payouts: the bets, then the later stakes. */
export function resolvePlay(game: AnyInteractive, i: PlayInput): Resolution {
  const { context, state, waiting } = foldPlay(game, i);
  if (waiting.length > 0) breach(game, 'not everybody has decided');
  const used = new Set(i.actions.map((a) => a.betId));
  if (!i.extras.every((b) => used.has(b.betId))) breach(game, 'a stake belongs to no action');
  const evaluate = () => {
    const r = game.resolve(context, state) as Resolution | undefined;
    if (!r || !isPlainObject(r.results) || !isPlainObject(r.display) || !Array.isArray(r.payouts) || holdsBigint([r.results, r.display]) || typeof r.finished !== 'boolean') return breach(game, 'malformed outcome');
    if (!Number.isSafeInteger(r.end) || r.end < i.start) return breach(game, 'a round cannot end before it began');
    return r;
  };
  const r = evaluate();
  if (fingerprint({ ...evaluate() }) !== fingerprint({ ...r })) breach(game, 'the outcome differs when computed again');
  const payouts = payoutsFor(game, i.config, [...i.bets, ...i.extras], r.payouts);
  const due = new Map(payouts.map((p) => [p.betId, p.payout]));
  for (const bet of i.bets) {
    const seat = game.seatOf(bet);
    const stakes = [bet.betId, ...i.actions.filter((a) => a.seat === seat && a.betId !== null).map((a) => a.betId!)];
    if (stakes.reduce((a, id) => a + due.get(id)!, 0n) > game.liability(bet, i.config.game)) breach(game, 'a seat costs more than declared');
  }
  return { results: r.results, display: r.display, payouts, end: r.end, finished: r.finished };
}

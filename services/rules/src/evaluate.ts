import { BET_RULES, DEPOSIT_RULES, PERIOD_KINDS, type BetRule, type CurrencyKind, type DepositRule, type LimitKind, type PeriodKind, type PlayerStatus } from '@gp/contracts';
import type { EffectiveRules } from './config';

/** Limits that are set; a missing entry is no limit. */
export type LimitTable = Partial<Record<LimitKind, Partial<Record<PeriodKind, bigint>>>>;

/** Everything a decision depends on. The evaluation reads nothing else, so the same facts always give the same outcome. */
export interface Facts {
  now: Date;
  amount: bigint;
  currencyKind: CurrencyKind;
  rules: EffectiveRules;
  player: { status: PlayerStatus; selfExcludedUntil: Date | null; jurisdiction: string; /** Null: not known yet. Counts as 0 here; the caller must not make a denial of it. */ kycLevel: number | null };
  playerLimits: LimitTable;
  /** What counts against each limit so far, from counted ledger entries. `loss` is negative when the player has won. */
  used: Record<LimitKind, Record<PeriodKind, bigint>>;
  /** Allowed amounts of the same kind (bets or deposits) that have not been counted yet. */
  open: bigint;
}
export interface BetFacts extends Facts {
  /** Play time so far without a sufficient break. */
  playedMs: number;
}

export type Outcome<R extends string = string> = { allowed: true } | { allowed: false; rule: R; reason: string };
/** Why the rule refuses, or null when it is satisfied. */
type Rule<F> = (facts: F) => string | null;

/** The limit in force: the smaller of the player's own and the operator's. */
export function limitInForce(f: Pick<Facts, 'rules' | 'playerLimits' | 'currencyKind'>, kind: LimitKind, period: PeriodKind): bigint | null {
  const own = f.playerLimits[kind]?.[period] ?? null;
  const configured = f.rules.currencyKinds[f.currencyKind].exemptFromOperatorLimits ? null : f.rules.limits[kind]?.[period] ?? null;
  const operator = configured === null ? null : BigInt(configured);
  if (own === null || operator === null) return own ?? operator;
  return own < operator ? own : operator;
}

/** What counts against a limit. A player who is ahead has lost nothing: earlier winnings must not add to what one bet can risk. */
const countedUse = (f: Facts, kind: LimitKind, period: PeriodKind): bigint => {
  const used = f.used[kind][period];
  return kind === 'loss' && f.rules.lossFloorAtZero && used < 0n ? 0n : used;
};

const periodLimit = (kind: LimitKind): Rule<Facts> => (f) => {
  for (const period of PERIOD_KINDS) {
    const limit = limitInForce(f, kind, period);
    if (limit !== null && countedUse(f, kind, period) + f.open + f.amount > limit) return `${kind} limit for the ${period} reached`;
  }
  return null;
};

/** The rules about who may play at all, with what: the first of both lists. Limits, amounts and session time are not among them. */
export const ELIGIBILITY_RULES = ['player_status', 'self_exclusion', 'jurisdiction_allowed', 'kyc_level', 'currency_kind_policy'] as const satisfies readonly (BetRule & DepositRule)[];
type EligibilityRule = (typeof ELIGIBILITY_RULES)[number];
export type EligibilityFacts = Pick<Facts, 'now' | 'rules' | 'player' | 'currencyKind'>;

const eligibility = (what: 'bet' | 'deposit'): Record<EligibilityRule, Rule<EligibilityFacts>> => ({
  player_status: ({ player: { status } }) => (status === 'active' || status === 'self_excluded' ? null : 'the player account is not active'),
  // The marker counts, whatever the status. The status counts too: after the marker has passed, the player must return deliberately.
  self_exclusion: ({ player, now }) =>
    (player.status === 'self_excluded' || (player.selfExcludedUntil !== null && player.selfExcludedUntil > now) ? 'the player is self-excluded' : null),
  jurisdiction_allowed: ({ rules }) => (rules.jurisdictionAllowed ? null : 'not available in the jurisdiction of the player'),
  kyc_level: ({ rules, player, currencyKind }) =>
    (rules.currencyKinds[currencyKind].exemptFromKyc || (player.kycLevel ?? 0) >= rules.kycMinLevel[what] ? null : 'the player is not verified far enough'),
  currency_kind_policy: ({ rules, currencyKind }) => (rules.currencyKinds[currencyKind][`${what}Allowed`] ? null : `${what}s are not allowed in this kind of currency`),
});

/** Evaluated in the order of BET_RULES, whatever the order here. */
const betRules: Record<BetRule, Rule<BetFacts>> = {
  ...eligibility('bet'),
  bet_min: ({ rules, amount }) => (rules.betMin !== null && amount < BigInt(rules.betMin) ? 'the bet is below the minimum' : null),
  bet_max: ({ rules, amount }) => (rules.betMax !== null && amount > BigInt(rules.betMax) ? 'the bet is above the maximum' : null),
  session_limit: ({ rules, playedMs }) => (rules.session.maxDurationMs !== null && playedMs >= rules.session.maxDurationMs ? 'the session has reached its time limit' : null),
  wager_limit: periodLimit('wager'),
  loss_limit: periodLimit('loss'),
};
const depositRules: Record<DepositRule, Rule<Facts>> = { ...eligibility('deposit'), deposit_limit: periodLimit('deposit') };

function firstFailing<R extends string, F>(order: readonly R[], rules: Record<R, Rule<F>>, facts: F): Outcome<R> {
  for (const rule of order) {
    const reason = rules[rule](facts);
    if (reason !== null) return { allowed: false, rule, reason };
  }
  return { allowed: true };
}

export const evaluateBet = (f: BetFacts): Outcome<BetRule> => firstFailing(BET_RULES, betRules, f);
export const evaluateDeposit = (f: Facts): Outcome<DepositRule> => firstFailing(DEPOSIT_RULES, depositRules, f);
/** For an amount that was allowed before and counts already. */
export const evaluateEligibility = (what: 'bet' | 'deposit', f: EligibilityFacts): Outcome<EligibilityRule> => firstFailing(ELIGIBILITY_RULES, eligibility(what), f);

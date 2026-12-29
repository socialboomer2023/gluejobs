import { z } from 'zod';
import { isCurrencyCode } from '@gp/money';
import { PLAYER_ID_RE } from './accounts';
import { AmountString } from './ledger';
import type { CurrencyKind } from './player';

/** The rules of a bet in the order in which they are evaluated: the first that fails is the one reported. */
export const BET_RULES = [
  'player_status', 'self_exclusion', 'jurisdiction_allowed', 'kyc_level', 'currency_kind_policy', 'bet_min', 'bet_max', 'session_limit', 'wager_limit', 'loss_limit',
] as const;
export type BetRule = (typeof BET_RULES)[number];

/** The rules of a deposit, in order. */
export const DEPOSIT_RULES = ['player_status', 'self_exclusion', 'jurisdiction_allowed', 'kyc_level', 'currency_kind_policy', 'deposit_limit'] as const;
export type DepositRule = (typeof DEPOSIT_RULES)[number];

export const LIMIT_KINDS = ['deposit', 'wager', 'loss'] as const;
export type LimitKind = (typeof LIMIT_KINDS)[number];
export const PERIOD_KINDS = ['day', 'week', 'month'] as const;
export type PeriodKind = (typeof PERIOD_KINDS)[number];
export const LIMIT_CHANGES = ['lowered', 'raise_requested', 'raise_applied', 'raise_cancelled'] as const;
export type LimitChange = (typeof LIMIT_CHANGES)[number];

export const CURRENCY_KINDS = ['real', 'sweeps', 'virtual'] as const satisfies readonly CurrencyKind[];

// ---- what a caller uses ----

export interface BetCheck {
  /** A denial is final for the id. An allowance that is asked for again is checked again until the stake has been posted. */
  betId: string;
  playerId: string;
  currency: string;
  currencyKind: CurrencyKind;
  roundId: string;
  amount: bigint;
  /** Selects limits that are configured for one game. */
  game?: string;
}

export interface DepositCheck {
  /** The caller's idempotency key of the deposit. Repeated checks: as for bets. */
  depositId: string;
  playerId: string;
  currency: string;
  currencyKind: CurrencyKind;
  amount: bigint;
}

export type RulesVerdict =
  | { allowed: true; configVersion?: string; /** Allowed, but the player must be shown a reality check. */ realityCheckDue?: boolean }
  | { allowed: false; rule: string; reason: string; configVersion?: string };

/** Marks a RulesClient that asks the rules service. Never put it on anything that decides by itself. */
export const RULES_CLIENT: unique symbol = Symbol.for('@gp/rules-client') as never;

/**
 * What the wallet asks before it moves money. An implementation either returns a verdict of the rules service or throws: there is
 * no default answer. RULES_UNAVAILABLE means that nothing was decided as far as the caller can tell, so ask again with the same id.
 */
export interface RulesClient {
  /** Set by the client of the real service. The wallet accepts nothing else outside tests. */
  readonly [RULES_CLIENT]?: true;
  checkBet(check: BetCheck): Promise<RulesVerdict>;
  checkDeposit(check: DepositCheck): Promise<RulesVerdict>;
}

// ---- wire format ----

/** The ids that the wallet accepts for bets, rounds and deposits. */
export const WALLET_ID_RE = /^[A-Za-z0-9_.:-]{1,100}$/;
export const GAME_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export const MAX_CONFIG_VERSION_LENGTH = 1000;

const walletId = z.string().regex(WALLET_ID_RE);
// zod runs refinements even on a string AmountString already rejected, so the refinement compares text and never parses it.
const positiveAmount = AmountString.refine((s) => /^[1-9]/.test(s), 'amount must be positive').transform((s) => BigInt(s));
const subject = {
  playerId: z.string().regex(PLAYER_ID_RE),
  currency: z.string().refine(isCurrencyCode, 'invalid currency'),
  currencyKind: z.enum(CURRENCY_KINDS),
  amount: positiveAmount,
};

export const CheckBetBody = z.object({ betId: walletId, roundId: walletId, ...subject, game: z.string().regex(GAME_ID_RE).optional() }).strict();
export const CheckDepositBody = z.object({ depositId: walletId, ...subject }).strict();

export const CheckAnswerSchema = z
  .object({
    /** The bet or deposit id of the question. */
    id: walletId,
    kind: z.enum(['bet', 'deposit']),
    /** Of the question, so that the caller can see that it was understood. */
    playerId: subject.playerId,
    currency: subject.currency,
    amount: AmountString.refine((s) => /^[1-9]/.test(s), 'amount must be positive'),
    verdict: z.enum(['allow', 'deny']),
    rule: z.string().nullable(),
    reason: z.string().min(1).max(300).nullable(),
    configVersion: z.string().min(1).max(MAX_CONFIG_VERSION_LENGTH),
    realityCheckDue: z.boolean(),
    /** True when the verdict is that of an earlier check, false when this one decided, also for an id that was allowed before. */
    replayed: z.boolean(),
  })
  .strict()
  .superRefine((a, ctx) => {
    const bad = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message });
    if (a.verdict === 'allow' && (a.rule !== null || a.reason !== null)) bad('verdict', 'an allowance has no rule');
    if (a.verdict === 'deny') {
      if (a.reason === null) bad('reason', 'a denial needs a reason');
      if (!(a.kind === 'bet' ? BET_RULES : DEPOSIT_RULES).includes(a.rule as never)) bad('rule', 'not a rule of this kind of check');
    }
    if (a.realityCheckDue && (a.verdict !== 'allow' || a.kind !== 'bet')) bad('realityCheckDue', 'only for an allowed bet');
  });
export type CheckAnswer = z.infer<typeof CheckAnswerSchema>;

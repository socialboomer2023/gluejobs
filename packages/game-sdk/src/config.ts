import { z } from 'zod';
import { AmountString, ErrorCode, PlatformError, validationDetail } from '@gp/contracts';
import { isCurrencyCode } from '@gp/money';
import type { AnyGame, JsonObject } from './definition';

const positiveAmount = AmountString.refine((s) => /^[1-9]/.test(s), 'must be positive');
const isAmount = (v: unknown): v is string => positiveAmount.safeParse(v).success;

const BetLimits = z
  .object({ min: positiveAmount, max: positiveAmount })
  .strict()
  .refine((l) => !isAmount(l.min) || !isAmount(l.max) || BigInt(l.min) <= BigInt(l.max), 'min must not exceed max');

const Currency = z
  .object({
    /** Most that one round may have to pay in this currency. */
    exposureCap: positiveAmount,
    /** Per bet type, or `default`. `max` holds for the sum of one player's bets on one position in a round. A type without limits is not offered. */
    limits: z.record(BetLimits).refine((l) => Object.keys(l).length > 0, 'at least one limit is needed'),
  })
  .strict();

const bps = z.number().int().min(0).max(10_000);

const Envelope = z
  .object({
    /** The theoretical RTP of every bet type must lie within these, both included. In hundredths of a percent. */
    rtpBounds: z.object({ minBps: bps, maxBps: bps }).strict().refine((b) => b.minBps < b.maxBps, 'minBps must be below maxBps').default({ minBps: 8_500, maxBps: 9_900 }),
    maxBetsPerPlayer: z.number().int().min(1).max(1_000).default(100),
    maxBetsPerRound: z.number().int().min(1).max(100_000).default(10_000),
    currencies: z
      .record(Currency)
      .refine((c) => Object.keys(c).length > 0, 'at least one currency is needed')
      .refine((c) => Object.keys(c).every(isCurrencyCode), 'invalid currency'),
    game: z.unknown(),
  })
  .strict();

/** A checked configuration. Never changes. */
export interface GameConfig<C = unknown> {
  /** To store: parsing it again gives the same configuration. */
  json: JsonObject;
  game: C;
  rtpBounds: { minBps: number; maxBps: number };
  maxBetsPerPlayer: number;
  maxBetsPerRound: number;
  /** Null: this bet is not offered in this currency. */
  limits(currency: string, betType: string): { min: bigint; max: bigint } | null;
  /** Null: the currency is not offered. */
  exposureCap(currency: string): bigint | null;
}

const invalid = (error: z.ZodError) => new PlatformError(ErrorCode.VALIDATION, 'invalid game configuration', validationDetail(error));

/** Checks a configuration against the common part and the game's own schema. Throws VALIDATION. The RTP is checked by `checkRtp`. */
export function parseGameConfig<G extends AnyGame>(game: G, raw: unknown): GameConfig<G extends { configSchema: z.ZodType<infer C, any, any> } ? C : unknown> {
  const own = z.object({ game: game.configSchema as z.ZodTypeAny }).passthrough();
  const checked = Envelope.superRefine((c, ctx) => {
    const part = own.safeParse({ game: c?.game });
    if (!part.success) { part.error.issues.forEach((i) => ctx.addIssue(i)); return; }
    const types = new Set(['default', ...game.rtpModel(part.data.game).map((e) => e.betType)]);
    for (const [currency, { limits }] of Object.entries(c.currencies ?? {})) {
      for (const type of Object.keys(limits ?? {})) if (!types.has(type)) ctx.addIssue({ code: 'custom', path: ['currencies', currency, 'limits', type], message: 'the game has no such bet type' });
    }
  }).safeParse(raw);
  if (!checked.success) throw invalid(checked.error);
  const c = checked.data;
  const gamePart = own.parse({ game: c.game }).game;
  const currencies = new Map(Object.entries(c.currencies).map(([code, v]) => [code, {
    cap: BigInt(v.exposureCap), limits: new Map(Object.entries(v.limits).map(([type, l]) => [type, { min: BigInt(l.min), max: BigInt(l.max) }])),
  }]));
  return {
    json: { ...c, game: gamePart } as unknown as JsonObject,
    game: gamePart,
    rtpBounds: c.rtpBounds, maxBetsPerPlayer: c.maxBetsPerPlayer, maxBetsPerRound: c.maxBetsPerRound,
    limits: (currency, betType) => { const l = currencies.get(currency)?.limits; return l?.get(betType) ?? l?.get('default') ?? null; },
    exposureCap: (currency) => currencies.get(currency)?.cap ?? null,
  };
}

import { z } from 'zod';
import type { Pool, PoolClient } from '@gp/db';
import { fingerprint } from '@gp/idempotency';
import { isCurrencyCode } from '@gp/money';
import { AmountString, CURRENCY_KINDS, ErrorCode, GAME_ID_RE, PLAYER_ID_RE, PlatformError, validationDetail } from '@gp/contracts';
import { isOffset } from './periods';

export type Db = Pick<Pool | PoolClient, 'query'>;

export const SCOPES = ['global', 'jurisdiction', 'currency', 'game', 'player'] as const;
export type Scope = (typeof SCOPES)[number];

// ---- rules ----

/** An amount in minor units; null: no limit, also where a more general scope sets one. */
const amount = AmountString.refine((s) => !s.startsWith('-'), 'must not be negative').nullable();
const duration = z.number().int().positive().max(366 * 86_400_000);
const periods = z.object({ day: amount, week: amount, month: amount }).partial().strict();
const level = z.number().int().min(0).max(5);
const kindPolicy = z
  .object({
    betAllowed: z.boolean(),
    depositAllowed: z.boolean(),
    /** For play money: kycMinLevel does not apply. */
    exemptFromKyc: z.boolean().optional(),
    /** For play money: the operator's period limits do not apply. Limits that the player has set always do. */
    exemptFromOperatorLimits: z.boolean().optional(),
  })
  .strict();
const session = z
  .object({
    /** Longest play time without a break; null: unlimited. */
    maxDurationMs: duration.nullable(),
    /** Play time after which the player must be shown a reality check; null: never. */
    realityCheckIntervalMs: duration.nullable(),
    /** A session without a bet for this long is over. */
    idleTimeoutMs: duration,
    /** A break shorter than this does not reset the play time. */
    minBreakMs: duration,
  })
  .strict();

const fields = {
  /** Whether players of the jurisdiction may play at all. */
  jurisdictionAllowed: z.boolean(),
  /** Fixed offset of the local clock by which days, weeks and months begin. A multiple of 15. */
  utcOffsetMinutes: z.number().refine(isOffset, 'must be a multiple of 15 from -720 to 840'),
  /** After this long, the ledger is asked whether an allowed amount was ever posted. */
  authorizationTtlMs: duration,
  /** Wait before a raised or removed limit takes effect. */
  limitRaiseCoolingOffMs: duration,
  kycMinLevel: z.object({ bet: level, deposit: level }).strict(),
  currencyKinds: z.object({ real: kindPolicy, sweeps: kindPolicy, virtual: kindPolicy }).strict(),
  betMin: amount,
  betMax: amount,
  /** The operator's own limits. Also the most that a player can choose. */
  limits: z.object({ deposit: periods, wager: periods, loss: periods }).partial().strict(),
  session,
};

const RulesSchema = z.object(fields).strict();
/** Any part of the rules; what is absent is left to more general scopes. */
export type Rules = Partial<{
  [K in keyof z.infer<typeof RulesSchema>]: K extends 'kycMinLevel' | 'session' ? Partial<z.infer<typeof RulesSchema>[K]>
    : K extends 'currencyKinds' ? Partial<Record<(typeof CURRENCY_KINDS)[number], Partial<z.infer<typeof kindPolicy>>>>
    : z.infer<typeof RulesSchema>[K];
}>;

const partialKinds = z.object({ real: kindPolicy.partial(), sweeps: kindPolicy.partial(), virtual: kindPolicy.partial() }).partial().strict();
const anywhere = { kycMinLevel: fields.kycMinLevel.partial().optional(), betMin: fields.betMin.optional(), betMax: fields.betMax.optional() };
const perCurrency = { ...anywhere, currencyKinds: partialKinds.optional(), limits: fields.limits.optional() };
const wide = {
  ...perCurrency, session: session.partial().optional(),
  jurisdictionAllowed: fields.jurisdictionAllowed.optional(), utcOffsetMinutes: fields.utcOffsetMinutes.optional(),
  authorizationTtlMs: fields.authorizationTtlMs.optional(), limitRaiseCoolingOffMs: fields.limitRaiseCoolingOffMs.optional(),
};

/**
 * What each scope may set. A field that must not be loosened by a narrower scope exists only in the wide ones. The global scope
 * must decide everything that depends on a licence: there is no default for it in the code.
 */
const SCHEMAS: Record<Scope, z.ZodTypeAny> = {
  global: z.object({ ...wide, jurisdictionAllowed: fields.jurisdictionAllowed, kycMinLevel: fields.kycMinLevel, currencyKinds: fields.currencyKinds, session }).strict(),
  jurisdiction: z.object(wide).strict(),
  currency: z.object(perCurrency).strict(),
  game: z.object(anywhere).strict(),
  player: z.object({ ...perCurrency, session: session.partial().optional() }).strict(),
};

const invalid = (message: string, detail: Record<string, unknown> = {}) => new PlatformError(ErrorCode.VALIDATION, message, detail);

export function parseRules(scope: Scope, input: unknown): Rules {
  const parsed = SCHEMAS[scope].safeParse(input);
  if (!parsed.success) throw invalid(`invalid rules for scope ${scope}`, validationDetail(parsed.error));
  const { betMin, betMax } = parsed.data as Rules;
  if (betMin && betMax && BigInt(betMin) > BigInt(betMax)) throw invalid('betMin must not exceed betMax');
  return parsed.data as Rules;
}

/** Operational defaults, not licence values. */
export const DEFAULT_AUTHORIZATION_TTL_MS = 5 * 60_000;
export const DEFAULT_COOLING_OFF_MS = 24 * 3_600_000;

const EffectiveSchema = z
  .object({
    ...fields,
    utcOffsetMinutes: fields.utcOffsetMinutes.default(0),
    authorizationTtlMs: fields.authorizationTtlMs.default(DEFAULT_AUTHORIZATION_TTL_MS),
    limitRaiseCoolingOffMs: fields.limitRaiseCoolingOffMs.default(DEFAULT_COOLING_OFF_MS),
    betMin: fields.betMin.default(null),
    betMax: fields.betMax.default(null),
    limits: fields.limits.default({}),
  })
  .strict();
export type EffectiveRules = z.infer<typeof EffectiveSchema>;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
function overlay(under: Record<string, unknown>, over: Record<string, unknown>): Record<string, unknown> {
  const out = { ...under };
  for (const [k, v] of Object.entries(over)) if (v !== undefined) out[k] = isObject(v) ? overlay(isObject(out[k]) ? out[k] : {}, v) : v;
  return out;
}

const noConfiguration = () => new PlatformError(ErrorCode.RULES_UNAVAILABLE, 'no complete configuration is in force', { cause: 'no_configuration', retryable: true });

/** Merges layers given from general to specific: each single field comes from the last layer that sets it, `null` included. */
export function mergeRules(layers: readonly Rules[]): EffectiveRules {
  const merged = EffectiveSchema.safeParse(layers.reduce<Record<string, unknown>>((acc, l) => overlay(acc, l), {}));
  if (!merged.success) throw noConfiguration();
  return merged.data;
}

// ---- scopes ----

export interface ScopeKey { scope: Scope; key: string }

const JURISDICTION_RE = /^[A-Z]{2}(-[A-Z0-9]{1,3})?$/;
const isScopeKey: Record<Scope, (key: string) => boolean> = {
  global: (k) => k === '*',
  jurisdiction: (k) => JURISDICTION_RE.test(k),
  /** `EUR`, or `DE:EUR` for the currency within a jurisdiction. */
  currency: (k) => { const [a, b, more] = k.split(':'); return more === undefined && (b === undefined ? isCurrencyCode(a!) : JURISDICTION_RE.test(a!) && isCurrencyCode(b)); },
  game: (k) => GAME_ID_RE.test(k),
  player: (k) => PLAYER_ID_RE.test(k),
};

/** Every scope that applies, from general to specific. A country's rules also apply to its parts: `US` before `US-NJ`. */
export function scopeKeysFor(q: { jurisdiction: string; currency: string; game?: string | undefined; playerId: string }): ScopeKey[] {
  const places = [...new Set([q.jurisdiction.slice(0, 2), q.jurisdiction])];
  return [
    { scope: 'global', key: '*' },
    ...places.map((key) => ({ scope: 'jurisdiction' as const, key })),
    { scope: 'currency', key: q.currency },
    ...places.map((p) => ({ scope: 'currency' as const, key: `${p}:${q.currency}` })),
    ...(q.game === undefined ? [] : [{ scope: 'game' as const, key: q.game }]),
    { scope: 'player', key: q.playerId },
  ];
}

// ---- storage ----

export interface NewConfig {
  scope: Scope;
  scopeKey: string;
  /** The version this creates: the latest one plus one. Makes a retry recognisable, and keeps two writers from overwriting each other. */
  version: number;
  rules: unknown;
  /** Default: now. Never in the past. */
  effectiveFrom?: Date;
  createdBy: string;
}
export interface StoredConfig { scope: Scope; scopeKey: string; version: number; effectiveFrom: string }
export interface ResolvedConfig {
  rules: EffectiveRules;
  /** Names every row that took part, such as `global:*@3|jurisdiction:MT@1`. Rows are immutable, so it says exactly which rules applied. */
  version: string;
}

/** Free text for the audit trail: one line that Postgres can store. */
export const AUDIT_TEXT_RE = /^[^\p{Cc}\p{Cs}]*[^\p{Cc}\p{Cs}\s][^\p{Cc}\p{Cs}]*$/u;
const MAX_CACHED = 5_000;

/**
 * Append-only, effective-dated configuration. Which rows are in force is read from the database every time, so a new version
 * applies in all instances at its instant. Only the parsed content is cached, by row id: rows never change.
 */
export class ConfigStore {
  private readonly parsed = new Map<string, Rules>();
  constructor(private readonly pool: Pool, private readonly now: () => Date) {}

  async create(input: NewConfig): Promise<StoredConfig & { replayed: boolean }> {
    const { scope, scopeKey, version, createdBy, effectiveFrom } = input;
    if (!SCOPES.includes(scope)) throw invalid('unknown scope');
    if (typeof scopeKey !== 'string' || !isScopeKey[scope](scopeKey)) throw invalid(`invalid key for scope ${scope}`);
    if (!Number.isInteger(version) || version < 1 || version > 2_147_483_647) throw invalid('version must be a positive integer');
    if (typeof createdBy !== 'string' || createdBy.length > 100 || !AUDIT_TEXT_RE.test(createdBy)) throw invalid('createdBy must be 1-100 characters on one line');
    if (effectiveFrom !== undefined && Number.isNaN(effectiveFrom.getTime())) throw invalid('effectiveFrom must be a valid date');
    const rules = parseRules(scope, input.rules);
    const hash = fingerprint({ rules, effectiveFrom: effectiveFrom?.toISOString() ?? null, createdBy });

    const find = async () => (await this.pool.query('select effective_from, request_hash from rule_configs where scope = $1 and scope_key = $2 and version = $3', [scope, scopeKey, version])).rows[0];
    const replay = (row: any) => {
      if (row.request_hash !== hash) throw new PlatformError(ErrorCode.IDEMPOTENCY_CONFLICT, 'this version exists with other content', { scope, scopeKey, version });
      return { scope, scopeKey, version, effectiveFrom: row.effective_from.toISOString(), replayed: true };
    };
    const existing = await find();
    if (existing) return replay(existing);
    const now = this.now();
    const from = effectiveFrom ?? now;
    if (from < now) throw invalid('effectiveFrom must not be in the past');
    const latest = Number((await this.pool.query('select coalesce(max(version), 0) as v from rule_configs where scope = $1 and scope_key = $2', [scope, scopeKey])).rows[0].v);
    if (version > latest + 1) throw new PlatformError(ErrorCode.INVALID_STATE, 'versions must follow each other', { latestVersion: latest });
    const inserted = await this.pool.query(
      'insert into rule_configs (scope, scope_key, version, rules, request_hash, effective_from, created_by) values ($1,$2,$3,$4,$5,$6,$7) on conflict do nothing',
      [scope, scopeKey, version, JSON.stringify(rules), hash, from, createdBy],
    );
    if (!inserted.rowCount) return replay(await find()); // another writer was faster
    return { scope, scopeKey, version, effectiveFrom: from.toISOString(), replayed: false };
  }

  /** The rules in force at `at`. `db` is the connection of the caller, so that no second one is needed. */
  async resolve(db: Db, keys: readonly ScopeKey[], at: Date): Promise<ResolvedConfig> {
    const { rows } = await db.query(
      `select c.id, c.scope, c.scope_key, c.version, c.rules
       from unnest($1::text[], $2::text[]) with ordinality as k (scope, key, place)
       cross join lateral (
         select * from rule_configs r where r.scope = k.scope and r.scope_key = k.key and r.effective_from <= $3
         order by r.effective_from desc, r.version desc limit 1
       ) c order by k.place`,
      [keys.map((k) => k.scope), keys.map((k) => k.key), at],
    );
    return { rules: mergeRules(rows.map((r) => this.read(r))), version: rows.map((r) => `${r.scope}:${r.scope_key}@${r.version}`).join('|') };
  }

  /** Validates again on the way out: rows can be written past the service, and a broken one must close the gate, not open it. */
  private read(row: any): Rules {
    let rules = this.parsed.get(row.id);
    if (!rules) {
      try {
        rules = parseRules(row.scope, row.rules);
      } catch (e) {
        throw Object.assign(new PlatformError(ErrorCode.RULES_UNAVAILABLE, 'a stored configuration is invalid', { cause: 'invalid_configuration', configId: row.id, retryable: false }), { cause: e });
      }
      if (this.parsed.size >= MAX_CACHED) this.parsed.clear();
      this.parsed.set(row.id, rules);
    }
    return rules;
  }
}

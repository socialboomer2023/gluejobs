import { z } from 'zod';
import type { Pool, PoolClient } from '@gp/db';
import { fingerprint } from '@gp/idempotency';
import { isCurrencyCode } from '@gp/money';
import { AmountString, CURRENCY_KINDS, ErrorCode, GAME_ID_RE, LIMIT_KINDS, PERIOD_KINDS, PLAYER_ID_RE, PlatformError, validationDetail } from '@gp/contracts';
import { isOffset } from './periods';
import { databaseTime, readTime, type Clock } from './store';

export type Db = Pick<Pool | PoolClient, 'query'>;

export const SCOPES = ['global', 'jurisdiction', 'currency', 'game', 'player'] as const;
export type Scope = (typeof SCOPES)[number];

// ---- rules ----

const bound = AmountString.refine((s) => !s.startsWith('-'), 'must not be negative');
/** An amount in minor units; null: no limit, also where a more general scope sets one. */
const amount = bound.nullable();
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
    /** A session without a bet for this long is over. At most `minBreakMs`, or a sufficient break would go unnoticed. */
    idleTimeoutMs: duration,
    /** A break shorter than this does not reset the play time. */
    minBreakMs: duration,
  })
  .strict();

/**
 * What a licence demands at least. Applied after all scopes have been merged, so that no scope can loosen it, and only global and
 * jurisdiction configurations can have one. Of several floors the strictest value of each field counts. A field that is absent
 * demands nothing.
 */
const floorPeriods = z.object({ day: bound, week: bound, month: bound }).partial().strict();
const floor = z
  .object({
    /** The bet limit is at most this. */
    betMax: bound,
    /** The operator's limits are at most these. */
    limits: z.object({ deposit: floorPeriods, wager: floorPeriods, loss: floorPeriods }).partial().strict(),
    /** The levels asked for are at least these. */
    kycMinLevel: z.object({ bet: level, deposit: level }).partial().strict(),
    /** Bets and deposits in other kinds of currency are refused. Naming a kind here does not allow it. */
    currencyKinds: z.array(z.enum(CURRENCY_KINDS)).refine((a) => new Set(a).size === a.length, 'names a kind twice'),
    session: z
      .object({
        maxDurationMs: duration, // at most
        realityCheckIntervalMs: duration, // at most
        minBreakMs: duration, // at least
      })
      .partial()
      .strict()
      .refine((s) => s.maxDurationMs === undefined || s.minBreakMs !== undefined, 'maxDurationMs needs minBreakMs: without it, a tiny break would reset the play time'),
    /** Raises wait at least this long. */
    limitRaiseCoolingOffMs: duration,
  })
  .partial()
  .strict();
export type Floor = z.infer<typeof floor>;

const fields = {
  /** Whether players of the jurisdiction may play at all. */
  jurisdictionAllowed: z.boolean(),
  /** Fixed offset of the local clock by which days, weeks and months begin. A multiple of 15. */
  utcOffsetMinutes: z.number().refine(isOffset, 'must be a multiple of 15 from -720 to 840'),
  /** After this long, the ledger is asked whether an allowed amount was ever posted. */
  authorizationTtlMs: duration,
  /** An authorization that is still open after this long is not extended by asking again: the question is evaluated like a new one. */
  maxAuthorizationAgeMs: duration,
  /** Wait before a raised or removed limit takes effect. */
  limitRaiseCoolingOffMs: duration,
  kycMinLevel: z.object({ bet: level, deposit: level }).strict(),
  currencyKinds: z.object({ real: kindPolicy, sweeps: kindPolicy, virtual: kindPolicy }).strict(),
  betMin: amount,
  betMax: amount,
  /** The operator's own limits. Also the most that a player can choose. */
  limits: z.object({ deposit: periods, wager: periods, loss: periods }).partial().strict(),
  /**
   * The net loss of a period is its stakes, less returned stakes and payouts. True: it counts as zero when the player is ahead, so
   * that one bet can never risk more than the limit. False: what was won in the period can be risked on top of the limit.
   */
  lossFloorAtZero: z.boolean(),
  floor,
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
  authorizationTtlMs: fields.authorizationTtlMs.optional(), maxAuthorizationAgeMs: fields.maxAuthorizationAgeMs.optional(), limitRaiseCoolingOffMs: fields.limitRaiseCoolingOffMs.optional(),
  lossFloorAtZero: fields.lossFloorAtZero.optional(), floor: floor.optional(),
};

/**
 * What each scope may set. Where several can, the most specific one wins, also when it is looser than the others: bet limits, KYC
 * levels, period limits, currency policy and session times of a jurisdiction can all be loosened by a currency, game or player
 * scope. What must hold for everybody belongs in `floor`. The fields that only global and jurisdiction scopes have cannot be
 * changed by narrower ones at all. The global scope must decide everything that depends on a licence: there is no default for it
 * in the code.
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
  const { idleTimeoutMs, minBreakMs } = (parsed.data as Rules).session ?? {};
  if (idleTimeoutMs !== undefined && minBreakMs !== undefined && idleTimeoutMs > minBreakMs) throw invalid('session.idleTimeoutMs must not exceed session.minBreakMs');
  return parsed.data as Rules;
}

/** Operational defaults, not licence values. */
export const DEFAULT_AUTHORIZATION_TTL_MS = 5 * 60_000;
export const DEFAULT_MAX_AUTHORIZATION_AGE_MS = 30 * 60_000;
export const DEFAULT_COOLING_OFF_MS = 24 * 3_600_000;

const EffectiveSchema = z
  .object({
    ...fields,
    utcOffsetMinutes: fields.utcOffsetMinutes.default(0),
    authorizationTtlMs: fields.authorizationTtlMs.default(DEFAULT_AUTHORIZATION_TTL_MS),
    maxAuthorizationAgeMs: fields.maxAuthorizationAgeMs.default(DEFAULT_MAX_AUTHORIZATION_AGE_MS),
    limitRaiseCoolingOffMs: fields.limitRaiseCoolingOffMs.default(DEFAULT_COOLING_OFF_MS),
    betMin: fields.betMin.default(null),
    betMax: fields.betMax.default(null),
    limits: fields.limits.default({}),
    lossFloorAtZero: fields.lossFloorAtZero.default(true),
    /** The combined floor, for information: the other fields respect it already. */
    floor: floor.default({}),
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

type Bound = string | number;
/** The smaller and the larger of two values, of which either can be missing. */
const lowest = <T extends Bound>(a: T | null | undefined, b: T | null | undefined): T | undefined => (a == null ? b ?? undefined : b == null || BigInt(a) <= BigInt(b) ? a : b);
const highest = <T extends Bound>(a: T | null | undefined, b: T | null | undefined): T | undefined => (a == null ? b ?? undefined : b == null || BigInt(a) >= BigInt(b) ? a : b);

/** Without absent fields and empty objects. */
const compact = (o: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(o).map(([k, v]) => [k, isObject(v) ? compact(v) : v]).filter(([, v]) => v !== undefined && !(isObject(v) && Object.keys(v).length === 0)));

/** The strictest value of each field. */
export function combineFloors(a: Floor, b: Floor): Floor {
  return compact({
    betMax: lowest(a.betMax, b.betMax),
    limits: Object.fromEntries(LIMIT_KINDS.map((k) => [k, Object.fromEntries(PERIOD_KINDS.map((p) => [p, lowest(a.limits?.[k]?.[p], b.limits?.[k]?.[p])]))])),
    kycMinLevel: { bet: highest(a.kycMinLevel?.bet, b.kycMinLevel?.bet), deposit: highest(a.kycMinLevel?.deposit, b.kycMinLevel?.deposit) },
    currencyKinds: a.currencyKinds && b.currencyKinds ? a.currencyKinds.filter((k) => b.currencyKinds!.includes(k)) : a.currencyKinds ?? b.currencyKinds,
    session: {
      maxDurationMs: lowest(a.session?.maxDurationMs, b.session?.maxDurationMs), realityCheckIntervalMs: lowest(a.session?.realityCheckIntervalMs, b.session?.realityCheckIntervalMs),
      minBreakMs: highest(a.session?.minBreakMs, b.session?.minBreakMs),
    },
    limitRaiseCoolingOffMs: highest(a.limitRaiseCoolingOffMs, b.limitRaiseCoolingOffMs),
  }) as Floor;
}

/** The fields of `a`, such as `limits.loss.day`, that `b` does not have with the same value. */
const differing = (a: Record<string, unknown>, b: Record<string, unknown>, path = ''): string[] => Object.entries(a).flatMap(([k, v]) =>
  isObject(v) ? differing(v, (b[k] ?? {}) as Record<string, unknown>, `${path}${k}.`) : JSON.stringify(v) === JSON.stringify(b[k]) ? [] : [path + k]);
/** The fields that `floor` has and in which it demands less than `wider`. */
const looserFields = (floor: Floor, wider: Floor): string[] => differing(compact(floor), combineFloors(floor, wider));
/** The fields in which `floor` demands less than `before`, or nothing any more. */
const loosenedFields = (floor: Floor, before: Floor): string[] => differing(combineFloors(floor, before), compact(floor));

/** `wide`: the same rules without currency, game and player scopes. An exemption from a floor must come from there. */
function applyFloor(r: EffectiveRules, f: Floor, wide: EffectiveRules): EffectiveRules {
  const limits = structuredClone(r.limits);
  for (const k of LIMIT_KINDS) for (const p of PERIOD_KINDS) if (f.limits?.[k]?.[p] !== undefined) (limits[k] ??= {})[p] = lowest(limits[k]?.[p], f.limits[k][p])!;
  const currencyKinds = Object.fromEntries(CURRENCY_KINDS.map((k) => {
    const policy = r.currencyKinds[k];
    const open = f.currencyKinds?.includes(k) ?? true;
    return [k, {
      betAllowed: policy.betAllowed && open, depositAllowed: policy.depositAllowed && open,
      exemptFromKyc: policy.exemptFromKyc === true && (f.kycMinLevel === undefined || wide.currencyKinds[k].exemptFromKyc === true),
      exemptFromOperatorLimits: policy.exemptFromOperatorLimits === true && (f.limits === undefined || wide.currencyKinds[k].exemptFromOperatorLimits === true),
    }];
  })) as EffectiveRules['currencyKinds'];
  const minBreakMs = highest(r.session.minBreakMs, f.session?.minBreakMs)!;
  return {
    ...r, limits, currencyKinds, floor: f,
    betMax: lowest(r.betMax, f.betMax) ?? null,
    kycMinLevel: { bet: highest(r.kycMinLevel.bet, f.kycMinLevel?.bet)!, deposit: highest(r.kycMinLevel.deposit, f.kycMinLevel?.deposit)! },
    session: {
      ...r.session,
      maxDurationMs: lowest(r.session.maxDurationMs, f.session?.maxDurationMs) ?? null, realityCheckIntervalMs: lowest(r.session.realityCheckIntervalMs, f.session?.realityCheckIntervalMs) ?? null,
      minBreakMs, idleTimeoutMs: Math.min(r.session.idleTimeoutMs, minBreakMs), // the two can come from different scopes
    },
    limitRaiseCoolingOffMs: highest(r.limitRaiseCoolingOffMs, f.limitRaiseCoolingOffMs)!,
  };
}

/**
 * Merges layers given from general to specific: each single field comes from the last layer that sets it, `null` included. Then the
 * floors of all layers are applied. `wide` is how many layers at the start are global or jurisdiction configurations.
 */
export function mergeRules(layers: readonly Rules[], wide = 1): EffectiveRules {
  const merge = (some: readonly Rules[]) => {
    const merged = EffectiveSchema.safeParse(some.reduce<Record<string, unknown>>((acc, { floor: _, ...l }) => overlay(acc, l), {}));
    if (!merged.success) throw noConfiguration();
    return merged.data;
  };
  return applyFloor(merge(layers), layers.reduce<Floor>((f, l) => combineFloors(f, l.floor ?? {}), {}), merge(layers.slice(0, wide)));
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
  /** Must be true for a floor that demands less than an earlier version of the same scope: see `checkFloor`. */
  loosenFloor?: boolean;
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
  constructor(private readonly pool: Pool, private readonly now: Clock = databaseTime) {}

  async create(input: NewConfig): Promise<StoredConfig & { replayed: boolean }> {
    const { scope, scopeKey, version, createdBy, effectiveFrom, loosenFloor = false } = input;
    if (!SCOPES.includes(scope)) throw invalid('unknown scope');
    if (typeof scopeKey !== 'string' || !isScopeKey[scope](scopeKey)) throw invalid(`invalid key for scope ${scope}`);
    if (!Number.isInteger(version) || version < 1 || version > 2_147_483_647) throw invalid('version must be a positive integer');
    if (typeof createdBy !== 'string' || createdBy.length > 100 || !AUDIT_TEXT_RE.test(createdBy)) throw invalid('createdBy must be 1-100 characters on one line');
    if (effectiveFrom !== undefined && Number.isNaN(effectiveFrom.getTime())) throw invalid('effectiveFrom must be a valid date');
    const rules = parseRules(scope, input.rules);
    const hash = fingerprint({ rules, effectiveFrom: effectiveFrom?.toISOString() ?? null, createdBy, ...(loosenFloor ? { loosenFloor } : {}) });

    const find = async () => (await this.pool.query('select effective_from, request_hash from rule_configs where scope = $1 and scope_key = $2 and version = $3', [scope, scopeKey, version])).rows[0];
    const replay = (row: any) => {
      if (row.request_hash !== hash) throw new PlatformError(ErrorCode.IDEMPOTENCY_CONFLICT, 'this version exists with other content', { scope, scopeKey, version });
      return { scope, scopeKey, version, effectiveFrom: row.effective_from.toISOString(), replayed: true };
    };
    const existing = await find();
    if (existing) return replay(existing);
    const now = await readTime(this.pool, this.now);
    const from = effectiveFrom ?? now;
    if (from < now) throw invalid('effectiveFrom must not be in the past');
    const latest = Number((await this.pool.query('select coalesce(max(version), 0) as v from rule_configs where scope = $1 and scope_key = $2', [scope, scopeKey])).rows[0].v);
    if (version > latest + 1) throw new PlatformError(ErrorCode.INVALID_STATE, 'versions must follow each other', { latestVersion: latest });
    await this.checkFloor(scope, scopeKey, { latest, now, from, loosen: loosenFloor }, rules);
    const inserted = await this.pool.query(
      'insert into rule_configs (scope, scope_key, version, rules, request_hash, effective_from, created_by) values ($1,$2,$3,$4,$5,$6,$7) on conflict do nothing',
      [scope, scopeKey, version, JSON.stringify(rules), hash, from, createdBy],
    );
    if (!inserted.rowCount) return replay(await find()); // another writer was faster
    return { scope, scopeKey, version, effectiveFrom: from.toISOString(), replayed: false };
  }

  /**
   * A new version must demand at least what these versions of its own scope demand: the latest one, the one in force at `from`, and
   * every one that takes effect between now and then. The latest alone is not enough: it can be a removal that is scheduled for
   * later, while the floor that it removes is still in force. If one of them has a floor, the new version must have one too, so
   * that none is lost because a version forgets it. Demanding less takes `loosenFloor`, and the new floor written down.
   *
   * And a jurisdiction cannot be given a floor that is looser than that of a wider scope: the wider one would count, and the text
   * would mislead.
   */
  private async checkFloor(scope: Scope, scopeKey: string, { latest, now, from, loosen }: { latest: number; now: Date; from: Date; loosen: boolean }, { floor: own }: Rules): Promise<void> {
    if (scope !== 'global' && scope !== 'jurisdiction') return;
    // Of several versions that begin at the same instant, only the highest is ever in force.
    const { rows } = await this.pool.query(
      `with effective as (
         select distinct on (effective_from) version, effective_from, rules from rule_configs
         where scope = $1 and scope_key = $2 and effective_from <= $4 order by effective_from desc, version desc
       )
       select rules->'floor' as floor from effective where effective_from > $3 or effective_from = (select max(effective_from) from effective)
       union all select rules->'floor' from rule_configs where scope = $1 and scope_key = $2 and version = $5`,
      [scope, scopeKey, now, from, latest],
    );
    // Not `read`: an invalid row must be replaceable. What its floor demands is unknown, so only an intended loosening can follow it.
    const earlier = rows.map((r) => floor.safeParse(r.floor ?? {}));
    const loosened = [...new Set(earlier.flatMap((e) => (e.success ? loosenedFields(own ?? {}, e.data) : ['floor'])))];
    if (own === undefined && loosened.length > 0) throw invalid('an earlier version that is the latest, or in force until this one or at its instant, has a floor: repeat it or change it', { looser: loosened });
    if (loosened.length > 0 && !loosen) throw invalid('the floor is looser than that of an earlier version of this scope: loosenFloor must say that this is intended', { looser: loosened });
    if (own === undefined) return;
    if (scope === 'global') return;
    const wider: ScopeKey[] = [{ scope: 'global', key: '*' }, ...(scopeKey.length > 2 ? [{ scope, key: scopeKey.slice(0, 2) }] : [])];
    const above = (await this.inForce(this.pool, wider, from)).reduce<Floor>((f, r) => combineFloors(f, this.read(r).floor ?? {}), {});
    const looser = looserFields(own, above);
    if (looser.length > 0) throw invalid('the floor is looser than that of a wider scope', { looser });
  }

  /** The rules in force at `at`. `db` is the connection of the caller, so that no second one is needed. */
  async resolve(db: Db, keys: readonly ScopeKey[], at: Date): Promise<ResolvedConfig> {
    const rows = await this.inForce(db, keys, at);
    const wide = rows.filter((r) => r.scope === 'global' || r.scope === 'jurisdiction').length;
    return { rules: mergeRules(rows.map((r) => this.read(r)), wide), version: rows.map((r) => `${r.scope}:${r.scope_key}@${r.version}`).join('|') };
  }

  /** The row of each scope that is in force at `at`, in the order of `keys`. */
  private async inForce(db: Db, keys: readonly ScopeKey[], at: Date): Promise<any[]> {
    const { rows } = await db.query(
      `select c.id, c.scope, c.scope_key, c.version, c.rules
       from unnest($1::text[], $2::text[]) with ordinality as k (scope, key, place)
       cross join lateral (
         select * from rule_configs r where r.scope = k.scope and r.scope_key = k.key and r.effective_from <= $3
         order by r.effective_from desc, r.version desc limit 1
       ) c order by k.place`,
      [keys.map((k) => k.scope), keys.map((k) => k.key), at],
    );
    return rows;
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

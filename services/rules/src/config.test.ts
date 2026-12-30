import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '@gp/db';
import { ErrorCode, LIMIT_KINDS, PERIOD_KINDS } from '@gp/contracts';
import { ConfigStore, mergeRules, parseRules, scopeKeysFor, type Floor, type NewConfig, type Rules, type Scope } from './config';
import { rulesMigrations } from './migrations';
import { GLOBAL_RULES } from './testing';

let db: TestDatabase;
beforeAll(async () => { db = await createTestDatabase('rules_config', [rulesMigrations]); });
afterAll(async () => { await db?.drop(); });

const T0 = new Date('2026-06-01T12:00:00Z');
const after = (ms: number) => new Date(T0.getTime() + ms);

describe('schemas', () => {
  it('a global configuration must decide everything that a licence decides', () => {
    expect(parseRules('global', GLOBAL_RULES)).toEqual(GLOBAL_RULES);
    for (const k of ['jurisdictionAllowed', 'kycMinLevel', 'currencyKinds', 'session']) {
      const rules: Record<string, unknown> = { ...GLOBAL_RULES };
      delete rules[k];
      expect(() => parseRules('global', rules), k).toThrow(expect.objectContaining({ code: ErrorCode.VALIDATION }));
    }
    for (const kind of ['real', 'sweeps', 'virtual']) {
      const currencyKinds: Record<string, unknown> = { ...GLOBAL_RULES.currencyKinds };
      delete currencyKinds[kind];
      expect(() => parseRules('global', { ...GLOBAL_RULES, currencyKinds }), kind).toThrow();
    }
  });

  it('a field can only be set where it cannot loosen a wider decision', () => {
    const fields: [Record<string, unknown>, Scope[]][] = [
      [{ jurisdictionAllowed: true }, ['jurisdiction']],
      [{ utcOffsetMinutes: 60 }, ['jurisdiction']],
      [{ authorizationTtlMs: 60_000 }, ['jurisdiction']],
      [{ limitRaiseCoolingOffMs: 1000 }, ['jurisdiction']],
      [{ maxAuthorizationAgeMs: 60_000 }, ['jurisdiction']],
      [{ session: { maxDurationMs: 1000 } }, ['jurisdiction', 'player']],
      [{ limits: { loss: { day: '5' } } }, ['jurisdiction', 'currency', 'player']],
      [{ currencyKinds: { real: { depositAllowed: false } } }, ['jurisdiction', 'currency', 'player']],
      [{ kycMinLevel: { bet: 3 } }, ['jurisdiction', 'currency', 'game', 'player']],
      [{ lossFloorAtZero: false }, ['jurisdiction']],
      [{ floor: { betMax: '5' } }, ['jurisdiction']],
      [{ betMin: '1', betMax: null }, ['jurisdiction', 'currency', 'game', 'player']],
    ];
    for (const [rules, allowed] of fields) {
      for (const scope of ['jurisdiction', 'currency', 'game', 'player'] as const) {
        const parse = () => parseRules(scope, rules);
        if (allowed.includes(scope)) expect(parse()).toEqual(rules);
        else expect(parse, `${scope} ${JSON.stringify(rules)}`).toThrow(expect.objectContaining({ code: ErrorCode.VALIDATION }));
      }
    }
  });

  it('refuses unknown keys, numbers for amounts, and values out of range', () => {
    const bad = [{ betMaximum: '5' }, { betMin: 5 }, { betMin: '-1' }, { betMin: '1.5' }, { betMin: '10', betMax: '9' }, { limits: { loss: { year: '5' } } }, { limits: { loss: { day: 5 } } },
      { maxAuthorizationAgeMs: 0 }, { utcOffsetMinutes: 50 }, { utcOffsetMinutes: 900 }, { authorizationTtlMs: 0 }, { limitRaiseCoolingOffMs: 0 }, { limitRaiseCoolingOffMs: 1.5 }, { kycMinLevel: { bet: 6 } },
      { session: { maxDurationMs: 0 } }, { session: { idleTimeoutMs: null } }, { currencyKinds: { gold: {} } }, null, [], 'x'];
    for (const b of bad) expect(() => parseRules('jurisdiction', b), JSON.stringify(b)).toThrow(expect.objectContaining({ code: ErrorCode.VALIDATION }));
  });
});

describe('merge', () => {
  it('takes every field from the most specific layer that sets it', () => {
    const merged = mergeRules([
      GLOBAL_RULES,
      { betMax: '500', limits: { loss: { day: '100', week: '700' }, wager: { month: '9' } } },
      { limits: { loss: { day: null } }, session: { maxDurationMs: 5 } },
      { betMax: null, kycMinLevel: { bet: 4 } },
    ]);
    expect(merged.betMax).toBeNull();
    expect(merged.limits).toEqual({ loss: { day: null, week: '700' }, wager: { month: '9' } });
    expect(merged.session).toEqual({ ...GLOBAL_RULES.session, maxDurationMs: 5 });
    expect(merged.kycMinLevel).toEqual({ ...GLOBAL_RULES.kycMinLevel, bet: 4 });
    expect(merged.jurisdictionAllowed).toBe(GLOBAL_RULES.jurisdictionAllowed);
  });
  it('fills in the two operational defaults and leaves its input alone', () => {
    const before = structuredClone(GLOBAL_RULES);
    const merged = mergeRules([GLOBAL_RULES, { limits: { loss: { day: '1' } } }]);
    expect(merged).toMatchObject({ authorizationTtlMs: 300_000, maxAuthorizationAgeMs: 1_800_000, limitRaiseCoolingOffMs: 86_400_000, utcOffsetMinutes: 0, lossFloorAtZero: true });
    expect(GLOBAL_RULES).toEqual(before);
  });
  it('an idle time above the shortest break is refused in one configuration, and cut to it when it comes from two', () => {
    for (const scope of ['jurisdiction', 'player'] as const) {
      expect(() => parseRules(scope, { session: { idleTimeoutMs: 1001, minBreakMs: 1000 } })).toThrow(expect.objectContaining({ code: ErrorCode.VALIDATION, message: expect.stringMatching(/idleTimeoutMs/) }));
      expect(parseRules(scope, { session: { idleTimeoutMs: 1000, minBreakMs: 1000 } })).toBeTruthy();
    }
    expect(() => parseRules('global', { ...GLOBAL_RULES, session: { ...GLOBAL_RULES.session, minBreakMs: 1 } })).toThrow(/idleTimeoutMs/);
    expect(mergeRules([GLOBAL_RULES, { session: { minBreakMs: 1000 } }]).session).toMatchObject({ idleTimeoutMs: 1000, minBreakMs: 1000 });
    expect(mergeRules([GLOBAL_RULES, { floor: { session: { minBreakMs: 7_200_000 } } }], 2).session).toMatchObject({ idleTimeoutMs: 1_800_000, minBreakMs: 7_200_000 });
  });
  it('refuses to work without a complete global layer', () => {
    expect(() => mergeRules([{ betMax: '5' }])).toThrow(expect.objectContaining({ code: ErrorCode.RULES_UNAVAILABLE }));
    expect(() => mergeRules([])).toThrow(expect.objectContaining({ code: ErrorCode.RULES_UNAVAILABLE }));
  });
});

describe('the regulatory floor', () => {
  const HOUR = 3_600_000;
  /** global, then one jurisdiction, then anything narrower. */
  const effective = (floor: Floor, narrow: Rules, jurisdiction: Rules = {}) => mergeRules([GLOBAL_RULES, { ...jurisdiction, floor }, narrow], 2);
  const loose: Rules = {
    betMax: null, kycMinLevel: { bet: 0, deposit: 0 }, currencyKinds: { real: { betAllowed: true, depositAllowed: true, exemptFromKyc: true, exemptFromOperatorLimits: true } },
    limits: { deposit: { day: null, week: null, month: '999999' }, wager: { day: null, week: null, month: null }, loss: { day: '777', week: null, month: null } },
    session: { maxDurationMs: null, realityCheckIntervalMs: null, minBreakMs: 1, idleTimeoutMs: 1 },
  };

  it('betMax: the smaller one, whatever a narrower scope says', () => {
    expect(effective({ betMax: '100' }, loose).betMax).toBe('100');
    expect(effective({ betMax: '100' }, { betMax: '5000' }).betMax).toBe('100');
    expect(effective({ betMax: '100' }, { betMax: '99' }).betMax).toBe('99');
    expect(effective({ betMax: '9' }, { betMax: '10' }).betMax).toBe('9'); // numbers, not text
  });
  it.each(LIMIT_KINDS.flatMap((k) => PERIOD_KINDS.map((p) => [k, p] as const)))('limits: %s per %s', (kind, period) => {
    const floor: Floor = { limits: { [kind]: { [period]: '100' } } };
    const limit = (narrow: Rules) => effective(floor, narrow).limits[kind]?.[period];
    expect([limit(loose), limit({}), limit({ limits: { [kind]: { [period]: '101' } } }), limit({ limits: { [kind]: { [period]: '99' } } })]).toEqual(['100', '100', '100', '99']);
    const others = effective(floor, loose).limits;
    for (const k of LIMIT_KINDS) for (const p of PERIOD_KINDS) if (k !== kind || p !== period) expect(others[k]?.[p]).toBe(loose.limits![k]![p]);
  });
  it('kycMinLevel: the higher one, for bets and deposits', () => {
    expect(effective({ kycMinLevel: { bet: 2, deposit: 3 } }, loose).kycMinLevel).toEqual({ bet: 2, deposit: 3 });
    expect(effective({ kycMinLevel: { bet: 2 } }, { kycMinLevel: { bet: 4, deposit: 1 } }).kycMinLevel).toEqual({ bet: 4, deposit: 1 });
  });
  it('an exemption cannot come from a scope narrower than a jurisdiction', () => {
    const exempt = (floor: Floor, narrow: Rules, jurisdiction?: Rules) => { const { exemptFromKyc: k = false, exemptFromOperatorLimits: l = false } = effective(floor, narrow, jurisdiction).currencyKinds.real; return [k, l]; };
    const floor: Floor = { kycMinLevel: { bet: 2 }, limits: { loss: { day: '5' } } };
    expect(exempt(floor, loose)).toEqual([false, false]);
    expect(exempt(floor, {}, loose)).toEqual([true, true]);
    expect(exempt({ kycMinLevel: { bet: 2 } }, loose)).toEqual([false, true]); // nothing about limits in this floor
    expect(exempt({ limits: { loss: { day: '5' } } }, loose)).toEqual([true, false]);
    expect(exempt(floor, { currencyKinds: { real: { exemptFromKyc: false } } }, loose)).toEqual([false, true]);
  });
  it('currencyKinds: kinds that are not listed are closed; listing one does not open it', () => {
    const kinds = effective({ currencyKinds: ['virtual', 'sweeps'] }, loose, { currencyKinds: { sweeps: { depositAllowed: false } } }).currencyKinds;
    expect(kinds.real).toMatchObject({ betAllowed: false, depositAllowed: false });
    expect(kinds.sweeps).toMatchObject({ betAllowed: true, depositAllowed: false });
    expect(kinds.virtual).toMatchObject({ betAllowed: true, depositAllowed: true });
  });
  it('session: shortest limit and reality check, longest break', () => {
    const floor: Floor = { session: { maxDurationMs: 2 * HOUR, realityCheckIntervalMs: HOUR, minBreakMs: HOUR / 2 } };
    expect(effective(floor, loose).session).toEqual({ maxDurationMs: 2 * HOUR, realityCheckIntervalMs: HOUR, minBreakMs: HOUR / 2, idleTimeoutMs: 1 });
    expect(effective(floor, { session: { maxDurationMs: HOUR, realityCheckIntervalMs: 5, minBreakMs: HOUR } }).session).toMatchObject({ maxDurationMs: HOUR, realityCheckIntervalMs: 5, minBreakMs: HOUR });
  });
  it('limitRaiseCoolingOffMs: the longer one; one millisecond is not enough', () => {
    const floor: Floor = { limitRaiseCoolingOffMs: 24 * HOUR };
    expect(effective(floor, {}, { limitRaiseCoolingOffMs: 1 }).limitRaiseCoolingOffMs).toBe(24 * HOUR);
    expect(effective(floor, {}, { limitRaiseCoolingOffMs: 72 * HOUR }).limitRaiseCoolingOffMs).toBe(72 * HOUR);
  });
  it('several floors: the strictest of each field, in either order', () => {
    const a: Floor = { betMax: '100', limits: { loss: { day: '9' }, deposit: { month: '50' } }, kycMinLevel: { bet: 1, deposit: 3 }, currencyKinds: ['real', 'virtual'], session: { maxDurationMs: 5, minBreakMs: 5 }, limitRaiseCoolingOffMs: 7 };
    const b: Floor = { betMax: '20', limits: { loss: { day: '10', week: '3' } }, kycMinLevel: { bet: 2 }, currencyKinds: ['sweeps', 'virtual'], session: { maxDurationMs: 6, realityCheckIntervalMs: 4, minBreakMs: 6 }, limitRaiseCoolingOffMs: 8 };
    const strictest: Floor = { betMax: '20', limits: { loss: { day: '9', week: '3' }, deposit: { month: '50' } }, kycMinLevel: { bet: 2, deposit: 3 }, currencyKinds: ['virtual'], session: { maxDurationMs: 5, realityCheckIntervalMs: 4, minBreakMs: 6 }, limitRaiseCoolingOffMs: 8 };
    for (const [x, y] of [[a, b], [b, a]]) expect(mergeRules([{ ...GLOBAL_RULES, floor: x! }, { floor: y! }], 2).floor).toEqual(strictest);
  });
  it('is absent by default, and is empty then', () => { expect(mergeRules([GLOBAL_RULES, loose]).floor).toEqual({}); expect(mergeRules([GLOBAL_RULES, loose]).betMax).toBeNull(); });
  it('refuses null, unknown fields and repeated kinds', () => {
    for (const floor of [{ betMax: null }, { betMax: 5 }, { betMax: '-1' }, { limits: { loss: { day: null } } }, { limits: { loss: { year: '5' } } }, { kycMinLevel: { bet: 6 } }, { currencyKinds: ['gold'] }, { currencyKinds: ['real', 'real'] },
      { session: { maxDurationMs: null } }, { session: { idleTimeoutMs: 5 } }, { session: { maxDurationMs: 5 } }, { limitRaiseCoolingOffMs: 0 }, { betMin: '5' }, null]) {
      expect(() => parseRules('jurisdiction', { floor }), JSON.stringify(floor)).toThrow(expect.objectContaining({ code: ErrorCode.VALIDATION }));
    }
  });
});

it('scope keys go from general to specific', () => {
  const text = (k: ReturnType<typeof scopeKeysFor>) => k.map((s) => `${s.scope}:${s.key}`);
  expect(text(scopeKeysFor({ jurisdiction: 'US-NJ', currency: 'USD', game: 'slots', playerId: 'p' })))
    .toEqual(['global:*', 'jurisdiction:US', 'jurisdiction:US-NJ', 'currency:USD', 'currency:US:USD', 'currency:US-NJ:USD', 'game:slots', 'player:p']);
  expect(text(scopeKeysFor({ jurisdiction: 'MT', currency: 'EUR', playerId: 'p' }))).toEqual(['global:*', 'jurisdiction:MT', 'currency:EUR', 'currency:MT:EUR', 'player:p']);
});

describe('ConfigStore', () => {
  let store: ConfigStore;
  let now = T0;
  let n = 0;
  let player = '';
  beforeEach(() => { now = T0; player = `p${n++}`; });
  beforeAll(async () => {
    store = new ConfigStore(db.pool, () => now);
    await expect(store.resolve(db.pool, keys('p'), T0)).rejects.toMatchObject({ code: ErrorCode.RULES_UNAVAILABLE, detail: { cause: 'no_configuration', retryable: true } });
    await store.create({ scope: 'global', scopeKey: '*', version: 1, rules: GLOBAL_RULES, createdBy: 'ops' });
  });
  const keys = (playerId: string) => scopeKeysFor({ jurisdiction: 'MT', currency: 'EUR', game: 'slots', playerId });
  const config = (o: Partial<NewConfig> = {}): NewConfig => ({ scope: 'player', scopeKey: player, version: 1, rules: { betMax: '5' }, createdBy: 'ops', ...o });
  const betMax = async (at = now) => (await store.resolve(db.pool, keys(player), at)).rules.betMax;

  it('the more specific scope wins, for every pair of scopes', async () => {
    const scopes: [Scope, string][] = [['jurisdiction', 'MT'], ['currency', 'EUR'], ['currency', 'MT:EUR'], ['game', 'slots'], ['player', player]];
    let expected = '';
    for (const [i, [scope, scopeKey]] of scopes.entries()) {
      expected = String(100 + i);
      await store.create(config({ scope, scopeKey, rules: { betMax: expected } }));
      expect(await betMax(), `${scope}:${scopeKey}`).toBe(expected);
    }
    const { version } = await store.resolve(db.pool, keys(player), now);
    expect(version).toBe(`global:*@1|jurisdiction:MT@1|currency:EUR@1|currency:MT:EUR@1|game:slots@1|player:${player}@1`);
  });

  it('a version applies from its instant on, and the version in force is pinned in the text', async () => {
    await store.create(config());
    await store.create(config({ version: 2, rules: { betMax: '6' }, effectiveFrom: after(1000) }));
    expect(await betMax(after(999))).toBe('5');
    expect(await betMax(after(1000))).toBe('6');
    expect((await store.resolve(db.pool, keys(player), after(1000))).version).toMatch(new RegExp(`player:${player}@2$`));
    // A later version that begins earlier gives way when the other one begins.
    await store.create(config({ version: 3, rules: { betMax: '7' }, effectiveFrom: after(500) }));
    expect(await betMax(after(600))).toBe('7');
    expect(await betMax(after(1000))).toBe('6');
    // Of two that begin together, the higher version wins.
    await store.create(config({ version: 4, rules: { betMax: '8' }, effectiveFrom: after(1000) }));
    expect(await betMax(after(1000))).toBe('8');
  });

  it('refuses a date in the past and stores nothing', async () => {
    await expect(store.create(config({ effectiveFrom: after(-1) }))).rejects.toMatchObject({ code: ErrorCode.VALIDATION });
    expect((await store.create(config({ effectiveFrom: T0 }))).replayed).toBe(false);
  });

  it('a retry returns the stored version, also when its date has passed since; other content is a conflict; a gap is refused', async () => {
    const first = await store.create(config({ effectiveFrom: after(5) }));
    now = after(60_000);
    expect(await store.create(config({ effectiveFrom: after(5) }))).toEqual({ ...first, replayed: true });
    await expect(store.create(config({ rules: { betMax: '9' }, effectiveFrom: after(5) }))).rejects.toMatchObject({ code: ErrorCode.IDEMPOTENCY_CONFLICT });
    await expect(store.create(config({ version: 3 }))).rejects.toMatchObject({ code: ErrorCode.INVALID_STATE, detail: { latestVersion: 1 } });
  });

  it('a floor in force cannot be loosened by any narrower scope, and its version is pinned', async () => {
    await store.create(config({ scope: 'jurisdiction', scopeKey: 'DE', rules: { floor: { kycMinLevel: { bet: 2, deposit: 2 }, limits: { deposit: { month: '1000' }, loss: { day: '50' } } } } }));
    const nothing = { deposit: { month: null }, loss: { day: null } };
    await store.create(config({ scope: 'currency', scopeKey: 'DE:EUR', rules: { limits: nothing, kycMinLevel: { bet: 0 } } }));
    await store.create(config({ scope: 'game', scopeKey: 'roulette', rules: { kycMinLevel: { bet: 0, deposit: 0 } } }));
    await store.create(config({ rules: { limits: { deposit: { month: '99999' }, loss: { day: '99999' } }, kycMinLevel: { bet: 0, deposit: 0 }, currencyKinds: { real: { exemptFromKyc: true, exemptFromOperatorLimits: true } } } }));
    const { rules, version } = await store.resolve(db.pool, scopeKeysFor({ jurisdiction: 'DE', currency: 'EUR', game: 'roulette', playerId: player }), now);
    expect(rules).toMatchObject({ kycMinLevel: { bet: 2, deposit: 2 }, limits: { deposit: { month: '1000' }, loss: { day: '50' } }, currencyKinds: { real: { exemptFromKyc: false, exemptFromOperatorLimits: false } } });
    expect(version).toContain('jurisdiction:DE@1');
  });

  it('a jurisdiction cannot be given a floor looser than that of a wider scope: it would look looser than it is', async () => {
    const floor = { betMax: '100', kycMinLevel: { bet: 2 }, currencyKinds: ['real', 'virtual'], session: { minBreakMs: 1000 }, limits: { loss: { day: '5' } } };
    await store.create(config({ scope: 'jurisdiction', scopeKey: 'CA', rules: { floor } }));
    const part = (rules: unknown, o: Partial<NewConfig> = {}) => store.create(config({ scope: 'jurisdiction', scopeKey: 'CA-ON', rules: { floor: rules }, loosenFloor: true, ...o })); // which permits nothing against a wider scope
    for (const [loose, field] of [[{ betMax: '101' }, 'betMax'], [{ kycMinLevel: { bet: 1 } }, 'kycMinLevel.bet'], [{ currencyKinds: ['real', 'sweeps'] }, 'currencyKinds'], [{ session: { minBreakMs: 999 } }, 'session.minBreakMs'], [{ limits: { loss: { day: '6' } } }, 'limits.loss.day']] as const) {
      await expect(part(loose), field).rejects.toMatchObject({ code: ErrorCode.VALIDATION, detail: { looser: [field] } });
    }
    await part({ betMax: '100', kycMinLevel: { bet: 3, deposit: 1 }, currencyKinds: ['virtual'], limits: { loss: { day: '4', week: '9' } } });
    // A wider floor that begins later does not count yet.
    await store.create(config({ scope: 'jurisdiction', scopeKey: 'CA', version: 2, rules: { floor: { ...floor, betMax: '50' } }, effectiveFrom: after(1000) }));
    await part({ betMax: '70' }, { version: 2 });
    await expect(part({ betMax: '70' }, { version: 3, effectiveFrom: after(1000) })).rejects.toMatchObject({ detail: { looser: ['betMax'] } });
  });

  it('the global floor counts for that comparison too', async () => {
    const future = after(30 * 86_400_000); // so that no other test sees it
    await store.create(config({ scope: 'global', scopeKey: '*', version: 2, rules: { ...GLOBAL_RULES, floor: { betMax: '100' } }, effectiveFrom: future }));
    const norway = (betMax: string) => store.create(config({ scope: 'jurisdiction', scopeKey: 'NO', rules: { floor: { betMax } }, effectiveFrom: future }));
    await expect(norway('101')).rejects.toMatchObject({ detail: { looser: ['betMax'] } });
    await norway('100');
  });

  describe('a floor of the same scope', () => {
    const DAY = 86_400_000;
    let version = 0;
    let scopeKey = '';
    let places = 0;
    beforeEach(() => { version = 0; scopeKey = `SE-${++places}`; });
    /** Creates the next version. A refused one uses up no number. */
    const next = async (rules: unknown, o: Partial<NewConfig> = {}) => {
      const stored = await store.create(config({ scope: 'jurisdiction', scopeKey, version: version + 1, rules, ...o }));
      version++;
      return stored;
    };
    const refused = (looser?: string[]) => ({ code: ErrorCode.VALIDATION, message: expect.stringMatching(/floor/), ...(looser ? { detail: { looser } } : {}) });
    const floorAt = async (at: Date) => (await store.resolve(db.pool, scopeKeysFor({ jurisdiction: scopeKey, currency: 'EUR', playerId: player }), at)).rules.floor;

    it('does not disappear because a new version forgets it: it can be loosened or removed only by saying so', async () => {
      await next({ floor: { betMax: '100' } });
      await expect(next({ betMax: '5' })).rejects.toMatchObject(refused());
      await expect(next({ betMax: '5' }, { loosenFloor: true })).rejects.toMatchObject(refused()); // the floor itself must be written down as well
      await expect(next({ floor: { betMax: '200' } })).rejects.toMatchObject(refused(['betMax']));
      await expect(next({ floor: {} })).rejects.toMatchObject(refused(['betMax']));
      await next({ floor: { betMax: '200' } }, { loosenFloor: true });
      await next({ floor: {} }, { loosenFloor: true });
      await next({ betMax: '5' });
    });

    it('stays in force until a removal that is scheduled takes effect, whatever versions are written meanwhile', async () => {
      await next({ floor: { betMax: '100' } });
      await next({ floor: {} }, { effectiveFrom: after(365 * DAY), loosenFloor: true });
      await expect(next({ utcOffsetMinutes: 60 })).rejects.toMatchObject(refused());
      await expect(next({ utcOffsetMinutes: 60 }, { effectiveFrom: after(365 * DAY - 1) })).rejects.toMatchObject(refused());
      await expect(next({ utcOffsetMinutes: 60, floor: { betMax: '101' } })).rejects.toMatchObject(refused(['betMax']));
      expect(await floorAt(now)).toEqual({ betMax: '100' });
      await next({ utcOffsetMinutes: 60, floor: { betMax: '100' } });
      expect(await floorAt(now)).toEqual({ betMax: '100' });
      expect((await store.resolve(db.pool, scopeKeysFor({ jurisdiction: scopeKey, currency: 'EUR', playerId: player }), after(365 * DAY))).version).toContain(`${scopeKey}@2`); // the removal
    });

    it('is compared with every version that takes effect before the new one, with the latest one, and with no others', async () => {
      await next({ floor: { betMax: '100' } });
      await next({ floor: { betMax: '50' } }, { effectiveFrom: after(10) });
      await next({ floor: { betMax: '80' } }, { effectiveFrom: after(20), loosenFloor: true });
      await next({ floor: { betMax: '80' } }, { effectiveFrom: after(100), loosenFloor: true }); // 50 is in force for a while before
      await expect(next({ floor: { betMax: '60' } }, { effectiveFrom: after(30) })).rejects.toMatchObject(refused(['betMax'])); // 50 from 10 on
      await expect(next({ floor: { betMax: '90' } }, { effectiveFrom: after(5) })).rejects.toMatchObject(refused(['betMax'])); // 80 is the latest, 100 in force
      await next({ floor: { betMax: '80' } }, { effectiveFrom: after(5) });
      now = after(25);
      await next({ floor: { betMax: '80' } }, { effectiveFrom: after(30) }); // 50 is past
    });

    it('a version that another one replaces at the same instant was never in force and does not count', async () => {
      await next({}, {});
      await next({ floor: { betMax: '50' } }, { effectiveFrom: after(10) });
      await next({ floor: {} }, { effectiveFrom: after(10), loosenFloor: true });
      await next({ betMax: '5' }, { effectiveFrom: after(10) });
    });

    it('can be repeated and tightened without further ado, field by field; a field that is left out is looser', async () => {
      const floor = { betMax: '100', kycMinLevel: { bet: 2 }, currencyKinds: ['real', 'virtual'], session: { minBreakMs: 1000 } };
      await next({ floor });
      await next({ utcOffsetMinutes: 60, floor });
      await next({ floor: { ...floor, currencyKinds: ['virtual', 'real'] } });
      await next({ floor: { betMax: '99', kycMinLevel: { bet: 3, deposit: 1 }, currencyKinds: ['real'], session: { minBreakMs: 1001 }, limits: { loss: { day: '5' } } } });
      await expect(next({ floor: { betMax: '99', kycMinLevel: { bet: 3 }, currencyKinds: ['real', 'sweeps'], session: { minBreakMs: 1001 }, limits: {} } })).rejects.toMatchObject(refused(['limits.loss.day', 'kycMinLevel.deposit', 'currencyKinds']));
    });

    it('holds for the global scope too', async () => {
      const far = after(60 * DAY); // so that no other test sees it
      const latest = Number((await db.pool.query(`select max(version) as v from rule_configs where scope = 'global'`)).rows[0].v);
      const global = (v: number, rules: unknown, o: Partial<NewConfig> = {}) => store.create(config({ scope: 'global', scopeKey: '*', version: latest + v, rules, effectiveFrom: far, ...o }));
      await global(1, { ...GLOBAL_RULES, floor: { betMax: '100' } });
      await global(2, { ...GLOBAL_RULES, floor: {} }, { effectiveFrom: after(90 * DAY), loosenFloor: true });
      await expect(global(3, GLOBAL_RULES)).rejects.toMatchObject(refused());
      await global(3, { ...GLOBAL_RULES, floor: {} }, { loosenFloor: true });
    });

    it('a stored version that cannot be read is replaced only on purpose', async () => {
      await db.pool.query(`insert into rule_configs (scope, scope_key, version, rules, request_hash, effective_from, created_by) values ('jurisdiction', $1, 1, '{"floor": {"betMax": 5}}', 'h', $2, 'x')`, [scopeKey, T0]);
      version = 1;
      await expect(next({})).rejects.toMatchObject(refused());
      await expect(next({ floor: { betMax: '5' } })).rejects.toMatchObject(refused(['floor']));
      await next({ floor: { betMax: '5' } }, { loosenFloor: true });
    });

    it('a retry must agree about the loosening', async () => {
      await next({ floor: { betMax: '100' } });
      await next({ floor: {} }, { loosenFloor: true });
      version = 1;
      await expect(next({ floor: {} })).rejects.toMatchObject({ code: ErrorCode.IDEMPOTENCY_CONFLICT });
      expect(await next({ floor: {} }, { loosenFloor: true })).toMatchObject({ replayed: true });
    });
  });

  it('of two concurrent writers of one version exactly one succeeds', async () => {
    const results = await Promise.allSettled(['1', '2', '3', '4'].map((b) => store.create(config({ rules: { betMax: b } }))));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    for (const r of results) if (r.status === 'rejected') expect(r.reason).toMatchObject({ code: ErrorCode.IDEMPOTENCY_CONFLICT });
  });

  it('refuses malformed scope keys, versions and authors', async () => {
    for (const o of [{ scope: 'global', scopeKey: 'x' }, { scope: 'jurisdiction', scopeKey: 'mt' }, { scope: 'currency', scopeKey: 'usd' }, { scope: 'currency', scopeKey: 'MT:usd' }, { scope: 'game', scopeKey: 'A B' },
      { scopeKey: 'a:b' }, { scope: 'table', scopeKey: 'x' }, { version: 0 }, { version: 1.5 }, { createdBy: '' }, { createdBy: 'x'.repeat(101) }, { createdBy: 'a\u0000b' }, { effectiveFrom: new Date(NaN) }] as Partial<NewConfig>[]) {
      await expect(store.create(config(o)), JSON.stringify(o)).rejects.toMatchObject({ code: ErrorCode.VALIDATION });
    }
  });
});

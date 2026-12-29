import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '@gp/db';
import { ErrorCode } from '@gp/contracts';
import { ConfigStore, mergeRules, parseRules, scopeKeysFor, type NewConfig, type Scope } from './config';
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
      [{ session: { maxDurationMs: 1000 } }, ['jurisdiction', 'player']],
      [{ limits: { loss: { day: '5' } } }, ['jurisdiction', 'currency', 'player']],
      [{ currencyKinds: { real: { depositAllowed: false } } }, ['jurisdiction', 'currency', 'player']],
      [{ kycMinLevel: { bet: 3 } }, ['jurisdiction', 'currency', 'game', 'player']],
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
      { utcOffsetMinutes: 50 }, { utcOffsetMinutes: 900 }, { authorizationTtlMs: 0 }, { limitRaiseCoolingOffMs: 0 }, { limitRaiseCoolingOffMs: 1.5 }, { kycMinLevel: { bet: 6 } },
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
    expect(merged).toMatchObject({ authorizationTtlMs: 300_000, limitRaiseCoolingOffMs: 86_400_000, utcOffsetMinutes: 0 });
    expect(GLOBAL_RULES).toEqual(before);
  });
  it('refuses to work without a complete global layer', () => {
    expect(() => mergeRules([{ betMax: '5' }])).toThrow(expect.objectContaining({ code: ErrorCode.RULES_UNAVAILABLE }));
    expect(() => mergeRules([])).toThrow(expect.objectContaining({ code: ErrorCode.RULES_UNAVAILABLE }));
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

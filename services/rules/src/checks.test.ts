import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { until } from '@gp/broker/testing';
import { createPool, createTestDatabase, createTransportPool, type Pool, type TestDatabase } from '@gp/db';
import { freezableProxy } from '@gp/db/src/testing';
import { consumerMigrations } from '@gp/consumer';
import { outboxMigrations } from '@gp/outbox';
import { ErrorCode, PlatformError, type LedgerEntry } from '@gp/contracts';
import { Checks, type BetQuestion, type ChecksOptions, type DepositQuestion } from './checks';
import { ConfigStore, type Rules } from './config';
import { Guard, type FailureInfo } from './errors';
import { rulesMigrations } from './migrations';
import { GLOBAL_RULES, forceServing, seedPlayer } from './testing';

let db: TestDatabase;
let now = new Date('2026-06-10T12:00:00Z');
const later = (ms: number) => { now = new Date(now.getTime() + ms); };
const failures: FailureInfo[] = [];
/** Keys that the ledger has. `down`: it does not answer. */
const ledgerKeys = new Set<string>();
let ledgerDown = false;
const ledger = {
  find: async (client: string, key: string) => {
    if (ledgerDown) throw new PlatformError(ErrorCode.LEDGER_UNAVAILABLE, 'down');
    return client === 'wallet' && ledgerKeys.has(key) ? ({ idempotencyKey: key } as LedgerEntry) : null;
  },
};
const build = (pool: Pool, o: Partial<ChecksOptions> = {}) =>
  new Checks({ pool, configs: new ConfigStore(pool, () => now), ledger, guard: new Guard((f) => failures.push(f)), now: () => now, ...o });

let checks: Checks;
let configs: ConfigStore;
let n = 0;
let player = '';
beforeAll(async () => {
  db = await createTestDatabase('rules_checks', [outboxMigrations, consumerMigrations, rulesMigrations]);
  configs = new ConfigStore(db.pool, () => new Date('2026-06-01T00:00:00Z')); // in force before anything below
  await configs.create({ scope: 'global', scopeKey: '*', version: 1, rules: GLOBAL_RULES, createdBy: 'ops' });
  checks = build(db.pool);
  await forceServing(db.pool);
});
afterAll(async () => { await db?.drop(); });
beforeEach(async () => { player = `p${++n}`; await seedPlayer(db.pool, player); failures.length = 0; });
afterEach(() => { ledgerDown = false; });

const configure = async (rules: Rules, version = 1) => { await configs.create({ scope: 'player', scopeKey: player, version, rules, createdBy: 'ops' }); };
const bet = (betId: string, o: Partial<BetQuestion> = {}): BetQuestion => ({ betId: `${player}-${betId}`, roundId: 'r', playerId: player, currency: 'USD', currencyKind: 'real', amount: 100n, ...o });
const deposit = (id: string, o: Partial<DepositQuestion> = {}): DepositQuestion => ({ depositId: `${player}-${id}`, playerId: player, currency: 'USD', currencyKind: 'real', amount: 100n, ...o });
const count = async (sql: string, params: unknown[] = []) => Number((await db.pool.query(sql, params)).rows[0].n);
const decisions = () => count('select count(*) as n from decisions where player_id = $1', [player]);
/** Attempt, verdict and rule of every decision about a bet of the player. */
const audited = async (id: string) => (await db.pool.query(`select attempt, verdict, rule from decisions where kind = 'bet' and subject_id = $1 order by id`, [`${player}-${id}`])).rows.map((r) => [r.attempt, r.verdict, r.rule]);
const verdicts = (a: { verdict: string }[]) => a.map((x) => x.verdict);
const unavailable = (cause: string, retryable = true) => ({ code: ErrorCode.RULES_UNAVAILABLE, detail: { cause, retryable } });
/** What the consumer does when the ledger entry arrives, reduced to its effect on the checks. */
const counted = (id: string, wagered: bigint) => db.pool.query(
  `with c as (insert into player_counters (player_id, currency, bucket_start, staked) values ($2, 'USD', date_bin('15 minutes', $4::timestamptz, 'epoch'), $3)
     on conflict (player_id, currency, bucket_start) do update set staked = player_counters.staked + excluded.staked)
   update authorizations set released_at = $4, release_reason = 'posted' where bet_id = $1`, [`${player}-${id}`, player, wagered.toString(), now]);

describe('a verdict', () => {
  it('is stored with an audit row that names configuration, rule and inputs, and the same for a denial', async () => {
    await configure({ betMax: '100' });
    const version = `global:*@1|player:${player}@1`;
    expect(await checks.checkBet(bet('a'))).toEqual({ id: `${player}-a`, kind: 'bet', playerId: player, currency: 'USD', amount: '100', verdict: 'allow', rule: null, reason: null, configVersion: version, realityCheckDue: false, replayed: false });
    expect(await checks.checkBet(bet('b', { amount: 101n }))).toMatchObject({ verdict: 'deny', rule: 'bet_max', configVersion: version, replayed: false });
    const { rows } = await db.pool.query('select kind, subject_id, amount, verdict, rule, config_version, inputs from decisions where player_id = $1 order by id', [player]);
    expect(rows).toMatchObject([
      { kind: 'bet', subject_id: `${player}-a`, amount: '100', verdict: 'allow', rule: null, config_version: version, inputs: { status: 'active', open: '0' } },
      { kind: 'bet', subject_id: `${player}-b`, amount: '101', verdict: 'deny', rule: 'bet_max', config_version: version, inputs: { open: '100' } },
    ]);
  });

  it('that denies is final; one that allows is returned while its authorization is open and nothing speaks against it now', async () => {
    await configure({ betMax: '100' });
    const allowed = await checks.checkBet(bet('a'));
    const denied = await checks.checkBet(bet('b', { amount: 101n }));
    await configure({ betMax: '101', betMin: '100', limits: { wager: { day: '100' }, loss: { day: '100' } } }, 2); // exactly the amount, which counts once
    expect(await checks.checkBet(bet('a'))).toEqual({ ...allowed, replayed: true });
    expect(await checks.checkBet(bet('b', { amount: 101n }))).toEqual({ ...denied, replayed: true });
    expect(await audited('a')).toEqual([[1, 'allow', null], [2, 'allow', null]]); // an allowance is looked at again each time
    expect(await audited('b')).toEqual([[1, 'deny', 'bet_max']]); // a denial is not
  });

  it('is refused to a question that differs in anything, also from another player', async () => {
    await checks.checkBet(bet('a'));
    await seedPlayer(db.pool, `${player}x`);
    for (const o of [{ amount: 101n }, { roundId: 'other' }, { currency: 'EUR' }, { currencyKind: 'sweeps' as const }, { game: 'slots' }, { playerId: `${player}x` }]) {
      await expect(checks.checkBet(bet('a', o)), JSON.stringify(Object.keys(o))).rejects.toMatchObject({ code: ErrorCode.IDEMPOTENCY_CONFLICT });
    }
    await checks.checkDeposit(deposit('a')); // deposits have ids of their own
    await expect(checks.checkDeposit(deposit('a', { amount: 5n }))).rejects.toMatchObject({ code: ErrorCode.IDEMPOTENCY_CONFLICT });
  });

  it('is one, however many callers ask at once', async () => {
    const other = build(db.pool);
    const answers = await Promise.all(Array.from({ length: 12 }, (_, i) => (i % 2 ? checks : other).checkBet(bet('a'))));
    expect(answers.filter((a) => !a.replayed)).toHaveLength(1);
    expect((await audited('a')).map(([attempt]) => attempt)).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
    // The same id for two players at once: they wait for different locks, and still only one can have it.
    await seedPlayer(db.pool, `${player}y`);
    const race = await Promise.allSettled([checks.checkBet(bet('z')), other.checkBet(bet('z', { playerId: `${player}y` }))]);
    expect(race.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(race.find((r) => r.status === 'rejected')).toMatchObject({ reason: { code: ErrorCode.IDEMPOTENCY_CONFLICT } });
    expect(await count('select count(*) as n from decisions where subject_id = $1', [`${player}-z`])).toBe(1);
  });
});

describe('limits under concurrency', () => {
  it('50 bets at once through two instances: exactly as many as the loss limit admits', async () => {
    await configure({ limits: { loss: { day: '1750' } } });
    const second = createTransportPool(db.url);
    try {
      const other = build(second);
      const answers = await Promise.all(Array.from({ length: 50 }, (_, i) => (i % 2 ? checks : other).checkBet(bet(`burst-${i}`))));
      expect(answers.filter((a) => a.verdict === 'allow')).toHaveLength(17);
      expect(new Set(answers.filter((a) => a.verdict === 'deny').map((a) => a.rule))).toEqual(new Set(['loss_limit']));
      expect(await count(`select sum(amount) as n from authorizations where player_id = $1 and verdict = 'allow'`, [player])).toBe(1700);
      expect(await decisions()).toBe(50);
    } finally { await second.end(); }
  });

  it('the same for deposits and for wagers, each against its own limit', async () => {
    await configure({ limits: { deposit: { week: '300' }, wager: { month: '500' } } });
    const [deposits, bets] = await Promise.all([
      Promise.all(Array.from({ length: 10 }, (_, i) => checks.checkDeposit(deposit(`d${i}`)))),
      Promise.all(Array.from({ length: 10 }, (_, i) => checks.checkBet(bet(`w${i}`)))),
    ]);
    expect(deposits.filter((a) => a.verdict === 'allow')).toHaveLength(3);
    expect(bets.filter((a) => a.verdict === 'allow')).toHaveLength(5);
    expect(deposits.find((a) => a.verdict === 'deny')?.rule).toBe('deposit_limit');
    expect(bets.find((a) => a.verdict === 'deny')?.rule).toBe('wager_limit');
  });

  it('while bets are being counted, none slips through between authorization and counter', async () => {
    await configure({ limits: { loss: { day: '1000' } } });
    const answers = await Promise.all(Array.from({ length: 40 }, async (_, i) => {
      const a = await checks.checkBet(bet(`c${i}`));
      if (a.verdict === 'allow') await counted(`c${i}`, 100n);
      return a;
    }));
    expect(answers.filter((a) => a.verdict === 'allow')).toHaveLength(10);
    expect((await checks.checkBet(bet('more'))).rule).toBe('loss_limit');
  });

  it('currencies are counted separately', async () => {
    await configure({ limits: { loss: { day: '100' } } });
    expect(verdicts([await checks.checkBet(bet('u')), await checks.checkBet(bet('v')), await checks.checkBet(bet('e', { currency: 'EUR' }))])).toEqual(['allow', 'deny', 'allow']);
  });
});

describe('the floor of a jurisdiction', () => {
  it('holds for a player of DE, whatever game and player configurations say', async () => {
    await configs.create({ scope: 'jurisdiction', scopeKey: 'DE', version: 1, createdBy: 'ops', rules: { floor: { kycMinLevel: { bet: 2, deposit: 2 }, limits: { deposit: { month: '1000' }, loss: { day: '50' } } } } });
    await configs.create({ scope: 'game', scopeKey: 'loose-game', version: 1, createdBy: 'ops', rules: { kycMinLevel: { bet: 0, deposit: 0 }, betMax: null } });
    await configure({ kycMinLevel: { bet: 0, deposit: 0 }, limits: { deposit: { month: null }, loss: { day: '9999' } }, currencyKinds: { real: { exemptFromKyc: true, exemptFromOperatorLimits: true } } });
    await seedPlayer(db.pool, player, { jurisdiction: 'DE', kycLevel: 1 });
    expect((await checks.checkBet(bet('a', { game: 'loose-game', amount: 1n }))).rule).toBe('kyc_level');
    expect((await checks.checkDeposit(deposit('a', { amount: 1n }))).rule).toBe('kyc_level');
    await seedPlayer(db.pool, player, { jurisdiction: 'DE', kycLevel: 2 });
    expect((await checks.checkBet(bet('b', { game: 'loose-game', amount: 51n }))).rule).toBe('loss_limit');
    expect((await checks.checkBet(bet('c', { game: 'loose-game', amount: 50n }))).configVersion).toBe(`global:*@1|jurisdiction:DE@1|game:loose-game@1|player:${player}@1`);
    expect((await checks.checkBet(bet('d', { amount: 1n }))).rule).toBe('loss_limit');
    expect([await checks.checkDeposit(deposit('b', { amount: 1001n })), await checks.checkDeposit(deposit('c', { amount: 1000n }))]).toMatchObject([{ rule: 'deposit_limit' }, { verdict: 'allow' }]);
  });
});

it('a player who has won 1000 today and has a loss limit of 10: ten at a time, and never more than ten below the start of the day', async () => {
  await configure({ limits: { loss: { day: '10' } } });
  const book = (staked: number, paid: number) => db.pool.query(`insert into player_counters (player_id, currency, bucket_start, staked, paid_out) values ($1, 'USD', date_bin('15 minutes', $2::timestamptz, 'epoch'), $3, $4) on conflict (player_id, currency, bucket_start) do update set staked = player_counters.staked + excluded.staked, paid_out = player_counters.paid_out + excluded.paid_out`, [player, now, staked, paid]);
  await book(5, 1005);
  expect((await checks.checkBet(bet('a', { amount: 11n }))).rule).toBe('loss_limit');
  expect((await checks.checkBet(bet('b', { amount: 10n }))).verdict).toBe('allow');
  expect((await checks.checkBet(bet('c', { amount: 1n }))).rule).toBe('loss_limit'); // b is open
  expect((await db.pool.query('select inputs from decisions where subject_id = $1', [`${player}-c`])).rows[0].inputs.used.loss.day).toBe('-1000'); // the audit trail has the real sum
  await counted('b', 10n);
  await book(990, 0); // all that was won is lost again
  expect((await checks.checkBet(bet('d', { amount: 11n }))).rule).toBe('loss_limit');
  expect((await checks.checkBet(bet('e', { amount: 10n }))).verdict).toBe('allow');
  await counted('e', 10n);
  expect((await checks.checkBet(bet('f', { amount: 1n }))).rule).toBe('loss_limit');
});

describe('periods', () => {
  it('counters of the running day, week and month count; older ones do not; the offset of the jurisdiction moves the boundary', async () => {
    const start = now;
    try {
      const put = (at: string, staked: number) => db.pool.query('insert into player_counters (player_id, currency, bucket_start, staked) values ($1, $2, $3, $4)', [player, 'USD', at, staked]);
      await put('2026-05-31T23:45:00Z', 1); // last month, and last week but one
      await put('2026-06-01T00:00:00Z', 10); // Monday of last week
      await put('2026-06-08T00:00:00Z', 100); // Monday of this week
      await put('2026-06-10T00:00:00Z', 1000);
      now = new Date('2026-06-10T12:00:00Z');
      const used = async () => { await checks.checkBet(bet(`x${++n}`, { amount: 1n })); return (await db.pool.query('select inputs from decisions where player_id = $1 order by id desc limit 1', [player])).rows[0].inputs.used.wager; };
      expect(await used()).toEqual({ day: '1000', week: '1100', month: '1110' });
      await put('2026-06-29T00:00:00Z', 7); // Monday
      now = new Date('2026-07-02T12:00:00Z'); // the week began before the month
      expect(await used()).toEqual({ day: '0', week: '7', month: '0' });
      now = new Date('2026-06-10T12:00:00Z');
      await db.pool.query(`delete from player_counters where player_id = $1 and bucket_start > '2026-06-20'`, [player]);
      await configs.create({ scope: 'jurisdiction', scopeKey: 'NZ', version: 1, rules: { utcOffsetMinutes: 720 }, createdBy: 'ops' });
      await seedPlayer(db.pool, player, { jurisdiction: 'NZ' }); // it is 11 June there, 00:00; the month began on 31 May, 12:00 UTC
      expect(await used()).toEqual({ day: '0', week: '1100', month: '1111' });
      now = new Date('2026-06-10T11:59:59.999Z');
      expect(await used()).toEqual({ day: '1000', week: '1100', month: '1111' });
    } finally { now = start; }
  });
});

describe('an open authorization', () => {
  beforeEach(async () => {
    await db.pool.query(`update authorizations set released_at = $1, release_reason = 'posted' where released_at is null`, [now]); // left over from other tests
    await configure({ limits: { loss: { day: '100' } } });
  });
  const next = async (id: string) => (await checks.checkBet(bet(id))).verdict;

  it('counts until its time is up and the ledger says that nothing was posted', async () => {
    expect(await next('a')).toBe('allow');
    later(299_999);
    expect(await checks.sweepExpired()).toMatchObject({ expired: 0 });
    expect(await next('b')).toBe('deny');
    later(1);
    expect(await next('c')).toBe('deny'); // the time alone releases nothing
    expect((await checks.sweepExpired()).expired).toBeGreaterThanOrEqual(1);
    expect(await next('d')).toBe('allow');
  });

  it('goes on counting while the ledger has the entry but the event has not arrived, for however long', async () => {
    expect(await next('a')).toBe('allow');
    ledgerKeys.add(`reserve:${player}-a`);
    for (let i = 0; i < 3; i++) { later(301_000); expect((await checks.sweepExpired()).waiting).toBeGreaterThanOrEqual(1); }
    expect(await next('b')).toBe('deny');
    await db.pool.query(`insert into applied_entries (client, idempotency_key, player_id, entry_id, kind, currency, staked, created_at) values ('wallet', $1, $2, gen_random_uuid(), 'reserve', 'USD', 100, now())`, [`reserve:${player}-a`, player]);
    later(301_000);
    expect((await checks.sweepExpired()).posted).toBe(1);
    expect((await db.pool.query('select release_reason from authorizations where bet_id = $1', [`${player}-a`])).rows).toEqual([{ release_reason: 'posted' }]);
  });

  it('goes on counting while the ledger does not answer', async () => {
    expect(await next('a')).toBe('allow');
    later(301_000);
    ledgerDown = true;
    expect(await checks.sweepExpired()).toMatchObject({ expired: 0, failed: expect.any(Number) });
    expect(await next('b')).toBe('deny');
    ledgerDown = false;
    later(301_000);
    await checks.sweepExpired();
    expect(await next('c')).toBe('allow');
  });

  it('is extended by a retry; after it has expired, a retry is a new question and takes the room again', async () => {
    expect(await next('a')).toBe('allow');
    later(200_000);
    expect(await next('a')).toBe('allow');
    later(200_000);
    expect((await checks.sweepExpired()).expired).toBe(0);
    later(100_000);
    expect((await checks.sweepExpired()).expired).toBe(1);
    expect(await checks.checkBet(bet('a'))).toMatchObject({ verdict: 'allow', replayed: false });
    later(299_999);
    expect((await checks.sweepExpired()).expired).toBe(0);
    expect(await next('b')).toBe('deny');
    later(1);
    expect((await checks.sweepExpired()).expired).toBe(1); // its time began anew, and ends again
  });

  it('that expired does not come back once others have used the room: limits, configuration and session are evaluated afresh', async () => {
    expect(await next('a')).toBe('allow');
    later(300_000);
    await checks.sweepExpired();
    expect(await next('other')).toBe('allow');
    expect(await checks.checkBet(bet('a'))).toMatchObject({ verdict: 'deny', rule: 'loss_limit', replayed: false });
    later(300_000);
    await checks.sweepExpired(); // room again, but a denial is final
    expect(await checks.checkBet(bet('a'))).toMatchObject({ verdict: 'deny', rule: 'loss_limit', replayed: true });
    expect(await audited('a')).toEqual([[1, 'allow', null], [2, 'deny', 'loss_limit']]);
    expect((await db.pool.query('select verdict, release_reason from authorizations where bet_id = $1', [`${player}-a`])).rows).toEqual([{ verdict: 'allow', release_reason: 'expired' }]); // as first decided
    expect(await next('b')).toBe('allow');
    later(300_000);
    await checks.sweepExpired();
    await configure({ limits: { loss: { day: '100' } }, betMax: '99' }, 2);
    expect(await checks.checkBet(bet('b'))).toMatchObject({ verdict: 'deny', rule: 'bet_max', configVersion: `global:*@1|player:${player}@2` });
  });

  it('that expired, for many bets: three rounds of ten that were never posted cannot all return', async () => {
    await configure({ limits: { loss: { day: '1000' } } }, 2);
    for (let round = 0; round < 3; round++) {
      expect(verdicts(await Promise.all(Array.from({ length: 10 }, (_, i) => checks.checkBet(bet(`${round}-${i}`)))))).toEqual(Array(10).fill('allow'));
      later(300_000);
      await checks.sweepExpired();
    }
    const again = await Promise.all(Array.from({ length: 30 }, (_, i) => checks.checkBet(bet(`${Math.floor(i / 10)}-${i % 10}`))));
    expect(again.filter((a) => a.verdict === 'allow')).toHaveLength(10);
    expect(await count(`select sum(amount) as n from authorizations where player_id = $1 and verdict = 'allow' and released_at is null`, [player])).toBe(1000);
  });

  it('is not opened again once it has been counted', async () => {
    expect(await next('a')).toBe('allow');
    await counted('a', 0n);
    expect(await next('a')).toBe('allow');
    expect(await next('b')).toBe('allow');
  });

  it('of a bet that the ledger had counted before anybody asked does not count twice', async () => {
    await db.pool.query(`insert into applied_entries (client, idempotency_key, player_id, entry_id, kind, currency, staked, created_at) values ('wallet', $1, $2, gen_random_uuid(), 'reserve', 'USD', 0, now())`, [`reserve:${player}-a`, player]);
    expect(await next('a')).toBe('allow');
    expect(await next('b')).toBe('allow');
  });

  it('that is extended while the sweeper asks the ledger stays open', async () => {
    expect(await next('a')).toBe('allow');
    later(301_000);
    const racing = build(db.pool, { ledger: { find: async () => { await checks.checkBet(bet('a')); return null; } } });
    expect((await racing.sweepExpired()).expired).toBe(0);
    expect(await next('b')).toBe('deny');
  });
});

describe('an allowance that is asked for again', () => {
  const past = () => new Date(now.getTime() - 1);
  /** Each makes the player ineligible after the first verdict. */
  const changes: [string, () => Promise<unknown>][] = [
    ['self_exclusion', () => seedPlayer(db.pool, player, { until: new Date(now.getTime() + 60 * 86_400_000) })],
    ['self_exclusion', () => seedPlayer(db.pool, player, { status: 'self_excluded' })],
    ['player_status', () => seedPlayer(db.pool, player, { status: 'blocked' })],
    ['jurisdiction_allowed', async () => { await configs.create({ scope: 'jurisdiction', scopeKey: `J${String.fromCharCode(65 + n % 26)}-${n}`, version: 1, rules: { jurisdictionAllowed: false }, createdBy: 'ops' }); await seedPlayer(db.pool, player, { jurisdiction: `J${String.fromCharCode(65 + n % 26)}-${n}` }); }],
    ['kyc_level', () => configure({ kycMinLevel: { bet: 1, deposit: 1 } })],
    ['currency_kind_policy', () => configure({ currencyKinds: { real: { betAllowed: false, depositAllowed: false } } })],
  ];
  const kinds = [['bet', 'authorizations', () => checks.checkBet(bet('a'))], ['deposit', 'deposit_authorizations', () => checks.checkDeposit(deposit('a'))]] as const;
  it.each(changes.flatMap(([rule, change]) => kinds.map(([kind, table, ask]) => [kind, rule, table, change, ask] as const)))('%s: %s is enforced, whether its authorization is open or has expired', async (kind, rule, table, change, ask) => {
    for (const expired of [false, true]) {
      player = `p${++n}`;
      await seedPlayer(db.pool, player);
      const first = await ask();
      expect(first.verdict).toBe('allow');
      if (expired) await db.pool.query(`update ${table} set released_at = $2, release_reason = 'expired' where player_id = $1`, [player, past()]);
      await change();
      expect(await ask()).toMatchObject({ id: first.id, kind, verdict: 'deny', rule, reason: expect.any(String), replayed: false, realityCheckDue: false });
      await seedPlayer(db.pool, player);
      expect(await ask()).toMatchObject({ verdict: 'deny', rule, replayed: true }); // for good
      expect((await db.pool.query(`select verdict, rule, released_at is null as open from ${table} where player_id = $1`, [player])).rows).toEqual([{ verdict: 'allow', rule: null, open: !expired }]);
      expect((await db.pool.query('select attempt, verdict, rule from decisions where player_id = $1 order by id', [player])).rows).toEqual([{ attempt: 1, verdict: 'allow', rule: null }, { attempt: 2, verdict: 'deny', rule }]);
    }
  });

  describe('while its authorization is open: limits, amounts and session time', () => {
    const MIN = 60_000;
    const start = now;
    afterEach(() => { now = start; });
    const session = (maxMinutes: number) => ({ maxDurationMs: maxMinutes * MIN, realityCheckIntervalMs: null, idleTimeoutMs: 600 * MIN, minBreakMs: 600 * MIN });
    const denial = (rule: string) => ({ verdict: 'deny', rule, replayed: false });
    const opened = async (id: string) => (await db.pool.query('select opened_at, expires_at from authorizations where bet_id = $1', [`${player}-${id}`])).rows[0];

    it('session limit of 60 minutes: replays after 61 and after 300 minutes are refused, however often the authorization was extended', async () => {
      await configure({ session: session(60) });
      for (const id of ['a', 'b']) expect((await checks.checkBet(bet(id))).verdict).toBe('allow');
      for (let i = 0; i < 14; i++) { later(4 * MIN); await checks.sweepExpired(); expect((await checks.checkBet(bet('a'))).verdict, String(i)).toBe('allow'); await checks.checkBet(bet('b')); }
      later(5 * MIN - 1);
      expect(await checks.checkBet(bet('a'))).toMatchObject(denial('session_limit'));
      later(1 + 239 * MIN);
      expect(await checks.checkBet(bet('b'))).toMatchObject(denial('session_limit'));
    });
    it('session limit: also for an authorization that is minutes old', async () => {
      await configure({ session: session(60) });
      await checks.checkBet(bet('first'));
      later(58 * MIN);
      expect((await checks.checkBet(bet('a'))).verdict).toBe('allow');
      later(2 * MIN - 1);
      expect(await checks.checkBet(bet('a'))).toMatchObject({ verdict: 'allow', replayed: true });
      later(1);
      expect(await checks.checkBet(bet('a'))).toMatchObject(denial('session_limit'));
    });
    it('an allowed replay is activity like any bet: the time between is no break', async () => {
      await configure({ session: { ...session(60), idleTimeoutMs: 10 * MIN, minBreakMs: 10 * MIN } });
      await checks.checkBet(bet('a'));
      for (let i = 0; i < 6; i++) { expect((await checks.checkBet(bet('a'))).verdict).toBe('allow'); later(9.9 * MIN); }
      expect((await checks.checkBet(bet('a'))).verdict).toBe('allow');
      later(0.6 * MIN);
      expect((await checks.checkBet(bet('b'))).rule).toBe('session_limit');
    });
    it('limits lowered since, to zero or by one unit, by the player or by the operator', async () => {
      const lower = (kind: string, amount: number) => db.pool.query(`insert into player_limits (player_id, currency, limit_kind, period_kind, amount, updated_at) values ($1, 'USD', $2, 'day', $3, now())`, [player, kind, amount]);
      for (const [rule, change] of [['loss_limit', () => lower('loss', 0)], ['wager_limit', () => lower('wager', 99)], ['loss_limit', () => configure({ limits: { loss: { week: '99' } } })]] as const) {
        player = `p${++n}`;
        await seedPlayer(db.pool, player);
        await checks.checkBet(bet('a'));
        await change();
        expect(await checks.checkBet(bet('a'))).toMatchObject(denial(rule));
        expect(await checks.checkBet(bet('a'))).toMatchObject({ verdict: 'deny', rule, replayed: true }); // for good
      }
      await checks.checkDeposit(deposit('a'));
      await lower('deposit', 99);
      expect(await checks.checkDeposit(deposit('a'))).toMatchObject(denial('deposit_limit'));
    });
    it('a limit that is exactly what counts already admits the replay; what is counted and other open amounts count too, its own once', async () => {
      await configure({ limits: { loss: { day: '300' } } });
      for (const id of ['a', 'b', 'c']) await checks.checkBet(bet(id));
      await counted('c', 100n);
      expect(await checks.checkBet(bet('a'))).toMatchObject({ verdict: 'allow', replayed: true });
      await configure({ limits: { loss: { day: '299' } } }, 2);
      expect(await checks.checkBet(bet('a'))).toMatchObject(denial('loss_limit'));
      expect((await db.pool.query(`select inputs from decisions where subject_id = $1 order by attempt desc limit 1`, [`${player}-a`])).rows[0].inputs).toMatchObject({ open: '100', used: { loss: { day: '100' } }, limits: { loss: { day: '299' } } });
    });
    it('the smallest and the largest bet', async () => {
      await checks.checkBet(bet('a'));
      await checks.checkBet(bet('b'));
      await configure({ betMin: '101' });
      expect(await checks.checkBet(bet('a'))).toMatchObject(denial('bet_min'));
      await configure({ betMax: '99' }, 2);
      expect(await checks.checkBet(bet('b'))).toMatchObject(denial('bet_max'));
    });

    it.each([[undefined, 30], [7, 7]])('maxAuthorizationAgeMs %s: after that a replay is a new question, and the age begins anew', async (minutes, expected) => {
      const player2 = { jurisdiction: `K${n % 26 < 13 ? 'A' : 'B'}-${n}` };
      await configs.create({ scope: 'jurisdiction', scopeKey: player2.jurisdiction, version: 1, createdBy: 'ops', rules: { authorizationTtlMs: 2 * MIN, ...(minutes ? { maxAuthorizationAgeMs: minutes * MIN } : {}) } });
      await seedPlayer(db.pool, player, player2);
      const first = now;
      const at = (m: number) => { now = new Date(first.getTime() + m); };
      const ask = async () => { const a = await checks.checkBet(bet('a')); await checks.sweepExpired(); return [a.verdict, a.replayed]; };
      expect(await ask()).toEqual(['allow', false]);
      for (let m = 1; m < expected; m++) { at(m * MIN); expect(await ask(), String(m)).toEqual(['allow', true]); }
      at(expected * MIN - 1);
      expect(await ask()).toEqual(['allow', true]);
      expect(await opened('a')).toEqual({ opened_at: first, expires_at: new Date(now.getTime() + 2 * MIN) }); // a post that follows has its full time
      at(expected * MIN);
      expect(await ask()).toEqual(['allow', false]);
      expect(await opened('a')).toEqual({ opened_at: now, expires_at: new Date(now.getTime() + 2 * MIN) });
      at((expected + 1) * MIN);
      expect(await ask()).toEqual(['allow', true]);
      expect(await decisions()).toBe(expected + 3);
      expect(await count(`select sum(amount) as n from authorizations where player_id = $1 and released_at is null`, [player])).toBe(100);
    });
    it('the age begins anew when an expired authorization is granted again; that of a row without the time begins with the first question', async () => {
      await checks.checkBet(bet('a'));
      later(29 * MIN);
      await checks.sweepExpired();
      expect((await checks.checkBet(bet('a'))).replayed).toBe(false);
      later(2 * MIN);
      expect((await checks.checkBet(bet('a'))).replayed).toBe(true);
      await db.pool.query('update authorizations set opened_at = null where player_id = $1', [player]);
      expect((await checks.checkBet(bet('a'))).replayed).toBe(false);
      expect((await opened('a')).opened_at).toEqual(now);
    });
  });

  it('thirty days later is refused to a player who has excluded themselves since', async () => {
    const before = now;
    try {
      expect((await checks.checkBet(bet('old'))).verdict).toBe('allow');
      later(300_000);
      await checks.sweepExpired();
      later(30 * 86_400_000);
      await seedPlayer(db.pool, player, { status: 'self_excluded', until: new Date(now.getTime() + 86_400_000) });
      expect((await checks.checkBet(bet('old'))).rule).toBe('self_exclusion');
    } finally { now = before; }
  });

  it('is not honoured while an event of the player lies in the dead letters', async () => {
    await checks.checkBet(bet('a'));
    await checks.checkDeposit(deposit('a'));
    await db.pool.query(`insert into dead_letters (consumer, topic, partition, "offset", key, reason, raw_hash, error, attempts) values ('rules-eligibility', 'player', 0, 0, $1, 'malformed', $1, 'e', 0)`, [player]);
    await expect(checks.checkBet(bet('a'))).rejects.toMatchObject(unavailable('player_data_incomplete'));
    await expect(checks.checkDeposit(deposit('a'))).rejects.toMatchObject(unavailable('player_data_incomplete'));
    await db.pool.query('update dead_letters set resolved_at = now() where key = $1', [player]);
    expect((await checks.checkBet(bet('a'))).verdict).toBe('allow');
  });

  it('goes on counting after a denial until the ledger has been asked: the first post may be on its way', async () => {
    await configure({ limits: { loss: { day: '100' } } });
    await checks.checkBet(bet('a'));
    await seedPlayer(db.pool, player, { status: 'blocked' });
    expect((await checks.checkBet(bet('a'))).rule).toBe('player_status');
    await seedPlayer(db.pool, player);
    expect((await checks.checkBet(bet('b'))).rule).toBe('loss_limit');
    later(300_000);
    await checks.sweepExpired();
    expect((await checks.checkBet(bet('c'))).verdict).toBe('allow');
  });

  it('is returned as it is once its entry has been counted: the money has moved', async () => {
    const first = await checks.checkBet(bet('a'));
    await counted('a', 100n);
    await seedPlayer(db.pool, player, { status: 'blocked' });
    expect(await checks.checkBet(bet('a'))).toEqual({ ...first, replayed: true });
    expect(await audited('a')).toHaveLength(1);
  });

  it('five expired deposits that are repeated at once: only as many as the limit admits', async () => {
    await configure({ limits: { deposit: { month: '1000' } } });
    const ids = ['1', '2', '3', '4', '5'].map((i) => deposit(i, { amount: 1000n }));
    for (const d of ids) { expect((await checks.checkDeposit(d)).verdict).toBe('allow'); later(300_000); await checks.sweepExpired(); }
    expect(verdicts(await Promise.all(ids.map((d) => checks.checkDeposit(d)))).sort()).toEqual(['allow', 'deny', 'deny', 'deny', 'deny']);
  });
});

describe('no verdict, and nothing stored', () => {
  const refuses = async (cause: string, c = checks, retryable = true) => {
    await expect(c.checkBet(bet('a'))).rejects.toMatchObject(unavailable(cause, retryable));
    await expect(c.checkDeposit(deposit('a'))).rejects.toMatchObject(unavailable(cause, retryable));
    expect(await decisions()).toBe(0);
    expect(await count('select count(*) as n from authorizations where player_id = $1', [player])).toBe(0);
  };
  it('for an unknown player, and for one whose registration has not arrived', async () => {
    player = `unknown-${n}`;
    await refuses('player_unknown');
    await seedPlayer(db.pool, player, { jurisdiction: null, status: 'self_excluded' });
    await refuses('player_unknown');
  });
  it('for a player whose KYC level has not arrived, where a level is needed; it is no denial, which would be final', async () => {
    await configure({ kycMinLevel: { bet: 2, deposit: 1 } });
    await seedPlayer(db.pool, player, { kycLevel: null });
    await refuses('kyc_unknown');
    await seedPlayer(db.pool, player, { kycLevel: 1 });
    expect((await checks.checkBet(bet('a'))).rule).toBe('kyc_level');
    expect((await checks.checkDeposit(deposit('a'))).verdict).toBe('allow');
    await seedPlayer(db.pool, player, { kycLevel: null });
    await expect(checks.checkDeposit(deposit('a'))).rejects.toMatchObject(unavailable('kyc_unknown')); // a replay too
    await configure({ kycMinLevel: { bet: 0, deposit: 0 } }, 2);
    expect((await checks.checkBet(bet('b'))).verdict).toBe('allow');
    await seedPlayer(db.pool, player, { kycLevel: null, status: 'blocked' });
    expect((await checks.checkBet(bet('c'))).rule).toBe('player_status'); // known, whatever the level will be
  });
  it('while the service is rebuilding, also not for a stored verdict', async () => {
    await forceServing(db.pool, false);
    try { await refuses('not_serving'); } finally { await forceServing(db.pool); }
    await checks.checkBet(bet('stored'));
    await forceServing(db.pool, false);
    try { await expect(checks.checkBet(bet('stored'))).rejects.toMatchObject(unavailable('not_serving')); } finally { await forceServing(db.pool); }
  });
  it('while the player data may be stale', async () => { await refuses('stale_player_data', build(db.pool, { blocked: () => 'stale_player_data' })); });
  it('when a stored configuration is invalid', async () => {
    await db.pool.query(`insert into rule_configs (scope, scope_key, version, rules, request_hash, effective_from, created_by) values ('player', $1, 1, '{"betMax": 5}', 'h', $2, 'x')`, [player, now]);
    await refuses('invalid_configuration', checks, false);
  });
  it('when the database cannot be reached, with the reason only in the failure hook', async () => {
    const away = createTransportPool('postgres://postgres@127.0.0.1:1/none');
    try {
      await expect(build(away).checkBet(bet('a'))).rejects.toMatchObject(unavailable('ECONNREFUSED'));
      expect(failures).toEqual([{ operation: 'checkBet', code: ErrorCode.RULES_UNAVAILABLE, retryable: true, causeMessage: expect.stringContaining('ECONNREFUSED') }]);
    } finally { await away.end(); }
  });
  it('when the connection freezes in the middle: bounded by the query timeout', async () => {
    const proxy = await freezableProxy(db.url);
    const pool = createPool(proxy.url, { queryTimeoutMs: 150, onError: () => undefined });
    try {
      const frozen = build(pool);
      await pool.query('select 1'); // the connection that the check will use
      proxy.freeze();
      await expect(frozen.checkBet(bet('a'))).rejects.toMatchObject(unavailable('QUERY_TIMEOUT'));
      expect((await frozen.checkBet(bet('a'))).verdict).toBe('allow'); // on a new connection
    } finally { await proxy.close(); await pool.end(); }
  });
  /** A pool whose connections do something extra right before the statement that contains `at`. */
  const sabotaged = (sabotage: (query: (sql: string) => Promise<unknown>) => Promise<unknown>, at = 'insert into decisions'): Pool => {
    const pool = createTransportPool(db.url, { onError: () => undefined });
    pool.on('connect', (client) => {
      const query = client.query.bind(client) as (...a: unknown[]) => Promise<unknown>;
      (client as { query: unknown }).query = async (...a: unknown[]) => {
        if (typeof a[0] === 'string' && a[0].includes(at)) await sabotage((sql) => query(sql));
        return query(...a);
      };
    });
    return pool;
  };
  it('when the connection is killed before the commit; the retry decides anew', async () => {
    const pool = sabotaged(async (q) => { await q('select pg_terminate_backend(pg_backend_pid())').catch(() => undefined); });
    try { await expect(build(pool).checkBet(bet('a'))).rejects.toMatchObject({ code: ErrorCode.RULES_UNAVAILABLE, detail: { retryable: true } }); } finally { await pool.end(); }
    expect(await decisions()).toBe(0);
    expect((await checks.checkBet(bet('a'))).replayed).toBe(false);
  });
  it('when a rebuild begins in the middle of a check: the counters are not read without the flag', async () => {
    const pool = sabotaged(() => forceServing(db.pool, false), 'left join player_counters');
    try { await expect(build(pool).checkBet(bet('a'))).rejects.toMatchObject(unavailable('not_serving')); } finally { await pool.end(); await forceServing(db.pool); }
    expect(await decisions()).toBe(0);
  });
  it('when the transaction was aborted without a sign', async () => {
    const pool = createTransportPool(db.url);
    pool.on('connect', (client) => {
      const query = client.query.bind(client) as (...a: unknown[]) => Promise<unknown>;
      (client as { query: unknown }).query = async (...a: unknown[]) => { if (a[0] === 'COMMIT') await query('select 1/0').catch(() => undefined); return query(...a); };
    });
    try { await expect(build(pool).checkBet(bet('a'))).rejects.toMatchObject(unavailable('TRANSACTION_ABORTED')); } finally { await pool.end(); }
    expect(await decisions()).toBe(0);
  });
  it('and a defect is a typed refusal that is not worth a retry', async () => {
    const broken = build(db.pool, { now: () => { throw new TypeError('bug'); } });
    await expect(broken.checkBet(bet('a'))).rejects.toMatchObject(unavailable('internal', false));
    expect(failures.at(-1)).toMatchObject({ causeMessage: 'bug', retryable: false });
  });
  it('and a pool without a query timeout is refused at once', () => {
    const pool = createPool(db.url);
    expect(() => build(pool)).toThrow(/query timeout/);
    void pool.end();
  });
});

it('a check that had to wait decides by the time at which its turn comes', async () => {
  await seedPlayer(db.pool, player, { until: new Date(now.getTime() + 1000) });
  await db.pool.query('insert into player_state (player_id, currency) values ($1, $2)', [player, 'USD']);
  const holder = await db.pool.connect();
  try {
    await holder.query('begin');
    await holder.query('select 1 from player_state where player_id = $1 for update', [player]);
    const waiting = checks.checkBet(bet('w'));
    await until(async () => (await count(`select count(*) as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`)) > 0, 'the check to wait');
    later(1000); // the exclusion ends meanwhile
    await holder.query('commit');
    expect((await waiting).verdict).toBe('allow');
  } finally { holder.release(); }
});

it('more checks at once than the pool has connections do not deadlock', async () => {
  const small = createPool(db.url, { queryTimeoutMs: 10_000, connectionTimeoutMs: 10_000 });
  (small.options as { max: number }).max = 2;
  try {
    const c = build(small);
    const answers = await Promise.all(Array.from({ length: 30 }, (_, i) => c.checkBet(bet(`m${i}`, { currency: i % 2 ? 'USD' : 'EUR' }))));
    expect(answers.every((a) => a.verdict === 'allow')).toBe(true);
  } finally { await small.end(); }
});

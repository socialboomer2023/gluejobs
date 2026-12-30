import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { until } from '@gp/broker/testing';
import { NonRetryableError } from '@gp/consumer';
import { createTestDatabase, withTx, type TestDatabase } from '@gp/db';
import { solePlayerIdOf, type EventOf } from '@gp/contracts';
import { counterHandlers, eligibilityHandlers } from './handlers';
import { rulesMigrations } from './migrations';
import { readEligibility } from './store';

let db: TestDatabase;
beforeAll(async () => { db = await createTestDatabase('rules_handlers', [rulesMigrations]); });
afterAll(async () => { await db?.drop(); });

type Entry = EventOf<'ledger.entry.posted@1'>;
let seq = 0;
let p = '';
beforeEach(() => { p = `h${++seq}`; });
const DAY1 = '2026-06-10T23:59:00.000Z';
const DAY2 = '2026-06-11T00:01:00.000Z';
const entry = (kind: string, key: string, postings: [string, number][], createdAt = DAY1, o: Partial<Entry['payload']> = {}): Entry => {
  const list = postings.map(([accountId, amount]) => ({ accountId, amount: String(amount) }));
  const payload = { id: randomUUID(), seq: ++seq, client: 'wallet', idempotencyKey: key, kind, ref: null, currency: 'USD', playerId: solePlayerIdOf(list), createdAt, postings: list, ...o };
  return { id: `ledger:${seq}`, type: 'ledger.entry.posted', version: 1, key: payload.playerId ?? payload.id, occurredAt: createdAt, producer: 'ledger', payload };
};
const cash = () => `player:${p}:cash`;
const reserved = () => `player:${p}:reserved`;
const reserve = (bet: string, n: number, at = DAY1) => entry('reserve', `reserve:${p}-${bet}`, [[cash(), -n], [reserved(), n]], at);
const giveBack = (bet: string, n: number, at = DAY1, kind = 'refund') => entry(kind, `close:${p}-${bet}`, [[reserved(), -n], [cash(), n]], at);
const settle = (bet: string, n: number, payout: number, at = DAY1) =>
  entry('settle', `close:${p}-${bet}`, [[reserved(), -n], ['house:wagers', n], ...(payout ? [['house:payouts', -payout], [cash(), payout]] as [string, number][] : [])], at);
const deposit = (id: string, n: number) => entry('deposit', `deposit:${p}-${id}`, [['external:deposits', -n], [cash(), n]]);
const apply = async (...events: Entry[]) => { for (const e of events) await withTx(db.pool, (c) => counterHandlers['ledger.entry.posted@1']!(e, c)); };
const buckets = async (player = p) => (await db.pool.query(
  `select to_char(bucket_start at time zone 'UTC', 'DD HH24:MI') as at, staked::int, refunded::int, returned::int, paid_out::int, deposited::int, entries, wagered::int, net_loss::int from player_counters where player_id = $1 order by bucket_start`, [player])).rows;
const row = (o: object) => ({ at: '10 23:45', staked: 0, refunded: 0, returned: 0, paid_out: 0, deposited: 0, entries: 1, wagered: 0, net_loss: 0, ...o });

describe('counters', () => {
  it('reserve, settle, refund, expire and deposit', async () => {
    await apply(reserve('a', 100));
    expect(await buckets()).toEqual([row({ staked: 100, wagered: 100, net_loss: 100 })]);
    await apply(settle('a', 100, 250));
    expect(await buckets()).toEqual([row({ staked: 100, wagered: 100, paid_out: 250, net_loss: -150, entries: 2 })]);
    await apply(reserve('b', 40), giveBack('b', 40), reserve('c', 7), giveBack('c', 7, DAY1, 'expire'), reserve('d', 1), settle('d', 1, 0), deposit('x', 500));
    expect(await buckets()).toEqual([row({ staked: 148, refunded: 47, returned: 47, wagered: 101, paid_out: 250, net_loss: -149, deposited: 500, entries: 9 })]);
  });

  it('a refund after midnight counts as refunded today and lowers what was wagered yesterday', async () => {
    await apply(reserve('a', 100), giveBack('a', 100, DAY2));
    expect(await buckets()).toEqual([row({ staked: 100, returned: 100 }), row({ at: '11 00:00', refunded: 100 })]);
  });

  it('winnings count when they are paid', async () => {
    await apply(reserve('a', 100), settle('a', 100, 30, DAY2));
    expect(await buckets()).toEqual([row({ staked: 100, wagered: 100, net_loss: 100 }), row({ at: '11 00:00', paid_out: 30, net_loss: -30 })]);
  });

  it('a refund without its stake gives nothing back until the stake arrives, late; then both orders give the same', async () => {
    const late = reserve('a', 100);
    await apply(giveBack('a', 100, DAY2));
    expect(await buckets()).toEqual([row({ at: '11 00:00', refunded: 100 })]);
    await apply(late);
    expect(await buckets()).toEqual([row({ staked: 100, returned: 100 }), row({ at: '11 00:00', refunded: 100 })]);
  });

  it('nothing is given back beyond the stake', async () => {
    await apply(reserve('a', 100), giveBack('a', 130));
    expect(await buckets()).toEqual([row({ staked: 100, returned: 100, refunded: 130, entries: 2 })]);
  });

  it('an entry of two players counts for both, and one that touches only the bonus account only as an entry', async () => {
    const other = `${p}-2`;
    await apply(entry('deposit', `m:${p}`, [['external:deposits', -30], [cash(), 10], [`player:${other}:cash`, 20]]), entry('bonus', `n:${p}`, [['house:bonus', -5], [`player:${p}:bonus`, 5]]));
    expect(await buckets()).toEqual([row({ deposited: 10, entries: 2 })]);
    expect(await buckets(other)).toEqual([row({ deposited: 20 })]);
  });

  it('an entry of two players locks them in sorted order, so that two such entries cannot block each other', async () => {
    const [a, z] = [`${p}-a`, `${p}-z`];
    for (const x of [a, z]) await db.pool.query(`insert into player_state (player_id, currency) values ($1, 'USD')`, [x]);
    const holder = await db.pool.connect();
    try {
      await holder.query('begin');
      await holder.query('select 1 from player_state where player_id = $1 for update', [a]);
      const waiting = apply(entry('transfer', `t:${p}`, [[`player:${z}:cash`, -5], [`player:${a}:cash`, 5]]));
      await until(async () => (await db.pool.query(`select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`)).rowCount! > 0, 'the entry to wait');
      expect((await holder.query('select 1 from player_state where player_id = $1 for update skip locked', [z])).rowCount, 'z is not locked before a').toBe(1);
      await holder.query('commit');
      await waiting;
    } finally { holder.release(); }
  });

  it('entries of no player change nothing', async () => {
    const before = (await db.pool.query('select count(*) as n from player_counters')).rows;
    await apply(entry('fee', `f:${p}`, [['house:rake', 5], ['house:wagers', -5]]));
    expect((await db.pool.query('select count(*) as n from player_counters')).rows).toEqual(before);
  });

  it('one entry under two event ids counts once; two entries under one key are a fault', async () => {
    const e = reserve('a', 100);
    await apply(e, { ...e, id: 'ledger:999999' });
    expect(await buckets()).toEqual([row({ staked: 100, wagered: 100, net_loss: 100 })]);
    await expect(apply(reserve('a', 100))).rejects.toThrow(NonRetryableError);
  });

  it('sums beyond 64 bits are exact', async () => {
    const max = '9223372036854775807';
    const big = (k: string) => { const e = reserve(k, 1); e.payload.postings = [{ accountId: cash(), amount: `-${max}` }, { accountId: reserved(), amount: max }]; return e; };
    await apply(big('a'), big('b'));
    expect((await db.pool.query('select net_loss from player_counters where player_id = $1', [p])).rows).toEqual([{ net_loss: '18446744073709551614' }]);
  });
});

describe('authorizations', () => {
  const authorize = (table: string, id: string, state = 'null, null') => db.pool.query(
    `insert into ${table} (${table === 'authorizations' ? 'bet_id' : 'deposit_id'}, request_hash, player_id, currency, amount, verdict, config_version, reality_check_due, ttl_ms, created_at, expires_at, released_at, release_reason)
     values ($1, 'h', $2, 'USD', 100, 'allow', 'v', false, 1, now(), now(), ${state})`, [`${p}-${id}`, p]);
  const states = async (table: string) => (await db.pool.query(`select release_reason as r from ${table} where player_id = $1 order by 1`, [p])).rows.map((x) => x.r);

  it('are released by the entry they stand for, and only by that', async () => {
    for (const t of ['authorizations', 'deposit_authorizations']) { await authorize(t, 'a'); await authorize(t, 'b'); }
    await apply(settle('b', 100, 0), { ...reserve('b', 100), payload: { ...reserve('b', 100).payload, client: 'someone-else' } });
    expect(await states('authorizations')).toEqual([null, null]);
    await apply(reserve('a', 100));
    expect(await states('authorizations')).toEqual(['posted', null]);
    expect(await states('deposit_authorizations')).toEqual([null, null]);
    await apply(deposit('a', 100));
    expect(await states('deposit_authorizations')).toEqual(['posted', null]);
  });

  it('that had expired are still counted when the entry comes after all, and then stay closed', async () => {
    await authorize('authorizations', 'a', `now(), 'expired'`);
    await apply(reserve('a', 100));
    expect(await states('authorizations')).toEqual(['posted']);
    expect((await buckets())[0]).toMatchObject({ wagered: 100 });
  });
});

describe('eligibility', () => {
  const id = () => p;
  const event = <N extends 'player.created@1' | 'player.status_changed@1' | 'player.kyc_level_set@1'>(name: N, n: number, payload: object, occurredAt = DAY1) => ({ id: `player:${n}`, type: name.slice(0, -2), version: 1, key: id(), occurredAt, producer: 'player', payload: { playerId: id(), ...payload } }) as unknown as EventOf<N>;
  const created = (n = 1) => withTx(db.pool, (c) => eligibilityHandlers['player.created@1']!(event('player.created@1', n, { jurisdiction: 'MT' }), c));
  const status = (n: number, to: string, until: string | null = null, time?: string) => withTx(db.pool, (c) => eligibilityHandlers['player.status_changed@1']!(event('player.status_changed@1', n, { from: 'active', to, reason: 'r', actor: 'a', selfExcludedUntil: until }, time), c));
  const kyc = (n: number, level: number, time?: string) => withTx(db.pool, (c) => eligibilityHandlers['player.kyc_level_set@1']!(event('player.kyc_level_set@1', n, { level }, time), c));
  const read = () => readEligibility(db.pool, id());

  it('registration, level, self-exclusion and return', async () => {
    await created();
    expect(await read()).toEqual({ jurisdiction: 'MT', kycLevel: null, status: 'active', selfExcludedUntil: null });
    await kyc(2, 3);
    await status(3, 'self_excluded', '2030-01-01T00:00:00.000Z');
    expect(await read()).toEqual({ jurisdiction: 'MT', kycLevel: 3, status: 'self_excluded', selfExcludedUntil: new Date('2030-01-01T00:00:00Z') });
    await status(4, 'active');
    expect(await read()).toEqual({ jurisdiction: 'MT', kycLevel: 3, status: 'active', selfExcludedUntil: null });
  });

  it('an older event that is replayed late changes nothing', async () => {
    await created();
    await status(9, 'self_excluded', '2030-01-01T00:00:00.000Z');
    await status(5, 'active');
    expect((await read()).status).toBe('self_excluded');
    await status(10, 'blocked', '2030-01-01T00:00:00.000Z');
    await kyc(7, 4);
    await kyc(6, 1);
    await created(1);
    expect(await read()).toEqual({ jurisdiction: 'MT', kycLevel: 4, status: 'blocked', selfExcludedUntil: new Date('2030-01-01T00:00:00Z') });
  });

  describe('the numbers and the times of events must tell the same story', () => {
    const HOUR = 3_600_000;
    const at = (ms: number) => new Date(Date.parse(DAY1) + ms).toISOString();
    const raw = () => db.pool.query('select status, self_excluded_until, status_seq, kyc_level, kyc_seq from player_eligibility where player_id = $1', [p]).then((r) => r.rows);
    beforeEach(async () => { await created(); await status(9, 'blocked'); await kyc(9, 2); });

    it.each([['a lower number at a later time: the outbox was numbered anew after a restore', 3, HOUR], ['a higher number at an earlier time: a clock went back', 12, -HOUR]])('%s, is a fault and not silently skipped', async (_name, n, ms) => {
      const before = await raw();
      await expect(status(n, 'self_excluded', '2030-01-01T00:00:00.000Z', at(ms))).rejects.toThrow(NonRetryableError);
      await expect(kyc(n, 0, at(ms))).rejects.toThrow(NonRetryableError);
      expect(await raw()).toEqual(before);
    });
    it('a number that is not higher is a fault too when the time of the last event is not known, as in rows from before it was kept', async () => {
      await db.pool.query('update player_eligibility set status_at = null, kyc_at = null where player_id = $1', [p]);
      const before = await raw();
      for (const n of [3, 9]) {
        await expect(status(n, 'self_excluded', '2030-01-01T00:00:00.000Z', at(HOUR)), String(n)).rejects.toThrow(NonRetryableError);
        await expect(kyc(n, 0, at(HOUR)), String(n)).rejects.toThrow(NonRetryableError);
      }
      expect(await raw()).toEqual(before);
      await status(10, 'self_excluded', '2030-01-01T00:00:00.000Z', at(HOUR)); // a higher one is applied, and its time is known from then on
      await kyc(10, 3, at(HOUR));
      expect(await read()).toMatchObject({ status: 'self_excluded', kycLevel: 3 });
      await status(8, 'active', null, at(0));
      expect((await read()).status).toBe('self_excluded');
    });
    it('within a minute the number decides: the time is that of the start of a transaction, which may have waited', async () => {
      await status(10, 'self_excluded', '2030-01-01T00:00:00.000Z', at(-59_000));
      expect((await read()).status).toBe('self_excluded');
      await status(8, 'active', null, at(0));
      expect((await read()).status).toBe('self_excluded');
      await kyc(10, 5, at(-59_000));
      await kyc(8, 1, at(0));
      expect((await read()).kycLevel).toBe(5);
    });
    it('an older event by both is skipped, a newer one by both is applied', async () => {
      await status(8, 'active', null, at(-HOUR));
      expect((await read()).status).toBe('blocked');
      await status(10, 'active', null, at(HOUR));
      expect((await read()).status).toBe('active');
    });
    it('after the operator has cleared the number, a new count is accepted', async () => {
      await db.pool.query('update player_eligibility set status_seq = 0, status_at = null, kyc_seq = 0, kyc_at = null where player_id = $1', [p]);
      await status(3, 'self_excluded', '2030-01-01T00:00:00.000Z', at(HOUR));
      expect((await read()).status).toBe('self_excluded');
    });
  });

  it('a self-exclusion that arrives before the registration is kept, and the player is refused until then', async () => {
    await status(2, 'self_excluded', '2030-01-01T00:00:00.000Z');
    await expect(read()).rejects.toMatchObject({ detail: { cause: 'player_unknown' } });
    await created(1);
    expect(await read()).toMatchObject({ status: 'self_excluded', selfExcludedUntil: new Date('2030-01-01T00:00:00Z') });
  });

  it('a stored date beyond the range of JavaScript counts as for ever', async () => {
    await created();
    await db.pool.query(`update player_eligibility set self_excluded_until = 'infinity' where player_id = $1`, [p]);
    expect((await read()).selfExcludedUntil! > new Date('9999-01-01T00:00:00Z')).toBe(true);
  });
});

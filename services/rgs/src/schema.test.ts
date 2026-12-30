import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { consumerMigrations } from '@gp/consumer';
import { createTestDatabase, withTx, type TestDatabase } from '@gp/db';
import { outboxMigrations } from '@gp/outbox';
import { appendRoundEvent, readRoundEvents, verifyChain } from './chain';
import { rgsMigrations } from './migrations';

let db: TestDatabase;
beforeAll(async () => {
  db = await createTestDatabase('rgs_schema', [outboxMigrations, consumerMigrations, rgsMigrations]);
  await db.pool.query(`insert into game_configs values ('std', 1, 'g', '1.0.0', '{}', repeat('a', 64), '{}', now(), 'ops', now())`);
  await db.pool.query(`insert into tables (table_id, game_id, config_key, mode, draw_mode, status, betting_window_ms, cadence_ms, draw_deadline_ms, created_at) values
    ('live', 'g', 'std', 'live', 'standard', 'open', 1000, 2000, 1000, now()), ('solo', 'g', 'std', 'instant', 'fair', 'open', 1000, null, 1000, now())`);
});
afterAll(async () => { await db?.drop(); });

let n = 0;
const q = (sql: string, params: unknown[] = []) => db.pool.query(sql, params);
const refused = (sql: string, params: unknown[] = []) => expect(q(sql, params), sql).rejects.toMatchObject({ code: '55000' });
const newRound = async (): Promise<string> => {
  const id = `r${++n}`;
  await q(`insert into rounds (round_id, table_id, sequence, mode, draw_mode, game_id, game_version, rules_version, config_key, config_version, draw_plan, state, opened_at, closes_at, draw_deadline_ms)
    values ($1, 'live', $2, 'live', 'standard', 'g', '1.0.0', 'r', 'std', 1, '[]', 'OPEN', now(), now() + interval '1 s', 1000)`, [id, n]);
  return id;
};
const newSolo = async (): Promise<string> => {
  const id = `s${++n}`;
  await q(`insert into rounds (round_id, table_id, sequence, mode, draw_mode, game_id, game_version, rules_version, config_key, config_version, draw_plan, state, opened_at, closes_at, draw_deadline_ms, player_id, round_key, commitment)
    values ($1, 'solo', $2, 'instant', 'fair', 'g', '1.0.0', 'r', 'std', 1, '[]', 'OPEN', now(), now() + interval '1 s', 1000, 'p', $1, repeat('c', 64))`, [id, n]);
  return id;
};
const newBet = async (round: string): Promise<string> => {
  const id = `b${++n}`;
  await q(`insert into bets (bet_id, round_id, player_id, bet_key, request_hash, currency, amount, bet_type, position, selection, max_payout, state, last_attempt_at, created_at)
    values ($1, $2, 'p', $1, 'h', 'USD', 5, 'red', 'red', '{}', 10, 'PENDING', now(), now())`, [id, round]);
  return id;
};
const accept = (bet: string) => q(`update bets set state = 'ACCEPTED', accepted_at = now() where bet_id = $1`, [bet]);
const lock = (round: string) => q(`update rounds set state = 'LOCKED', locked_at = now(), draw_deadline_at = now() where round_id = $1`, [round]);
const drawing = async (round: string) => { await lock(round); await q(`update rounds set state = 'DRAWING' where round_id = $1`, [round]); };
const draw = (round: string, idx = 0) => q(`insert into round_draws values ($1, $2::int, 'spin', $2::int, 'standard', $1 || '-' || $2::int, 1, '5', now())`, [round, idx]);
const RESOLVE = `update rounds set state = 'RESOLVED', outcome = '{"n":5}', outcome_hash = repeat('b', 64), resolved_at = now() where round_id = $1`;
const resolved = async (round: string, bet?: string) => {
  await drawing(round);
  await draw(round);
  if (bet) await q('update bets set payout = 10 where bet_id = $1', [bet]);
  await q(RESOLVE, [round]);
};

describe('append-only tables', () => {
  it.each(['game_configs', 'operator_actions', 'round_draws', 'round_events'])('%s cannot be updated, deleted or truncated', async (table) => {
    const r = await newRound();
    await drawing(r); await draw(r);
    await q(`insert into operator_actions (at, actor, action, target, detail) values (now(), 'a', 'b', 'c', '{}')`);
    await withTx(db.pool, (c) => appendRoundEvent(c, r, 'x', {}, new Date()));
    const column = { game_configs: 'game_id', operator_actions: 'actor', round_draws: 'purpose', round_events: 'type' }[table];
    await refused(`update ${table} set ${column} = 'other'`);
    await refused(`delete from ${table}`);
    await refused(`truncate ${table} cascade`);
  });
  it.each(['rounds', 'bets'])('%s cannot be deleted or truncated', async (table) => {
    await newBet(await newRound());
    await refused(`delete from ${table}`);
    await refused(`truncate ${table} cascade`);
  });
});

describe('rounds', () => {
  it('only the listed transitions exist', async () => {
    const states = ['OPEN', 'LOCKED', 'DRAWING', 'RESOLVED', 'SETTLING', 'SETTLED', 'VOIDED'];
    const legal = new Set(['OPEN>LOCKED', 'OPEN>VOIDED', 'LOCKED>DRAWING', 'LOCKED>VOIDED', 'DRAWING>RESOLVED', 'DRAWING>VOIDED', 'RESOLVED>SETTLING', 'SETTLING>SETTLED']);
    const reach: Record<string, (r: string) => Promise<unknown>> = {
      OPEN: async () => undefined, LOCKED: lock, DRAWING: async (r) => { await drawing(r); }, RESOLVED: (r) => resolved(r),
      SETTLING: async (r) => { await resolved(r); await q(`update rounds set state = 'SETTLING' where round_id = $1`, [r]); },
      SETTLED: async (r) => { await resolved(r); await q(`update rounds set state = 'SETTLING' where round_id = $1`, [r]); await q(`update rounds set state = 'SETTLED', finished_at = now() where round_id = $1`, [r]); },
      VOIDED: (r) => q(`update rounds set state = 'VOIDED', void_reason = 'operator' where round_id = $1`, [r]),
    };
    for (const from of states) for (const to of states) {
      if (from === to || legal.has(`${from}>${to}`)) continue;
      const r = await newRound();
      await reach[from]!(r);
      await refused(`update rounds set state = '${to}' where round_id = $1`, [r]);
    }
  });

  it('what a round is played with is frozen from the start', async () => {
    const r = await newSolo();
    for (const change of [`game_id = 'x'`, `game_version = '2.0.0'`, `rules_version = 'x'`, `config_version = 2`, `config_key = 'x'`, `draw_plan = '[1]'`, `commitment = repeat('d', 64)`, `closes_at = closes_at + interval '1 s'`,
      `opened_at = now()`, `player_id = 'q'`, `round_key = 'q'`, `sequence = 99999`, `table_id = 'live'`, `draw_deadline_ms = 5`]) await refused(`update rounds set ${change} where round_id = $1`, [r]);
  });

  it('results, seeds and times are written once', async () => {
    const r = await newSolo();
    await q(`update rounds set client_seed = 'mine', state = 'LOCKED', locked_at = now(), draw_deadline_at = now() where round_id = $1`, [r]);
    await q(`update rounds set state = 'DRAWING' where round_id = $1`, [r]);
    await draw(r);
    await q(RESOLVE, [r]);
    await q(`update rounds set server_seed = repeat('e', 64) where round_id = $1`, [r]);
    for (const change of [`client_seed = 'yours'`, `client_seed = null`, `server_seed = repeat('f', 64)`, `outcome = '{"n":6}'`, `outcome_hash = repeat('c', 64)`, `resolved_at = now() + interval '1 s'`, `locked_at = now() + interval '1 s'`,
      `draw_deadline_at = now() + interval '1 s'`]) await refused(`update rounds set ${change} where round_id = $1`, [r]);
    const late = await newSolo();
    await lock(late);
    await refused(`update rounds set client_seed = 'late' where round_id = $1`, [late]);
  });

  it('a drawn round cannot be voided, and a round without draws has no result', async () => {
    const a = await newRound();
    await drawing(a);
    await refused(RESOLVE, [a]);
    await draw(a);
    await refused(`update rounds set state = 'VOIDED', void_reason = 'draw_timeout' where round_id = $1`, [a]);
    await q(RESOLVE, [a]);
  });

  it('the first request for the draws is recorded once, and only while drawing', async () => {
    const r = await newRound();
    await refused('update rounds set draw_requested_at = now() where round_id = $1', [r]);
    await drawing(r);
    await q('update rounds set draw_requested_at = now() where round_id = $1', [r]);
    for (const v of ['null', `now() + interval '1 s'`]) await refused(`update rounds set draw_requested_at = ${v} where round_id = $1`, [r]);
  });

  it('there is one draw per place in the plan, and only while drawing', async () => {
    const r = await newRound();
    await refused(`insert into round_draws values ($1, 0, 'spin', 0, 'standard', 'early', 1, '5', now())`, [r]);
    await drawing(r);
    await draw(r);
    await expect(q(`insert into round_draws values ($1, 0, 'other', 0, 'standard', 'other-id', 1, '6', now())`, [r])).rejects.toMatchObject({ code: '23505' });
    await expect(q(`insert into round_draws values ($1, 1, 'spin', 0, 'standard', 'other-id', 1, '6', now())`, [r])).rejects.toMatchObject({ code: '23505' });
  });

  it('is not resolved without a payout for every accepted bet, and not finished with an open bet', async () => {
    const r = await newRound();
    const b = await newBet(r);
    await accept(b);
    await drawing(r); await draw(r);
    await refused(RESOLVE, [r]);
    await q('update bets set payout = 0 where bet_id = $1', [b]);
    await q(RESOLVE, [r]);
    await q(`update rounds set state = 'SETTLING' where round_id = $1`, [r]);
    await refused(`update rounds set state = 'SETTLED', finished_at = now() where round_id = $1`, [r]);
    await q(`update bets set state = 'SETTLED', closed_at = now() where bet_id = $1`, [b]);
    await q(`update rounds set state = 'SETTLED', finished_at = now() where round_id = $1`, [r]);
    await refused(`update rounds set finished_at = now() + interval '1 s' where round_id = $1`, [r]);
  });
});

describe('bets', () => {
  it('enter only an open round', async () => {
    const r = await newRound();
    await lock(r);
    await expect(newBet(r)).rejects.toMatchObject({ code: '55000' });
  });
  it('are frozen, and so are their results', async () => {
    const r = await newRound();
    const b = await newBet(r);
    for (const change of [`amount = 6`, `player_id = 'q'`, `currency = 'EUR'`, `selection = '{"a":1}'`, `position = 'black'`, `bet_type = 'black'`, `max_payout = 11`, `bet_key = 'x'`, `request_hash = 'x'`]) await refused(`update bets set ${change} where bet_id = $1`, [b]);
    await accept(b);
    await refused(`update bets set payout = 10 where bet_id = $1`, [b]); // not before the draw
    await resolved(r, b);
    await refused(`update bets set payout = 9 where bet_id = $1`, [b]);
    await refused(`update bets set accepted_at = now() + interval '1 s' where bet_id = $1`, [b]);
  });
  it('are refused with one answer, given together with the refusal', async () => {
    const r = await newRound();
    const [a, b, c] = [await newBet(r), await newBet(r), await newBet(r)];
    const refusal = `'{"code":"X"}'`;
    await refused(`update bets set refusal = ${refusal} where bet_id = $1`, [a]);
    await accept(a);
    await refused(`update bets set refusal = ${refusal} where bet_id = $1`, [a]);
    await refused(`update bets set state = 'REJECTED', closed_at = now() where bet_id = $1`, [b]);
    await refused(`update bets set state = 'CANCELLING' where bet_id = $1`, [b]);
    await q(`update bets set state = 'REJECTED', closed_at = now(), refusal = ${refusal} where bet_id = $1`, [b]);
    await q(`update bets set state = 'CANCELLING', refusal = ${refusal} where bet_id = $1`, [c]);
    for (const [bet, v] of [[b, `'{"code":"Y"}'`], [b, 'null'], [c, `'{"code":"Y"}'`]]) await refused(`update bets set refusal = ${v} where bet_id = $1`, [bet]);
    await q(`update bets set state = 'CANCELLED', closed_at = now() where bet_id = $1`, [c]);
  });
  it('are paid at most their worst case', async () => {
    const r = await newRound();
    const b = await newBet(r);
    await accept(b);
    await drawing(r);
    await expect(q('update bets set payout = 11 where bet_id = $1', [b])).rejects.toMatchObject({ code: '23514' });
  });
  it('only the listed transitions exist, each in its state of the round', async () => {
    const r = await newRound();
    const b = await newBet(r);
    for (const s of ['SETTLED', 'VOIDED', 'CANCELLED']) await refused(`update bets set state = $2, closed_at = now(), accepted_at = now(), payout = null where bet_id = $1`, [b, s]);
    await accept(b);
    for (const s of ['PENDING', 'REJECTED', 'CANCELLING', 'CANCELLED', 'SETTLED', 'VOIDED']) await refused(`update bets set state = $2, closed_at = now() where bet_id = $1`, [b, s]);
    const late = await newBet(r);
    await lock(r);
    await refused(`update bets set state = 'ACCEPTED', accepted_at = now() where bet_id = $1`, [late]);
  });
});

describe('the exposure of a round', () => {
  const set = (r: string, liability: number) => q(`insert into round_exposure values ($1, 'USD', $2) on conflict (round_id, currency) do update set liability = excluded.liability`, [r, liability]);
  it('is never less than the worst case of the bets that take part or still may, whoever writes it', async () => {
    const r = await newRound();
    const [a, b] = [await newBet(r), await newBet(r)]; // 10 each
    await refused(`insert into round_exposure values ($1, 'USD', 19)`, [r]);
    await set(r, 20);
    await refused(`update round_exposure set liability = 19 where round_id = $1`, [r]);
    await accept(a);
    await refused(`update round_exposure set liability = 19 where round_id = $1`, [r]);
    await q(`update bets set state = 'REJECTED', closed_at = now(), refusal = '{}' where bet_id = $1`, [b]);
    await set(r, 10);
    await refused(`update round_exposure set liability = 9 where round_id = $1`, [r]);
    await set(r, 500);
  });
  it('cannot be moved, deleted or emptied', async () => {
    const r = await newRound();
    await set(r, 20);
    const other = await newRound();
    await refused(`update round_exposure set currency = 'EUR' where round_id = $1`, [r]);
    await refused(`update round_exposure set round_id = $2 where round_id = $1`, [r, other]);
    await refused('delete from round_exposure where round_id = $1', [r]);
    await refused('truncate round_exposure');
  });
});

describe('the chain of a round', () => {
  const append = (r: string, type: string, data: Record<string, unknown>, at = new Date('2026-01-01T00:00:00.123Z')) => withTx(db.pool, (c) => appendRoundEvent(c, r, type, data as never, at));
  const problems = async (r: string) => {
    const { rows: [head] } = await q('select events_count, events_hash from rounds where round_id = $1', [r]);
    return verifyChain(r, await readRoundEvents(db.pool, r), { count: head.events_count, hash: head.events_hash });
  };
  const filled = async () => { const r = await newRound(); for (let i = 0; i < 4; i++) await append(r, `t${i}`, { i, text: 'ü', nested: { b: 1, a: [true, null] } }); return r; };
  const asOwner = async (sql: string, params: unknown[]) => { await q('alter table round_events disable trigger user'); try { await q(sql, params); } finally { await q('alter table round_events enable trigger user'); } };

  it('is intact as written, also when empty', async () => {
    expect(await problems(await filled())).toEqual([]);
    expect(await problems(await newRound())).toEqual([]);
    const events = await readRoundEvents(db.pool, await filled());
    expect(events.map((e) => [e.seq, e.type])).toEqual([[1, 't0'], [2, 't1'], [3, 't2'], [4, 't3']]);
  });
  it('numbers events of concurrent writers without gaps', async () => {
    const r = await newRound();
    await Promise.all(Array.from({ length: 20 }, (_, i) => append(r, 'x', { i })));
    expect(await problems(r)).toEqual([]);
    expect(await readRoundEvents(db.pool, r)).toHaveLength(20);
  });
  it.each<[string, string]>([
    ['changed data', `update round_events set data = '{"i":9}' where round_id = $1 and seq = 2`], ['a changed type', `update round_events set type = 'x' where round_id = $1 and seq = 2`],
    ['a changed time', `update round_events set at = at + interval '1 ms' where round_id = $1 and seq = 2`], ['a removed event', 'delete from round_events where round_id = $1 and seq = 2'],
    ['a cut-off end', 'delete from round_events where round_id = $1 and seq = 4'], ['a removed beginning', 'delete from round_events where round_id = $1 and seq = 1'], ['everything removed', 'delete from round_events where round_id = $1'],
    ['two events swapped', 'update round_events set seq = case seq when 2 then 3 else 2 end where round_id = $1 and seq in (2, 3)'],
  ])('shows %s', async (_what, sql) => {
    const r = await filled();
    if (sql.includes('case seq')) { // a unique key is checked row by row
      await asOwner('update round_events set seq = 100 where round_id = $1 and seq = 2', [r]);
      await asOwner('update round_events set seq = 2 where round_id = $1 and seq = 3', [r]);
      await asOwner('update round_events set seq = 3 where round_id = $1 and seq = 100', [r]);
    } else await asOwner(sql, [r]);
    expect((await problems(r)).length).toBeGreaterThan(0);
  });
  it('shows an event that was rewritten with a hash of its own that is right', async () => {
    const r = await filled();
    const { fingerprint } = await import('@gp/idempotency');
    const [, second] = await readRoundEvents(db.pool, r);
    const forged = { roundId: r, seq: 2, type: second!.type, data: { i: 9 }, at: second!.at.toISOString(), prevHash: second!.prevHash };
    await asOwner(`update round_events set data = '{"i":9}', hash = $2 where round_id = $1 and seq = 2`, [r, fingerprint(forged)]);
    expect(await problems(r), 'the event itself is sound; only the link to it is broken').toEqual(['event 3 does not follow the one before it']);
  });
  it('an event of another round does not fit, and the head cannot go back', async () => {
    const a = await filled();
    const { rows: [head] } = await q('select events_count, events_hash from rounds where round_id = $1', [a]);
    expect(verifyChain('other', await readRoundEvents(db.pool, a), { count: head.events_count, hash: head.events_hash }).length).toBeGreaterThan(0);
    await refused('update rounds set events_count = 3 where round_id = $1', [a]);
    await refused(`update rounds set events_hash = repeat('1', 64) where round_id = $1`, [a]);
  });
  it('refuses data that would not come back as it was written', async () => {
    const r = await newRound();
    for (const bad of [{ a: 1n }, { a: undefined, b: new Date() }, { a: NaN }]) await expect(append(r, 'x', bad)).rejects.toThrow();
    await expect(append('no-such-round', 'x', {})).rejects.toThrow('unknown round');
    expect(await problems(r)).toEqual([]);
  });
});

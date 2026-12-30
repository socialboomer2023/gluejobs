import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { consumerMigrations } from '@gp/consumer';
import { createTestDatabase, type TestDatabase } from '@gp/db';
import { outboxMigrations } from '@gp/outbox';
import { rgsMigrations } from './migrations';

let db: TestDatabase;
beforeAll(async () => {
  db = await createTestDatabase('rgs_schema6', [outboxMigrations, consumerMigrations, rgsMigrations]);
  await db.pool.query(`insert into game_configs values ('std', 1, 'g', '1.0.0', '{}', repeat('a', 64), '{}', now(), 'ops', now()), ('std', 2, 'g', '1.0.0', '{}', repeat('a', 64), '{}', now(), 'ops', now())`);
  await db.pool.query(`insert into tables (table_id, game_id, config_key, mode, draw_mode, status, betting_window_ms, cadence_ms, draw_deadline_ms, created_at, decision_ms) values ('live', 'g', 'std', 'live', 'standard', 'open', 1000, 2000, 1000, now(), 1000), ('other', 'g', 'std', 'live', 'standard', 'open', 1000, 2000, 1000, now(), 1000)`);
});
afterAll(async () => { await db?.drop(); });

let n = 0;
const C = 'c'.repeat(64);
const q = (sql: string, params: unknown[] = []) => db.pool.query(sql, params);
const refused = (sql: string, params: unknown[] = [], code = '55000') => expect(q(sql, params), sql).rejects.toMatchObject({ code });
interface New { shoe?: string | null; start?: number; commitment?: string | null; table?: string; version?: number }
const insertRound = async ({ shoe, start = 0, commitment = null, table = 'live', version = 1 }: New = {}): Promise<string> => {
  const id = `r${++n}`;
  await q(`insert into rounds (round_id, table_id, sequence, mode, draw_mode, game_id, game_version, rules_version, config_key, config_version, draw_plan, state, opened_at, closes_at, draw_deadline_ms, decision_ms, stake_wait_ms, shoe_round_id, shoe_start, shoe_commitment)
    values ($1, $2, $3, 'live', 'standard', 'g', '1.0.0', 'r', 'std', $4, '[]', 'OPEN', now(), now() + interval '1 s', 1000, 1000, 100, $5, $6, $7)`, [id, table, n, version, shoe === undefined ? id : shoe, start, commitment]);
  return id;
};
const insertBet = async (round: string, o: { seat?: number | null; parent?: string | null; exposure?: number | null; player?: string } = {}): Promise<string> => {
  const id = `b${++n}`;
  await q(`insert into bets (bet_id, round_id, player_id, bet_key, request_hash, currency, amount, bet_type, position, selection, max_payout, state, last_attempt_at, created_at, seat, parent_bet_id, exposure)
    values ($1, $2, $3, $1, 'h', 'USD', 10, 'main', 'seat', '{}', 25, 'PENDING', now(), now(), $4, $5, $6)`, [id, round, o.player ?? 'p', o.seat === undefined ? 0 : o.seat, o.parent ?? null, o.exposure === undefined ? (o.parent ? 0 : 100) : o.exposure]);
  return id;
};
const accept = (bet: string) => q(`update bets set state = 'ACCEPTED', accepted_at = now() where bet_id = $1`, [bet]);
const to = (round: string, state: string, more = '') => q(`update rounds set state = '${state}' ${more} where round_id = $1`, [round]);
const dealing = async (r: string) => { await to(r, 'LOCKED', ', locked_at = now(), draw_deadline_at = now()'); await to(r, 'DEALING'); };
const draw = (r: string) => q(`insert into round_draws values ($1, 0, 'shoe', 0, 'standard', $1, 1, '5', now())`, [r]);
const DEALT = `, dealt_at = now(), shoe_commitment = '${C}'`;
const RESULT = `, outcome = '{}', outcome_hash = repeat('b', 64), resolved_at = now()`;
const playing = async (r: string) => { await dealing(r); await draw(r); await to(r, 'PLAYING', DEALT); };
const action = (round: string, o: Partial<{ seq: number; seat: number; turn: number; prev: string; bet: string | null; id: string; auto: boolean; requested: string }> = {}) => {
  const a = { seq: 1, seat: 0, turn: 0, prev: '0'.repeat(64), bet: null, id: `a${++n}`, auto: false, requested: 'now()', ...o };
  return [`insert into round_actions values ($1, $2, $3, $4, 0, 'hit', $5, $6, $7, ${a.requested}, now(), 's', $8, $9)`, [round, a.seq, a.seat, a.turn, a.id, a.auto, a.bet, a.prev, `h${a.seq}`]] as [string, unknown[]];
};
const counted = (r: string, seq = 1) => q(`update rounds set actions_count = $2, actions_hash = $3 where round_id = $1`, [r, seq, `h${seq}`]);
/** Played and resolved, with the shoe used up to `end`. */
const resolved = async (r: string, end = 8) => {
  const b = await insertBet(r); await accept(b); await playing(r);
  await to(r, 'DEALER', ', played_at = now()');
  await q('update bets set payout = 20 where bet_id = $1', [b]);
  await to(r, 'RESOLVED', `${RESULT}, shoe_end = ${end}`);
  return b;
};

describe('the way of a round with decisions', () => {
  it('has no other steps than those listed', async () => {
    const states = ['LOCKED', 'DRAWING', 'DEALING', 'PLAYING', 'DEALER', 'RESOLVED', 'SETTLING', 'SETTLED', 'VOIDED'];
    const r = await insertRound(); await playing(r);
    for (const s of states.filter((x) => x !== 'PLAYING' && x !== 'DEALER')) await refused(`update rounds set state = '${s}' where round_id = $1`, [r]);
    const early = await insertRound();
    await q(`update rounds set state = 'LOCKED', locked_at = now(), draw_deadline_at = now() where round_id = $1`, [early]);
    await refused(`update rounds set state = 'DRAWING' where round_id = $1`, [early], '23514');
    for (const s of ['PLAYING', 'DEALER', 'RESOLVED']) await refused(`update rounds set state = '${s}' where round_id = $1`, [early]);
  });
  it('cards need draws, a commitment and a time', async () => {
    const r = await insertRound(); await dealing(r);
    await refused(`update rounds set state = 'PLAYING' ${DEALT} where round_id = $1`, [r]);
    await draw(r);
    await refused(`update rounds set state = 'PLAYING', dealt_at = now() where round_id = $1`, [r], '23514');
    await refused(`update rounds set state = 'PLAYING', shoe_commitment = '${C}' where round_id = $1`, [r], '23514');
    await to(r, 'PLAYING', DEALT);
    for (const set of ["dealt_at = now() + interval '1 s'", `shoe_commitment = '${'d'.repeat(64)}'`, 'shoe_start = 1', 'decision_ms = 5', 'stake_wait_ms = 5']) await refused(`update rounds set ${set} where round_id = $1`, [r]);
  });
  it('is not over while a stake is being taken', async () => {
    const r = await insertRound(); const b = await insertBet(r); await accept(b); await playing(r);
    const extra = await insertBet(r, { parent: b });
    await refused(`update rounds set state = 'DEALER', played_at = now() where round_id = $1`, [r]);
    await accept(extra);
    await to(r, 'DEALER', ', played_at = now()');
    await refused(`update rounds set state = 'RESOLVED' ${RESULT}, shoe_end = 5 where round_id = $1`, [r]); // no payouts
    await refused(`update rounds set state = 'VOIDED', void_reason = 'operator' where round_id = $1`, [r]);
  });
  it('without bets it is voided, with bets not for that reason', async () => {
    const empty = await insertRound(); await to(empty, 'LOCKED', ', locked_at = now(), draw_deadline_at = now()'); await to(empty, 'VOIDED', `, void_reason = 'no_bets'`);
    const r = await insertRound(); await accept(await insertBet(r));
    await refused(`update rounds set state = 'VOIDED', void_reason = 'no_bets' where round_id = $1`, [r]);
  });
  it('a game without decisions has none of it', async () => {
    const id = `r${++n}`;
    await q(`insert into rounds (round_id, table_id, sequence, mode, draw_mode, game_id, game_version, rules_version, config_key, config_version, draw_plan, state, opened_at, closes_at, draw_deadline_ms)
      values ($1, 'live', $2, 'live', 'standard', 'g', '1.0.0', 'r', 'std', 1, '[]', 'OPEN', now(), now() + interval '1 s', 1000)`, [id, n]);
    await to(id, 'LOCKED', ', locked_at = now(), draw_deadline_at = now()');
    await refused(`update rounds set state = 'DEALING' where round_id = $1`, [id], '23514');
    await refused(`update rounds set dealt_at = now() where round_id = $1`, [id], '23514');
    await refused(`update rounds set decision_ms = 5 where round_id = $1`, [id]);
  });
});

describe('a shoe', () => {
  it('serves the next round from where the last one ended, with its commitment', async () => {
    const table = 'other';
    const first = await insertRound({ table }); await resolved(first, 8);
    const next = { shoe: first, start: 8, commitment: C, table };
    await expect(insertRound({ ...next, start: 7 })).rejects.toThrow('where the round before it has ended');
    await expect(insertRound({ ...next, start: 9 })).rejects.toThrow('where the round before it has ended');
    await expect(insertRound({ ...next, commitment: 'd'.repeat(64) })).rejects.toThrow('where the round before it has ended');
    await expect(insertRound({ ...next, commitment: null })).rejects.toThrow('committed to before betting');
    await expect(insertRound({ ...next, version: 2 })).rejects.toThrow('where the round before it has ended');
    await expect(insertRound({ ...next, table: 'live' })).rejects.toThrow('where the round before it has ended');
    const second = await insertRound(next);
    await refused(`update rounds set shoe_finished_at = now() where round_id = $1`, [first]); // in use
    await refused(`update rounds set state = 'VOIDED', void_reason = 'operator' where round_id = $1`, [second]);
    await dealing(second);
    await refused(`insert into round_draws values ($1, 0, 'shoe', 0, 'standard', $1, 1, '5', now())`, [second]);
    await q(`update rounds set state = 'VOIDED', void_reason = 'no_bets' where round_id = $1`, [second]);
    const third = await insertRound(next); // where the voided one would have begun
    await accept(await insertBet(third)); await dealing(third); await to(third, 'DEALER', ', dealt_at = now(), played_at = now()');
    await q('update bets set payout = 0 where round_id = $1', [third]);
    await refused(`update rounds set state = 'RESOLVED' ${RESULT}, shoe_end = 8 where round_id = $1`, [third], '23514');
    await to(third, 'RESOLVED', `${RESULT}, shoe_end = 16`);
    await refused(`update rounds set shoe_finished_at = now() where round_id = $1`, [third]); // it is not its shoe
    await q('update rounds set shoe_finished_at = now() where round_id = $1', [first]);
    await refused(`update rounds set shoe_finished_at = null where round_id = $1`, [first]);
    await expect(insertRound({ ...next, start: 16 })).rejects.toThrow('where the round before it has ended');
  });
  it('that is new has no commitment yet', async () => {
    await expect(insertRound({ commitment: C })).rejects.toThrow('unknown');
    await expect(insertRound({ start: 5 })).rejects.toThrow('unknown');
  });
});

describe('the log of the actions', () => {
  it('only grows, action after action, while the round is played', async () => {
    const r = await insertRound(); const b = await insertBet(r); await accept(b);
    await refused(...action(r));
    await playing(r);
    await refused(...action(r, { seq: 2 }));
    await refused(...action(r, { prev: 'x' }));
    await refused(...action(r, { seat: 1 }));
    await q(...action(r));
    await refused(...action(r, { seq: 2, turn: 1, prev: 'h1' })); // the round does not know the first one yet
    await refused(`update rounds set actions_count = 1, actions_hash = 'other' where round_id = $1`, [r]);
    await refused(`update rounds set actions_count = 2, actions_hash = 'h1' where round_id = $1`, [r]);
    await counted(r);
    await refused(`update rounds set actions_count = 0, actions_hash = repeat('0', 64) where round_id = $1`, [r]);
    await refused(...action(r, { seq: 2, turn: 0, prev: 'h1' }), '23505'); // the same turn twice
    await q(...action(r, { seq: 2, turn: 1, prev: 'h1', id: 'same' })); await counted(r, 2);
    await refused(...action(r, { seq: 3, turn: 2, prev: 'h2', id: 'same' }), '23505');
    for (const sql of [`update round_actions set action = 'stand'`, 'delete from round_actions', 'truncate round_actions']) await refused(sql);
    await to(r, 'DEALER', ', played_at = now()');
    await refused(...action(r, { seq: 3, turn: 2, prev: 'h2' }));
  });
  it('tells automatic actions from others, and takes only accepted stakes', async () => {
    const r = await insertRound(); const b = await insertBet(r); await accept(b); await playing(r);
    await refused(...action(r, { auto: true }), '23514');
    await refused(...action(r, { id: '#1' }), '23514');
    await refused(...action(r, { requested: "now() + interval '1 s'" }), '23514');
    await refused(...action(r, { bet: b }));
    const extra = await insertBet(r, { parent: b });
    await refused(...action(r, { bet: extra }));
    await accept(extra);
    await q(...action(r, { bet: extra })); await counted(r);
    await refused(...action(r, { seq: 2, turn: 1, prev: 'h1', bet: extra }), '23505');
  });
});

describe('stakes', () => {
  it('one per seat, unless it was refused', async () => {
    const r = await insertRound();
    const b = await insertBet(r);
    await expect(insertBet(r)).rejects.toMatchObject({ code: '23505' });
    await insertBet(r, { seat: 1 });
    await q(`update bets set state = 'REJECTED', refusal = '{}', closed_at = now() where bet_id = $1`, [b]);
    await insertBet(r);
  });
  it('a further one belongs to an accepted bet of the player, in a round that is played', async () => {
    const r = await insertRound(); const b = await insertBet(r); await accept(b); const pending = await insertBet(r, { seat: 1 });
    await expect(insertBet(r, { parent: b })).rejects.toMatchObject({ code: '55000' });
    await q(`update bets set state = 'CANCELLING', refusal = '{}' where bet_id = $1`, [pending]);
    await playing(r);
    await expect(insertBet(r)).rejects.toMatchObject({ code: '55000' });
    await expect(insertBet(r, { parent: b, player: 'someone' })).rejects.toMatchObject({ code: '55000' });
    await expect(insertBet(r, { parent: b, seat: 1 })).rejects.toMatchObject({ code: '55000' });
    await expect(insertBet(r, { parent: pending, seat: 1 })).rejects.toMatchObject({ code: '55000' });
    await expect(insertBet(r, { parent: b, exposure: 5 })).rejects.toMatchObject({ code: '23514' });
    const extra = await insertBet(r, { parent: b });
    await expect(insertBet(r, { parent: b }), 'one at a time').rejects.toMatchObject({ code: '23505' });
    await expect(insertBet(r, { parent: extra })).rejects.toMatchObject({ code: '55000' });
    for (const set of ['parent_bet_id = null', 'seat = 2', 'exposure = null']) await refused(`update bets set ${set} where bet_id = $1`, [extra]);
    await accept(extra);
    await refused('update bets set payout = 5 where bet_id = $1', [extra]);
  });
  it('the exposure is never below what the seats can cost', async () => {
    const r = await insertRound(); await insertBet(r);
    await refused(`insert into round_exposure values ($1, 'USD', 99)`, [r]);
    await q(`insert into round_exposure values ($1, 'USD', 100)`, [r]);
  });
});

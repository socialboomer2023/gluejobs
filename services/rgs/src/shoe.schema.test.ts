import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { consumerMigrations } from '@gp/consumer';
import { createTestDatabase, type TestDatabase } from '@gp/db';
import { outboxMigrations } from '@gp/outbox';
import { rgsMigrations } from './migrations';

/** What the database itself refuses of rounds that share a shoe and have no decisions. */
let db: TestDatabase;
beforeAll(async () => {
  db = await createTestDatabase('rgs_schema7', [outboxMigrations, consumerMigrations, rgsMigrations]);
  await db.pool.query(`insert into game_configs select 'std', v, 'g', '1.0.0', '{}', repeat('a', 64), '{}', now(), 'ops', now() from generate_series(1, 2) v`);
  await db.pool.query(`insert into tables (table_id, game_id, config_key, mode, draw_mode, status, betting_window_ms, cadence_ms, draw_deadline_ms, created_at)
    values ('a', 'g', 'std', 'live', 'standard', 'open', 1000, 2000, 1000, now()), ('b', 'g', 'std', 'live', 'standard', 'open', 1000, 2000, 1000, now())`);
});
afterAll(async () => { await db?.drop(); });

let n = 0;
const C = 'c'.repeat(64);
const q = (sql: string, params: unknown[] = []) => db.pool.query(sql, params);
const refused = (sql: string, params: unknown[] = [], code = '55000') => expect(q(sql, params), sql).rejects.toMatchObject({ code });
interface New { shoe?: string; start?: number | null; commitment?: string | null; table?: string; version?: number; mode?: string }
/** Without `shoe`: one that prepares its own. */
const insertRound = async ({ shoe, start = 0, commitment = null, table = 'a', version = 1, mode = 'live' }: New = {}): Promise<string> => {
  const id = `r${++n}`;
  const instant = mode === 'instant';
  await q(`insert into rounds (round_id, table_id, sequence, mode, draw_mode, game_id, game_version, rules_version, config_key, config_version, draw_plan, state, opened_at, closes_at, draw_deadline_ms, shoe_round_id, shoe_start, shoe_commitment, player_id, round_key, commitment)
    values ($1, $2, $3, $4, $5, 'g', '1.0.0', 'r', 'std', $6, '[]', 'OPEN', now(), now() + interval '1 s', 1000, $7, $8, $9, $10, $10, $11)`, [id, table, n, mode, instant ? 'fair' : 'standard', version, shoe ?? id, start, commitment, instant ? 'p' : null, instant ? C : null]);
  return id;
};
const insertBet = (round: string) => q(`insert into bets (bet_id, round_id, player_id, bet_key, request_hash, currency, amount, bet_type, position, selection, max_payout, state, last_attempt_at, created_at)
  values ($1, $2, 'p', $1, 'h', 'USD', 20, 'player', 'player', '{}', 40, 'PENDING', now(), now())`, [`b${++n}`, round]);
const to = (round: string, state: string, more = '') => q(`update rounds set state = '${state}' ${more} where round_id = $1`, [round]);
const draw = (r: string) => q(`insert into round_draws values ($1, 0, 'shoe', 0, 'standard', $1, 1, '5', now())`, [r]);
const RESULT = `, outcome = '{}', outcome_hash = repeat('b', 64), resolved_at = now()`;
const drawing = async (r: string) => { await to(r, 'LOCKED', ', locked_at = now(), draw_deadline_at = now()'); await to(r, 'DRAWING'); };
const prepared = async (o: New = {}, end = 5) => { const r = await insertRound(o); await drawing(r); await draw(r); await to(r, 'RESOLVED', `${RESULT}, shoe_end = ${end}, shoe_commitment = '${C}'`); return r; };

describe('the round that prepares a shoe', () => {
  it('takes no bets, whoever tries', async () => {
    const r = await insertRound();
    await expect(insertBet(r)).rejects.toMatchObject({ code: '55000', message: expect.stringContaining('takes no bets') });
  });
  it('has a result only with a commitment and a place where the next round begins', async () => {
    const r = await insertRound(); await drawing(r);
    await refused(`update rounds set state = 'RESOLVED' ${RESULT}, shoe_end = 5, shoe_commitment = '${C}' where round_id = $1`, [r]); // no draws
    await draw(r);
    await refused(`update rounds set state = 'RESOLVED' ${RESULT}, shoe_end = 5 where round_id = $1`, [r], '23514');
    await refused(`update rounds set state = 'RESOLVED' ${RESULT}, shoe_commitment = '${C}' where round_id = $1`, [r], '23514');
    await refused(`update rounds set shoe_commitment = '${C}' where round_id = $1`, [r], '23514'); // not before the result
    await to(r, 'RESOLVED', `${RESULT}, shoe_end = 5, shoe_commitment = '${C}'`);
    for (const set of [`shoe_commitment = '${'d'.repeat(64)}'`, 'shoe_end = 6', 'shoe_start = 1', 'shoe_round_id = null, shoe_start = null']) await expect(q(`update rounds set ${set} where round_id = $1`, [r]), set).rejects.toMatchObject({ code: expect.stringMatching(/^(55000|23514)$/) });
  });
  it('can be given up while nothing is drawn', async () => {
    const r = await insertRound(); await drawing(r);
    await to(r, 'VOIDED', `, void_reason = 'draw_timeout'`);
  });
  it('has nothing of a game with decisions, and no player', async () => {
    const r = await insertRound(); await to(r, 'LOCKED', ', locked_at = now(), draw_deadline_at = now()');
    await refused(`update rounds set state = 'DEALING' where round_id = $1`, [r], '23514');
    await refused(`update rounds set dealt_at = now() where round_id = $1`, [r], '23514');
    await expect(insertRound({ mode: 'instant' })).rejects.toMatchObject({ code: '23514' });
    await expect(insertRound({ start: null })).rejects.toMatchObject({ code: expect.stringMatching(/^(55000|23514)$/) });
  });
});

describe('a round that goes on with a shoe', () => {
  it('begins where the one before has ended, with the commitment, takes bets, and can never be voided', async () => {
    const shoe = await prepared({ table: 'b' });
    const next = { shoe, start: 5, commitment: C, table: 'b' };
    for (const wrong of [{ start: 4 }, { start: 6 }, { commitment: 'd'.repeat(64) }, { version: 2 }, { table: 'a' }]) await expect(insertRound({ ...next, ...wrong }), JSON.stringify(wrong)).rejects.toThrow('where the round before it has ended');
    await expect(insertRound({ ...next, commitment: null })).rejects.toThrow('committed to before betting');
    const r = await insertRound(next);
    await insertBet(r);
    await q(`update bets set state = 'ACCEPTED', accepted_at = now() where round_id = $1`, [r]);
    for (const reason of ['operator', 'draw_timeout', 'predrawn', 'no_bets']) await refused(`update rounds set state = 'VOIDED', void_reason = '${reason}' where round_id = $1`, [r]);
    await drawing(r);
    await refused(`insert into round_draws values ($1, 0, 'shoe', 0, 'standard', $1, 1, '5', now())`, [r]);
    await refused(`update rounds set draw_requested_at = now() where round_id = $1`, [r]);
    await refused(`update rounds set shoe_finished_at = now() where round_id = $1`, [shoe]); // in use
    await refused(`update rounds set state = 'RESOLVED' ${RESULT}, shoe_end = 9 where round_id = $1`, [r]); // no payout
    await q('update bets set payout = 0 where round_id = $1', [r]);
    await refused(`update rounds set state = 'RESOLVED' ${RESULT}, shoe_end = 5 where round_id = $1`, [r], '23514');
    await refused(`update rounds set state = 'RESOLVED' ${RESULT} where round_id = $1`, [r], '23514');
    await to(r, 'RESOLVED', `${RESULT}, shoe_end = 9`);
    await q('update rounds set shoe_finished_at = now() where round_id = $1', [shoe]);
    await expect(insertRound({ ...next, start: 9 })).rejects.toThrow('where the round before it has ended');
  });
});

it('a round without a shoe is as it was', async () => {
  const id = `r${++n}`;
  const sql = (more: string, values: string) => `insert into rounds (round_id, table_id, sequence, mode, draw_mode, game_id, game_version, rules_version, config_key, config_version, draw_plan, state, opened_at, closes_at, draw_deadline_ms${more})
    values ($1, 'a', $2, 'live', 'standard', 'g', '1.0.0', 'r', 'std', 1, '[]', 'OPEN', now(), now() + interval '1 s', 1000${values})`;
  await refused(sql(', decision_ms, stake_wait_ms', ', 5, 5'), [id, n], '23514'); // decisions without a shoe
  await q(sql('', ''), [id, n]);
  await insertBet(id);
  for (const set of [`shoe_commitment = '${C}'`, 'shoe_end = 5', 'shoe_finished_at = now()']) await expect(q(`update rounds set ${set} where round_id = $1`, [id]), set).rejects.toMatchObject({ code: expect.stringMatching(/^(55000|23514)$/) });
});

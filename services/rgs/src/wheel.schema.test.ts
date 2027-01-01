import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { consumerMigrations } from '@gp/consumer';
import { createTestDatabase, type TestDatabase } from '@gp/db';
import { outboxMigrations } from '@gp/outbox';
import { rgsMigrations } from './migrations';

/** What the database itself refuses of rounds with a second stage, and of payouts that are cut. */
let db: TestDatabase;
beforeAll(async () => {
  db = await createTestDatabase('rgs_schema9', [outboxMigrations, consumerMigrations, rgsMigrations]);
  await db.pool.query(`insert into game_configs values ('std', 1, 'g', '1.0.0', '{}', repeat('a', 64), '{}', now(), 'ops', now())`);
  await db.pool.query(`insert into tables (table_id, game_id, config_key, mode, draw_mode, status, betting_window_ms, cadence_ms, draw_deadline_ms, created_at) values ('a', 'g', 'std', 'live', 'standard', 'open', 1000, 2000, 1000, now())`);
});
afterAll(async () => { await db?.drop(); });

let n = 0;
const q = (sql: string, params: unknown[] = []) => db.pool.query(sql, params);
const refused = (sql: string, params: unknown[], message: string) => expect(q(sql, params), sql).rejects.toThrow(message);
const PLAN = `'[{"a":1},{"a":2}]'`;
const STAGE = `stage = '{"results":{}}', stage_plan = '[{"b":1}]', stage_due_at = now()`;
const RESULT = `state = 'RESOLVED', outcome = '{}', outcome_hash = repeat('b', 64), resolved_at = now()`;
const set = (r: string, what: string) => q(`update rounds set ${what} where round_id = $1`, [r]);
const draw = (r: string, idx: number) => q(`insert into round_draws values ($1, $2, $3, 0, 'standard', $4, 1, '5', now())`, [r, idx, `p${idx}`, `${r}-${idx}`]);
/** With a bet, being drawn. */
async function drawing(draws = 2): Promise<string> {
  const r = `r${++n}`;
  await q(`insert into rounds (round_id, table_id, sequence, mode, draw_mode, game_id, game_version, rules_version, config_key, config_version, draw_plan, state, opened_at, closes_at, draw_deadline_ms)
    values ($1, 'a', $2, 'live', 'standard', 'g', '1.0.0', 'r', 'std', 1, ${PLAN}, 'OPEN', now(), now() + interval '1 s', 1000)`, [r, n]);
  await q(`insert into bets (bet_id, round_id, player_id, bet_key, request_hash, currency, amount, bet_type, position, selection, max_payout, state, last_attempt_at, created_at) values ($1, $2, 'p', 'k', 'h', 'USD', 20, 'x', 'x', '{}', 100, 'PENDING', now(), now())`, [`b-${r}`, r]);
  await q(`update bets set state = 'ACCEPTED', accepted_at = now() where round_id = $1`, [r]);
  await set(r, `state = 'LOCKED', locked_at = now(), draw_deadline_at = now()`);
  await set(r, `state = 'DRAWING'`);
  for (let i = 0; i < draws; i++) await draw(r, i);
  return r;
}
const bonus = async () => { const r = await drawing(); await set(r, `state = 'BONUS', ${STAGE}`); return r; };

describe('a round that goes on after its first draws', () => {
  it('needs all of them, and says what they have led to', async () => {
    const r = await drawing(1);
    await refused(`update rounds set state = 'BONUS', ${STAGE} where round_id = $1`, [r], 'the draws are not complete');
    await draw(r, 1);
    await refused(`update rounds set state = 'BONUS' where round_id = $1`, [r], 'rounds_stage_check');
    await refused(`update rounds set state = 'BONUS', stage = '{}', stage_plan = '[]' where round_id = $1`, [r], 'rounds_stage_check');
    await refused(`update rounds set ${STAGE} where round_id = $1`, [r], 'recorded once');
    await set(r, `state = 'BONUS', ${STAGE}`);
    for (const change of [`stage = '{}'`, `stage_plan = '[]'`, `stage_due_at = now() + interval '1 s'`, 'stage = null, stage_plan = null, stage_due_at = null']) await refused(`update rounds set ${change} where round_id = $1`, [r], 'recorded once');
  });
  it('is not there from the beginning, and comes from no other state', async () => {
    const values = (more: string, v: string) => `insert into rounds (round_id, table_id, sequence, mode, draw_mode, game_id, game_version, rules_version, config_key, config_version, draw_plan, state, opened_at, closes_at, draw_deadline_ms, ${more}) values ('x', 'a', 9999, 'live', 'standard', 'g', '1.0.0', 'r', 'std', 1, '[]', 'OPEN', now(), now() + interval '1 s', 1000, ${v})`;
    await refused(values('stage, stage_plan, stage_due_at', `'{}', '[]', now()`), [], 'without a result');
    await refused(values('show_ms', '5'), [], 'without a result');
  });
  it('takes only the further draws, and has a result only with all of them', async () => {
    const r = await bonus();
    await q('update bets set payout = 0 where round_id = $1', [r]);
    await refused(`update rounds set ${RESULT} where round_id = $1`, [r], 'not complete');
    await refused(`insert into round_draws values ($1, 1, 'z', 0, 'standard', 'z', 1, '5', now())`, [r], 'there already');
    await draw(r, 2);
    await refused(`update rounds set ${RESULT}, draw_plan = '[]' where round_id = $1`, [r], 'cannot change');
    await set(r, `${RESULT}, show_ms = 12`);
    await refused('update rounds set show_ms = 13 where round_id = $1', [r], 'a recorded result cannot change');
    await refused(`insert into round_draws values ($1, 3, 'z', 0, 'standard', 'z', 1, '5', now())`, [r], 'being drawn');
  });
  it('with one draw too many it has none', async () => {
    const r = await bonus();
    await q('update bets set payout = 0 where round_id = $1', [r]);
    await draw(r, 2); await draw(r, 3);
    await refused(`update rounds set ${RESULT} where round_id = $1`, [r], 'too many');
  });
  it('a round that was drawn is voided for one reason only, and by two people', async () => {
    for (const make of [bonus, drawing]) {
      const r = await make();
      for (const reason of ['operator', 'draw_timeout', 'predrawn', 'shoe_damaged']) await expect(set(r, `state = 'VOIDED', void_reason = '${reason}'`), reason).rejects.toThrow();
      await refused(`update rounds set state = 'VOIDED', void_reason = 'cannot_finish' where round_id = $1`, [r], 'two people');
      for (const [actor, action] of [['a', 'stuck_round_reported'], ['b', 'stuck_round_confirmed']]) await q(`insert into operator_actions (at, actor, action, target, detail) values (now(), $1, $2, $3, '{}')`, [actor, action, r]);
      await set(r, `state = 'VOIDED', void_reason = 'cannot_finish'`);
    }
    const none = await drawing(0);
    await refused(`update rounds set state = 'VOIDED', void_reason = 'cannot_finish' where round_id = $1`, [none], 'only a round that was drawn');
  });
});

describe('a payout that is cut', () => {
  it('says what it would have been, which is more, together with the result and never again', async () => {
    const r = await drawing();
    const bet = (what: string) => q(`update bets set ${what} where round_id = $1`, [r]);
    await expect(bet('full_payout = 50')).rejects.toThrow('the result of a bet cannot change');
    await expect(bet('payout = 50, full_payout = 50')).rejects.toThrow('bets_full_payout_check');
    await bet('payout = 50, full_payout = 51');
    for (const change of ['full_payout = 52', 'full_payout = null']) await expect(bet(change)).rejects.toThrow('the result of a bet cannot change');
  });
  it('can be fixed while the bonus is drawn, and not after the end', async () => {
    const r = await bonus();
    await q('update bets set payout = 1, full_payout = 2 where round_id = $1', [r]);
    await draw(r, 2);
    await set(r, RESULT);
    await refused('update bets set payout = 2 where round_id = $1', [r], 'the result of a bet cannot change');
  });
});

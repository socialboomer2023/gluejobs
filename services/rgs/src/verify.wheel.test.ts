import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { DrawValue } from '@gp/contracts';
import { withTx } from '@gp/db';
import { EXAMPLE_WHEEL, type Kind } from '@gp/game-money-wheel';
import { fingerprint } from '@gp/idempotency';
import { Kit, wheelConfig, wheelDraws } from '../test/kit';
import { outcomeHashOf, readRoundEvents, voidRound, type RoundRow, type Verification } from './index';

let k: Kit;
let key: string;
const TIGHT = { maxWin: '30000', limits: { default: { min: '10', max: '100' } } };
beforeAll(async () => { k = await Kit.create('rgs_vwheel'); key = await k.wheel({}, {}, TIGHT); });
afterAll(async () => { await k?.stop(); });
afterEach(async () => { await k.query(`update tables set status = 'closed' where mode = 'live'`); k.skewMs = 0; k.rng.next = []; for (const f of [k.wallet.faults, k.rng.faults]) f.down.clear(); });

const TABLES = ['rounds', 'bets', 'round_draws', 'round_events', 'game_configs', 'round_exposure'];
/** What an owner of the database could do. */
const withoutTriggers = async (work: () => Promise<unknown>) => {
  for (const t of TABLES) await k.query(`alter table ${t} disable trigger user`);
  try { await work(); } finally { for (const t of TABLES) await k.query(`alter table ${t} enable trigger user`); }
};
const asOwner = (sql: string, params: unknown[] = []) => withoutTriggers(() => k.query(sql, params));
const verify = (roundId: string) => k.service.verifier.verifyRound(roundId);
const codes = (v: Verification) => [...new Set(v.problems.map((p) => p.code))].sort();
const logOf = (roundId: string) => k.rng.log.filter((d) => d.roundId === roundId);

/** A round with a winner whose payout is cut, one who gets all, and a loser, at the state that is asked for. */
async function round(segment: Kind, o: { topSlot?: Kind; times?: number; bonus?: DrawValue[]; until?: 'BONUS' } = {}): Promise<string> {
  const { roundId } = await k.wheelTable(key);
  const [p, q, r] = [k.player(), k.player(), k.player()];
  const bets: [string, string, bigint][] = [[p!, segment, 90n], [p!, segment, 10n], [q!, segment, 10n], [r!, segment === 'number_2' ? 'number_1' : 'number_2', 50n]];
  for (const [playerId, type, amount] of bets) await k.service.bets.place({ roundId, playerId, betKey: k.id('b'), currency: 'USD', amount, selection: { type } });
  k.rng.next = wheelDraws(segment, o);
  k.skewMs += 20_000;
  await k.service.advancer.advance(roundId);
  if (o.until !== 'BONUS') { k.skewMs += 9_000; await k.service.advancer.advance(roundId); expect((await k.round(roundId)).state).toBe('SETTLED'); }
  return roundId;
}
const ROW = [...Array(16).keys()];
/** 65 twice doubled: 260 to 1. */
const puck = () => round('pachinko', { bonus: [ROW, 14, 15, 13, 1, 1, 1], topSlot: 'pachinko', times: 2 });

describe('verifyRound of the wheel', () => {
  it('finds nothing wrong with sound rounds of every kind, finished or not', async () => {
    const all: [Kind, DrawValue[]][] = [['number_1', []], ['number_10', []], ['coin_flip', [3, 9, 1]], ['target_hunt', [[...Array(48).keys()].reverse(), 0]], ['pachinko', [ROW, 14, 3]], ['grand_wheel', [1, 9, 17, 0]]];
    for (const [kind, bonus] of all) {
      const id = await round(kind, { bonus, topSlot: kind, times: 2 });
      expect(await verify(id), kind).toMatchObject({ ok: true, finished: true, problems: [], unchecked: [] });
    }
    const id = await round('coin_flip', { until: 'BONUS' });
    expect(await verify(id)).toMatchObject({ ok: true, finished: false, state: 'BONUS', problems: [] });
    k.rng.faults.failNext('draw', 'after', new Error('lost'));
    k.skewMs += 9_000;
    await k.service.advancer.advance(id);
    expect(await verify(id), 'one further draw is logged, and none stored').toMatchObject({ ok: true, state: 'BONUS' });
    expect((await k.service.verifier.bundle(await puck()))).toMatchObject({ verification: { ok: true }, draws: Array(10).fill({}), drawLog: Array(10).fill({}), round: { bonus: { results: { topSlotHit: true } } } });
  });

  it.each<[string, string, string[]]>([
    ['another segment of the same kind', `update round_draws set value = '36' where round_id = $1 and purpose = 'wheel'`, ['bonus', 'draw_log', 'history', 'outcome']],
    ['a segment that is a number', `update round_draws set value = '1' where round_id = $1 and purpose = 'wheel'`, ['bonus', 'draw_log', 'history', 'outcome']],
    ['another multiplier of the top slot', `update round_draws set value = '5' where round_id = $1 and purpose = 'top_slot_multiplier'`, ['bonus', 'draw_log', 'history', 'outcome', 'payout']],
    ['a top slot that named another kind', `update round_draws set value = '8' where round_id = $1 and purpose = 'top_slot_segment'`, ['bonus', 'draw_log', 'history', 'outcome', 'payout']],
    ['another drop', `update round_draws set value = '0' where round_id = $1 and purpose = 'pachinko_drop' and draw_seq = 2`, ['draw_log', 'history', 'outcome', 'payout']],
    ['a drop that did not count', `update round_draws set value = '5' where round_id = $1 and purpose = 'pachinko_drop' and draw_seq = 5`, ['draw_log', 'history']],
    ['two drops in another order', `update round_draws set idx = idx + 100 where round_id = $1 and idx in (4, 5); update round_draws set idx = 109 - idx where round_id = '$1' and idx > 100`, ['bonus', 'draw_log', 'history', 'outcome']],
    ['a missing drop', `delete from round_draws where round_id = $1 and idx = 9`, ['draw_log', 'history', 'outcome']],
    ['another announcement', `update rounds set stage = jsonb_set(stage, '{results,topSlotHit}', 'false') where round_id = $1`, ['bonus', 'history']],
    ['another plan of the further draws', `update rounds set stage_plan = jsonb_set(stage_plan, '{6,spec,max}', '15') where round_id = $1`, ['bonus', 'draw_log', 'history']],
    ['another time for them', `update rounds set stage_due_at = stage_due_at - interval '5 seconds' where round_id = $1`, ['bonus', 'history']],
    ['a bonus that was never announced', `update rounds set stage = null, stage_plan = null, stage_due_at = null where round_id = $1`, ['bonus', 'draw_log', 'history']],
    ['another multiplier in the result', `update rounds set outcome = jsonb_set(outcome, '{results,multiplier}', '999') where round_id = $1`, ['outcome', 'outcome_hash']],
    ['another time to show it', `update rounds set show_ms = 1 where round_id = $1`, ['bonus']],
    ['a payout that is higher', `update bets set payout = 9999 where round_id = $1 and amount = 10 and payout < 9000 and payout > 0`, ['history', 'ledger', 'payout']],
    ['a cut that is not told', `update bets set full_payout = null where round_id = $1`, ['payout']],
    ['a cut of another size', `update bets set full_payout = full_payout + 1 where round_id = $1 and full_payout is not null`, ['payout']],
    ['another limit in the configuration', `update game_configs set config = jsonb_set(config, '{currencies,USD,maxWin}', '"40000"') where config_key = (select config_key from rounds where round_id = $1)`, ['config']],
    ['another limit, with a hash that fits', `update game_configs set config = jsonb_set(config, '{currencies,USD,maxWin}', '"40000"'), config_hash = 'HASH' where config_key = (select config_key from rounds where round_id = $1)`, ['config', 'payout']],
    ['another layout of the wheel, with a hash that fits', `update game_configs set config = jsonb_set(config, '{game,wheel,10}', '"number_1"'), config_hash = 'HASH' where config_key = (select config_key from rounds where round_id = $1)`, ['bonus', 'config', 'outcome', 'rtp_bounds']],
    ['an exposure below the worst case', `update round_exposure set liability = 1 where round_id = $1`, ['exposure']],
  ])('finds %s', async (_what, sql, expected) => {
    const own = key;
    key = await k.wheel({}, {}, TIGHT); // its configuration may be damaged
    try {
      const id = await puck();
      const [{ config }] = await k.query('select config from game_configs where config_key = $1', [key]);
      if (sql.includes('maxWin')) config.currencies.USD.maxWin = '40000'; else config.game.wheel[10] = 'number_1';
      const [one, two] = sql.split('; ');
      await asOwner(one!.replace('HASH', fingerprint(config)), [id]);
      if (two) await asOwner(two.replace('$1', id));
      const v = await verify(id);
      expect(v.ok).toBe(false);
      expect(codes(v), JSON.stringify(v.problems)).toEqual(expected);
      expect((await k.service.verifier.bundle(id)).verification.problems).toEqual(v.problems);
    } finally { key = own; }
  });

  describe('by the log of the RNG service', () => {
    const tamper = async (change: (log: ReturnType<typeof logOf>, id: string) => unknown, make = puck) => { const id = await make(); await change(logOf(id), id); return verify(id); };
    it('a draw before betting had ended', async () => {
      const v = await tamper((log) => { log[2]!.createdAt = new Date(Date.parse(log[2]!.createdAt) - 25_000).toISOString(); });
      expect(codes(v)).toEqual(['drawn_before_lock']);
    });
    it('a further draw before the wheel had stopped for everybody', async () => {
      const v = await tamper((log) => { log[3]!.createdAt = new Date(Date.parse(log[3]!.createdAt) - 5_000).toISOString(); });
      expect(v.problems).toEqual([{ code: 'bonus', detail: 'draw pachinko_slots 0 was made before its time' }]);
    });
    it('draws in another order than that of the plan', async () => {
      const v = await tamper(async (log, id) => {
        const [a, b] = [log[3]!.seq, log[4]!.seq];
        [log[3]!.seq, log[4]!.seq] = [b, a];
        await asOwner('update round_draws set log_seq = case idx when 3 then $2::bigint else $3::bigint end where round_id = $1 and idx in (3, 4)', [id, b, a]);
      });
      expect(codes(v)).toEqual(['bonus', 'history']);
      expect(v.problems.find((p) => p.code === 'bonus')!.detail).toContain('not made in its turn');
    });
    it('draws of a bonus for a round that ended with a number', async () => {
      const id = await round('number_5');
      await k.rng.draw({ roundId: id, drawSeq: 0, spec: { kind: 'int', purpose: 'coin_side', min: 0, max: 1 } });
      expect(codes(await verify(id))).toEqual(['draw_log']);
    });
    it('draws of another bonus while the round waits', async () => {
      const id = await round('coin_flip', { until: 'BONUS' });
      await k.rng.draw({ roundId: id, drawSeq: 0, spec: { kind: 'int', purpose: 'hunt_target', min: 0, max: 47 } });
      expect(codes(await verify(id))).toEqual(['draw_log']);
    });
    it('a service that is away is no "ok"', async () => {
      const id = await puck();
      k.rng.faults.down.add('listDraws');
      expect(await verify(id)).toMatchObject({ ok: false, problems: [], unchecked: ['draw_log'] });
    });
  });

  it('a round that was called off after the wheel had stopped, with the whole procedure or without any', async () => {
    for (const reason of ['cannot_finish', 'operator'] as const) {
      const id = await round('coin_flip', { until: 'BONUS' });
      await withoutTriggers(async () => {
        await withTx(k.db.pool, async (c) => voidRound(c, (await k.round(id)) as RoundRow, k.now(new Date()), reason));
        expect(await k.service.advancer.advance(id)).toBe('VOIDED');
      });
      const v = await verify(id);
      expect(codes(v)).toEqual(['voided_after_draw', 'voided_but_drawn']);
    }
  });

  /** The history of a round written anew, so that every hash fits. */
  async function rewrite(roundId: string, change: (events: any[]) => void) {
    const events: any[] = await readRoundEvents(k.db.pool, roundId);
    change(events);
    let prev = '0'.repeat(64);
    for (const [i, e] of events.entries()) {
      const hash = fingerprint({ roundId, seq: i + 1, type: e.type, data: e.data, at: e.at.toISOString(), prevHash: prev });
      await asOwner('update round_events set type = $3, data = $4::jsonb, at = $5, prev_hash = $6, hash = $7 where round_id = $1 and seq = $2', [roundId, i + 1, e.type, JSON.stringify(e.data), e.at, prev, hash]);
      prev = hash;
    }
    await asOwner('update rounds set events_hash = $2 where round_id = $1', [roundId, prev]);
  }
  it('a wheel that stops elsewhere, with everything in our own database changed to fit: only the log still knows', async () => {
    const id = await round('number_2');
    const other = EXAMPLE_WHEEL.wheel.lastIndexOf('number_2');
    await asOwner(`update round_draws set value = $2::jsonb where round_id = $1 and purpose = 'wheel'`, [id, String(other)]);
    const { outcome } = await k.round(id);
    outcome.results.wheel.index = other;
    const hash = outcomeHashOf(outcome);
    await asOwner('update rounds set outcome = $2::jsonb, outcome_hash = $3 where round_id = $1', [id, JSON.stringify(outcome), hash]);
    await rewrite(id, (events) => {
      events.find((e) => e.type === 'drawn').data.draws[2].value = other;
      Object.assign(events.find((e) => e.type === 'resolved').data, { results: outcome.results, outcomeHash: hash });
    });
    expect(codes(await verify(id))).toEqual(['draw_log']);
  });
  it('events of the bonus in another order, or left out', async () => {
    const id = await puck();
    await rewrite(id, () => undefined);
    expect(await verify(id), 'a change of nothing').toMatchObject({ ok: true });
    await rewrite(id, (events) => { const i = events.findIndex((e) => e.type === 'bonus'); [events[i], events[i + 1]] = [events[i + 1], events[i]]; });
    expect(codes(await verify(id))).toEqual(['history']);
  });
  it('is checked by a build that reads the configuration anew', async () => {
    expect(wheelConfig().game.wheel).toHaveLength(54);
    const id = await puck();
    expect(await k.engine().verifier.verifyRound(id)).toMatchObject({ ok: true });
  });
});

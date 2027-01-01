import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ErrorCode } from '@gp/contracts';
import { shoeCommitment } from '@gp/game-blackjack';
import { Kit, down } from '../test/kit';
import { withTx } from '@gp/db';
import { actionHashOf, voidRound, type RoundRow, type Verification } from './index';

let k: Kit;
let key: string;
let cut: string;
beforeAll(async () => {
  k = await Kit.create('rgs_vhands');
  key = await k.blackjack();
  cut = await k.blackjack({ seats: 1, maxSeatsPerPlayer: 1, shuffle: 'cut-card', cutCard: 9 });
  const one = await k.blackjack({ decks: 1, seats: 1, maxSeatsPerPlayer: 1, blackjackPays: '6:5' });
  await k.service.tables.create({ tableId: 'solo-bj', configKey: one, mode: 'instant', bettingWindowMs: 600_000, drawDeadlineMs: 60_000, decisionMs: 15_000, actor: 't' });
});
afterAll(async () => { await k?.stop(); });
afterEach(() => { k.skewMs = 0; k.rng.next = []; for (const f of [k.wallet.faults, k.rng.faults]) f.down.clear(); });

const TABLES = ['rounds', 'bets', 'round_draws', 'round_events', 'round_actions', 'game_configs', 'round_exposure'];
/** What an owner of the database could do. */
const withoutTriggers = async (work: () => Promise<unknown>) => {
  for (const t of TABLES) await k.query(`alter table ${t} disable trigger user`);
  try { await work(); } finally { for (const t of TABLES) await k.query(`alter table ${t} enable trigger user`); }
};
const asOwner = (sql: string, params: unknown[] = []) => withoutTriggers(() => k.query(sql, params));
const verify = (roundId: string) => k.service.verifier.verifyRound(roundId);
const codes = (v: Verification) => [...new Set(v.problems.map((p) => p.code))].sort();
const act = async (roundId: string, playerId: string, action: string, seat = 0) => {
  const turn = Number((await k.query('select count(*) as n from round_actions where round_id = $1 and seat = $2', [roundId, seat]))[0].n);
  return k.service.act({ roundId, playerId, seat, turn, action, actionId: k.id('a') });
};
const bet = (roundId: string, seat: number, playerId: string) => k.service.bets.place({ roundId, playerId, betKey: k.id('b'), currency: 'USD', amount: 100n, selection: { seat } });
const deal = async (roundId: string) => { k.skewMs += 20_000; await k.service.advancer.advance(roundId); };

/** Two players: one splits, doubles, and stands by time; the other takes insurance, has a double refused, and hits. */
async function rich(finish = true) {
  const [a, b] = [k.player(1_000n), k.player(160n)];
  const { roundId, tableId } = await k.handRound(key);
  await bet(roundId, 0, a); await bet(roundId, 1, b);
  k.shoe(['8 8 3 2 T T', '5 4 T', '', 'A 6 T T']);
  await deal(roundId);
  await act(roundId, a, 'no_insurance');
  await act(roundId, b, 'insurance', 1);
  await act(roundId, a, 'split');
  await expect(act(roundId, b, 'double', 1)).rejects.toMatchObject({ code: ErrorCode.INSUFFICIENT_FUNDS });
  k.wallet.faults.failNext('reserve', 'after', down(ErrorCode.WALLET_UNAVAILABLE));
  k.wallet.fund(b, 100n);
  await expect(act(roundId, b, 'double', 1)).rejects.toMatchObject({ code: ErrorCode.WALLET_UNAVAILABLE });
  await act(roundId, b, 'hit', 1);
  await act(roundId, a, 'double');
  if (!finish) return { roundId, tableId, a, b };
  k.skewMs += 15_100;
  expect(await k.service.advancer.advance(roundId)).toBe('SETTLED');
  return { roundId, tableId, a, b };
}
/** Nobody decides any more. After the question of insurance, the time begins anew. */
const runOut = async (roundId: string) => { while ((await k.round(roundId)).state === 'PLAYING') { k.skewMs += 15_100; await k.service.advancer.advance(roundId); } };
/** Three rounds with one shoe, and the first of the next. */
async function shoes() {
  const p = k.player(10_000n);
  const { roundId, tableId } = await k.handRound(cut);
  const ids = [roundId];
  await bet(roundId, 0, p);
  k.shoe(['T 9 T 8 T 7', 'T 7 9 T']);
  await deal(roundId);
  await act(roundId, p, 'stand');
  for (let i = 0; i < 3; i++) {
    k.skewMs += 20_000;
    const id = await k.nextRound(tableId);
    ids.push(id);
    await bet(id, 0, p);
    await deal(id);
    await runOut(id);
  }
  return { ids, tableId, p };
}
async function solo() {
  const p = k.player(1_000n);
  const { roundId } = await k.service.openInstant({ playerId: p, roundKey: k.id('r'), tableId: 'solo-bj' });
  await bet(roundId, 0, p);
  await k.service.play({ roundId, playerId: p, clientSeed: 'seed' });
  await runOut(roundId);
  return roundId;
}

describe('verifyRound of a round with decisions', () => {
  it('finds nothing wrong with sound ones of every kind', async () => {
    const { roundId, tableId } = await rich();
    expect((await k.query('select action, automatic from round_actions where round_id = $1 order by seq', [roundId])).map((a) => a.action + (a.automatic ? '!' : ''))).toEqual(['no_insurance', 'insurance', 'split', 'hit', 'double', 'stand!', 'stand!']);
    const { ids } = await shoes();
    k.skewMs += 20_000;
    const empty = await k.nextRound(tableId);
    await deal(empty);
    for (const id of [roundId, ...ids, empty, await solo()]) expect(await verify(id), id).toMatchObject({ ok: true, finished: true, problems: [], unchecked: [] });
    expect((await k.round(empty)).void_reason).toBe('no_bets');
  });
  it('finds a round with bets that was called off although its shoe existed, and not one without', async () => {
    const { roundId: first, tableId } = await k.handRound(cut);
    await bet(first, 0, k.player());
    k.shoe(['T 9', 'T 7']);
    await deal(first);
    await runOut(first);
    k.skewMs += 20_000;
    const empty = await k.nextRound(tableId);
    await deal(empty);
    expect(await verify(empty), 'nobody has bet, and the shoe stays where it is').toMatchObject({ ok: true, state: 'VOIDED' });
    k.skewMs += 20_000;
    const roundId = await k.nextRound(tableId);
    await bet(roundId, 0, k.player());
    for (const id of [empty, roundId]) expect((await k.round(id)).shoe_round_id).toBe(first);
    await withoutTriggers(async () => {
      await withTx(k.db.pool, async (c) => voidRound(c, (await k.round(roundId)) as RoundRow, k.now(new Date()), 'operator'));
      expect(await k.service.advancer.advance(roundId)).toBe('VOIDED');
    });
    expect(codes(await verify(roundId))).toEqual(['voided_with_cards']);
  });
  it('nor with one that is being played, and says that it is not finished', async () => {
    const { roundId } = await rich(false);
    expect(await verify(roundId)).toMatchObject({ ok: true, finished: false, state: 'PLAYING', problems: [] });
  });

  it.each<[string, string, string[]]>([
    ['another action', `update round_actions set action = 'stand' where round_id = $1 and action = 'hit'`, ['actions']],
    ['an action of another seat', `update round_actions set seat = 2 where round_id = $1 and seq = 1`, ['actions']],
    ['another turn', `update round_actions set turn = 9 where round_id = $1 and seq = 4`, ['actions']],
    ['another hand', `update round_actions set hand = 1 where round_id = $1 and seq = 5`, ['actions']],
    ['another id', `update round_actions set action_id = 'other' where round_id = $1 and seq = 1`, ['actions']],
    ['an automatic action shown as one of the player', `update round_actions set automatic = false, action_id = 'mine' where round_id = $1 and seq = 6`, ['actions']],
    ['an action shown as automatic', `update round_actions set automatic = true, action_id = '#1' where round_id = $1 and seq = 1`, ['actions']],
    ['an action without its stake', `update round_actions set bet_id = null where round_id = $1 and action = 'double'`, ['actions']],
    ['another time', `update round_actions set at = at + interval '1 ms' where round_id = $1 and seq = 4`, ['actions']],
    ['another time of the request', `update round_actions set requested_at = requested_at - interval '1 ms' where round_id = $1 and seq = 4`, ['actions']],
    ['another state', `update round_actions set state_hash = 'x' where round_id = $1 and seq = 4`, ['actions']],
    ['another hash', `update round_actions set hash = 'x' where round_id = $1 and seq = 4`, ['actions']],
    ['another link', `update round_actions set prev_hash = 'x' where round_id = $1 and seq = 4`, ['actions']],
    ['a missing last action', `delete from round_actions where round_id = $1 and seq = 7`, ['actions', 'outcome']],
    ['a log cut off together with its end', `with x as (delete from round_actions where round_id = $1 and seq = 7) update rounds set actions_count = 6, actions_hash = (select hash from round_actions where round_id = $1 and seq = 6) where round_id = $1`, ['actions', 'history', 'outcome']],
    ['two cards swapped', `update round_draws set value = jsonb_set(jsonb_set(value, '{0}', value->1), '{1}', value->0) where round_id = $1 and idx = 0`, ['actions', 'draw_log', 'history', 'shoe']],
    ['two cards swapped that nobody got', `update round_draws set value = jsonb_set(jsonb_set(value, '{90}', value->91), '{91}', value->90) where round_id = $1 and idx = 0`, ['draw_log', 'history', 'shoe']],
    ['another salt', `update round_draws set value = to_jsonb(repeat('00', 32)) where round_id = $1 and idx = 1`, ['draw_log', 'history', 'shoe']],
    ['another commitment', `update rounds set shoe_commitment = repeat('a', 64) where round_id = $1`, ['history', 'shoe']],
    ['another place in the shoe', `update rounds set shoe_start = 4 where round_id = $1`, ['actions', 'history', 'shoe']],
    ['another end in the shoe', `update rounds set shoe_end = shoe_end + 1 where round_id = $1`, ['history', 'shoe']],
    ['a shoe that is never told', `update rounds set shoe_finished_at = null where round_id = $1`, ['history', 'shoe']],
    ['more time to think', `update rounds set decision_ms = 60000 where round_id = $1`, ['actions', 'history']],
    ['less time to think', `update rounds set decision_ms = 1 where round_id = $1`, ['actions', 'history']],
    ['more time for a stake', `update rounds set stake_wait_ms = 60000 where round_id = $1`, ['history']],
    ['another time of the deal', `update rounds set dealt_at = dealt_at + interval '1 ms' where round_id = $1`, ['history']],
    ['another end of the decisions', `update rounds set played_at = played_at + interval '1 ms' where round_id = $1`, ['history']],
    ['another result', `update rounds set outcome = jsonb_set(outcome, '{results,dealer,total}', '20') where round_id = $1`, ['outcome', 'outcome_hash']],
    ['another payout of the first stake', `update bets set payout = 100 where round_id = $1 and seat = 1 and parent_bet_id is null`, ['history', 'ledger', 'payout']],
    ['another payout of a double', `update bets set payout = 100 where round_id = $1 and bet_type = 'double' and accepted_at is not null`, ['history', 'ledger', 'payout']],
    ['another stake of a double', `update bets set amount = 50 where round_id = $1 and bet_type = 'double' and accepted_at is not null`, ['actions', 'history', 'ledger']],
    ['insurance turned into a split', `update bets set bet_type = 'split' where round_id = $1 and bet_type = 'insurance'`, ['actions', 'history']],
    ['a stake of another seat', `update bets set seat = 2 where round_id = $1 and bet_type = 'insurance'`, ['actions', 'history']],
    ['a stake that follows no other', `update bets set parent_bet_id = null, exposure = 0 where round_id = $1 and bet_type = 'insurance'`, ['actions', 'history']],
    ['a further stake accepted at another time', `update bets set accepted_at = accepted_at + interval '1 ms' where round_id = $1 and bet_type = 'insurance'`, ['actions', 'history']],
    ['a smaller exposure of a seat', `with x as (update bets set exposure = 1 where round_id = $1 and seat = 1 and parent_bet_id is null) update round_exposure set liability = 1201 where round_id = $1`, ['history']],
    ['a smaller exposure of the round', `update round_exposure set liability = 1 where round_id = $1`, ['exposure']],
    ['a refused double made to look accepted', `update bets set state = 'SETTLED', accepted_at = created_at, payout = 0 where round_id = $1 and state = 'REJECTED'`, ['history', 'ledger', 'outcome']],
    ['a changed event of the deal', `update round_events set data = '{}' where round_id = $1 and type = 'dealt'`, ['actions', 'chain', 'history']],
  ])('finds %s', async (_what, sql, expected) => {
    const { roundId } = await rich();
    await k.query('alter table bets drop constraint if exists bets_parent_check');
    await k.query('drop index if exists bets_seat_idx');
    await asOwner(sql, [roundId]);
    const v = await verify(roundId);
    expect(v.ok).toBe(false);
    expect(codes(v), JSON.stringify(v.problems)).toEqual(expected);
    expect((await k.service.verifier.bundle(roundId)).verification.problems, 'also in the bundle, whatever is damaged').toEqual(v.problems);
  });

  /** The log written anew, with hashes that fit each other and the rounds. Only what the rules say can give it away. */
  async function rewrite(roundId: string, change: (rows: any[]) => void) {
    const rows = await k.query('select * from round_actions where round_id = $1 order by seq', [roundId]);
    change(rows);
    let prev = '0'.repeat(64);
    for (const r of rows) { r.prev_hash = prev; r.hash = prev = actionHashOf(r); }
    for (const r of rows) await asOwner('update round_actions set at = $3, requested_at = $4, action = $5, automatic = $6, action_id = $7, state_hash = $8, prev_hash = $9, hash = $10, turn = $11, hand = $12 where round_id = $1 and seq = $2', [roundId, r.seq, r.at, r.requested_at, r.action, r.automatic, r.action_id, r.state_hash, r.prev_hash, r.hash, r.turn, r.hand]);
    await asOwner('update rounds set actions_hash = $2 where round_id = $1', [roundId, prev]);
    return codes(await verify(roundId));
  }
  const problemsOf = async (roundId: string) => (await verify(roundId)).problems.filter((p) => p.code === 'actions').map((p) => p.detail).join();
  it('finds a late action, although every hash fits', async () => {
    const { roundId } = await rich();
    const late = (r: any) => { r.at = r.requested_at = new Date(r.at.getTime() + 16_000); };
    expect(await rewrite(roundId, (rows) => late(rows[3]))).toEqual(['actions', 'history']);
    expect(await problemsOf(roundId)).toContain('action 4, hit of seat 1, came after the time to decide');
  });
  it('finds an action of a player who had let the time run out', async () => {
    const p = k.player();
    const { roundId } = await k.handRound(key);
    await bet(roundId, 0, p);
    k.shoe(['8 8 3 2', '', '', '9 T']);
    await deal(roundId);
    await act(roundId, p, 'split');
    await runOut(roundId);
    expect((await k.query('select action, automatic from round_actions where round_id = $1 order by seq', [roundId]))).toEqual([{ action: 'split', automatic: false }, { action: 'stand', automatic: true }, { action: 'stand', automatic: true }]);
    expect(await verify(roundId)).toMatchObject({ ok: true });
    // The second hand was decided at once with the first: by the clock alone, the player could have done that.
    expect(await rewrite(roundId, (rows) => { Object.assign(rows[2], { automatic: false, action_id: 'mine' }); })).toEqual(['actions', 'history']);
    expect(await problemsOf(roundId)).toBe('action 3, stand of seat 0, came after the time to decide');
  });
  it('finds a stake that was asked for when the time was over, also if the wallet was quick', async () => {
    const p = k.player();
    const { roundId } = await k.handRound(key);
    await bet(roundId, 0, p);
    k.shoe(['5 6 9', '', '', '7 T']);
    await deal(roundId);
    await act(roundId, p, 'double');
    const { dealt_at: from, decision_ms: time } = await k.round(roundId);
    const deadline = from.getTime() + time;
    const doubled = async (asked: number, accepted: number) => {
      const [requested, at] = [new Date(asked), new Date(accepted)];
      await asOwner('update bets set created_at = $2, last_attempt_at = $2, accepted_at = $3 where round_id = $1 and parent_bet_id is not null', [roundId, requested, at]);
      await rewrite(roundId, (rows) => { Object.assign(rows[0], { requested_at: requested, at }); });
      return problemsOf(roundId);
    };
    const late = 'action 1, double of seat 0, came after the time to decide';
    expect(await doubled(deadline - 1, deadline + 1_000), 'asked for in time, the answer may come a little later').toBe('');
    expect(await doubled(deadline, deadline + 1_000)).toBe(late);
    expect(await doubled(deadline - 1, deadline - 1 + 5_000)).toBe(late);
  });
  it('finds a decision that was made for a player who still had time', async () => {
    const { roundId } = await rich();
    expect(await rewrite(roundId, (rows) => { for (const r of rows.slice(5)) r.at = r.requested_at = new Date(r.at.getTime() - 5_000); })).toEqual(['actions', 'history']);
    expect(await problemsOf(roundId)).toContain('action 6, stand of seat 0, was decided for a player who still had time');
  });
  it('finds a single action with a hash that fits it, by those before and after', async () => {
    for (const [seq, says] of [[3, 'action 4 does not follow the one before it'], [7, 'the log does not end where it should']] as const) {
      const { roundId } = await rich();
      const [row] = await k.query('select * from round_actions where round_id = $1 and seq = $2', [roundId, seq]);
      row.action_id = seq === 7 ? '#8' : 'another';
      await asOwner('update round_actions set action_id = $3, hash = $4 where round_id = $1 and seq = $2', [roundId, seq, row.action_id, actionHashOf(row)]);
      expect(await problemsOf(roundId)).toBe(says);
    }
  });
  it('finds a turn, a hand and a time of a stake that are not those of the round', async () => {
    for (const [change, says] of [
      [(r: any) => { r.turn = 7; }, 'action 5, double of seat 0, is recorded for another turn or hand'], [(r: any) => { r.hand = 1; }, 'action 5, double of seat 0, is recorded for another turn or hand'],
      [(r: any) => { r.requested_at = new Date(r.requested_at.getTime() - 1); }, 'action 5, double of seat 0, and its stake have different times'],
    ] as const) {
      const { roundId } = await rich();
      expect(await rewrite(roundId, (rows) => change(rows[4]))).toEqual(['actions', 'history']);
      expect(await problemsOf(roundId)).toBe(says);
    }
  });
  it('finds an automatic action that is not the one of the rules', async () => {
    const { roundId } = await rich();
    expect(await rewrite(roundId, (rows) => { Object.assign(rows[3], { automatic: true, action_id: '#4' }); })).toEqual(['actions', 'history']);
    expect(await problemsOf(roundId)).toContain('action 4, hit of seat 1, is not what is done for an absent player');
  });
});

describe('a shoe that serves several rounds', () => {
  it.each<[string, (ids: string[]) => [string, unknown[]], number, string[]]>([
    ['a round that skips a card', ([, , id]) => ['update rounds set shoe_start = shoe_start + 1 where round_id = $1', [id]], 2, ['actions', 'history', 'outcome', 'payout', 'shoe']],
    ['a round before it that used other cards', ([, id]) => ['update rounds set shoe_end = shoe_end + 2 where round_id = $1', [id]], 2, ['shoe']],
    ['a round before it that is missing', ([, id]) => [`update rounds set shoe_round_id = round_id where round_id = $1`, [id]], 2, ['shoe']],
    ['an order that was told while it was used', ([id]) => [`update rounds set shoe_finished_at = shoe_finished_at - interval '1 minute' where round_id = $1`, [id]], 2, ['shoe']],
    ['cards that were changed after some rounds', ([id]) => [`update round_draws set value = jsonb_set(jsonb_set(value, '{8}', value->50), '{50}', value->8) where round_id = $1 and idx = 0`, [id]], 2, ['actions', 'draw_log', 'outcome', 'shoe']],
    ['another commitment before the bets', ([, , id]) => [`update rounds set shoe_commitment = repeat('b', 64) where round_id = $1`, [id]], 2, ['history', 'shoe']],
    ['a shoe that was given up early', ([, , id]) => [`update round_events set data = jsonb_set(data, '{shoeFinished}', 'false') where round_id = $1 and type = 'resolved'`, [id]], 3, ['shoe']],
  ])('finds %s', async (_what, tamper, looked, expected) => {
    const { ids } = await shoes();
    expect((await verify(ids[looked]!)).ok).toBe(true);
    await asOwner(...tamper(ids));
    const v = await verify(ids[looked]!);
    expect(codes(v), JSON.stringify(v.problems)).toEqual(expected);
  });
  it('finds a draw for a round that needed none', async () => {
    const { ids } = await shoes();
    k.rng.gates.delete(ids[1]!);
    await k.rng.draw({ roundId: ids[1]!, drawSeq: 0, spec: { kind: 'shuffle', purpose: 'shoe', n: 104 } });
    expect(codes(await verify(ids[1]!))).toEqual(['draw_log']);
  });
  it('is not shown to an auditor either while it is in use', async () => {
    const p = k.player(10_000n);
    const { roundId, tableId } = await k.handRound(cut);
    await bet(roundId, 0, p);
    k.shoe(['T 9 T 8', 'T 7 9 T']);
    await deal(roundId);
    const salt = '5a'.repeat(32);
    const playing = await k.service.verifier.bundle(roundId);
    expect(playing).toMatchObject({ shoeWithheld: true, verification: { ok: true } });
    await act(roundId, p, 'stand');
    k.skewMs += 20_000;
    const next = await k.nextRound(tableId);
    for (const id of [roundId, next]) {
      const b = await k.service.verifier.bundle(id);
      expect(b).toMatchObject({ shoeWithheld: true, draws: [{ purpose: 'shoe', value: null }, { value: null }], drawLog: [{ value: null }, { value: null }], verification: { ok: true } });
      expect(JSON.stringify(b, (_k, v) => (typeof v === 'bigint' ? String(v) : v))).not.toContain(salt);
    }
    const { ids } = await shoes();
    const told = await k.service.verifier.bundle(ids[1]!);
    expect(told).toMatchObject({ shoeWithheld: false, actions: [{ action: 'stand' }] });
    expect(shoeCommitment(told.draws[0]!.value as number[], told.draws[1]!.value as string)).toBe(told.round.play!.shoe.commitment);
  });
});

it('a build without the game, or a service that is away, is no "ok"', async () => {
  const { ids } = await shoes();
  k.rng.faults.down.add('listDraws');
  expect(await verify(ids[1]!)).toMatchObject({ ok: false, problems: [], unchecked: ['draw_log'] });
  k.rng.faults.down.clear();
  k.wallet.faults.down.add('find');
  expect(await verify(ids[1]!)).toMatchObject({ ok: false, problems: [], unchecked: ['ledger'] });
});

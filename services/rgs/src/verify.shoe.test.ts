import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { fingerprint } from '@gp/idempotency';
import { shoeCommitment } from '@gp/game-baccarat';
import { Kit, baccaratConfig } from '../test/kit';
import { withTx } from '@gp/db';
import { readRoundEvents, voidRound, type RoundRow, type Verification } from './index';

let k: Kit;
let key: string;
beforeAll(async () => {
  k = await Kit.create('rgs_vshoe');
  key = await k.baccarat({ cutCard: 14, eitherPairPays: 5 });
  await k.service.tables.create({ tableId: 'bac-solo', configKey: await k.baccarat({ cutCard: null }), mode: 'instant', bettingWindowMs: 600_000, drawDeadlineMs: 60_000, actor: 't' });
});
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
const bet = (roundId: string, type: string, playerId: string, amount = 100n) => k.service.bets.place({ roundId, playerId, betKey: k.id('b'), currency: 'USD', amount, selection: { type } });

/** A shuffle, three rounds with bets and the shuffle after them. */
async function table() {
  const { tableId, shoeId } = await k.shoeTable(key);
  // The player wins with a natural; the banker 7 to 6; the player again, which ends the shoe.
  k.cards('A 3 9 T T T T T 6 7 9 T T T 2 2 2');
  await k.service.advancer.advance(shoeId);
  const [p, q] = [k.player(), k.player()];
  const ids = [shoeId];
  for (let i = 0; i < 3; i++) {
    if (i > 0) k.skewMs += 25_000;
    const id = await k.nextRound(tableId);
    ids.push(id);
    await bet(id, 'player', p); await bet(id, 'banker', q); await bet(id, 'either_pair', p, 40n);
    await k.finish(id);
  }
  k.skewMs += 25_000;
  ids.push(await k.nextRound(tableId));
  return { tableId, ids };
}

describe('verifyRound of rounds that share a shoe', () => {
  it('finds nothing wrong with sound ones, whatever became of them', async () => {
    const { ids, tableId } = await table();
    for (const id of ids.slice(0, 4)) expect(await verify(id), id).toMatchObject({ ok: true, finished: true, problems: [], unchecked: [] });
    expect(await verify(ids[4]!), 'a shuffle that has just begun').toMatchObject({ ok: true, finished: false, state: 'OPEN' });
    await k.service.rounds.void({ roundId: ids[4]!, actor: 'ops', reason: 'x' });
    await k.service.advancer.advance(ids[4]!);
    expect(await verify(ids[4]!)).toMatchObject({ ok: true, state: 'VOIDED' });
    const again = await k.nextRound(tableId);
    await k.service.advancer.advance(again);
    const open = await k.nextRound(tableId);
    for (const id of [again, open]) expect(await verify(id)).toMatchObject({ ok: true, problems: [] });
    const p = k.player();
    const { roundId } = await k.service.openInstant({ playerId: p, roundKey: 'v', tableId: 'bac-solo' });
    await bet(roundId, 'banker', p);
    await k.service.play({ roundId, playerId: p, clientSeed: 'seed' });
    expect(await verify(roundId)).toMatchObject({ ok: true, finished: true });
  });

  it.each<[string, string, string[]]>([
    ['two cards of the round swapped in the shoe', `update round_draws set value = jsonb_set(jsonb_set(value, '{6}', value->9), '{9}', value->6) where round_id = (select shoe_round_id from rounds where round_id = $1) and idx = 0`, ['draw_log', 'outcome', 'payout', 'shoe']],
    ['two cards swapped that nobody got', `update round_draws set value = jsonb_set(jsonb_set(value, '{400}', value->401), '{401}', value->400) where round_id = (select shoe_round_id from rounds where round_id = $1) and idx = 0`, ['draw_log', 'shoe']],
    ['another salt', `update round_draws set value = to_jsonb(repeat('00', 32)) where round_id = (select shoe_round_id from rounds where round_id = $1) and idx = 1`, ['draw_log', 'shoe']],
    ['another commitment before the bets', `update rounds set shoe_commitment = repeat('a', 64) where round_id = $1`, ['history', 'shoe']],
    ['a round that skips a card', `update rounds set shoe_start = shoe_start + 1 where round_id = $1`, ['history', 'outcome', 'payout', 'shoe']],
    ['another end in the shoe', `update rounds set shoe_end = shoe_end + 1 where round_id = $1`, ['history', 'shoe']],
    ['a round turned into the one that drew the shoe', `update rounds set shoe_round_id = round_id, shoe_start = 0 where round_id = $1`, ['history', 'outcome', 'shoe']],
    ['an order that was told while it was in use', `update rounds set shoe_finished_at = resolved_at - interval '1 minute' where round_id = (select shoe_round_id from rounds where round_id = $1)`, ['shoe']],
    ['another result', `update rounds set outcome = jsonb_set(outcome, '{results,winner}', '"player"') where round_id = $1`, ['outcome', 'outcome_hash']],
    ['another payout', `update bets set payout = 190 where round_id = $1 and bet_type = 'banker'`, ['history', 'ledger', 'payout']],
    ['another stake', `update bets set amount = 200 where round_id = $1 and bet_type = 'banker'`, ['history', 'ledger', 'payout']],
    ['a bet turned into another one', `update bets set bet_type = 'banker', position = 'banker', selection = '{"type": "banker"}' where round_id = $1 and bet_type = 'player'`, ['history', 'payout']],
    ['bets in another order', `update bets set seq = -seq where round_id = $1`, ['history']],
    ['a missing bet', `delete from bets where round_id = $1 and bet_type = 'either_pair'`, ['history']],
    ['a smaller exposure', `update round_exposure set liability = 1 where round_id = $1`, ['exposure']],
    ['less commission', `update game_configs set config = jsonb_set(config, '{game,banker,commissionBps}', '400') where config_key = (select config_key from rounds where round_id = $1)`, ['config']],
    ['less commission, with a hash that fits', `update game_configs set config = jsonb_set(config, '{game,banker,commissionBps}', '400'), config_hash = 'HASH' where config_key = (select config_key from rounds where round_id = $1)`, ['config']],
    ['another beginning in the history', `update round_events set data = jsonb_set(data, '{shoe,start}', '7') where round_id = $1 and type = 'opened'`, ['chain', 'history']],
  ])('finds %s', async (_what, sql, expected) => {
    const own = key;
    key = await k.baccarat({ cutCard: 14, eitherPairPays: 5 }); // its configuration may be damaged
    try {
      const { ids: [, , id] } = await table();
      const [{ config }] = await k.query('select config from game_configs where config_key = $1', [key]);
      config.game.banker.commissionBps = 400;
      await asOwner(sql.replace('HASH', fingerprint(config)), [id]);
      const v = await verify(id!);
      expect(v.ok).toBe(false);
      expect(codes(v).filter((c) => sql.includes('game_configs') ? c === 'config' : true), JSON.stringify(v.problems)).toEqual(expected);
      expect((await k.service.verifier.bundle(id!)).verification.problems).toEqual(v.problems);
    } finally { key = own; }
  });

  it.each<[string, string, string[]]>([
    ['another burn card', `update rounds set outcome = jsonb_set(outcome, '{results,burn,card}', '"2S"') where round_id = $1`, ['outcome', 'outcome_hash']],
    ['another commitment', `update rounds set shoe_commitment = repeat('a', 64) where round_id = $1`, ['history', 'shoe']],
    ['another place where the first round begins', `update rounds set shoe_end = 5 where round_id = $1`, ['history', 'shoe']],
    ['a bet on it', `insert into bets (bet_id, round_id, player_id, bet_key, request_hash, currency, amount, bet_type, position, selection, max_payout, state, last_attempt_at, created_at, refusal, closed_at) values ('smuggled-' || $1, $1, 'p', 'x', 'h', 'USD', 20, 'player', 'player', '{}', 40, 'REJECTED', now(), now(), '{}', now())`, ['shoe']],
    ['a shoe that is never told', `update rounds set shoe_finished_at = null where round_id = $1`, ['history']],
    ['another order, with its commitment', `update round_draws set value = jsonb_set(jsonb_set(value, '{400}', value->401), '{401}', value->400) where round_id = $1 and idx = 0`, ['draw_log', 'history', 'shoe']],
  ])('finds %s in the round that prepared the shoe', async (_what, sql, expected) => {
    const { ids: [id] } = await table();
    await asOwner(sql, [id]);
    const v = await verify(id!);
    expect(codes(v), JSON.stringify(v.problems)).toEqual(expected);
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
  it('a change of nothing leaves nothing to find', async () => {
    const { ids } = await table();
    for (const id of ids.slice(0, 3)) { await rewrite(id, () => undefined); expect(await verify(id)).toMatchObject({ ok: true }); }
  });
  it('finds a payout that was changed together with the whole history', async () => {
    const { ids } = await table();
    const id = ids[2]!;
    await asOwner(`update bets set payout = 190 where round_id = $1 and bet_type = 'banker'`, [id]);
    const bets = await k.query('select bet_id, payout from bets where round_id = $1 order by seq', [id]);
    await rewrite(id, (events) => {
      events.find((e) => e.type === 'resolved').data.payoutsHash = fingerprint(bets.map((b) => [b.bet_id, BigInt(b.payout)]));
      const won = events.find((e) => e.type === 'bet_settled' && e.data.payout === '195');
      won.data.payout = '190';
    });
    expect(codes(await verify(id))).toEqual(['ledger', 'payout']);
  });
  it('finds a shoe that was changed together with its commitment and the whole history of all its rounds', async () => {
    const { ids } = await table();
    const [{ value }] = await k.query('select value from round_draws where round_id = $1 and idx = 0', [ids[0]]);
    [value[300], value[301]] = [value[301], value[300]];
    const commitment = shoeCommitment(value, '5a'.repeat(32));
    await asOwner('update round_draws set value = $2::jsonb where round_id = $1 and idx = 0', [ids[0], JSON.stringify(value)]);
    await asOwner('update rounds set shoe_commitment = $2 where shoe_round_id = $1', [ids[0], commitment]);
    await rewrite(ids[0]!, (events) => { events.find((e) => e.type === 'drawn').data.draws[0].value = value; events.find((e) => e.type === 'resolved').data.shoeCommitment = commitment; });
    await rewrite(ids[1]!, (events) => { events[0].data.shoe.commitment = commitment; });
    // Only the log of the RNG service, which is another database, still knows.
    for (const id of ids.slice(0, 2)) expect(codes(await verify(id)), id).toEqual(['draw_log']);
  });
  it('finds a shoe that was dropped before its cut card', async () => {
    const { ids } = await table();
    await asOwner(`update round_events set data = jsonb_set(data, '{shoeFinished}', 'false') where round_id = $1 and type = 'resolved'`, [ids[3]]);
    expect((await verify(ids[4]!)).problems).toEqual([{ code: 'shoe', detail: 'the shoe before this one was given up before its cut card' }]);
  });
  it('finds a round before it that is said to have used other cards', async () => {
    const { ids } = await table();
    await asOwner('update rounds set shoe_end = shoe_end + 1 where round_id = $1', [ids[1]]);
    expect((await verify(ids[2]!)).problems).toEqual([{ code: 'shoe', detail: 'the round did not begin where the round before it had ended' }]);
  });
  it('finds a round that was called off although its cards existed, with a bet on it or without', async () => {
    const { tableId, shoeId } = await k.shoeTable(key);
    k.cards('A 3 2S KS 4S 7S 9H 2 3 4 5');
    await k.service.advancer.advance(shoeId);
    for (const withBet of [true, false]) {
      const roundId = await k.nextRound(tableId);
      const p = k.player(10_000n);
      if (withBet) await bet(roundId, 'banker', p, 5_000n);
      // What the engine itself does when a round is voided, so that history, money and hashes all fit.
      await withoutTriggers(async () => {
        await withTx(k.db.pool, async (c) => voidRound(c, (await k.round(roundId)) as RoundRow, k.now(new Date()), 'operator'));
        expect(await k.service.advancer.advance(roundId)).toBe('VOIDED');
      });
      expect(k.wallet.balance(`player:${p}:cash`)).toBe(10_000n);
      const v = await verify(roundId);
      expect(v).toMatchObject({ ok: false, finished: true });
      expect(codes(v), JSON.stringify(v.problems)).toEqual(['voided_with_cards']);
      k.skewMs += 25_000;
    }
  });
  /** Everything else about the round fits: so each part of the check has to notice by itself. */
  const notItsOwn = { code: 'shoe', detail: 'the round goes on with a shoe that is not its own' };
  it('finds a round whose shoe is that of another table, with the same cards and the same commitment', async () => {
    const [a, b] = [await table(), await table()];
    expect((await k.round(a.ids[0]!)).shoe_commitment).toBe((await k.round(b.ids[0]!)).shoe_commitment);
    await asOwner('update rounds set shoe_round_id = $2 where round_id = $1', [a.ids[1], b.ids[0]]);
    expect((await verify(a.ids[1]!)).problems).toContainEqual(notItsOwn);
    expect((await verify(b.ids[1]!)).problems).toEqual([]);
  });
  it.each<[string, string, string[]]>([
    ['whose shoe has another commitment', `update rounds set shoe_commitment = repeat('a', 64) where round_id = $1`, []],
    ['whose shoe was drawn under another configuration', `update rounds set config_key = $2 where round_id = $1`, ['other']],
    ['whose shoe was drawn under another version', `update rounds set config_version = 2 where round_id = $1`, []],
    ['whose shoe is not the one of the round that drew it', `update rounds set shoe_round_id = $2 where round_id = $1`, ['neighbour']],
  ])('finds a round %s', async (_what, sql, more) => {
    const own = key;
    key = await k.baccarat({ cutCard: 14, eitherPairPays: 5 });
    try {
      const { ids: [shoeId, first, second] } = await table();
      await k.service.configs.create({ configKey: key, version: 2, gameId: 'baccarat', gameVersion: '1.0.0', config: baccaratConfig({ cutCard: 14, eitherPairPays: 5 }), createdBy: 't' });
      expect((await verify(second!)).problems).toEqual([]);
      await asOwner(sql, [shoeId, ...more.map((m) => (m === 'other' ? own : first))]);
      expect((await verify(second!)).problems).toContainEqual(notItsOwn);
    } finally { key = own; }
  });
  it('finds draws for a round that needed none', async () => {
    const { ids } = await table();
    k.rng.gates.delete(ids[1]!);
    await k.rng.draw({ roundId: ids[1]!, drawSeq: 0, spec: { kind: 'shuffle', purpose: 'shoe', n: 416 } });
    expect(codes(await verify(ids[1]!))).toEqual(['draw_log']);
  });
  it('a service that is away is no "ok"', async () => {
    const { ids } = await table();
    k.rng.faults.down.add('listDraws');
    for (const id of ids.slice(0, 2)) expect(await verify(id)).toMatchObject({ ok: false, problems: [], unchecked: ['draw_log'] });
  });
});

it('the order of a shoe in use is shown to nobody, auditors included; of a finished one it is', async () => {
  const { tableId, shoeId } = await k.shoeTable(await k.baccarat());
  const order = k.cards('A 3 9 T T T');
  await k.service.advancer.advance(shoeId);
  const roundId = await k.nextRound(tableId);
  await bet(roundId, 'player', k.player());
  const text = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? String(x) : x));
  const secret = (said: string) => { expect(said).not.toContain('5a'.repeat(32)); expect(said).not.toContain(order.slice(6, 12).join()); };
  for (const id of [shoeId, roundId]) {
    const b = await k.service.verifier.bundle(id);
    expect(b).toMatchObject({ shoeWithheld: true, draws: [{ purpose: 'shoe', value: null }, { value: null }], drawLog: [{ value: null }, { value: null }], verification: { ok: true } });
    expect(b.actions).toBeUndefined();
    secret(text(b));
    secret(text(await k.service.rounds.get(id)));
    secret(text(await k.outbox(id)));
  }
  await k.finish(roundId);
  for (const said of [await k.service.rounds.get(roundId), await k.service.rounds.results(tableId), await k.service.rounds.current(tableId), await k.outbox(roundId)]) secret(text(said));
  const { ids } = await table();
  const told = await k.service.verifier.bundle(ids[1]!);
  expect(told).toMatchObject({ shoeWithheld: false });
  expect(shoeCommitment(told.draws[0]!.value as number[], told.draws[1]!.value as string)).toBe(told.round.shoe!.commitment);
});

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ErrorCode } from '@gp/contracts';
import { withTx } from '@gp/db';
import { europeanRoulette } from '@gp/game-roulette';
import { GameRegistry } from '@gp/game-sdk';
import { Kit, down } from '../test/kit';
import { voidRound, type RoundRow, type Verification } from './index';

let k: Kit;
let key: string;
beforeAll(async () => { k = await Kit.create('rgs_damage'); key = await k.baccarat(); });
afterAll(async () => { await k?.stop(); });
afterEach(async () => { await k.query(`update tables set status = 'closed' where mode = 'live'`); k.skewMs = 0; k.rng.next = []; k.failures.length = 0; k.wallet.faults.down.clear(); });

const asOwner = async (sql: string, params: unknown[] = []) => {
  for (const t of ['round_draws', 'rounds']) await k.query(`alter table ${t} disable trigger user`);
  try { await k.query(sql, params); } finally { for (const t of ['round_draws', 'rounds']) await k.query(`alter table ${t} enable trigger user`); }
};
/** Two cards of the next round change places: the player would win. */
const swap = (shoeId: string) => asOwner(`update round_draws set value = jsonb_set(jsonb_set(value, '{3}', value->5), '{5}', value->3) where round_id = $1 and idx = 0`, [shoeId]);
const codes = (v: Verification) => [...new Set(v.problems.map((p) => p.code))].sort();
const verify = (id: string) => k.service.verifier.verifyRound(id);
const report = (roundId: string, actor = 'anna') => k.service.damage.report({ roundId, actor, reason: 'the shoe was changed, incident 7' });
const confirm = (roundId: string, actor = 'ben') => k.service.confirmDamage({ roundId, actor, reason: 'compared with the log of the RNG service' });
const actions = (target: string) => k.query('select actor, action, detail from operator_actions where target = $1 order by id', [target]);
const statusOf = async (tableId: string) => (await k.service.tables.list()).find((t) => t.tableId === tableId)!.status;

/** A round with a bet, whose shoe is damaged by `damage` while bets are taken. It is left where the engine refuses to deal it. */
async function stuck(damage: (shoeId: string) => Promise<unknown> = swap) {
  const { tableId, shoeId } = await k.shoeTable(key);
  k.cards('A 3 2S KS 4S 7S 9H');
  await k.service.advancer.advance(shoeId);
  const roundId = await k.nextRound(tableId);
  const p = k.player(1_000n);
  const { betId } = await k.service.bets.place({ roundId, playerId: p, betKey: 'a', currency: 'USD', amount: 100n, selection: { type: 'player' } });
  await damage(shoeId);
  k.skewMs += 20_000;
  expect(await k.service.advancer.advance(roundId)).toBe('DRAWING');
  return { tableId, shoeId, roundId, p, betId };
}

describe('a round that cannot be dealt because its shoe was damaged', () => {
  it('is called off by two people: the table stops, stakes go back at once, and the next shoe is a new one', async () => {
    const { tableId, shoeId, roundId, p } = await stuck();
    await expect(confirm(roundId), 'nobody has reported it').rejects.toMatchObject({ code: ErrorCode.INVALID_STATE, detail: { reason: 'not_reported' } });
    expect(await report(roundId)).toEqual({ roundId, tableId, shoeRoundId: shoeId, reportedBy: 'anna', reportedAt: expect.any(String) });
    expect(await statusOf(tableId)).toBe('closed');
    expect([(await k.round(roundId)).state, k.wallet.balance(`player:${p}:reserved`)], 'one person moves nothing').toEqual(['DRAWING', 100n]);
    for (const same of ['anna', 'Anna', ' anna ']) await expect(confirm(roundId, same)).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN, detail: { reason: 'second_person' } });
    expect((await k.round(roundId)).state).toBe('DRAWING');

    expect(await confirm(roundId)).toMatchObject({ state: 'VOIDED', voidReason: 'shoe_damaged', finishedAt: expect.any(String), results: null });
    expect([k.wallet.balance(`player:${p}:cash`), k.wallet.balance(`player:${p}:reserved`), k.wallet.total()]).toEqual([1_000n, 0n, 0n]);
    expect(await k.events(roundId)).toEqual(['opened', 'bet_accepted', 'locked', 'drawing', 'voided', 'bet_voided', 'refunded']);
    expect((await k.outbox(roundId)).map((e) => e.topic)).toEqual(['rgs.round.opened', 'rgs.bet.placed', 'rgs.round.locked', 'rgs.round.voided', 'rgs.bet.voided']);
    expect(await actions(roundId)).toEqual([
      { actor: 'anna', action: 'damaged_shoe_reported', detail: { reason: 'the shoe was changed, incident 7', shoeRoundId: shoeId } },
      { actor: 'ben', action: 'damaged_shoe_confirmed', detail: { reason: 'compared with the log of the RNG service', shoeRoundId: shoeId, reportedBy: 'anna' } },
    ]);
    expect((await actions(tableId)).at(-1)).toMatchObject({ actor: 'anna', action: 'table_updated', detail: { status: 'closed' } });
    expect((await k.service.rounds.get(shoeId)).shoe).toMatchObject({ finished: true });

    k.skewMs += 25_000;
    await k.service.rounds.openDue();
    expect((await k.service.rounds.current(tableId))!.roundId, 'the table stays closed until somebody opens it').toBe(roundId);
    await k.service.tables.update({ tableId, actor: 'ben', status: 'open' });
    const fresh = await k.nextRound(tableId);
    expect(await k.service.rounds.get(fresh)).toMatchObject({ shoe: { roundId: fresh, preparing: true } });
    k.cards('A 3 9 T T T');
    await k.service.advancer.advance(fresh);
    const next = await k.nextRound(tableId);
    await k.finish(next);
    for (const id of [fresh, next]) expect(await verify(id)).toMatchObject({ ok: true, problems: [] });
    expect(codes(await verify(roundId)), 'the one that was called off is never in order').toEqual(['draw_log', 'shoe', 'voided_with_cards']);
  });

  it('asking again changes nothing, whoever asks', async () => {
    const { roundId } = await stuck();
    const first = await report(roundId);
    expect(await report(roundId)).toEqual(first);
    expect(await report(roundId, 'cleo')).toEqual(first);
    const all = await Promise.allSettled([confirm(roundId), confirm(roundId), confirm(roundId, 'cleo'), k.service.advancer.advance(roundId), k.service.advancer.runDue()]);
    expect(all.filter((r) => r.status === 'rejected')).toEqual([]);
    expect(await confirm(roundId)).toMatchObject({ state: 'VOIDED' });
    expect(await report(roundId)).toEqual(first);
    expect((await actions(roundId)).map((a) => a.action)).toEqual(['damaged_shoe_reported', 'damaged_shoe_confirmed']);
    expect((await k.events(roundId)).filter((e) => e === 'voided')).toHaveLength(1);
  });

  it('closes the table again if somebody has opened it between the two', async () => {
    const { tableId, roundId } = await stuck();
    await report(roundId);
    await k.service.tables.update({ tableId, actor: 'dora', status: 'open' });
    await confirm(roundId);
    expect(await statusOf(tableId)).toBe('closed');
  });

  it('gives stakes back later when the wallet is away, and accepts that a reservation has run out', async () => {
    const [a, b] = [await stuck(), await stuck()];
    for (const { roundId } of [a, b]) await report(roundId);
    k.wallet.faults.down.add('refund');
    expect(await confirm(a.roundId)).toMatchObject({ state: 'VOIDED', finishedAt: null });
    k.wallet.faults.down.clear();
    k.skewMs += 60_000;
    await k.service.advancer.runDue();
    expect(await k.service.rounds.get(a.roundId)).toMatchObject({ finishedAt: expect.any(String) });
    k.wallet.expire(b.betId);
    expect(await confirm(b.roundId)).toMatchObject({ state: 'VOIDED', finishedAt: expect.any(String) });
    for (const { p } of [a, b]) expect(k.wallet.balance(`player:${p}:cash`)).toBe(1_000n);
  });

  it.each<[string, (shoeId: string) => Promise<unknown>]>([
    ['another salt', (id) => asOwner(`update round_draws set value = to_jsonb(repeat('00', 32)) where round_id = $1 and idx = 1`, [id])],
    ['no cards any more', (id) => asOwner('delete from round_draws where round_id = $1', [id])],
    ['cards that are none', (id) => asOwner(`update round_draws set value = 'null' where round_id = $1 and idx = 0`, [id])],
    ['draws under another name', (id) => asOwner(`update round_draws set purpose = 'x' where round_id = $1 and idx = 0`, [id])],
  ])('counts as damaged with %s', async (_what, damage) => {
    const { roundId, p } = await stuck(damage);
    await report(roundId);
    expect(await confirm(roundId)).toMatchObject({ state: 'VOIDED', voidReason: 'shoe_damaged' });
    expect(k.wallet.balance(`player:${p}:cash`)).toBe(1_000n);
  });

  it('a round of blackjack on a shoe with a cut card goes the same way', async () => {
    const { roundId: shoeId, tableId } = await k.handRound(await k.blackjack({ seats: 1, maxSeatsPerPlayer: 1, shuffle: 'cut-card', cutCard: 9 }));
    const p = k.player(1_000n);
    const sit = (roundId: string) => k.service.bets.place({ roundId, playerId: p, betKey: k.id('b'), currency: 'USD', amount: 100n, selection: { seat: 0 } });
    await sit(shoeId);
    k.shoe(['T 9', 'T 7']);
    k.skewMs += 20_000;
    await k.service.advancer.advance(shoeId);
    while ((await k.round(shoeId)).state === 'PLAYING') { k.skewMs += 15_100; await k.service.advancer.advance(shoeId); }
    const cash = k.wallet.balance(`player:${p}:cash`);
    k.skewMs += 20_000;
    const roundId = await k.nextRound(tableId);
    await sit(roundId);
    await asOwner(`update round_draws set value = jsonb_set(jsonb_set(value, '{8}', value->9), '{9}', value->8) where round_id = $1 and idx = 0`, [shoeId]);
    k.skewMs += 20_000;
    expect(await k.service.advancer.advance(roundId)).toBe('DEALING');
    await report(roundId);
    expect(await confirm(roundId)).toMatchObject({ state: 'VOIDED', voidReason: 'shoe_damaged' });
    expect(k.wallet.balance(`player:${p}:cash`)).toBe(cash);
    await k.service.tables.update({ tableId, actor: 'ben', status: 'open' });
    k.skewMs += 20_000;
    const fresh = await k.nextRound(tableId);
    expect(await k.service.rounds.get(fresh)).toMatchObject({ play: { shoe: { roundId: fresh } } });
    expect(await verify(fresh)).toMatchObject({ problems: [] });
  });
});

describe('it is no way to call off a round that can be dealt', () => {
  const intact = { code: ErrorCode.INVALID_STATE, detail: { reason: 'shoe_intact' } };
  it('a shoe that fits its commitment is refused, whatever else keeps the round from being dealt', async () => {
    const { tableId, shoeId } = await k.shoeTable(key);
    k.cards('A 3 2S KS 4S 7S 9H');
    await k.service.advancer.advance(shoeId);
    const roundId = await k.nextRound(tableId);
    const old = k.engine({ games: new GameRegistry([europeanRoulette]) });
    k.skewMs += 20_000;
    expect(await old.advancer.advance(roundId)).toBe('DRAWING');
    await expect(report(roundId)).rejects.toMatchObject(intact);
    await expect(old.damage.report({ roundId, actor: 'anna', reason: 'x' }), 'a build that cannot tell').rejects.toMatchObject({ code: ErrorCode.RGS_UNAVAILABLE });
    expect([await statusOf(tableId), await actions(roundId)]).toEqual(['open', []]);
  });
  it('a shoe that has been put right between the two is dealt, and the bets are paid', async () => {
    const { roundId, shoeId, p } = await stuck();
    await report(roundId);
    await swap(shoeId);
    await expect(confirm(roundId)).rejects.toMatchObject(intact);
    expect(await k.service.advancer.advance(roundId)).toBe('SETTLED');
    expect(k.wallet.balance(`player:${p}:cash`), 'the banker has won').toBe(900n);
    await expect(confirm(roundId)).rejects.toMatchObject({ code: ErrorCode.INVALID_STATE, detail: { reason: 'not_being_dealt' } });
  });
  it('nor any other round', async () => {
    const wrong = { code: ErrorCode.INVALID_STATE, detail: { reason: 'not_being_dealt' } };
    const { tableId, shoeId } = await k.shoeTable(key);
    await expect(report(shoeId), 'a shuffle').rejects.toMatchObject(wrong);
    await k.service.advancer.advance(shoeId);
    const open = await k.nextRound(tableId);
    await swap(shoeId);
    await expect(report(open), 'still open').rejects.toMatchObject(wrong);
    await expect(report((await k.liveRound()).roundId), 'another game').rejects.toMatchObject(wrong);
    await expect(report('nowhere')).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
    await expect(confirm('nowhere')).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
    for (const bad of [{ actor: '' }, { actor: '  ' }, { reason: '' }, { extra: 1 }]) await expect(k.service.damage.report({ roundId: open, actor: 'a', reason: 'r', ...bad } as never), JSON.stringify(bad)).rejects.toMatchObject({ code: ErrorCode.VALIDATION });
  });
  it('and the database asks for two people too, and for a round that is being dealt', async () => {
    const { roundId } = await stuck();
    const tryVoid = (reason: 'shoe_damaged' | 'operator' = 'shoe_damaged', id = roundId) => withTx(k.db.pool, async (c) => voidRound(c, (await k.round(id)) as RoundRow, new Date(), reason));
    const act = (actor: string, action: string) => k.query(`insert into operator_actions (at, actor, action, target, detail) values (now(), $1, $2, $3, '{}')`, [actor, action, roundId]);
    await expect(tryVoid()).rejects.toThrow('two people');
    await act('anna', 'damaged_shoe_reported');
    await expect(tryVoid()).rejects.toThrow('two people');
    await act(' ANNA', 'damaged_shoe_confirmed');
    await expect(tryVoid()).rejects.toThrow('two people');
    await act('ben', 'damaged_shoe_confirmed');
    await expect(tryVoid('operator')).rejects.toThrow('the cards of this round exist already');
    const { roundId: other } = await k.liveRound();
    await expect(tryVoid('shoe_damaged', other)).rejects.toThrow('no shoe of an earlier round');
    await tryVoid();
    expect(await k.round(roundId)).toMatchObject({ state: 'VOIDED', void_reason: 'shoe_damaged' });
  });
  it('a crash between the two halves of the refund is made good by the workers', async () => {
    const { roundId, p } = await stuck();
    await report(roundId);
    k.wallet.faults.failNext('refund', 'after', down(ErrorCode.WALLET_UNAVAILABLE));
    await k.service.damage.confirm({ roundId, actor: 'ben', reason: 'r' });
    await k.service.advancer.runDue();
    k.skewMs += 60_000;
    await k.service.advancer.runDue();
    expect(await k.service.rounds.get(roundId)).toMatchObject({ finishedAt: expect.any(String) });
    expect(k.wallet.balance(`player:${p}:cash`)).toBe(1_000n);
  });
});

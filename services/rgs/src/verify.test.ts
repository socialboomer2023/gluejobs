import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ErrorCode, type LedgerEntry } from '@gp/contracts';
import { GameRegistry } from '@gp/game-sdk';
import { coinFlip } from '@gp/game-sdk/testing';
import { fingerprint } from '@gp/idempotency';
import { Kit, RED, ROULETTE_CONFIG, down, straight } from '../test/kit';
import { withTx } from '@gp/db';
import { appendRoundEvent, compareRtp, runVerifyCli, type Verification } from './index';

let k: Kit;
beforeAll(async () => { k = await Kit.create('rgs_verify'); });
afterAll(async () => { await k?.stop(); });
afterEach(() => { k.skewMs = 0; k.rng.next = []; for (const f of [k.wallet.faults, k.rng.faults]) f.down.clear(); });

const codes = (v: Verification) => [...new Set(v.problems.map((p) => p.code))].sort();
/** What an owner of the database could do. */
const asOwner = async (sql: string, params: unknown[] = []) => {
  const tables = ['rounds', 'bets', 'round_draws', 'round_events', 'game_configs', 'round_exposure'];
  for (const t of tables) await k.query(`alter table ${t} disable trigger user`);
  try { await k.query(sql, params); } finally { for (const t of tables) await k.query(`alter table ${t} enable trigger user`); }
};

/** A settled live round: number 17, one bet of 100 on it, one of 50 on red, one refused and one cancelled bet. */
const live = async () => {
  const { roundId } = await k.liveRound();
  const p = k.player(1000n);
  const win = await k.service.bets.place({ roundId, playerId: p, betKey: 'w', currency: 'USD', amount: 100n, selection: straight(17) });
  const lose = await k.service.bets.place({ roundId, playerId: p, betKey: 'l', currency: 'USD', amount: 50n, selection: RED });
  await expect(k.service.bets.place({ roundId, playerId: k.player(1n), betKey: 'r', currency: 'USD', amount: 50n, selection: RED })).rejects.toThrow();
  k.wallet.faults.failNext('reserve', 'after', down(ErrorCode.WALLET_UNAVAILABLE));
  await expect(k.service.bets.place({ roundId, playerId: p, betKey: 'c', currency: 'USD', amount: 50n, selection: RED })).rejects.toThrow();
  k.skewMs = 20_000;
  k.rng.next = [17];
  expect(await k.service.advancer.advance(roundId)).toBe('SETTLED');
  k.skewMs = 0;
  return { roundId, win: win.betId, lose: lose.betId, player: p };
};
const fair = async () => {
  const p = k.player(1000n);
  const { roundId } = await k.service.rounds.openInstant({ playerId: p, roundKey: 'v', tableId: 'solo' });
  await k.service.bets.place({ roundId, playerId: p, betKey: 'b', currency: 'USD', amount: 100n, selection: RED });
  await k.service.rounds.play({ roundId, playerId: p, clientSeed: 'seed' });
  expect(await k.service.advancer.advance(roundId)).toBe('SETTLED');
  return { roundId };
};
const voided = async () => {
  const { roundId } = await k.liveRound();
  const p = k.player(1000n);
  await k.service.bets.place({ roundId, playerId: p, betKey: 'b', currency: 'USD', amount: 100n, selection: RED });
  await k.service.rounds.void({ roundId, actor: 'a', reason: 'b' });
  expect(await k.service.advancer.advance(roundId)).toBe('VOIDED');
  return { roundId };
};
const verify = (roundId: string) => k.service.verifier.verifyRound(roundId);

describe('verifyRound', () => {
  it.each([['live', live], ['fair', fair], ['voided', voided]] as const)('finds nothing wrong with a sound %s round', async (_n, make) => {
    const { roundId } = await make();
    expect(await verify(roundId)).toMatchObject({ roundId, ok: true, finished: true, problems: [], unchecked: [] });
  });
  it('checks what there is of a round that is not finished, and says so', async () => {
    const { roundId } = await k.liveRound();
    await k.service.bets.place({ roundId, playerId: k.player(), betKey: 'b', currency: 'USD', amount: 1n, selection: RED });
    expect(await verify(roundId)).toMatchObject({ ok: true, finished: false, state: 'OPEN', problems: [] });
  });
  it('is read-only', async () => {
    const { roundId } = await live();
    const calls = k.rng.calls.length + k.wallet.calls.length;
    const before = [await k.round(roundId), await k.query('select * from bets where round_id = $1 order by seq', [roundId])];
    await verify(roundId);
    expect([await k.round(roundId), await k.query('select * from bets where round_id = $1 order by seq', [roundId])]).toEqual(before);
    expect([...k.rng.calls, ...k.wallet.calls].length - calls).toBe(1); // listDraws
  });
  it('an unknown round is an error', async () => { await expect(verify('nope')).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND }); });

  it.each<[string, string, string[]]>([
    ['another outcome', `update rounds set outcome = '{"results":{"number":18},"display":{"number":18,"color":"red"}}' where round_id = $1`, ['outcome', 'outcome_hash']],
    ['another outcome with a fitting hash', `update rounds set outcome_hash = repeat('a', 64) where round_id = $1`, ['history', 'outcome_hash']],
    ['a changed payout', `update bets set payout = 3500 where round_id = $1 and bet_key = 'w'`, ['history', 'ledger', 'payout']],
    ['a payout for a loser', `update bets set payout = 100 where round_id = $1 and bet_key = 'l'`, ['history', 'ledger', 'payout']],
    ['a changed stake', `update bets set amount = 10 where round_id = $1 and bet_key = 'w'`, ['history', 'ledger', 'payout']],
    ['a changed selection', `update bets set selection = '{"type":"straight","numbers":[18]}' where round_id = $1 and bet_key = 'w'`, ['history', 'payout']],
    ['another player', `update bets set player_id = 'someone' where round_id = $1 and bet_key = 'w'`, ['history', 'ledger']],
    ['a changed draw', `update round_draws set value = '18' where round_id = $1`, ['draw_log', 'history', 'outcome', 'payout']],
    ['a changed draw id', `update round_draws set draw_id = 'forged' where round_id = $1`, ['draw_log', 'history']],
    ['a changed plan', `update rounds set draw_plan = '[{"spec":{"kind":"int","purpose":"spin","min":0,"max":35},"drawSeq":0}]' where round_id = $1`, ['draw_log', 'history']],
    ['another configuration version', `update rounds set config_version = 2 where round_id = $1`, ['history']],
    ['a changed event', `update round_events set data = '{"x":1}' where round_id = $1 and type = 'settling'`, ['chain']],
    ['a removed event', `delete from round_events where round_id = $1 and type = 'settled'`, ['chain', 'history']],
    ['an accepted bet that was never closed', `update bets set state = 'ACCEPTED', closed_at = null where round_id = $1 and bet_key = 'l'`, ['history', 'ledger', 'unfinished_bet']],
    ['a cancelled bet made to look accepted', `update bets set state = 'SETTLED', accepted_at = now(), payout = 0 where round_id = $1 and bet_key = 'c'`, ['history', 'ledger']],
  ])('finds %s', async (_what, sql, expected) => {
    const { roundId } = await live();
    if (sql.includes('config_version = 2') && (await k.service.configs.list('roulette')).length === 1) {
      await k.service.configs.create({ configKey: 'roulette', version: 2, gameId: 'european-roulette', gameVersion: '1.0.0', config: (await k.query(`select config from game_configs where config_key = 'roulette' and version = 1`))[0].config, createdBy: 't' });
    }
    await asOwner(sql, [roundId]);
    const v = await verify(roundId);
    expect(v.ok).toBe(false);
    expect(codes(v)).toEqual(expected);
  });

  it('finds a configuration that was edited afterwards, although it is cached', async () => {
    const config = { currencies: { USD: { exposureCap: '1000000', limits: { default: { min: '1', max: '1000' } } } }, game: {} };
    await k.service.configs.create({ configKey: 'edited', version: 1, gameId: 'european-roulette', gameVersion: '1.0.0', config, createdBy: 't' });
    const { roundId } = await k.liveRound('edited');
    await k.service.rounds.void({ roundId, actor: 'a', reason: 'b' });
    await k.service.advancer.advance(roundId);
    expect((await verify(roundId)).ok).toBe(true);
    await asOwner(`update game_configs set config = jsonb_set(config, '{game,payouts,straight}', '36') where config_key = 'edited'`);
    expect(codes(await verify(roundId))).toEqual(['config']);
  });

  describe('a configuration that was changed together with its hash', () => {
    /** Another paytable, with the hash that belongs to it. */
    const forge = async (key: string) => {
      const [{ config }] = await k.query('select config from game_configs where config_key = $1', [key]);
      config.game.payouts.straight = 34;
      await asOwner('update game_configs set config = $2::jsonb, config_hash = $3 where config_key = $1', [key, JSON.stringify(config), fingerprint(config)]);
    };
    it('is found by the hash that the round was opened with, although it gives the same result', async () => {
      await k.service.configs.create({ configKey: 'forged', version: 1, gameId: 'european-roulette', gameVersion: '1.0.0', config: ROULETTE_CONFIG, createdBy: 't' });
      const { roundId } = await k.liveRound('forged');
      k.skewMs = 20_000;
      await k.service.advancer.advance(roundId);
      expect((await verify(roundId)).ok).toBe(true);
      await forge('forged');
      expect(codes(await verify(roundId))).toEqual(['config']);
      await asOwner(`update game_configs set config_hash = repeat('a', 64) where config_key = 'forged'`);
      expect((await verify(roundId)).problems, 'one finding, not one per check').toMatchObject([{ code: 'config' }]);
    });
    it('is found by a build that no longer has the game, too', async () => {
      await k.service.configs.create({ configKey: 'forged-old', version: 1, gameId: 'european-roulette', gameVersion: '1.0.0', config: ROULETTE_CONFIG, createdBy: 't' });
      const { roundId } = await k.liveRound('forged-old');
      const without = k.engine({ games: new GameRegistry([coinFlip], { allowTestGames: true }) });
      expect(await without.verifier.verifyRound(roundId)).toMatchObject({ problems: [], unchecked: ['resolution'] });
      await asOwner(`update game_configs set config = jsonb_set(config, '{game,payouts,straight}', '34') where config_key = 'forged-old'`);
      expect(await without.verifier.verifyRound(roundId), 'changed without its hash').toMatchObject({ problems: [{ code: 'config' }], unchecked: ['resolution'] });
      await forge('forged-old');
      expect(await without.verifier.verifyRound(roundId)).toMatchObject({ problems: [{ code: 'config' }], unchecked: ['resolution'] });
    });
  });

  it('finds draws in the log of the RNG service that are not in the plan, and ones that are missing there', async () => {
    const a = await live();
    k.skewMs = 20_000; // after the lock, like the draw that counts
    await k.rng.draw({ roundId: a.roundId, drawSeq: 1, spec: { kind: 'int', purpose: 'spin', min: 0, max: 36 } });
    k.skewMs = 0;
    expect(codes(await verify(a.roundId))).toEqual(['draw_log']);
    const b = await live();
    k.rng.log.splice(k.rng.log.findIndex((d) => d.roundId === b.roundId), 1);
    expect(codes(await verify(b.roundId))).toEqual(['draw_log']);
    const c = await live();
    k.rng.log.find((d) => d.roundId === c.roundId)!.value = 18;
    expect(codes(await verify(c.roundId))).toEqual(['draw_log']);
  });

  it('points out a round that was voided although its result was determined, even when no draw was logged', async () => {
    const p = k.player(1000n);
    const { roundId } = await k.service.rounds.openInstant({ playerId: p, roundKey: 'given-up', tableId: 'solo' });
    await k.service.bets.place({ roundId, playerId: p, betKey: 'b', currency: 'USD', amount: 100n, selection: RED });
    await k.service.rounds.play({ roundId, playerId: p, clientSeed: 'seed' });
    k.rng.faults.down.add('draw');
    await k.service.advancer.advance(roundId);
    k.skewMs = 61_000;
    expect(await k.service.advancer.advance(roundId)).toBe('VOIDED');
    k.rng.faults.down.clear();
    expect(k.rng.log.filter((d) => d.roundId === roundId)).toEqual([]);
    expect(codes(await verify(roundId))).toEqual(['voided_after_client_seed']);
    // One whose player never gave a seed is in order.
    k.skewMs = 0;
    const idle = await k.service.rounds.openInstant({ playerId: k.player(), roundKey: 'idle', tableId: 'solo' });
    k.skewMs = 600_000;
    expect(await k.service.advancer.advance(idle.roundId)).toBe('VOIDED');
    expect((await verify(idle.roundId)).ok).toBe(true);
  });

  it('points out a voided round for which a result existed', async () => {
    const { roundId } = await voided();
    k.rng.gates.delete(roundId); // on hold as it is, the RNG service would refuse
    await k.rng.draw({ roundId, drawSeq: 0, spec: { kind: 'int', purpose: 'spin', min: 0, max: 36 } });
    expect(codes(await verify(roundId))).toEqual(['voided_but_drawn']);
  });

  describe('a draw that was made before betting had ended', () => {
    const draw = (roundId: string) => k.rng.log.find((d) => d.roundId === roundId)!;
    const lockedAt = async (roundId: string) => (await k.round(roundId)).locked_at.getTime() as number;
    it('is found by its position in the log, whatever its time says', async () => {
      const { roundId } = await live();
      await asOwner(`update round_events set data = jsonb_set(data, '{release,afterSeq}', to_jsonb($2::int)) where round_id = $1 and type = 'drawn'`, [roundId, draw(roundId).seq]);
      expect(codes(await verify(roundId))).toEqual(['chain', 'drawn_before_lock']);
    });
    it('is found by its time: more than a second early is no difference between two clocks', async () => {
      const { roundId } = await live();
      const at = await lockedAt(roundId);
      draw(roundId).createdAt = new Date(at - 1000).toISOString();
      expect((await verify(roundId)).ok).toBe(true);
      draw(roundId).createdAt = new Date(at - 1001).toISOString();
      expect(codes(await verify(roundId))).toEqual(['drawn_before_lock']);
    });
    it('is found to the millisecond where no release was recorded', async () => {
      const { roundId } = await live();
      await asOwner(`update round_events set data = data - 'release' where round_id = $1 and type = 'drawn'`, [roundId]);
      const at = await lockedAt(roundId);
      draw(roundId).createdAt = new Date(at).toISOString();
      expect(codes(await verify(roundId))).toEqual(['chain']);
      draw(roundId).createdAt = new Date(at - 1).toISOString();
      expect(codes(await verify(roundId))).toEqual(['chain', 'drawn_before_lock']);
    });
    it('is found while the round is still open', async () => {
      const { roundId } = await k.liveRound();
      k.rng.gates.delete(roundId);
      await k.rng.draw({ roundId, drawSeq: 0, spec: { kind: 'int', purpose: 'spin', min: 0, max: 36 } });
      expect(codes(await verify(roundId))).toEqual(['drawn_before_lock']);
    });
  });

  describe('the order and the times of what happened', () => {
    /** Writes the events of a round anew with correct hashes, as an owner of the database could. */
    const rewrite = async (roundId: string, change: (events: { type: string; data: any; at: Date }[]) => { type: string; data: any; at: Date }[]) => {
      const events = change((await k.query('select type, data, at from round_events where round_id = $1 order by seq', [roundId])) as never);
      await asOwner('delete from round_events where round_id = $1', [roundId]);
      await asOwner(`update rounds set events_count = 0, events_hash = repeat('0', 64) where round_id = $1`, [roundId]);
      for (const e of events) await withTx(k.db.pool, (c) => appendRoundEvent(c, roundId, e.type, e.data, e.at));
    };
    it('a chain written anew without a change is sound', async () => {
      const { roundId } = await live();
      await rewrite(roundId, (e) => e);
      expect((await verify(roundId)).problems).toEqual([]);
    });
    const move = (type: string, before: string) => (events: { type: string; data: any; at: Date }[]) => {
      const e = events.splice(events.findIndex((x) => x.type === type), 1)[0]!;
      events.splice(events.findIndex((x) => x.type === before), 0, e);
      return events;
    };
    const order = /^event \d+, \w+, is out of order$/;
    it.each<[string, Parameters<typeof rewrite>[1], RegExp?]>([
      ['a step that happened twice in a row', (e) => { const i = e.findIndex((x) => x.type === 'settling'); e.splice(i, 0, e[i]!); return e; }],
      ['a bet settled after the end of the round', move('settled', 'bet_settled')],
      ['a bet accepted after the lock', move('locked', 'bet_accepted')], ['a draw before the lock', move('drawn', 'locked')], ['a draw before it was requested', move('drawn', 'draw_requested')],
      ['a payment before the result', move('bet_settled', 'resolved')], ['something before the opening', move('opened', 'locked')], ['a lock that happened twice', (e) => [...e, e.find((x) => x.type === 'locked')!]],
      ['an event that nobody knows', (e) => [...e, { type: 'corrected', data: {}, at: e.at(-1)!.at }], /unknown type/],
      ['an event dated before the one that it follows', (e) => { e.at(-1)!.at = new Date(e.at(-2)!.at.getTime() - 1001); return e; }, /dated before/],
    ])('finds %s, although every hash is right', async (_what, change, problem = order) => {
      const { roundId } = await live();
      await rewrite(roundId, change);
      const v = await verify(roundId);
      expect(codes(v)).toEqual(['history']);
      expect(v.problems.map((p) => p.detail)).toContainEqual(expect.stringMatching(problem));
    });
    it('finds an acceptance after the time at which betting had to end', async () => {
      const { roundId, win } = await live();
      const late = new Date((await k.round(roundId)).closes_at.getTime());
      await rewrite(roundId, (e) => { for (const x of e) if (x.type !== 'opened') x.at = late; return e; });
      await asOwner('update bets set accepted_at = $2 where bet_id = $1', [win, late]);
      const { problems } = await verify(roundId);
      expect(problems.map((p) => p.detail)).toContain(`bet ${win} was accepted after betting had ended`);
    });
    it.each<[string, string]>([
      ['opened_at', `update rounds set opened_at = opened_at - interval '1 ms' where round_id = $1`], ['locked_at', `update rounds set locked_at = locked_at - interval '1 ms', draw_deadline_at = draw_deadline_at - interval '1 ms' where round_id = $1`],
      ['draw_deadline_at', `update rounds set draw_deadline_at = draw_deadline_at + interval '1 ms' where round_id = $1`], ['draw_requested_at', `update rounds set draw_requested_at = null where round_id = $1`],
      ['resolved_at', `update rounds set resolved_at = resolved_at + interval '1 ms' where round_id = $1`], ['finished_at', `update rounds set finished_at = finished_at + interval '1 ms' where round_id = $1`],
      ['accepted_at', `update bets set accepted_at = accepted_at - interval '1 ms' where round_id = $1 and bet_key = 'w'`], ['closed_at', `update bets set closed_at = closed_at + interval '1 ms' where round_id = $1 and bet_key = 'w'`],
      ['created_at of a draw', `update round_draws set created_at = created_at - interval '1 ms' where round_id = $1`],
    ])('finds a changed %s', async (_what, sql) => {
      const { roundId } = await live();
      await asOwner(sql, [roundId]);
      expect(codes(await verify(roundId))).toEqual(['history']);
    });
    it('finds a changed position of a draw in the log', async () => {
      const { roundId } = await live();
      await asOwner('update round_draws set log_seq = log_seq + 1 where round_id = $1', [roundId]);
      expect(codes(await verify(roundId))).toEqual(['draw_log', 'history']);
    });
  });

  it('finds a fair draw that does not follow from the seeds', async () => {
    const { roundId } = await fair();
    const { value } = k.rng.log.find((d) => d.roundId === roundId)!;
    const other = ((value as number) + 1) % 37;
    k.rng.log.find((d) => d.roundId === roundId)!.value = other;
    await asOwner(`update round_draws set value = $2::text::jsonb where round_id = $1`, [roundId, String(other)]);
    expect(codes(await verify(roundId))).toContain('fairness');
    const b = await fair();
    await asOwner(`update rounds set server_seed = repeat('a', 64) where round_id = $1`, [b.roundId]);
    expect(codes(await verify(b.roundId))).toEqual(['fairness', 'history']);
  });

  const ledger = async (key: (r: Awaited<ReturnType<typeof live>>) => string, change: (e: LedgerEntry) => LedgerEntry | null) => {
    const r = await live();
    const e = k.wallet.entries.get(key(r))!;
    const changed = change(structuredClone(e));
    if (changed) k.wallet.entries.set(key(r), changed); else k.wallet.entries.delete(key(r));
    return verify(r.roundId);
  };
  it.each<[string, (r: Awaited<ReturnType<typeof live>>) => string, (e: LedgerEntry) => LedgerEntry | null]>([
    ['a closing that is missing', (r) => `close:${r.win}`, () => null], ['a reservation that is missing', (r) => `reserve:${r.win}`, () => null],
    ['a refund instead of a settlement', (r) => `close:${r.win}`, (e) => ({ ...e, kind: 'refund' })],
    ['a payout to somebody else', (r) => `close:${r.win}`, (e) => ({ ...e, postings: e.postings.map((p) => (p.amount === 3600n ? { ...p, accountId: 'player:thief:cash' } : p)) })],
    ['another amount', (r) => `close:${r.win}`, (e) => ({ ...e, postings: e.postings.map((p) => (p.amount === 3600n ? { ...p, amount: 3601n } : p)) })],
    ['an additional posting', (r) => `close:${r.lose}`, (e) => ({ ...e, postings: [...e.postings, { accountId: 'house:rake', amount: 1n }] })],
    ['an entry of another round', (r) => `close:${r.win}`, (e) => ({ ...e, ref: 'other' })], ['another currency', (r) => `reserve:${r.win}`, (e) => ({ ...e, currency: 'EUR' })],
  ])('finds in the ledger %s', async (_what, key, change) => { expect(codes(await ledger(key, change))).toEqual(['ledger']); });
  it('finds a stake that a cancelled bet still holds', async () => {
    const { roundId } = await live();
    const [c] = await k.query(`select bet_id from bets where round_id = $1 and bet_key = 'c'`, [roundId]);
    k.wallet.entries.delete(`close:${c.bet_id}`);
    expect(codes(await verify(roundId))).toEqual(['ledger']);
  });

  describe('a bet that is open here and closed in the ledger', () => {
    /** A resolved round whose payments have not begun. */
    const unpaid = async (number: number) => {
      const { roundId } = await k.liveRound();
      const p = k.player(1000n);
      const { betId } = await k.service.bets.place({ roundId, playerId: p, betKey: 'w', currency: 'USD', amount: 100n, selection: straight(17) });
      k.skewMs = 20_000;
      k.rng.next = [number];
      k.wallet.faults.down.add('settle');
      expect(await k.service.advancer.advance(roundId)).toBe('SETTLING');
      expect(await verify(roundId)).toMatchObject({ ok: true, finished: false });
      return { roundId, betId, p };
    };
    it('is an unpaid winner when its reservation has expired: the stake is back, the payout is owed', async () => {
      const { roundId, betId, p } = await unpaid(17);
      k.wallet.expire(betId);
      expect(k.wallet.balance(`player:${p}:cash`)).toBe(1000n);
      const v = await verify(roundId);
      expect(v).toMatchObject({ ok: false, state: 'SETTLING', finished: false, problems: [{ code: 'unpaid_winner', detail: expect.stringMatching(new RegExp(`${betId}.*3600`)) }] });
      // Neither does it go away by itself.
      k.wallet.faults.down.clear();
      k.skewMs += 3_600_000;
      expect(await k.service.advancer.advance(roundId)).toBe('SETTLING');
      expect(codes(await verify(roundId))).toEqual(['unpaid_winner']);
    });
    it('is a problem of the books when the bet has lost, or there is no result yet', async () => {
      const lost = await unpaid(18);
      k.wallet.expire(lost.betId);
      expect(codes(await verify(lost.roundId))).toEqual(['ledger']);
      k.skewMs = 0;
      const { roundId } = await k.liveRound();
      const { betId } = await k.service.bets.place({ roundId, playerId: k.player(), betKey: 'b', currency: 'USD', amount: 100n, selection: RED });
      k.wallet.expire(betId);
      expect(codes(await verify(roundId))).toEqual(['ledger']);
    });
    it('is a problem of the books when it was paid and that is not recorded', async () => {
      const { roundId, betId } = await unpaid(17);
      k.wallet.faults.down.clear();
      await k.wallet.settle(betId, 3600n);
      expect(await verify(roundId)).toMatchObject({ problems: [{ code: 'ledger', detail: expect.stringContaining('open here') }] });
      expect(await k.service.advancer.advance(roundId)).toBe('SETTLED');
      expect((await verify(roundId)).ok, 'the next attempt records it').toBe(true);
    });
    it('is not reported when the engine records it while the round is being verified', async () => {
      const { roundId } = await unpaid(17);
      k.wallet.faults.down.clear();
      let once = false;
      k.wallet.faults.on = async (op) => { if (op === 'find' && !once) { once = true; await k.service.advancer.advance(roundId); } };
      try { expect(await verify(roundId)).toMatchObject({ ok: true, state: 'SETTLED', problems: [] }); } finally { k.wallet.faults.on = undefined; }
      expect(once).toBe(true);
    });
  });

  it('finds an exposure that is less than the worst case of the bets, or above the cap', async () => {
    const { roundId } = await live(); // 3600 + 100, and 100 of a bet that was cancelled at the end
    await asOwner('update round_exposure set liability = 3700 where round_id = $1', [roundId]);
    expect((await verify(roundId)).ok).toBe(true);
    await asOwner('update round_exposure set liability = 3699 where round_id = $1', [roundId]);
    expect(codes(await verify(roundId))).toEqual(['exposure']);
    await asOwner('delete from round_exposure where round_id = $1', [roundId]);
    expect(codes(await verify(roundId))).toEqual(['exposure']);
    const b = await live();
    await asOwner('update round_exposure set liability = 1000001 where round_id = $1', [b.roundId]);
    expect(codes(await verify(b.roundId))).toEqual(['exposure']);
  });

  it('what cannot be reached is unchecked, never fine', async () => {
    const { roundId } = await live();
    k.rng.faults.down.add('listDraws');
    expect(await verify(roundId)).toMatchObject({ ok: false, problems: [], unchecked: ['draw_log'] });
    k.wallet.faults.down.add('find');
    expect(await verify(roundId)).toMatchObject({ ok: false, problems: [], unchecked: ['draw_log', 'ledger'] });
  });
});

describe('the bundle for an auditor', () => {
  it('holds everything needed to work the round out again', async () => {
    const { roundId, win, player } = await live();
    const b = await k.service.verifier.bundle(roundId);
    expect(b.round).toMatchObject({ roundId, state: 'SETTLED', results: { number: 17 } });
    expect(b.config).toMatchObject({ configKey: 'roulette', version: b.round.configVersion, gameId: 'european-roulette', gameVersion: '1.0.0', configHash: expect.any(String), config: { game: { payouts: { straight: 35 } } } });
    expect(b.draws).toEqual([{ purpose: 'spin', drawSeq: 0, value: 17, drawId: expect.any(String) }]);
    expect(b.bets.map((x) => x.state).sort()).toEqual(['CANCELLED', 'REJECTED', 'SETTLED', 'SETTLED']);
    expect(b.bets.find((x) => x.betId === win)).toMatchObject({ playerId: player, amount: 100n, payout: 3600n, ledger: { reserve: { entryId: expect.any(String), kind: 'reserve' }, close: { entryId: expect.any(String), kind: 'settle' } } });
    expect(b.events.map((e) => e.type)[0]).toBe('opened');
    expect(b.exposure).toEqual([{ currency: 'USD', liability: '3800' }]);
    expect(b.verification.ok).toBe(true);
  });
});

describe('verification of many rounds', () => {
  const run = async (...argv: string[]) => { const lines: string[] = []; const code = await runVerifyCli(argv, { verifier: k.service.verifier, print: (l) => lines.push(l) }); return { code, text: lines.join('\n') }; };
  it('goes through all rounds of a period and exits with 1 when one is wrong', async () => {
    const from = new Date(Date.now() - 86_400_000).toISOString();
    const { roundId } = await live();
    const all = await run('--from', from);
    expect(all.code).toBe(1); // the rounds that were tampered with above
    expect(all.text).toMatch(/\d+ rounds: \d+ ok, \d+ with problems/);
    const total = Number((await k.query('select count(*) as n from rounds'))[0].n);
    expect(all.text).toContain(`${total} rounds:`);
    const later = (await k.round(roundId)).opened_at.toISOString();
    expect(await run('--from', later)).toMatchObject({ code: 0, text: expect.stringContaining('1 rounds: 1 ok, 0 with problems, 0 unchecked, 0 unfinished') });
    expect(await run('--round', roundId)).toMatchObject({ code: 0 });
  });
  it('exits with 1 when something could not be checked, or a round does not exist, and with 2 for wrong usage', async () => {
    const { roundId } = await live();
    k.rng.faults.down.add('listDraws');
    expect(await run('--round', roundId)).toMatchObject({ code: 1, text: expect.stringContaining('unchecked: draw_log') });
    expect(await run('--from', (await k.round(roundId)).opened_at.toISOString())).toMatchObject({ code: 1, text: expect.stringContaining('0 ok, 0 with problems, 1 unchecked') });
    expect((await run('--round', 'nope')).code).toBe(1);
    for (const bad of [[], ['--from', 'yesterday'], ['--all'], ['--round', 'a', '--from', '2026-01-01T00:00:00Z']]) expect((await run(...bad)).code, bad.join(' ')).toBe(2);
  });
  it('exits with 1 and names the rounds that should have ended long ago', async () => {
    const from = new Date(Date.now() - 1000);
    await k.query(`update tables set status = 'closed'`); // alone in its period
    k.skewMs = 3 * 86_400_000;
    const { roundId } = await k.liveRound();
    const period = ['--from', new Date(from.getTime() + k.skewMs).toISOString()];
    const closesAt = (await k.round(roundId)).closes_at.getTime() - Date.now();
    k.skewMs = closesAt + 5 * 60_000;
    expect(await run(...period)).toMatchObject({ code: 0, text: expect.stringContaining('1 unfinished') });
    k.skewMs = closesAt + 10 * 60_000 + 1000;
    const late = await run(...period);
    expect(late).toMatchObject({ code: 1, text: expect.stringContaining(`${roundId} OPEN overdue`) });
    expect(late.text).toContain('1 overdue');
    expect((await run(...period, '--overdue-minutes', '11')).code).toBe(0);
    expect((await run('--round', roundId, '--overdue-minutes', '11')).code).toBe(0);
    expect((await run('--round', roundId)).code).toBe(1);
    for (const bad of ['0', '-1', 'x', '1.5']) expect((await run(...period, '--overdue-minutes', bad)).code, bad).toBe(2);
    await k.service.advancer.advance(roundId);
    expect((await run(...period)).code).toBe(0);
  });
  it('compares the running totals with the bets when asked to', async () => {
    const rtp = (...argv: string[]) => { const lines: string[] = []; return runVerifyCli(argv, { verifier: k.service.verifier, print: (l) => lines.push(l), rtp: () => compareRtp(k.db.pool), rtpPatienceMs: 0 }).then((code) => ({ code, text: lines.join('\n') })); };
    const { roundId } = await live();
    await k.query(`insert into rtp_totals select r.game_id, r.config_key, r.config_version, r.table_id, b.currency, count(*), sum(b.amount), sum(b.payout) from bets b join rounds r using (round_id) where b.state = 'SETTLED' group by 1, 2, 3, 4, 5`);
    expect(await rtp('--rtp')).toMatchObject({ code: 0, text: expect.stringContaining('agree') });
    const { table_id: tableId } = await k.round(roundId);
    await k.query('update rtp_totals set paid = paid - 1 where table_id = $1', [tableId]);
    expect(await rtp('--rtp')).toMatchObject({ code: 1, text: expect.stringContaining(tableId) });
    expect((await rtp('--round', roundId, '--rtp')).code).toBe(1);
    expect((await rtp('--round', roundId)).code).toBe(0);
    // Events that are still on their way get a little time.
    let asked = 0;
    const late = await runVerifyCli(['--rtp'], { verifier: k.service.verifier, print: () => undefined, rtp: async () => (++asked < 3 ? compareRtp(k.db.pool) : []), rtpPatienceMs: 5000, rtpPauseMs: 1 });
    expect([late, asked]).toEqual([0, 3]);
    expect((await run('--rtp')).code, 'not available without the database').toBe(2);
  });
  it('a period without rounds is said to be empty, not fine', async () => { expect(await run('--from', '2090-01-01T00:00:00Z')).toMatchObject({ code: 1, text: expect.stringContaining('no rounds') }); });
});

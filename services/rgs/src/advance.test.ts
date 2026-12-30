import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ErrorCode, PlatformError } from '@gp/contracts';
import { europeanRoulette } from '@gp/game-roulette';
import { GameRegistry } from '@gp/game-sdk';
import { COIN_CONFIG } from '@gp/game-sdk/testing';
import { verifyFairDraw } from '@gp/fair';
import { Kit, RED, down, straight } from '../test/kit';
import type { PlaceBet, RgsService } from './index';

let k: Kit;
beforeAll(async () => { k = await Kit.create('rgs_adv'); });
afterAll(async () => { await k?.stop(); });
afterEach(async () => {
  k.skewMs = 0; k.failures.length = 0; k.rng.next = [];
  for (const f of [k.wallet.faults, k.rng.faults]) { f.on = undefined; f.down.clear(); }
  k.wallet.rules = () => null;
  expect(k.wallet.total(), 'money is neither made nor lost').toBe(0n);
});

const place = (roundId: string, playerId: string, over: Partial<PlaceBet> = {}) => k.service.bets.place({ roundId, playerId, betKey: k.id('key'), currency: 'USD', amount: 100n, selection: RED, ...over });
const advance = (roundId: string, s: RgsService = k.service) => s.advancer.advance(roundId);
/** To the end of the betting. */
const close = () => { k.skewMs = Math.max(k.skewMs, 20_000); };

describe('a live round', () => {
  it('goes from open to settled in one go, and pays what the wheel says', async () => {
    const { roundId } = await k.liveRound();
    const [a, b] = [k.player(1000n), k.player(1000n)];
    const wins = await place(roundId, a, { selection: straight(17) });
    const loses = await place(roundId, b, { selection: RED });
    const both = await place(roundId, b, { selection: { type: 'odd' }, amount: 50n });
    expect(await advance(roundId), 'nothing to do yet').toBe('OPEN');
    close();
    k.rng.next = [17];
    expect(await advance(roundId)).toBe('SETTLED');
    expect(await k.service.rounds.get(roundId)).toMatchObject({ state: 'SETTLED', results: { number: 17 }, display: { number: 17, color: 'black' }, draws: [{ purpose: 'spin', drawSeq: 0, value: 17, drawId: expect.any(String) }], finishedAt: expect.any(String) });
    expect(await k.service.bets.get(wins.betId, a)).toMatchObject({ state: 'SETTLED', payout: 3600n });
    expect(await k.service.bets.get(loses.betId, b)).toMatchObject({ state: 'SETTLED', payout: 0n });
    expect(await k.service.bets.get(both.betId, b)).toMatchObject({ state: 'SETTLED', payout: 100n });
    expect([k.wallet.balance(`player:${a}:cash`), k.wallet.balance(`player:${b}:cash`)]).toEqual([4500n, 950n]);
    expect(k.wallet.reserved()).toBe(0n);
    expect(await k.events(roundId)).toEqual(['opened', 'bet_accepted', 'bet_accepted', 'bet_accepted', 'locked', 'drawing', 'draw_requested', 'drawn', 'resolved', 'settling', 'bet_settled', 'bet_settled', 'bet_settled', 'settled']);
    const out = await k.outbox(roundId);
    expect(out.map((e) => e.topic).filter((t) => t.startsWith('rgs.round'))).toEqual(['opened', 'locked', 'resolved', 'settled'].map((t) => `rgs.round.${t}`));
    expect(out.at(-1)).toMatchObject({ topic: 'rgs.round.settled', payload: { totals: [{ currency: 'USD', bets: 3, wagered: '250', paid: '3700' }] } });
    expect(out.filter((e) => e.topic === 'rgs.bet.settled')).toHaveLength(3);
    expect((await k.round(roundId)).due_at).toBeNull();
    const movements = k.wallet.movements.length;
    expect(await advance(roundId), 'again changes nothing').toBe('SETTLED');
    expect(k.wallet.movements).toHaveLength(movements);
  });

  it('is drawn without bets too, and with a game of two draws', async () => {
    const empty = await k.liveRound();
    const coin = await k.liveRound('coin');
    const p = k.player(1000n);
    await place(coin.roundId, p, { selection: { type: 'double', side: 'tails' } });
    close();
    expect(await advance(empty.roundId)).toBe('SETTLED');
    k.rng.next = [1, 1];
    expect(await advance(coin.roundId)).toBe('SETTLED');
    expect((await k.service.rounds.get(coin.roundId)).draws.map((d) => [d.purpose, d.drawSeq, d.value])).toEqual([['flip', 0, 1], ['flip', 1, 1]]);
    expect(k.wallet.balance(`player:${p}:cash`)).toBe(1000n - 100n + 380n);
  });

  it('advanced by many workers at once is drawn once and paid once', async () => {
    const { roundId } = await k.liveRound();
    const p = k.player(10_000n);
    for (let i = 0; i < 6; i++) await place(roundId, p, { selection: straight(i) });
    close();
    k.rng.next = [3];
    await Promise.all(Array.from({ length: 8 }, () => advance(roundId, k.engine())));
    expect((await k.round(roundId)).state).toBe('SETTLED');
    expect(k.rng.log.filter((d) => d.roundId === roundId)).toHaveLength(1);
    expect(k.wallet.movements.filter((m) => m.startsWith('close:')).length).toBe(new Set(k.wallet.movements.filter((m) => m.startsWith('close:'))).size);
    expect(k.wallet.balance(`player:${p}:cash`)).toBe(10_000n - 600n + 3600n);
    const events = await k.events(roundId);
    for (const once of ['locked', 'drawing', 'drawn', 'resolved', 'settling', 'settled']) expect(events.filter((e) => e === once), once).toHaveLength(1);
    expect(events.filter((e) => e === 'bet_settled')).toHaveLength(6);
  });
});

describe('drawing', () => {
  it('waits while the RNG service is away, and goes on when it is back', async () => {
    const { roundId } = await k.liveRound();
    const b = await place(roundId, k.player());
    close();
    k.rng.faults.down.add('draw');
    expect(await advance(roundId)).toBe('DRAWING');
    expect(k.failures).toContainEqual(expect.objectContaining({ operation: 'draw', code: ErrorCode.RNG_UNAVAILABLE, roundId }));
    const { due_at, attempts } = await k.round(roundId);
    expect(attempts).toBe(1);
    expect(due_at.getTime()).toBeGreaterThan(Date.now() + k.skewMs - 1000);
    k.rng.faults.down.clear();
    expect(await advance(roundId)).toBe('SETTLED');
    expect((await k.bet(b.betId)).state).toBe('SETTLED');
    expect((await k.round(roundId)).attempts).toBe(0);
  });

  it('voids the round at its deadline, not before, and returns every stake', async () => {
    const { roundId } = await k.liveRound();
    const [p, q] = [k.player(1000n), k.player(1000n)];
    const b = await place(roundId, p); await place(roundId, q, { selection: straight(0) });
    close();
    k.rng.faults.down.add('draw');
    await advance(roundId);
    k.skewMs = 20_000 + 59_000;
    expect(await advance(roundId)).toBe('DRAWING');
    k.skewMs = 20_000 + 62_000;
    expect(await advance(roundId)).toBe('VOIDED');
    expect(await k.service.rounds.get(roundId)).toMatchObject({ state: 'VOIDED', voidReason: 'draw_timeout', results: null, draws: [], finishedAt: expect.any(String) });
    expect(await k.service.bets.get(b.betId, p)).toMatchObject({ state: 'VOIDED', payout: null });
    expect([k.wallet.balance(`player:${p}:cash`), k.wallet.balance(`player:${q}:cash`), k.wallet.reserved()]).toEqual([1000n, 1000n, 0n]);
    expect((await k.outbox(roundId)).map((e) => e.topic).slice(-3)).toEqual(['rgs.round.voided', 'rgs.bet.voided', 'rgs.bet.voided']);
    k.rng.faults.down.clear();
    expect(await advance(roundId), 'a voided round is never drawn').toBe('VOIDED');
    expect(k.rng.log.filter((d) => d.roundId === roundId)).toEqual([]);
  });

  it('a stake that the wallet has returned by itself is as good as refunded', async () => {
    const { roundId } = await k.liveRound();
    const p = k.player(1000n);
    const b = await place(roundId, p);
    k.wallet.expire(b.betId);
    await k.service.rounds.void({ roundId, actor: 'a', reason: 'b' });
    expect(await advance(roundId)).toBe('VOIDED');
    expect((await k.round(roundId)).finished_at).not.toBeNull();
    expect((await k.bet(b.betId)).state).toBe('VOIDED');
    expect(k.wallet.balance(`player:${p}:cash`)).toBe(1000n);
  });

  it('uses a draw that arrives in the last attempt after the deadline', async () => {
    const { roundId } = await k.liveRound();
    close();
    k.rng.faults.down.add('draw');
    await advance(roundId);
    k.rng.faults.down.clear();
    k.skewMs = 200_000;
    expect(await advance(roundId)).toBe('SETTLED');
  });

  it('a lost answer changes nothing: the RNG service gives the same draw again', async () => {
    const { roundId } = await k.liveRound();
    close();
    k.rng.next = [5, 6];
    k.rng.faults.failNext('draw', 'after', down(ErrorCode.RNG_UNAVAILABLE));
    expect(await advance(roundId)).toBe('DRAWING');
    expect(await advance(roundId)).toBe('SETTLED');
    expect((await k.service.rounds.get(roundId)).results).toEqual({ number: 5 });
  });

  it('two workers that get different answers from a broken RNG: the first stored result counts, and the other raises an alarm', async () => {
    const { roundId } = await k.liveRound();
    const p = k.player(1000n);
    await place(roundId, p, { selection: straight(1) });
    close();
    const broken = (value: number, before: () => Promise<unknown>) => k.engine({ rng: Object.assign(Object.create(k.rng), { draw: async (r: { roundId: string; spec: { purpose: string } }) => { await before(); return { drawId: `x${value}-${roundId}`, roundId: r.roundId, drawSeq: 0, purpose: 'spin', mode: 'standard', value, seq: value }; } }) });
    const slow = broken(2, () => advance(roundId, broken(1, async () => undefined)));
    expect(await advance(roundId, slow)).toBe('SETTLED');
    expect((await k.service.rounds.get(roundId)).results).toEqual({ number: 1 });
    expect(k.wallet.balance(`player:${p}:cash`)).toBe(4500n);
    expect(k.failures).toContainEqual(expect.objectContaining({ operation: 'drawMismatch', roundId }));
  });

  it('a second worker with another answer finds the draw stored but not evaluated: it uses the stored one, also after the deadline', async () => {
    for (const late of [false, true]) {
      const { roundId } = await k.liveRound();
      const p = k.player(1000n);
      await place(roundId, p, { selection: straight(1) });
      close();
      const answer = (value: number) => ({ drawId: `y${value}-${roundId}`, roundId, drawSeq: 0, purpose: 'spin', mode: 'standard', value, seq: value });
      const faulty = k.engine({ games: new GameRegistry([{ ...europeanRoulette, resolve: () => { throw new Error('bug'); } }]), rng: Object.assign(Object.create(k.rng), { draw: async () => answer(1) }) });
      k.failures.length = 0;
      const slow = k.engine({ rng: Object.assign(Object.create(k.rng), { draw: async () => { await advance(roundId, faulty); if (late) { k.skewMs += 120_000; throw down(ErrorCode.RNG_UNAVAILABLE); } return answer(2); } }) });
      expect(await advance(roundId, slow)).toBe(late ? 'DRAWING' : 'SETTLED');
      if (late) expect(await advance(roundId)).toBe('SETTLED');
      else expect(k.failures.map((f) => f.operation)).toEqual(['resolve', 'drawMismatch']);
      expect((await k.service.rounds.get(roundId)).results).toEqual({ number: 1 });
      expect(k.wallet.balance(`player:${p}:cash`)).toBe(4500n);
      k.skewMs = 0;
    }
  });

  it('is evaluated with the configuration that the round was opened with, not with a newer one', async () => {
    const { roundId } = await k.liveRound('coin');
    const p = k.player(1000n);
    await place(roundId, p, { selection: { type: 'single', side: 'heads' } });
    await k.service.configs.create({ configKey: 'coin', version: 2, gameId: 'coin-flip', gameVersion: '1.0.0', config: { ...COIN_CONFIG, game: { profitPercent: 90 } }, createdBy: 't' });
    close();
    k.rng.next = [0, 0];
    expect(await advance(roundId, k.engine())).toBe('SETTLED');
    expect(k.wallet.balance(`player:${p}:cash`)).toBe(1000n - 100n + 195n);
  });

  it('a value outside the plan is not stored', async () => {
    const { roundId } = await k.liveRound();
    close();
    k.rng.next = [37];
    expect(await advance(roundId)).toBe('DRAWING');
    expect(await k.query('select 1 from round_draws where round_id = $1', [roundId])).toEqual([]);
    expect(k.failures[0]).toMatchObject({ operation: 'draw' });
  });

  it('a draw that belongs to another round is not taken, and the round ends at its deadline all the same', async () => {
    const a = await k.liveRound();
    const b = await k.liveRound();
    const p = k.player(1000n);
    await place(b.roundId, p);
    close();
    await advance(a.roundId);
    const { drawId } = k.rng.log.find((d) => d.roundId === a.roundId)!;
    const broken = k.engine({ rng: Object.assign(Object.create(k.rng), { draw: async (r: { roundId: string }) => ({ drawId, roundId: r.roundId, drawSeq: 0, purpose: 'spin', mode: 'standard', value: 1, seq: 1 }) }) });
    expect(await advance(b.roundId, broken)).toBe('DRAWING');
    k.skewMs = 90_000;
    expect(await advance(b.roundId, broken)).toBe('VOIDED');
    expect(k.wallet.balance(`player:${p}:cash`)).toBe(1000n);
  });

  it('a round that was drawn but cannot be evaluated keeps its draw, is not voided at the deadline, and is resolved by a sound build', async () => {
    const { roundId } = await k.liveRound();
    const p = k.player(1000n);
    await place(roundId, p, { selection: straight(9) });
    close();
    k.rng.next = [9];
    const faulty = k.engine({ games: new GameRegistry([{ ...europeanRoulette, resolve: () => { throw new Error('bug'); } }]) });
    expect(await advance(roundId, faulty)).toBe('DRAWING');
    expect(k.failures).toContainEqual(expect.objectContaining({ operation: 'resolve', roundId, retryable: false }));
    k.skewMs = 500_000;
    expect(await advance(roundId, faulty)).toBe('DRAWING');
    expect((await k.service.rounds.get(roundId)).draws, 'nobody is told a draw that is not a result yet').toEqual([]);
    expect(await advance(roundId)).toBe('SETTLED');
    expect(k.rng.calls.filter((c) => c === 'draw').length).toBeGreaterThan(0);
    expect(k.wallet.balance(`player:${p}:cash`)).toBe(4500n);
  });
});

describe('the first request for the draws of a round', () => {
  const early = (roundId: string) => { k.rng.gates.delete(roundId); return k.rng.draw({ roundId, drawSeq: 0, spec: { kind: 'int', purpose: 'spin', min: 0, max: 36 } }); };

  it('is recorded before it is made, and comes after the check that there are none, and the release', async () => {
    const { roundId } = await k.liveRound();
    expect(k.rng.gates.get(roundId)).toEqual({ held: true });
    close();
    k.rng.calls.length = 0;
    k.rng.faults.on = async (op, at) => { if (op === 'release' && at === 'before') expect((await k.events(roundId)).at(-1)).toBe('draw_requested'); };
    expect(await advance(roundId)).toBe('SETTLED');
    expect(k.rng.calls).toEqual(['listDraws', 'release', 'draw']);
    const [{ data }] = await k.query(`select data from round_events where round_id = $1 and type = 'drawn'`, [roundId]);
    expect(data.release).toEqual({ roundId, held: true, afterSeq: expect.any(Number), releasedAt: expect.any(String) });
  });

  it('a draw that this engine or another one has asked for itself is not mistaken for a stranger’s', async () => {
    const { roundId } = await k.liveRound();
    close();
    k.rng.faults.failNext('draw', 'after', down(ErrorCode.RNG_UNAVAILABLE));
    expect(await advance(roundId)).toBe('DRAWING');
    expect(k.rng.log.filter((d) => d.roundId === roundId)).toHaveLength(1);
    expect(await advance(roundId, k.engine())).toBe('SETTLED');
    // Another worker draws between the moment at which this one asks for the list and the moment at which it judges it.
    const b = await k.liveRound();
    k.skewMs += 20_000;
    const slow = k.engine({ rng: Object.assign(Object.create(k.rng), { listDraws: async (id: string) => { expect(await advance(id, k.engine({ games: new GameRegistry([{ ...europeanRoulette, resolve: () => { throw new Error('bug'); } }]) }))).toBe('DRAWING'); return k.rng.listDraws(id); } }) });
    expect(await advance(b.roundId, slow)).toBe('SETTLED');
  });

  it('voids the round and returns the stakes when a draw is there already, without asking for another', async () => {
    const { roundId } = await k.liveRound();
    const p = k.player(1000n);
    const d = await early(roundId);
    await place(roundId, p, { selection: straight(d.value as number) });
    close();
    k.rng.calls.length = 0;
    expect(await advance(roundId)).toBe('VOIDED');
    expect(k.rng.calls).toEqual(['listDraws']);
    expect(await k.service.rounds.get(roundId)).toMatchObject({ voidReason: 'predrawn' });
    expect(k.wallet.balance(`player:${p}:cash`)).toBe(1000n);
    expect(k.failures).toContainEqual(expect.objectContaining({ operation: 'predrawn', roundId }));
  });

  it('is not made while the RNG service cannot say whether there are draws', async () => {
    const { roundId } = await k.liveRound();
    close();
    k.rng.faults.down.add('listDraws');
    k.rng.calls.length = 0;
    expect(await advance(roundId)).toBe('DRAWING');
    expect(k.rng.calls).toEqual(['listDraws']);
    k.rng.faults.down.clear();
    expect(await advance(roundId)).toBe('SETTLED');
  });

  it('of a round that was voided meanwhile is not made at all', async () => {
    const { roundId } = await k.liveRound();
    close();
    const slow = k.engine({ rng: Object.assign(Object.create(k.rng), { listDraws: async () => { k.skewMs += 120_000; k.rng.faults.down.add('listDraws'); await advance(roundId); k.rng.faults.down.clear(); return []; } }) });
    k.rng.calls.length = 0;
    expect(await advance(roundId, slow)).toBe('VOIDED');
    expect(k.rng.calls).not.toContain('draw');
  });
});

describe('settling', () => {
  it('survives an outage of the wallet at any bet, and pays each once', async () => {
    const { roundId } = await k.liveRound();
    const p = k.player(1000n);
    for (let i = 0; i < 5; i++) await place(roundId, p, { selection: straight(i) });
    close();
    k.rng.next = [4];
    k.wallet.faults.failNext('settle', 'after', down(ErrorCode.WALLET_UNAVAILABLE));
    k.wallet.faults.failNext('settle', 'before', down(ErrorCode.LEDGER_UNAVAILABLE));
    expect(await advance(roundId)).toBe('SETTLING');
    expect((await k.outbox(roundId)).map((e) => e.topic)).not.toContain('rgs.round.settled');
    expect((await k.round(roundId)).due_at).not.toBeNull();
    k.wallet.faults.down.add('settle');
    k.skewMs += 60_000;
    expect(await advance(roundId)).toBe('SETTLING');
    k.wallet.faults.down.clear();
    k.skewMs += 60_000;
    expect(await advance(roundId)).toBe('SETTLED');
    expect(k.wallet.balance(`player:${p}:cash`)).toBe(500n + 3600n);
    expect((await k.outbox(roundId)).filter((e) => e.topic === 'rgs.bet.settled')).toHaveLength(5);
  });

  it('a bet that another worker has closed while the wallet was answering is not recorded twice', async () => {
    const { roundId } = await k.liveRound();
    const p = k.player(1000n);
    await place(roundId, p, { selection: straight(4) });
    close();
    k.rng.next = [4];
    let once = false;
    k.wallet.faults.on = async (op, at) => { if (op === 'settle' && at === 'after' && !once) { once = true; expect(await advance(roundId, k.engine())).toBe('SETTLED'); k.skewMs += 10; } };
    expect(await advance(roundId)).toBe('SETTLED');
    expect((await k.events(roundId)).filter((e) => e === 'bet_settled')).toHaveLength(1);
    expect((await k.outbox(roundId)).filter((e) => e.topic === 'rgs.bet.settled')).toHaveLength(1);
  });

  it('a wallet that contradicts the engine keeps the round open and raises an alarm; the other bets are paid', async () => {
    const { roundId } = await k.liveRound();
    const [p, q] = [k.player(1000n), k.player(1000n)];
    const lost = await place(roundId, p, { selection: straight(8) });
    await place(roundId, q, { selection: straight(8) });
    k.wallet.expire(lost.betId);
    close();
    k.rng.next = [8];
    expect(await advance(roundId)).toBe('SETTLING');
    expect(k.wallet.balance(`player:${q}:cash`)).toBe(4500n);
    expect(await k.bet(lost.betId)).toMatchObject({ state: 'ACCEPTED', payout: '3600', last_error: 'INVALID_STATE', close_attempts: 1 });
    expect(k.failures).toContainEqual(expect.objectContaining({ operation: 'closeBet', betId: lost.betId, roundId, code: ErrorCode.INVALID_STATE }));
    const before = k.wallet.calls.length;
    await advance(roundId);
    expect(k.wallet.calls.length, 'not asked again at once').toBe(before);
    k.skewMs += 3_600_000;
    expect(await advance(roundId)).toBe('SETTLING');
    expect((await k.bet(lost.betId)).close_attempts).toBe(2);
  });
});

describe('bets that were not accepted', () => {
  /** Leaves a bet behind whose first attempt got no answer. */
  const doubtful = async (at: 'before' | 'after') => {
    const { roundId } = await k.liveRound();
    const p = k.player(1000n);
    k.wallet.faults.failNext('reserve', at, down(ErrorCode.WALLET_UNAVAILABLE));
    await expect(place(roundId, p, { betKey: 'x' })).rejects.toThrow();
    const [bet] = await k.query('select bet_id from bets where round_id = $1', [roundId]);
    return { roundId, p, betId: bet.bet_id as string };
  };

  it('reserved without an answer: the stake is returned, the bet takes no part', async () => {
    const { roundId, p, betId } = await doubtful('after');
    expect(k.wallet.balance(`player:${p}:reserved`)).toBe(100n);
    close();
    expect(await advance(roundId)).toBe('SETTLED');
    expect(await k.bet(betId)).toMatchObject({ state: 'CANCELLED', payout: null, accepted_at: null });
    expect(k.wallet.balance(`player:${p}:cash`)).toBe(1000n);
    expect((await k.outbox(roundId)).at(-1)).toMatchObject({ topic: 'rgs.round.settled', payload: { totals: [] } });
    expect((await k.outbox(roundId)).filter((e) => e.topic.startsWith('rgs.bet'))).toEqual([]);
  });

  it('unknown to the wallet: believed only when no request can be on its way any more', async () => {
    const { roundId, p, betId } = await doubtful('before');
    close();
    expect(await advance(roundId)).toBe('SETTLING');
    expect((await k.bet(betId)).state).toBe('CANCELLING');
    // The request was only slow, and lands now.
    await k.wallet.reserve({ betId, roundId, playerId: p, currency: 'USD', amount: 100n, game: 'g', ttlMs: 1 });
    k.skewMs += 61_000;
    expect(await advance(roundId)).toBe('SETTLED');
    expect((await k.bet(betId)).state).toBe('CANCELLED');
    expect(k.wallet.balance(`player:${p}:cash`)).toBe(1000n);
    const other = await doubtful('before');
    k.skewMs += 20_000;
    await advance(other.roundId);
    k.skewMs += 61_000;
    expect(await advance(other.roundId)).toBe('SETTLED');
  });

  it('a reservation that lands after everybody has given up on it is returned at once', async () => {
    const { roundId } = await k.liveRound();
    const p = k.player(1000n);
    let once = false;
    // The request hangs longer than any grace period: the round is over when it reaches the wallet.
    k.wallet.faults.on = async (op, at) => {
      if (op !== 'reserve' || at !== 'before' || once) return;
      once = true;
      k.skewMs = 90_000;
      expect(await advance(roundId)).toBe('SETTLED');
    };
    await expect(place(roundId, p, { betKey: 'x' })).rejects.toMatchObject({ code: ErrorCode.INVALID_STATE, detail: { reason: 'betting_closed' } });
    expect([k.wallet.balance(`player:${p}:cash`), k.wallet.balance(`player:${p}:reserved`)]).toEqual([1000n, 0n]);
    expect((await k.query('select state from bets where round_id = $1', [roundId]))).toEqual([{ state: 'CANCELLED' }]);
  });

  it('a reservation that lands too late while the wallet then goes away is reported, and the wallet returns it in time', async () => {
    const { roundId } = await k.liveRound();
    const p = k.player(1000n);
    let once = false;
    k.wallet.faults.on = async (op, at) => {
      if (op !== 'reserve' || at !== 'before' || once) return;
      once = true;
      k.skewMs = 90_000;
      await advance(roundId);
      k.wallet.faults.down.add('refund');
    };
    await expect(place(roundId, p, { betKey: 'x' })).rejects.toMatchObject({ detail: { reason: 'betting_closed' } });
    expect(k.failures).toContainEqual(expect.objectContaining({ operation: 'returnLateStake', roundId, code: ErrorCode.WALLET_UNAVAILABLE }));
  });

  it('unknown to the wallet: the time runs from the last attempt, not from the first', async () => {
    const { roundId, p, betId } = await doubtful('before');
    k.skewMs = 15_000;
    k.wallet.faults.failNext('reserve', 'before', down(ErrorCode.WALLET_UNAVAILABLE));
    await expect(place(roundId, p, { betKey: 'x' })).rejects.toThrow();
    close();
    await advance(roundId);
    k.skewMs = 65_000; // more than the grace after the first attempt, less after the second
    expect(await advance(roundId)).toBe('SETTLING');
    expect((await k.bet(betId)).state).toBe('CANCELLING');
    k.skewMs = 80_000;
    expect(await advance(roundId)).toBe('SETTLED');
  });

  it.each<[string, () => void]>([['would now allow it', () => undefined], ['would now deny it', () => { k.wallet.rules = () => new PlatformError(ErrorCode.RULE_VIOLATION, 'no', { rule: 'x' }); }]])('pending in the wallet itself, whose rules %s: a decision is forced and the stake is back', async (_w, setRules) => {
    const { roundId, p, betId } = await doubtful('before');
    k.wallet.bets.set(betId, { betId, roundId, playerId: p, currency: 'USD', amount: 100n, state: 'PENDING', payout: null });
    setRules();
    close();
    expect(await advance(roundId)).toBe('SETTLED');
    expect((await k.bet(betId)).state).toBe('CANCELLED');
    expect([k.wallet.balance(`player:${p}:cash`), k.wallet.balance(`player:${p}:reserved`)]).toEqual([1000n, 0n]);
  });

  it.each(['REJECTED', 'EXPIRED'] as const)('%s by the wallet: nothing is reserved', async (state) => {
    const { roundId, p, betId } = await doubtful('before');
    k.wallet.bets.set(betId, { betId, roundId, playerId: p, currency: 'USD', amount: 100n, state, payout: null });
    close();
    expect(await advance(roundId)).toBe('SETTLED');
    expect((await k.bet(betId)).state).toBe('CANCELLED');
  });

  it('are looked at again when their time comes, however long the round stays open', async () => {
    const p = k.player(1000n);
    const { roundId } = await k.service.rounds.openInstant({ playerId: p, roundKey: 'long', tableId: 'solo' });
    for (const error of [down(ErrorCode.WALLET_UNAVAILABLE), new PlatformError(ErrorCode.RULE_VIOLATION, 'no', { rule: 'x' })]) {
      k.wallet.faults.failNext('reserve', 'before', error);
      await expect(place(roundId, p, { betKey: 'x' })).rejects.toThrow();
    }
    expect(await advance(roundId)).toBe('OPEN');
    const [bet] = await k.query('select state, due_at, last_attempt_at from bets where round_id = $1', [roundId]);
    expect(bet).toMatchObject({ state: 'CANCELLING', due_at: new Date(bet.last_attempt_at.getTime() + 60_000) });
    expect((await k.round(roundId)).due_at).toEqual(bet.due_at);
  });

  it('are cleared while the round is still open, and their absence is not mistaken for the end of betting', async () => {
    const { roundId } = await k.liveRound();
    const p = k.player(1000n);
    k.wallet.faults.failNext('reserve', 'after', down(ErrorCode.WALLET_UNAVAILABLE));
    await expect(place(roundId, p, { betKey: 'x' })).rejects.toThrow();
    k.wallet.faults.failNext('reserve', 'after', new PlatformError(ErrorCode.INSUFFICIENT_FUNDS, 'odd'));
    await expect(place(roundId, p, { betKey: 'x' })).rejects.toMatchObject({ code: ErrorCode.INSUFFICIENT_FUNDS });
    expect(k.wallet.balance(`player:${p}:reserved`)).toBe(100n);
    await k.service.advancer.runDue();
    expect(k.wallet.balance(`player:${p}:cash`)).toBe(1000n);
    const r = await k.round(roundId);
    expect(r.state).toBe('OPEN');
    expect(r.due_at).toEqual(r.closes_at);
    expect((await place(roundId, p)).state).toBe('ACCEPTED');
  });
});

describe('a fair round', () => {
  const played = async (clientSeed = 'my-seed') => {
    const p = k.player(1000n);
    const { roundId, commitment } = await k.service.rounds.openInstant({ playerId: p, roundKey: 'f', tableId: 'solo' });
    const b = await place(roundId, p, { selection: RED });
    await k.service.rounds.play({ roundId, playerId: p, clientSeed });
    return { p, roundId, commitment: commitment!, b };
  };

  it('ends with everything the player needs to check it', async () => {
    const { roundId, commitment, p, b } = await played();
    expect(await advance(roundId)).toBe('SETTLED');
    const r = await k.service.rounds.get(roundId);
    expect(r.commitment).toBe(commitment);
    expect(verifyFairDraw({ serverSeedHex: r.serverSeed!, commitment, clientSeed: 'my-seed', roundId, drawSeq: 0, spec: r.drawPlan[0]!.spec, claimed: r.draws[0]!.value })).toBe(true);
    const won = (await k.service.bets.get(b.betId, p)).payout!;
    expect(k.wallet.balance(`player:${p}:cash`)).toBe(900n + won);
    expect(k.rng.calls.filter((c) => c !== 'listDraws').slice(-4)).toEqual(['setClientSeed', 'draw', 'close', 'reveal']);
    expect(await k.events(roundId)).toContain('revealed');
    const told = await k.query(`select topic, version, payload->>'playerId' as player from outbox where payload->>'roundId' = $1 and topic like 'rgs.round.%' order by id`, [roundId]);
    expect(told, 'whose round it is, so that nobody else is told').toEqual(['opened', 'locked', 'resolved', 'settled'].map((t) => ({ topic: `rgs.round.${t}`, version: 2, player: p })));
  });

  it('is paid although the seed cannot be revealed yet, and revealed later', async () => {
    const { roundId } = await played();
    k.rng.faults.down.add('reveal');
    expect(await advance(roundId)).toBe('SETTLED');
    expect(await k.service.rounds.get(roundId)).toMatchObject({ state: 'SETTLED', serverSeed: null });
    expect((await k.round(roundId)).due_at).not.toBeNull();
    k.rng.faults.down.clear();
    await advance(roundId);
    expect((await k.service.rounds.get(roundId)).serverSeed).toMatch(/^[0-9a-f]{64}$/);
    expect((await k.round(roundId)).due_at).toBeNull();
  });

  it('raises an alarm when the revealed seed is not the committed one, and does not show it', async () => {
    const { roundId } = await played();
    const liar = k.engine({ rng: Object.assign(Object.create(k.rng), { reveal: async () => ({ serverSeed: 'a'.repeat(64), commitment: 'b'.repeat(64), clientSeed: 'my-seed' }) }) });
    await advance(roundId, liar);
    expect((await k.service.rounds.get(roundId)).serverSeed).toBeNull();
    expect(k.failures).toContainEqual(expect.objectContaining({ operation: 'reveal', roundId }));
  });

  it('raises the same alarm when the client seed is not the one that the player gave', async () => {
    const { roundId } = await played();
    const other = k.engine({ rng: Object.assign(Object.create(k.rng), { reveal: async () => ({ ...(await k.rng.reveal(roundId)), clientSeed: 'another' }) }) });
    await advance(roundId, other);
    expect((await k.service.rounds.get(roundId)).serverSeed).toBeNull();
    expect(k.failures).toContainEqual(expect.objectContaining({ operation: 'reveal', roundId }));
    await advance(roundId);
    expect((await k.service.rounds.get(roundId)).serverSeed).not.toBeNull();
  });

  it('that nobody plays is voided at the end of its time, refunded and revealed', async () => {
    const p = k.player(1000n);
    const { roundId } = await k.service.rounds.openInstant({ playerId: p, roundKey: 'idle', tableId: 'solo' });
    await place(roundId, p);
    k.skewMs = 600_000;
    expect(await advance(roundId)).toBe('VOIDED');
    expect(await k.service.rounds.get(roundId)).toMatchObject({ voidReason: 'not_played', serverSeed: expect.stringMatching(/^[0-9a-f]{64}$/), clientSeed: null });
    expect(k.wallet.balance(`player:${p}:cash`)).toBe(1000n);
  });
});

describe('workers', () => {
  it('claim due rounds only, each once, and give a round of a dead worker back after the lease', async () => {
    const { roundId } = await k.liveRound();
    await k.service.advancer.runDue();
    expect((await k.round(roundId)).state).toBe('OPEN');
    close();
    const stop = new Error('dead');
    const dead = k.engine();
    dead.advancer.advance = async () => { throw stop; };
    await dead.advancer.runDue(1000);
    expect((await k.round(roundId)).state).toBe('OPEN');
    expect(k.failures).toContainEqual(expect.objectContaining({ operation: 'advance', roundId }));
    expect(await k.service.advancer.runDue(1000), 'the lease holds').toBe(0);
    k.skewMs += 31_000;
    await k.service.advancer.runDue(1000);
    expect((await k.round(roundId)).state).toBe('SETTLED');
  });

  it('of one kind leave the rounds of the other alone, and hand over what they have finished with', async () => {
    const { roundId } = await k.liveRound();
    await place(roundId, k.player());
    const run = (phase: 'draw' | 'close') => k.service.advancer.runDue(1000, undefined, phase);
    k.skewMs += 5_000; // nothing else that other tests have left behind
    while ((await run('draw')) + (await run('close')) > 0);
    k.skewMs += 20_000;
    await k.service.advancer.lockDue();
    const before = await k.round(roundId);
    expect(before.state).toBe('LOCKED');
    while ((await run('close')) > 0);
    expect(await k.round(roundId)).toEqual(before);
    expect(await run('draw')).toBeGreaterThan(0);
    const drawn = await k.round(roundId);
    expect(drawn.state).toBe('RESOLVED');
    expect(drawn.due_at.getTime(), 'due at once, not only after the lease').toBeLessThanOrEqual(Date.now() + k.skewMs);
    await run('close');
    expect((await k.round(roundId)).state).toBe('SETTLED');
  });

  it('a round played while a worker looks at it is not forgotten', async () => {
    const p = k.player(1000n);
    const { roundId } = await k.service.rounds.openInstant({ playerId: p, roundKey: 'w', tableId: 'solo' });
    await place(roundId, p);
    await k.query('update rounds set due_at = now() where round_id = $1', [roundId]);
    // Played between the moment at which the worker reads the round and the moment at which it goes away again.
    const engine = k.engine();
    let done = false;
    const pool = engine.advancer as unknown as { closeBets(...a: unknown[]): Promise<unknown> };
    const inner = pool.closeBets.bind(pool);
    pool.closeBets = async (...a) => { if (!done) { done = true; await k.service.rounds.play({ roundId, playerId: p, clientSeed: 's' }); } return inner(...a); };
    await engine.advancer.advance(roundId);
    const r = await k.round(roundId);
    expect(r.state === 'SETTLED' || r.due_at.getTime() <= Date.now() + 1000, `${r.state} due ${r.due_at}`).toBe(true);
  });
});

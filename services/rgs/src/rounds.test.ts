import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ErrorCode } from '@gp/contracts';
import { COIN_CONFIG } from '@gp/game-sdk/testing';
import { sha256Hex } from '@gp/fair';
import { Kit, RED } from '../test/kit';

let k: Kit;
beforeAll(async () => { k = await Kit.create('rgs_rounds'); });
afterAll(async () => { await k?.stop(); });

describe('rounds of a live table', () => {
  it('open with everything that decides them fixed', async () => {
    const { tableId, roundId } = await k.liveRound();
    const r = await k.service.rounds.get(roundId);
    expect(r).toMatchObject({ tableId, sequence: 1, mode: 'live', drawMode: 'standard', state: 'OPEN', gameId: 'european-roulette', gameVersion: '1.0.0', configKey: 'roulette', configVersion: 1, commitment: null, results: null, draws: [] });
    expect(r.drawPlan).toEqual([{ drawSeq: 0, spec: { kind: 'int', purpose: 'spin', min: 0, max: 36 } }]);
    expect(new Date(r.closesAt).getTime() - new Date(r.openedAt).getTime()).toBe(20_000);
    expect(r.bettingMsLeft).toBeGreaterThan(0);
    expect(r.bettingMsLeft).toBeLessThanOrEqual(20_000);
    expect(new Date(r.closesAt).getTime() - new Date(r.serverTime).getTime()).toBe(r.bettingMsLeft);
    expect(await k.outbox(roundId)).toMatchObject([{ topic: 'rgs.round.opened', partition_key: roundId, payload: { sequence: 1, mode: 'live', playerId: null } }]);
    const [opened] = await k.query('select data from round_events where round_id = $1', [roundId]);
    expect(opened.data).toMatchObject({ configHash: expect.stringMatching(/^[0-9a-f]{64}$/), drawPlan: r.drawPlan, configVersion: 1 });
  });

  it('two schedulers open one round, and none while the last one has no result', async () => {
    const { tableId, roundId } = await k.liveRound();
    k.skewMs = 0;
    await Promise.all(Array.from({ length: 10 }, () => k.engine().rounds.openDue()));
    k.skewMs = 31_000; // the cadence is over, but nothing was drawn
    try { await k.service.rounds.openDue(); } finally { k.skewMs = 0; }
    expect(await k.query('select round_id from rounds where table_id = $1', [tableId])).toEqual([{ round_id: roundId }]);
  });

  it('follow each other at the cadence, not earlier', async () => {
    const { tableId, roundId } = await k.liveRound();
    await k.service.rounds.void({ roundId, actor: 'ops', reason: 'test' });
    k.skewMs = 25_000;
    try {
      await k.service.rounds.openDue();
      expect((await k.service.rounds.current(tableId))!.roundId).toBe(roundId);
      k.skewMs = 30_100;
      await Promise.all(Array.from({ length: 10 }, () => k.engine().rounds.openDue()));
    } finally { k.skewMs = 0; }
    const rounds = await k.query('select sequence::int from rounds where table_id = $1 order by 1', [tableId]);
    expect(rounds.map((r) => r.sequence)).toEqual([1, 2]);
  });

  it('do not open at a closed table, and a table whose configuration fails does not stop the others', async () => {
    const a = await k.liveRound();
    await k.service.tables.update({ tableId: a.tableId, actor: 'ops', status: 'closed' });
    await k.service.rounds.void({ roundId: a.roundId, actor: 'ops', reason: 'x' });
    // A configuration that is only in force tomorrow.
    await k.service.configs.create({ configKey: 'tomorrow', version: 1, gameId: 'coin-flip', gameVersion: '1.0.0', config: COIN_CONFIG, createdBy: 't', effectiveFrom: new Date(Date.now() + 86_400_000) });
    await k.service.tables.create({ tableId: 'a-first', configKey: 'tomorrow', mode: 'live', bettingWindowMs: 10, cadenceMs: 10, drawDeadlineMs: 10, actor: 't' });
    k.skewMs = 31_000;
    try {
      const b = await k.liveRound();
      expect((await k.service.rounds.current(b.tableId))!.state).toBe('OPEN');
      expect((await k.service.rounds.current(a.tableId))!.state).toBe('VOIDED');
      expect(await k.service.rounds.current('a-first')).toBeNull();
    } finally { k.skewMs = 0; await k.service.tables.update({ tableId: 'a-first', actor: 't', status: 'closed' }); }
    expect(k.failures).toContainEqual(expect.objectContaining({ operation: 'openRound', code: ErrorCode.RGS_UNAVAILABLE }));
  });

  it('are put on hold in the RNG service before anybody can know them, and not opened without that', async () => {
    const tableId = k.id('gated');
    await k.service.tables.create({ tableId, configKey: 'roulette', mode: 'live', bettingWindowMs: 20_000, cadenceMs: 30_000, drawDeadlineMs: 60_000, actor: 't' });
    k.rng.faults.down.add('hold');
    try { await k.service.rounds.openDue(); } finally { k.rng.faults.down.clear(); }
    expect(await k.service.rounds.current(tableId)).toBeNull();
    let held: string | undefined;
    const real = k.rng.hold.bind(k.rng);
    const watching = k.engine({ rng: Object.assign(Object.create(k.rng), { hold: async (id: string) => { expect(await k.query('select 1 from rounds where round_id = $1', [id])).toEqual([]); held = id; return real(id); } }) });
    await watching.rounds.openDue();
    expect((await k.service.rounds.current(tableId))!.roundId).toBe(held);
    await expect(k.rng.draw({ roundId: held!, drawSeq: 0, spec: { kind: 'int', purpose: 'spin', min: 0, max: 36 } })).rejects.toMatchObject({ detail: { reason: 'round_not_released' } });
  });

  it('a scheduler that comes second keeps the id it has prepared for the next time', async () => {
    const tableId = k.id('gated');
    await k.service.tables.create({ tableId, configKey: 'roulette', mode: 'live', bettingWindowMs: 20_000, cadenceMs: 30_000, drawDeadlineMs: 60_000, actor: 't' });
    const holds: string[] = [];
    let overtaken = false;
    const second = k.engine({ rng: Object.assign(Object.create(k.rng), { hold: async (id: string) => { holds.push(id); const r = await k.rng.hold(id); if (!overtaken) { overtaken = true; await k.service.rounds.openDue(); } return r; } }) });
    await second.rounds.openDue();
    const first = (await k.service.rounds.current(tableId))!;
    expect(holds).toHaveLength(1);
    expect(first.roundId).not.toBe(holds[0]);
    await k.service.rounds.void({ roundId: first.roundId, actor: 'a', reason: 'b' });
    k.skewMs = 31_000;
    try { await second.rounds.openDue(); } finally { k.skewMs = 0; }
    expect((await k.service.rounds.current(tableId))!.roundId).toBe(holds[0]);
  });

  it('60 periods with two schedulers at once: exactly one round for each', async () => {
    const tableId = k.id('race');
    await k.service.tables.create({ tableId, configKey: 'roulette', mode: 'live', bettingWindowMs: 10, cadenceMs: 10, drawDeadlineMs: 10, actor: 't' });
    const schedulers = [k.engine(), k.engine()];
    const before = k.skewMs;
    try {
      for (let period = 1; period <= 60; period++) {
        await Promise.all(schedulers.map((s) => s.rounds.openDue()));
        const rounds = await k.query('select round_id, sequence::int as n from rounds where table_id = $1 order by sequence desc', [tableId]);
        expect(rounds.map((r) => r.n), `period ${period}`).toEqual(Array.from({ length: period }, (_, i) => period - i));
        await k.service.rounds.void({ roundId: rounds[0].round_id, actor: 'a', reason: 'b' });
        k.skewMs += 10;
      }
    } finally { k.skewMs = before; await k.service.tables.update({ tableId, actor: 't', status: 'closed' }); }
  });

  it('keep the configuration that they were opened with', async () => {
    const { roundId, tableId } = await k.liveRound('coin');
    await k.service.configs.create({ configKey: 'coin', version: 2, gameId: 'coin-flip', gameVersion: '1.0.0', config: { ...COIN_CONFIG, game: { profitPercent: 90 } }, createdBy: 't' });
    expect(await k.service.rounds.get(roundId)).toMatchObject({ configVersion: 1 });
    await k.service.rounds.void({ roundId, actor: 'ops', reason: 'x' });
    k.skewMs = 31_000;
    try { await k.service.rounds.openDue(); } finally { k.skewMs = 0; }
    expect(await k.service.rounds.current(tableId)).toMatchObject({ configVersion: 2, sequence: 2 });
  });
});

describe('rounds of one player', () => {
  const open = (playerId: string, roundKey = 'k1', tableId = 'solo') => k.service.rounds.openInstant({ playerId, roundKey, tableId });
  const bet = (roundId: string, playerId: string) => k.service.bets.place({ roundId, playerId, betKey: k.id('b'), currency: 'USD', amount: 10n, selection: RED });

  it('show the commitment and the plan before anything can be bet or seeded', async () => {
    const p = k.player();
    const r = await open(p);
    expect(r).toMatchObject({ mode: 'instant', drawMode: 'fair', state: 'OPEN', clientSeed: null, serverSeed: null, drawPlan: [{ drawSeq: 0, spec: { purpose: 'spin' } }] });
    expect(r.commitment).toBe(sha256Hex(k.rng.rounds.get(r.roundId)!.seed));
    expect(JSON.stringify(r), 'no player id in a round').not.toContain(p);
  });

  it('are opened once per key, also by callers at the same time', async () => {
    const p = k.player();
    const all = await Promise.all(Array.from({ length: 8 }, () => open(p, 'same')));
    expect(new Set(all.map((r) => r.roundId)).size).toBe(1);
    expect((await open(p, 'same')).roundId).toBe(all[0]!.roundId);
    expect((await open(k.player(), 'same')).roundId, 'keys belong to a player').not.toBe(all[0]!.roundId);
    await k.service.tables.create({ tableId: 'solo-b', configKey: 'roulette', mode: 'instant', bettingWindowMs: 1000, drawDeadlineMs: 1000, actor: 't' });
    await expect(open(p, 'same', 'solo-b')).rejects.toMatchObject({ code: ErrorCode.IDEMPOTENCY_CONFLICT });
  });

  it('are limited in number while they wait to be played', async () => {
    const p = k.player();
    const results = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => open(p, `n${i}`)));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(5);
    for (const r of results) if (r.status === 'rejected') expect(r.reason).toMatchObject({ code: ErrorCode.INVALID_STATE, detail: { reason: 'too_many_open_rounds' } });
  });

  it('need the RNG service: without a commitment there is no round', async () => {
    const p = k.player();
    for (const op of ['commit', 'hold']) {
      k.rng.faults.down.add(op);
      try { await expect(open(p), op).rejects.toMatchObject({ code: ErrorCode.RNG_UNAVAILABLE }); } finally { k.rng.faults.down.clear(); }
    }
    expect(await k.query('select 1 from rounds where player_id = $1', [p])).toEqual([]);
    expect((await open(p)).state).toBe('OPEN');
  });

  it.each<[string, object, ErrorCode]>([['an unknown table', { tableId: 'nope' }, ErrorCode.NOT_FOUND], ['a broken player', { playerId: 'a b' }, ErrorCode.VALIDATION], ['a broken key', { roundKey: '' }, ErrorCode.VALIDATION]])('refuse %s', async (_w, over, code) => {
    await expect(k.service.rounds.openInstant({ playerId: 'p', roundKey: 'k', tableId: 'solo', ...over })).rejects.toMatchObject({ code });
  });
  it('do not open at a live or a closed table', async () => {
    const { tableId } = await k.liveRound();
    await expect(open(k.player(), 'x', tableId)).rejects.toMatchObject({ code: ErrorCode.INVALID_STATE });
    await k.service.tables.create({ tableId: 'solo-c', configKey: 'roulette', mode: 'instant', bettingWindowMs: 1000, drawDeadlineMs: 1000, actor: 't' });
    await k.service.tables.update({ tableId: 'solo-c', actor: 't', status: 'closed' });
    await expect(open(k.player(), 'x', 'solo-c')).rejects.toMatchObject({ code: ErrorCode.INVALID_STATE });
  });

  it('are locked by playing them, once, with one client seed', async () => {
    const p = k.player();
    const { roundId } = await open(p);
    const play = (clientSeed: string, playerId = p) => k.service.rounds.play({ roundId, playerId, clientSeed });
    await expect(play('mine')).rejects.toMatchObject({ code: ErrorCode.INVALID_STATE, detail: { reason: 'no_accepted_bet' } });
    await bet(roundId, p);
    await expect(play('mine', k.player())).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
    for (const bad of ['', 'a b', 'x'.repeat(129)]) await expect(play(bad)).rejects.toMatchObject({ code: ErrorCode.VALIDATION });
    expect((await play('mine')).clientSeed).toBe('mine');
    const again = await play('mine');
    expect(again.clientSeed).toBe('mine');
    await expect(play('yours')).rejects.toMatchObject({ code: ErrorCode.IDEMPOTENCY_CONFLICT });
    await expect(bet(roundId, p)).rejects.toMatchObject({ code: ErrorCode.INVALID_STATE, detail: { reason: 'betting_closed' } });
    expect((await k.events(roundId)).filter((e) => e === 'locked')).toHaveLength(1);
  });

  it('cannot be played after their time', async () => {
    const p = k.player();
    const { roundId } = await open(p);
    await bet(roundId, p);
    k.skewMs = 600_001;
    try { await expect(k.service.rounds.play({ roundId, playerId: p, clientSeed: 's' })).rejects.toMatchObject({ code: ErrorCode.INVALID_STATE, detail: { reason: 'betting_closed' } }); } finally { k.skewMs = 0; }
  });
});

describe('voiding by hand', () => {
  it('is possible while a round is open, once, and leaves a trace', async () => {
    const { roundId } = await k.liveRound();
    const v = await k.service.rounds.void({ roundId, actor: 'anna', reason: 'wrong limits' });
    expect(v).toMatchObject({ state: 'VOIDED', voidReason: 'operator' });
    expect((await k.service.rounds.void({ roundId, actor: 'anna', reason: 'again' })).state).toBe('VOIDED');
    expect(await k.query('select actor, action, detail from operator_actions where target = $1', [roundId])).toEqual([{ actor: 'anna', action: 'round_voided', detail: { reason: 'wrong limits' } }]);
    expect((await k.outbox(roundId)).map((e) => e.topic)).toEqual(['rgs.round.opened', 'rgs.round.voided']);
  });
  it('is refused once a player has given their seed, for the operator could choose the rounds that are to count', async () => {
    const p = k.player();
    const { roundId } = await k.service.rounds.openInstant({ playerId: p, roundKey: 'v', tableId: 'solo' });
    await k.service.bets.place({ roundId, playerId: p, betKey: 'b', currency: 'USD', amount: 10n, selection: RED });
    await k.query(`update rounds set client_seed = 's', state = 'LOCKED', locked_at = now(), draw_deadline_at = now() where round_id = $1`, [roundId]);
    await expect(k.service.rounds.void({ roundId, actor: 'a', reason: 'b' })).rejects.toMatchObject({ code: ErrorCode.INVALID_STATE });
  });
  it('is refused for an unknown round, and without a name or a reason', async () => {
    await expect(k.service.rounds.void({ roundId: 'nope', actor: 'a', reason: 'b' })).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
    for (const bad of [{ actor: '' }, { reason: '' }]) await expect(k.service.rounds.void({ roundId: 'nope', actor: 'a', reason: 'b', ...bad })).rejects.toMatchObject({ code: ErrorCode.VALIDATION });
    await expect(k.service.rounds.get('nope')).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
  });
});

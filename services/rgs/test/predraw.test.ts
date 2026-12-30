import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '@gp/db';
import { DeterministicSeedSource, buildRngApp, createDrawService, rngMigrations, testSealKey, type DrawService } from '@gp/rng';
import { HttpRngClient } from '@gp/rng-client';
import type { RgsService, Verification } from '../src/index';
import { Kit, RED, straight } from './kit';

/**
 * Whoever knows a round id and its draw plan while betting is open can ask the RNG service for the draw, bet on it, and have the engine
 * find that draw in the log. Here against the real RNG service over HTTP.
 */
let k: Kit;
let rngDb: TestDatabase;
let draws: DrawService;
let url: string;
let app: ReturnType<typeof buildRngApp>;
/** As in production. */
let engine: RgsService;
/** One whose rounds were not put on hold: opened by an older version, or the hold was lost. */
let ungated: RgsService;
beforeAll(async () => {
  k = await Kit.create('rgs_predraw');
  rngDb = await createTestDatabase('rgs_predraw_n', [rngMigrations]);
  draws = await createDrawService({ pool: rngDb.pool, seedSource: new DeterministicSeedSource('predraw'), sealKey: testSealKey(8), now: () => new Date(Date.now() + k.skewMs) });
  app = buildRngApp(draws);
  url = await app.listen({ port: 0, host: '127.0.0.1' });
  const rng = new HttpRngClient(url);
  engine = k.engine({ rng });
  ungated = k.engine({ rng: Object.assign(Object.create(rng), { hold: async (roundId: string) => ({ roundId, held: true }) }) });
});
afterAll(async () => { await app?.close(); await draws?.shutdown(); await rngDb?.drop(); await k?.stop(); });
afterEach(() => { k.skewMs = 0; k.failures.length = 0; });

/** What the attacker sends, with nothing but what the public view of the round says. */
const preDraw = async (service: RgsService, roundId: string, mode: 'standard' | 'fair' = 'standard') => {
  const { drawPlan: [first] } = await service.rounds.get(roundId);
  const r = await fetch(`${url}/v1/draws`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ roundId, drawSeq: first!.drawSeq, spec: first!.spec, mode }) });
  return { status: r.status, body: (await r.json()) as any };
};
const codes = (v: Verification) => [...new Set(v.problems.map((p) => p.code))].sort();

describe('a draw that is asked for while betting is open', () => {
  it('is refused, and the round is then played as if nothing had happened', async () => {
    const { roundId } = await k.liveRound('roulette', engine);
    expect(await preDraw(engine, roundId)).toMatchObject({ status: 409, body: { error: { detail: { reason: 'round_not_released' } } } });
    await engine.bets.place({ roundId, playerId: k.player(), betKey: 'b', currency: 'USD', amount: 100n, selection: RED });
    k.skewMs = 20_000;
    expect(await engine.advancer.advance(roundId)).toBe('SETTLED');
    expect(await engine.verifier.verifyRound(roundId)).toMatchObject({ ok: true, problems: [] });
  });

  it('is refused in a fair round too, whose player could choose the seed that wins', async () => {
    const p = k.player();
    const { roundId } = await engine.rounds.openInstant({ playerId: p, roundKey: 'f', tableId: 'solo' });
    await fetch(`${url}/v1/rounds/${roundId}/client-seed`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ clientSeed: 'lucky' }) });
    expect((await preDraw(engine, roundId, 'fair')).status).toBe(409);
    await engine.bets.place({ roundId, playerId: p, betKey: 'b', currency: 'USD', amount: 100n, selection: RED });
    await engine.rounds.play({ roundId, playerId: p, clientSeed: 'lucky' });
    expect(await engine.advancer.advance(roundId)).toBe('SETTLED');
    expect(await engine.verifier.verifyRound(roundId)).toMatchObject({ ok: true, problems: [] });
  });
});

describe('a draw that exists all the same when betting ends', () => {
  it('is never used: the round is voided, the stake returned, an alarm raised, and the verifier says why', async () => {
    const { roundId } = await k.liveRound('roulette', ungated);
    const { status, body } = await preDraw(ungated, roundId);
    expect(status).toBe(200);
    const thief = k.player(1000n);
    const bet = await ungated.bets.place({ roundId, playerId: thief, betKey: 'sure', currency: 'USD', amount: 1000n, selection: straight(body.value) });
    k.skewMs = 20_000;
    expect(await ungated.advancer.advance(roundId)).toBe('VOIDED');
    expect(await ungated.rounds.get(roundId)).toMatchObject({ voidReason: 'predrawn', results: null, draws: [], finishedAt: expect.any(String) });
    expect(await k.bet(bet.betId)).toMatchObject({ state: 'VOIDED', payout: null });
    expect([k.wallet.balance(`player:${thief}:cash`), k.wallet.balance(`player:${thief}:reserved`)]).toEqual([1000n, 0n]);
    expect(k.failures).toContainEqual(expect.objectContaining({ operation: 'predrawn', roundId, retryable: false }));
    expect((await k.outbox(roundId)).find((e) => e.topic === 'rgs.round.voided')?.payload).toMatchObject({ reason: 'predrawn' });
    const v = await ungated.verifier.verifyRound(roundId);
    expect(codes(v)).toEqual(['drawn_before_lock', 'voided_but_drawn']);
  });

  it('is found also when it was made a moment before the lock, or after it by somebody else', async () => {
    const { roundId } = await k.liveRound('roulette', ungated);
    k.skewMs = 20_000;
    await preDraw(ungated, roundId);
    expect(await ungated.advancer.advance(roundId)).toBe('VOIDED');
    expect(codes(await ungated.verifier.verifyRound(roundId))).toContain('drawn_before_lock');
  });
});

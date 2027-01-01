import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deferred, until } from '@gp/broker/testing';
import { COIN_CONFIG } from '@gp/game-sdk/testing';
import { ErrorCode, PlatformError } from '@gp/contracts';
import { Kit, RED, down, straight } from '../test/kit';
import { buildRgsApp } from './index';

let k: Kit;
let app: ReturnType<typeof buildRgsApp>;
const logs: string[] = [];
beforeAll(async () => {
  k = await Kit.create('rgs_app');
  app = buildRgsApp(k.service, { logger: { level: 'info', stream: { write: (l: string) => { logs.push(l); } } } });
});
afterAll(async () => { await app?.close(); await k?.stop(); });

const call = (method: 'GET' | 'POST' | 'PATCH', url: string, payload?: unknown) => app.inject({ method, url, ...(payload === undefined ? {} : { payload: payload as object }) });
const bet = (o: object = {}) => ({ playerId: 'p', betKey: 'k', currency: 'USD', amount: '100', selection: RED, ...o });

describe('a live table over HTTP', () => {
  it('shows the round, takes a bet once, and tells what became of it', async () => {
    const { tableId, roundId } = await k.liveRound();
    const p = k.player(1000n);
    const current = (await call('GET', `/v1/tables/${tableId}/round`)).json();
    expect(current.round).toMatchObject({ roundId, state: 'OPEN', bettingMsLeft: expect.any(Number), serverTime: expect.any(String) });
    k.wallet.realityCheckDue = true;
    const placed = await call('POST', `/v1/rounds/${roundId}/bets`, bet({ playerId: p, selection: straight(17) }));
    k.wallet.realityCheckDue = false;
    expect([placed.statusCode, placed.json()]).toMatchObject([201, { state: 'ACCEPTED', amount: '100', payout: null, betType: 'straight', replayed: false, realityCheckDue: true }]);
    const again = await call('POST', `/v1/rounds/${roundId}/bets`, bet({ playerId: p, selection: straight(17) }));
    expect([again.statusCode, again.json()]).toMatchObject([200, { betId: placed.json().betId, replayed: true }]);
    k.skewMs = 20_000;
    k.rng.next = [17];
    await k.service.advancer.advance(roundId);
    k.skewMs = 0;
    expect((await call('GET', `/v1/rounds/${roundId}`)).json()).toMatchObject({ state: 'SETTLED', results: { number: 17 } });
    expect((await call('GET', `/v1/players/${p}/bets/${placed.json().betId}`)).json()).toMatchObject({ state: 'SETTLED', payout: '3600' });
    expect((await call('GET', `/v1/players/other/bets/${placed.json().betId}`)).statusCode).toBe(404);
    const history = (await call('GET', `/v1/players/${p}/history?limit=1`)).json();
    expect(history).toMatchObject({ items: [{ betId: placed.json().betId, payout: '3600', results: { number: 17 } }], next: null });
    const audit = (await call('GET', `/v1/audit/rounds/${roundId}`)).json();
    expect(audit).toMatchObject({ verification: { ok: true }, bets: [{ playerId: p, amount: '100', ledger: { close: { kind: 'settle' } } }] });
    expect((await call('POST', `/v1/audit/rounds/${roundId}/verify`)).json()).toMatchObject({ ok: true, finished: true });
    expect((await call('GET', '/v1/rtp')).json()).toEqual({ totals: [] });
  });

  it('a table of baccarat: bound shoe, bets by name, results for the scoreboard', async () => {
    const { tableId, shoeId } = await k.shoeTable(await k.baccarat());
    k.cards('A 3 2S KS 4S 7S 9H');
    await k.service.advancer.advance(shoeId);
    const roundId = await k.nextRound(tableId);
    const { round } = (await call('GET', `/v1/tables/${tableId}/round`)).json();
    expect(round).toMatchObject({ roundId, state: 'OPEN', draws: [], shoe: { roundId: shoeId, start: 2, commitment: expect.stringMatching(/^[0-9a-f]{64}$/), finished: false, preparing: false } });
    const p = k.player(1_000n);
    expect((await call('POST', `/v1/rounds/${roundId}/bets`, bet({ playerId: p, selection: { type: 'banker' } }))).json()).toMatchObject({ state: 'ACCEPTED', betType: 'banker' });
    expect((await call('POST', `/v1/rounds/${roundId}/bets`, bet({ playerId: p, betKey: 'k2', amount: '110', selection: { type: 'banker' } }))).statusCode).toBe(400);
    await k.finish(roundId);
    k.skewMs = 0;
    const { results } = (await call('GET', `/v1/tables/${tableId}/results`)).json();
    expect(results).toMatchObject([{ roundId: shoeId, results: { burn: { card: 'AS', count: 1 } } }, { roundId, results: { winner: 'banker', player: { total: 6 }, banker: { total: 7 } } }]);
    expect(JSON.stringify(results)).not.toContain(p);
    for (const t of ['solo', 'none', 'NOT%20ONE']) expect([404, 400]).toContain((await call('GET', `/v1/tables/${t}/results`)).statusCode);
  });

  it('everybody can read the rules of a table, the limits of its bets, and what they return', async () => {
    const { tableId } = await k.shoeTable(await k.baccarat({ dragonBonus: null }, { currencies: { USD: { exposureCap: '777777', limits: { player: { min: '20', max: '500' }, tie: { min: '20', max: '100' } } } } }));
    const r = (await call('GET', `/v1/tables/${tableId}/rules`)).json();
    expect(r).toMatchObject({ tableId, gameId: 'baccarat', gameVersion: '1.0.0', rulesVersion: 'baccarat-rules-1', configVersion: 1, rules: { decks: 8, cutCard: 402, banker: { rule: 'commission', commissionBps: 500 }, tiePays: 8 } });
    expect(r.limits).toEqual({ USD: { player: { min: '20', max: '500' }, tie: { min: '20', max: '100' } } });
    expect(r.rtp.map((e: any) => e.betType)).toEqual(['player', 'banker', 'tie', 'player_pair', 'banker_pair']);
    expect(Number(r.rtp[2].returned) / Number(r.rtp[2].staked)).toBeCloseTo(0.856404, 6);
    expect(JSON.stringify(r)).not.toContain('777777');
    expect((await call('GET', '/v1/tables/solo/rules')).json()).toMatchObject({ gameId: 'european-roulette', limits: { USD: { straight: { max: '1000' }, red: { max: '10000' } } } });
    expect((await call('GET', '/v1/tables/none/rules')).statusCode).toBe(404);
    expect((await call('GET', '/v1/tables/solo/rules?roundId=none&playerId=p')).statusCode).toBe(404);
    for (const q of ['round=x', 'roundId=a&roundId=b', 'roundId=a%20b', 'roundId=a&playerId=%20']) expect((await call('GET', `/v1/tables/solo/rules?${q}`)).statusCode, q).toBe(400);
  });

  it('a round for one player is shown to that player, one at a table to everybody', async () => {
    const [a, b] = [k.player(), k.player()];
    const { roundId } = (await call('POST', '/v1/instant-rounds', { playerId: a, roundKey: 'view', tableId: 'solo' })).json();
    const see = (player: string, id = roundId) => call('GET', `/v1/players/${player}/rounds/${id}`);
    const theirs = await see(b);
    expect([theirs.statusCode, theirs.json()]).toMatchObject([404, { error: { code: 'NOT_FOUND', message: 'unknown round', detail: { roundId } } }]);
    const { error } = (await see(b, 'nope')).json();
    expect({ ...theirs.json().error, detail: {}, requestId: '' }, 'as if it did not exist').toEqual({ ...error, detail: {}, requestId: '' });
    expect((await see(a)).json()).toMatchObject({ roundId, state: 'OPEN' });
    expect((await call('GET', `/v1/rounds/${roundId}`)).json(), 'for the back office').toMatchObject({ roundId });
    const live = await k.liveRound();
    for (const p of [a, b]) expect((await see(p, live.roundId)).json()).toMatchObject({ roundId: live.roundId, state: 'OPEN' });
    for (const bad of ['a%20b', 'a%00']) expect((await call('GET', `/v1/players/${bad}/rounds/${roundId}`)).statusCode).toBe(400);
  });

  it('answers refusals with their type and status', async () => {
    const { roundId } = await k.liveRound();
    const p = k.player(50n);
    const post = async (b: object, url = `/v1/rounds/${roundId}/bets`) => { const r = await call('POST', url, bet({ playerId: p, betKey: k.id('k'), ...b })); return [r.statusCode, r.json().error.code, r.json().error.detail.rule ?? r.json().error.detail.reason]; };
    expect(await post({ amount: '99999' })).toEqual([403, 'RULE_VIOLATION', 'bet_max']);
    expect(await post({ selection: { type: 'split', numbers: [1, 9] } })).toEqual([400, 'VALIDATION', expect.any(String)]);
    expect(await post({ amount: '51' })).toEqual([409, 'INSUFFICIENT_FUNDS', undefined]);
    expect(await post({}, '/v1/rounds/nope/bets')).toEqual([404, 'NOT_FOUND', undefined]);
    k.skewMs = 20_000;
    expect(await post({ amount: '1' })).toEqual([409, 'INVALID_STATE', 'betting_closed']);
    k.skewMs = 0;
  });

  /** What Postgres cannot store: a NUL, and half of a surrogate pair. */
  describe.each([['NUL', '\u0000', '%00'], ['half a character', '\ud800', null]] as const)('text with %s is a 400, never an outage', (_name, bad, encoded) => {
    const x = `a${bad}b`;
    const config = { configKey: 'nul', version: 1, gameId: 'european-roulette', gameVersion: '1.0.0', config: { currencies: {} }, createdBy: 'c' };
    const table = { tableId: 'nul', configKey: 'roulette', mode: 'live', bettingWindowMs: 1, cadenceMs: 1, drawDeadlineMs: 1, actor: 'a' };
    const bounds = { version: 2, rtpFloorBps: 8600, rtpCeilingBps: 9900, createdBy: 'c', reason: 'r' };
    const bodies: [string, 'POST' | 'PATCH', string, object][] = [
      ...(['playerId', 'betKey', 'currency', 'amount', 'selection'] as const).map((f): [string, 'POST', string, object] => [`bet.${f}`, 'POST', '/v1/rounds/r/bets', bet({ [f]: x })]),
      ['bet.selection.type', 'POST', '/v1/rounds/r/bets', bet({ selection: { type: x } })], ['a key in bet.selection', 'POST', '/v1/rounds/r/bets', bet({ selection: { [x]: 1 } })],
      ...(['playerId', 'roundKey', 'tableId'] as const).map((f): [string, 'POST', string, object] => [`instant.${f}`, 'POST', '/v1/instant-rounds', { playerId: 'p', roundKey: 'k', tableId: 'solo', [f]: x }]),
      ...(['playerId', 'clientSeed'] as const).map((f): [string, 'POST', string, object] => [`play.${f}`, 'POST', '/v1/rounds/r/play', { playerId: 'p', clientSeed: 's', [f]: x }]),
      ...(['actor', 'reason'] as const).map((f): [string, 'POST', string, object] => [`void.${f}`, 'POST', '/v1/rounds/r/void', { actor: 'a', reason: 'b', [f]: x }]),
      ...(['damaged-shoe', 'damaged-shoe/confirm'] as const).flatMap((u) => (['actor', 'reason'] as const).map((f): [string, 'POST', string, object] => [`${u}.${f}`, 'POST', `/v1/rounds/r/${u}`, { actor: 'a', reason: 'b', [f]: x }])),
      ...(['configKey', 'gameId', 'gameVersion', 'createdBy', 'effectiveFrom'] as const).map((f): [string, 'POST', string, object] => [`config.${f}`, 'POST', '/v1/game-configs', { ...config, [f]: x }]),
      ['config.config', 'POST', '/v1/game-configs', { ...config, config: { currencies: { [x]: 1 } } }],
      ...(['tableId', 'configKey', 'mode', 'actor'] as const).map((f): [string, 'POST', string, object] => [`table.${f}`, 'POST', '/v1/tables', { ...table, [f]: x }]),
      ...(['actor', 'configKey', 'status'] as const).map((f): [string, 'PATCH', string, object] => [`update.${f}`, 'PATCH', '/v1/tables/solo', { actor: 'a', [f]: x }]),
      ...(['createdBy', 'reason'] as const).map((f): [string, 'POST', string, object] => [`bounds.${f}`, 'POST', '/v1/platform/rtp-bounds', { ...bounds, [f]: x }]),
    ];
    it.each(bodies)('in %s', async (_what, method, url, body) => {
      const r = await call(method, url, body);
      expect([r.statusCode, r.json().error.code]).toEqual([400, 'VALIDATION']);
      expect(r.body, 'and it is not sent back').not.toMatch(/\\u0000|\\ud800/);
    });
    if (encoded !== null) it('in every path and query', async () => {
      const e = `a${encoded}`;
      for (const [method, url, body] of [
        ['GET', `/v1/tables/${e}/round`], ['GET', `/v1/rounds/${e}`], ['POST', `/v1/rounds/${e}/bets`, bet()], ['POST', `/v1/rounds/${e}/play`, { playerId: 'p', clientSeed: 's' }], ['POST', `/v1/rounds/${e}/void`, { actor: 'a', reason: 'b' }],
        ['GET', `/v1/players/${e}/bets/b`], ['GET', `/v1/players/p/bets/${e}`], ['GET', `/v1/players/${e}/history`], ['GET', `/v1/players/p/history?cursor=${e}`], ['GET', `/v1/players/p/history?limit=${e}`], ['PATCH', `/v1/tables/${e}`, { actor: 'a' }],
        ['GET', `/v1/game-configs/${e}`], ['GET', `/v1/rtp?gameId=${e}`], ['GET', `/v1/rtp?tableId=${e}`], ['GET', `/v1/audit/rounds/${e}`], ['POST', `/v1/audit/rounds/${e}/verify`],
      ] as const) expect((await call(method, url, body)).statusCode, `${method} ${url}`).toBe(400);
    });
    it('in calls that do not come over HTTP', async () => {
      const { configs, rounds, tables, verifier } = k.service;
      for (const ask of [
        () => configs.create({ ...config, config: { currencies: {} }, createdBy: x }), () => configs.list(x), () => configs.setPlatformRtp({ ...bounds, reason: x }), () => rounds.void({ roundId: 'r', actor: x, reason: 'b' }), () => rounds.void({ roundId: 'r', actor: 'a', reason: x }),
        () => tables.create({ ...table, mode: 'live', actor: x }), () => tables.update({ tableId: 'solo', actor: x }), () => verifier.verifyRound(x), () => verifier.bundle(x),
      ]) await expect(ask(), String(ask)).rejects.toMatchObject({ code: ErrorCode.VALIDATION });
    });
  });

  it.each([ErrorCode.WALLET_UNAVAILABLE, ErrorCode.RULES_UNAVAILABLE, ErrorCode.LEDGER_UNAVAILABLE])('%s is a 503 that says when to come back', async (code) => {
    const { roundId } = await k.liveRound();
    k.wallet.faults.failNext('reserve', 'before', down(code));
    const r = await call('POST', `/v1/rounds/${roundId}/bets`, bet({ playerId: k.player() }));
    expect([r.statusCode, r.headers['retry-after'], r.json().error.code]).toEqual([503, '1', code]);
  });
  it('a defect is a 503 that does not ask to be repeated, and says nothing about its cause', async () => {
    const { roundId } = await k.liveRound();
    k.wallet.faults.failNext('reserve', 'before', new TypeError('secret detail'));
    const r = await call('POST', `/v1/rounds/${roundId}/bets`, bet({ playerId: k.player() }));
    expect([r.statusCode, r.headers['retry-after'], r.json().error.code]).toEqual([503, undefined, 'RGS_UNAVAILABLE']);
    expect(r.body).not.toContain('secret detail');
    expect(logs.join('')).toContain('secret detail');
  });
});

describe('a provably-fair round over HTTP', () => {
  it('is opened, bet on, played and revealed', async () => {
    const p = k.player(1000n);
    const opened = (await call('POST', '/v1/instant-rounds', { playerId: p, roundKey: 'one', tableId: 'solo' })).json();
    expect(opened).toMatchObject({ state: 'OPEN', commitment: expect.stringMatching(/^[0-9a-f]{64}$/), drawPlan: [{ drawSeq: 0 }] });
    await call('POST', `/v1/rounds/${opened.roundId}/bets`, bet({ playerId: p }));
    const played = await call('POST', `/v1/rounds/${opened.roundId}/play`, { playerId: p, clientSeed: 'my-own-seed' });
    expect([played.statusCode, played.json()]).toMatchObject([200, { state: 'SETTLED', results: { number: expect.any(Number) }, serverSeed: expect.stringMatching(/^[0-9a-f]{64}$/), clientSeed: 'my-own-seed', commitment: opened.commitment }]);
    expect((await call('POST', `/v1/rounds/${opened.roundId}/play`, { playerId: p, clientSeed: 'my-own-seed' })).json().results).toEqual(played.json().results);
  });
  it('that cannot be drawn now is answered as it stands, and finished later', async () => {
    const p = k.player(1000n);
    const { roundId } = (await call('POST', '/v1/instant-rounds', { playerId: p, roundKey: 'two', tableId: 'solo' })).json();
    await call('POST', `/v1/rounds/${roundId}/bets`, bet({ playerId: p }));
    k.rng.faults.down.add('draw');
    expect((await call('POST', `/v1/rounds/${roundId}/play`, { playerId: p, clientSeed: 's' })).json()).toMatchObject({ state: 'DRAWING', results: null });
    k.rng.faults.down.clear();
    expect((await call('POST', `/v1/rounds/${roundId}/play`, { playerId: p, clientSeed: 's' })).json()).toMatchObject({ state: 'SETTLED' });
  });
});

it('a player does not wait for ever for a result', async () => {
  const quick = buildRgsApp(k.engine({ playWaitMs: 50 }));
  const p = k.player(1000n);
  const { roundId } = (await call('POST', '/v1/instant-rounds', { playerId: p, roundKey: 'slow', tableId: 'solo' })).json();
  await call('POST', `/v1/rounds/${roundId}/bets`, bet({ playerId: p }));
  const gate = deferred();
  k.rng.faults.on = (op, at) => (op === 'draw' && at === 'before' ? gate.promise : undefined);
  const r = await quick.inject({ method: 'POST', url: `/v1/rounds/${roundId}/play`, payload: { playerId: p, clientSeed: 's' } });
  expect([r.statusCode, r.json()]).toMatchObject([200, { state: 'DRAWING', results: null }]);
  k.rng.faults.on = undefined;
  gate.resolve();
  await until(async () => (await k.round(roundId)).state === 'SETTLED', 'the round to be finished all the same');
  await quick.close();
});

describe('operators', () => {
  it('create configurations and tables, change and void', async () => {
    const config = { version: 1, gameId: 'coin-flip', gameVersion: '1.0.0', config: COIN_CONFIG, createdBy: 'ops' };
    const created = await call('POST', '/v1/game-configs', { configKey: 'http', ...config });
    expect([created.statusCode, created.json()]).toMatchObject([201, { version: 1, replayed: false, rtpReport: { ok: true } }]);
    expect((await call('POST', '/v1/game-configs', { configKey: 'http', ...config })).statusCode).toBe(200);
    const rich = await call('POST', '/v1/game-configs', { configKey: 'rich', ...config, config: { ...COIN_CONFIG, game: { profitPercent: 100 } } });
    expect([rich.statusCode, rich.json().error.detail.rtpReport.ok]).toEqual([400, false]);
    expect((await call('GET', '/v1/game-configs/http')).json().versions).toHaveLength(1);
    const later = await call('POST', '/v1/game-configs', { configKey: 'http', ...config, version: 2, effectiveFrom: '2090-01-01T00:00:00Z' });
    expect(later.json().effectiveFrom).toBe('2090-01-01T00:00:00.000Z');
    expect((await call('POST', '/v1/tables', { tableId: 'http-1', configKey: 'http', mode: 'live', bettingWindowMs: 10, cadenceMs: 20, drawDeadlineMs: 30, actor: 'ops' })).statusCode).toBe(200);
    expect((await call('PATCH', '/v1/tables/http-1', { actor: 'ops', status: 'closed' })).json()).toMatchObject({ status: 'closed' });
    expect((await call('GET', '/v1/tables')).json().tables).toContainEqual(expect.objectContaining({ tableId: 'http-1', status: 'closed' }));
    expect((await call('GET', '/v1/tables/http-1/round')).json()).toEqual({ round: null });
    const { roundId } = await k.liveRound();
    expect((await call('POST', `/v1/rounds/${roundId}/void`, { actor: 'ops', reason: 'test' })).json()).toMatchObject({ state: 'VOIDED' });
  });
});

it('a round whose shoe was damaged is called off over HTTP by two people', async () => {
  const { tableId, shoeId } = await k.shoeTable(await k.baccarat());
  await k.service.advancer.advance(shoeId);
  const roundId = await k.nextRound(tableId);
  const ask = (path: string, actor: string) => call('POST', `/v1/rounds/${roundId}/damaged-shoe${path}`, { actor, reason: 'incident 7' });
  await k.query('alter table round_draws disable trigger user');
  await k.query(`update round_draws set value = to_jsonb(repeat('00', 32)) where round_id = $1 and idx = 1`, [shoeId]);
  await k.query('alter table round_draws enable trigger user');
  expect([(await ask('', 'anna')).statusCode, (await ask('', 'anna')).json().error.detail.reason]).toEqual([409, 'not_being_dealt']);
  k.skewMs = 20_000;
  await k.service.advancer.advance(roundId);
  expect((await ask('/confirm', 'ben')).json().error).toMatchObject({ code: 'INVALID_STATE', detail: { reason: 'not_reported' } });
  const reported = await ask('', 'anna');
  expect([reported.statusCode, reported.json()]).toMatchObject([200, { roundId, tableId, shoeRoundId: shoeId, reportedBy: 'anna' }]);
  const alone = await ask('/confirm', 'anna');
  expect([alone.statusCode, alone.json().error]).toMatchObject([403, { code: 'FORBIDDEN', detail: { reason: 'second_person' } }]);
  const done = await ask('/confirm', 'ben');
  expect([done.statusCode, done.json()]).toMatchObject([200, { state: 'VOIDED', voidReason: 'shoe_damaged' }]);
  k.skewMs = 0;
});

describe('requests', () => {
  it('have strict bodies on every route', async () => {
    const { roundId } = await k.liveRound();
    const routes: ['POST' | 'PATCH', string, Record<string, unknown>][] = [
      ['POST', `/v1/rounds/${roundId}/bets`, bet()], ['POST', `/v1/rounds/${roundId}/play`, { playerId: 'p', clientSeed: 's' }], ['POST', `/v1/rounds/${roundId}/void`, { actor: 'a', reason: 'r' }],
      ['POST', `/v1/rounds/${roundId}/damaged-shoe`, { actor: 'a', reason: 'r' }], ['POST', `/v1/rounds/${roundId}/damaged-shoe/confirm`, { actor: 'a', reason: 'r' }],
      ['POST', '/v1/instant-rounds', { playerId: 'p', roundKey: 'k', tableId: 'solo' }], ['POST', '/v1/tables', { tableId: 'x', configKey: 'coin', mode: 'instant', bettingWindowMs: 1, drawDeadlineMs: 1, actor: 'a' }],
      ['POST', '/v1/game-configs', { configKey: 'x', version: 1, gameId: 'coin-flip', gameVersion: '1.0.0', config: COIN_CONFIG, createdBy: 'a' }],
    ];
    for (const [method, url, good] of routes) {
      for (const b of [{ ...good, extra: 1 }, [], ...Object.keys(good).map((key) => { const c = { ...good }; delete c[key]; return c; })]) {
        const r = await call(method, url, b);
        expect([r.statusCode, r.json().error?.code], `${url} ${JSON.stringify(b)}`).toEqual([400, 'VALIDATION']);
      }
    }
    expect((await call('PATCH', '/v1/tables/solo', { actor: 'a', payout: 1 })).statusCode).toBe(400);
    expect((await call('POST', `/v1/audit/rounds/${roundId}/verify`, { x: 1 })).statusCode).toBe(400);
    for (const amount of [100, '1.5', '-1', '0', '01', ' 1', '1e3', null]) expect((await call('POST', `/v1/rounds/${roundId}/bets`, bet({ amount }))).statusCode, String(amount)).toBe(400);
    for (const extra of [{ payout: '5' }, { maxPayout: '5' }]) expect((await call('POST', `/v1/rounds/${roundId}/bets`, bet(extra))).statusCode).toBe(400);
  });
  it('are limited to 64 KiB; deep nesting and broken JSON are typed errors', async () => {
    const { roundId } = await k.liveRound();
    const url = `/v1/rounds/${roundId}/bets`;
    expect((await call('POST', url, bet({ selection: 'x'.repeat(65 * 1024) }))).statusCode).toBe(413);
    const raw = (payload: string) => app.inject({ method: 'POST', url, headers: { 'content-type': 'application/json' }, payload });
    expect((await raw('{"playerId":')).statusCode).toBe(400);
    const nested = `${'['.repeat(30_000)}${']'.repeat(30_000)}`;
    const started = performance.now();
    expect((await raw(JSON.stringify(bet({ selection: 0 })).replace('"selection":0', `"selection":${nested}`))).statusCode).toBe(400);
    expect((await raw(JSON.stringify(bet({ selection: 0 })).replace('"selection":0', `"selection":{"type":"straight","numbers":${nested}}`))).statusCode).toBe(400);
    expect(performance.now() - started, 'no work that grows with the square of the input').toBeLessThan(2000);
  });
  it('have strict queries', async () => {
    for (const url of ['/v1/players/p/history?limit=0', '/v1/players/p/history?limit=x', '/v1/players/p/history?page=2', '/v1/players/p/history?cursor=-1', '/v1/rtp?game=x', '/v1/rtp?tableId=A%20B']) expect((await call('GET', url)).statusCode, url).toBe(400);
  });
  it('leave nothing of players, bets and seeds in the log', async () => {
    const { roundId } = await k.liveRound();
    const p = k.player();
    logs.length = 0;
    k.wallet.rules = () => new PlatformError(ErrorCode.RULE_VIOLATION, 'no', { rule: 'x' });
    await call('POST', `/v1/rounds/${roundId}/bets`, bet({ playerId: p, amount: '7777', betKey: 'key-secret' }));
    k.wallet.rules = () => null;
    k.wallet.faults.failNext('reserve', 'before', down(ErrorCode.WALLET_UNAVAILABLE));
    await call('POST', `/v1/rounds/${roundId}/bets`, bet({ playerId: p, amount: '7777', betKey: 'key-secret-2' }));
    await call('POST', `/v1/rounds/${roundId}/play`, { playerId: p, clientSeed: 'seed-secret' });
    expect(logs.length).toBeGreaterThan(0);
    for (const secret of [p, 'key-secret', 'seed-secret']) expect(logs.join('')).not.toContain(secret);
    expect(logs.join('')).not.toMatch(/(?<![\d.])7777(?![\d.])/); // the amount, not some digits of a time
  });
});

describe('health', () => {
  it('without a runtime the service is not ready', async () => {
    expect((await call('GET', '/health')).json()).toEqual({ status: 'ok' });
    const r = await call('GET', '/ready');
    expect([r.statusCode, r.json()]).toEqual([503, { ready: false, reasons: ['not_running'] }]);
  });
});

describe('a hand over HTTP', () => {
  it('is played by its player, once per action, and shows amounts as text', async () => {
    const { roundId } = await k.handRound(await k.blackjack());
    const p = k.player(1_000n);
    expect((await call('POST', `/v1/rounds/${roundId}/bets`, bet({ playerId: p, selection: { seat: 1 } }))).json()).toMatchObject({ state: 'ACCEPTED', betType: 'main', seat: 1 });
    expect((await call('GET', `/v1/players/${p}/rounds/${roundId}/hand`)).json()).toMatchObject({ round: { state: 'OPEN', play: { hand: null, taken: [1] } }, seats: [{ seat: 1, legal: [], stakes: [{ amount: '100', payout: null }] }] });
    k.skewMs = 20_000;
    k.shoe(['', '5 6 9', '', '7 T']);
    await k.service.advancer.advance(roundId);
    const hand = (await call('GET', `/v1/players/${p}/rounds/${roundId}/hand`)).json();
    expect(hand.seats[0].legal).toContainEqual({ action: 'double', hand: 0, stake: '100' });
    const act = (o: object = {}) => call('POST', `/v1/rounds/${roundId}/actions`, { playerId: p, seat: 1, turn: 0, action: 'double', actionId: 'd', ...o });
    for (const o of [{ turn: '0' }, { seat: undefined }, { extra: 1 }, { action: 5 }, { action: 'a\u0000b' }]) expect((await act(o)).statusCode, JSON.stringify(o)).toBe(400);
    expect((await act({ playerId: 'other' })).statusCode).toBe(404);
    const refused = await act({ action: 'split' });
    expect([refused.statusCode, refused.json().error.detail]).toEqual([409, { reason: 'illegal_action', legal: ['stand', 'hit', 'double'] }]);
    const done = await act();
    expect([done.statusCode, done.json()]).toMatchObject([200, { round: { state: 'SETTLED', results: { dealer: { total: 17 } } }, seats: [{ stakes: [{ payout: '200' }, { betType: 'double', payout: '200' }] }] }]);
    expect((await act()).statusCode).toBe(200);
    expect((await call('GET', `/v1/players/${k.player()}/rounds/${roundId}/hand`)).statusCode).toBe(404);
    expect((await call('GET', `/v1/audit/rounds/${roundId}`)).json()).toMatchObject({ shoeWithheld: false, actions: [{ action: 'double', automatic: false }], verification: { ok: true } });
    k.skewMs = 0;
  });
  it('writes no cards, seeds or states to the log', async () => {
    const text = logs.join('');
    expect(text).toContain('/actions');
    expect(text).not.toMatch(/"[A2-9TJQK][SHDC]"|5a5a5a|state_?hash|"salt"/i);
  });
});

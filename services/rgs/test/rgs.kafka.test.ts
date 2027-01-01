import { execFile, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { withTimeout, type Broker } from '@gp/broker';
import { until } from '@gp/broker/testing';
import { CAN_KILL_KAFKA, HAS_KAFKA, testKafka, withTopicPrefix } from '@gp/broker/testing/kafka-env';
import { EXAMPLE_WHEEL, type Kind } from '@gp/game-money-wheel';
import { compareRtp, developmentGames, runVerifyCli, type RuntimeOptions } from '../src/index';
import { playSeat } from './hands.play';
import { RED, straight } from './kit';
import { Platform, call, type RgsInstance } from './world';

const kafkaControl = (command: 'kill' | 'start') => promisify(execFile)(process.env.KAFKA_CONTROL!, [command], { timeout: 90_000 });

describe.skipIf(!HAS_KAFKA)('the whole platform over real Kafka', () => {
  let w: Platform;
  let broker: Broker;
  let prefix: string;
  let rgs: RgsInstance | undefined;
  beforeEach(async () => {
    prefix = `rgs-${process.pid}-${Date.now().toString(36)}`;
    broker = withTopicPrefix(testKafka(), prefix);
    w = await Platform.create('rgs_k', broker);
  }, 120_000);
  afterEach(async () => {
    const steps: [string, () => Promise<unknown> | undefined][] = [['engine', () => rgs?.stop()], ['platform', () => w?.stop()], ['broker', () => broker?.close()]];
    for (const [name, step] of steps) await withTimeout(Promise.resolve(step()), 30_000, () => new Error(`${name} did not stop`));
    rgs = undefined;
  }, 120_000);

  /** Resolves with the signal that ended the process. */
  const child = (role: 'consumer' | 'engine' | 'dealer' | 'spinner' | 'bonus', dieAfter: number): Promise<string | null> => new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ['--import', 'tsx', fileURLToPath(new URL('./crash-child.ts', import.meta.url))], {
      env: { ...process.env, CHILD_ROLE: role, CHILD_DB: w.rgsDb.url, CHILD_PREFIX: prefix, CHILD_DIE_AFTER: String(dieAfter), CHILD_SKEW: String(w.skewMs), CHILD_WALLET: w.wallet.url, CHILD_RNG: w.rng.url, CHILD_LEDGER: w.base.ledgerUrl },
      stdio: ['ignore', 'ignore', 'inherit'],
    });
    const timer = setTimeout(() => p.kill('SIGTERM'), 150_000);
    p.on('error', reject);
    p.on('exit', (_code, signal) => { clearTimeout(timer); resolve(signal); });
  });
  const start = async (o: Partial<RuntimeOptions> = {}) => { rgs = await w.startEngine({ leaseMs: 500, ...o }); await w.setUp(rgs); };
  const currentRound = async () => (await call(rgs!, 'GET', '/v1/tables/live/round')).body.round;
  /** One round with bets of every player, played to its end by whatever engine is alive. */
  const playRound = async (players: string[], betsEach: number, afterLock: () => Promise<unknown> = async () => undefined): Promise<string> => {
    await until(async () => { const r = await currentRound(); return r?.state === 'OPEN' && r.bettingMsLeft > 30_000; }, 'an open round', 60_000);
    const { roundId } = await currentRound();
    const placed = await Promise.all(players.flatMap((playerId, p) => Array.from({ length: betsEach }, (_, i) => call(rgs!, 'POST', `/v1/rounds/${roundId}/bets`, { playerId, betKey: `b${i}`, currency: 'USD', amount: String(10 + p), selection: i % 2 ? RED : straight((i * 7 + p) % 37) }))));
    expect(placed.map((r) => r.status)).toEqual(placed.map(() => 201));
    w.skewMs += 61_000;
    await afterLock();
    await until(async () => (await call(rgs!, 'GET', `/v1/rounds/${roundId}`)).body.finishedAt !== null, 'the round to finish', 60_000);
    return roundId;
  };
  const players = async (n: number) => { const out: string[] = []; for (let i = 0; i < n; i++) { const p = await w.base.player(); await w.fund(p, '1000000'); out.push(p); } return out; };
  const expectAgreement = async (bets: number) => {
    await w.counted();
    expect((await w.rgsDb.pool.query('select * from dead_letters')).rows).toEqual([]);
    expect(await compareRtp(w.rgsDb.pool)).toEqual([]);
    const { rows: [t] } = await w.rgsDb.pool.query('select sum(bets)::int as bets, sum(wagered)::text as wagered, sum(paid)::text as paid from rtp_totals');
    const books = await w.books();
    expect(t.bets).toBe(bets);
    expect([BigInt(t.wagered), BigInt(t.paid)]).toEqual([books.wagers, -books.payouts]);
    expect(books).toMatchObject({ sum: 0n, reserved: 0n, auditOk: true });
    const lines: string[] = [];
    expect(await runVerifyCli(['--from', '2020-01-01T00:00:00Z'], { verifier: rgs!.runtime.service.verifier, print: (l) => lines.push(l) }), lines.join('\n')).toBe(0);
  };

  it('RTP consumers killed with SIGKILL between effect and offset count every bet once', async () => {
    await start();
    const ids = await players(8);
    const deaths = Promise.all([child('consumer', 5), child('consumer', 9)]);
    let dead = false;
    void deaths.then(() => { dead = true; });
    let bets = 0;
    while (!dead || bets === 0) { await playRound(ids, 5); bets += 40; }
    expect(await deaths).toEqual(['SIGKILL', 'SIGKILL']);
    await expectAgreement(bets);
    const { rtpConsumer } = await rgs!.runtime.status();
    expect(rtpConsumer.duplicates, 'the effects whose offsets were lost came again').toBeGreaterThanOrEqual(1);
    console.log(`consumers killed: ${bets} bets, ${rtpConsumer.duplicates} duplicates recognised`);
  });

  it('engines killed with SIGKILL between a payment and its record pay every bet once', async () => {
    // The surviving engine takes bets, but its workers sleep, so that the child does the work and dies of it.
    await start({ pollMs: 3_600_000 });
    const ids = await players(6);
    await rgs!.runtime.service.rounds.openDue();
    for (const dieAfter of [3, 7]) {
      await playRound(ids, 5, async () => {
        expect(await child('engine', dieAfter)).toBe('SIGKILL');
        await until(async () => { await rgs!.runtime.service.advancer.runDue(); return Object.keys((await rgs!.runtime.status()).unfinishedRounds).every((s) => s === 'OPEN'); }, 'the survivor to finish the round', 60_000);
        w.skewMs += 1_000;
        await rgs!.runtime.service.rounds.openDue();
      });
    }
    await expectAgreement(60);
  });

  it('blackjack: engines killed with SIGKILL between drawing and dealing, and between payments, lose no card and no stake; so do consumers', async () => {
    // The surviving engine answers the players, but its workers sleep, so that the children do the work and die of it.
    await start({ pollMs: 3_600_000 });
    await w.setUpHands(rgs!);
    const { rounds, advancer } = rgs!.runtime.service;
    const consumers = Promise.all([child('consumer', 2), child('consumer', 4)]);
    const state = async (roundId: string) => (await call(rgs!, 'GET', `/v1/rounds/${roundId}`)).body;
    const work = (roundId: string, wanted: string[]) => until(async () => { await advancer.runDue(); return wanted.includes((await state(roundId)).state); }, wanted.join(), 60_000);
    let dead = false;
    void consumers.then(() => { dead = true; });
    let bets = 0;
    for (let n = 0; n < 3 || !dead; n++) {
      const dieAfter = [2, 4, 1][n % 3]!;
      const ids = await players(5); // others each time, so that every partition gets something
      await rounds.openDue();
      const { roundId } = (await rounds.current('hands'))!;
      for (const [seat, playerId] of ids.entries()) expect((await call(rgs!, 'POST', `/v1/rounds/${roundId}/bets`, { playerId, betKey: 'b', currency: 'USD', amount: '100', selection: { seat } })).status).toBe(201);
      w.skewMs += 61_000;
      if ((await state(roundId)).play.shoe.roundId === roundId) expect(await child('dealer', 1)).toBe('SIGKILL');
      expect((await state(roundId)).play.hand).toBeNull();
      await work(roundId, ['PLAYING', 'SETTLED']);
      // One of them walks away in the middle of the hand.
      if ((await state(roundId)).play.hand.phase !== 'insurance') await Promise.all(ids.slice(1).map((p, i) => playSeat(rgs!, roundId, p, i + 1)));
      if ((await state(roundId)).state === 'PLAYING') { w.skewMs += 61_000; expect(await child('engine', dieAfter)).toBe('SIGKILL'); }
      w.skewMs += 1_000;
      await until(async () => { await advancer.runDue(); return (await state(roundId)).finishedAt !== null; }, 'the survivor to finish the round', 90_000);
      bets += Number((await w.rgsDb.pool.query(`select count(*) as n from bets where round_id = $1 and state = 'SETTLED'`, [roundId])).rows[0].n);
    }
    expect(await consumers).toEqual(['SIGKILL', 'SIGKILL']);
    await expectAgreement(bets);
    const { rows } = await w.rgsDb.pool.query('select action, automatic, count(*)::int as n from round_actions group by 1, 2 order by 1, 2');
    console.log(`blackjack under SIGKILL: ${bets} stakes, ${(await rgs!.runtime.status()).rtpConsumer.duplicates} duplicates recognised, ${JSON.stringify(rows)}`);
  });

  it('baccarat: engines killed with SIGKILL between shuffling and storing the shoe, between payment and record, and at the cut card, lose nothing; so do consumers', async () => {
    await start({ pollMs: 3_600_000 });
    await w.setUpShoes(rgs!);
    const { rounds, advancer } = rgs!.runtime.service;
    const consumers = Promise.all([child('consumer', 2), child('consumer', 4)]);
    let dead = false;
    void consumers.then(() => { dead = true; });
    const state = async (roundId: string) => (await call(rgs!, 'GET', `/v1/rounds/${roundId}`)).body;
    const finish = (roundId: string) => until(async () => { await advancer.runDue(); w.skewMs += 200; return (await state(roundId)).finishedAt !== null; }, 'the survivor to finish the round', 90_000);
    const shoes = new Set<string>();
    let bets = 0;
    let killed = 0;
    for (let n = 0; n < 9 || !dead || shoes.size < 3; n++) {
      await until(async () => { await rounds.openDue(); return (await rounds.current('shoes'))?.state === 'OPEN'; }, 'the next round', 30_000);
      const { roundId, shoe } = (await rounds.current('shoes'))!;
      if (shoe!.preparing) {
        // It dies when the RNG service has given the order, and before the engine has stored it.
        expect(await child('dealer', 1)).toBe('SIGKILL');
        expect((await state(roundId)).results).toBeNull();
        killed++;
        w.skewMs += 1_000;
        await finish(roundId);
        shoes.add(roundId);
        continue;
      }
      expect(shoe!.commitment).toBe((await state(shoe!.roundId)).shoe.commitment);
      const ids = await players(6);
      for (const [i, playerId] of ids.entries()) expect((await call(rgs!, 'POST', `/v1/rounds/${roundId}/bets`, { playerId, betKey: 'b', currency: 'USD', amount: '100', selection: { type: ['player', 'banker', 'tie', 'player_pair', 'banker_pair', 'either_pair'][i] } })).status).toBe(201);
      w.skewMs += 61_000;
      if (n % 2 === 1) { expect(await child('engine', 1 + (n % 5))).toBe('SIGKILL'); killed++; }
      w.skewMs += 1_000;
      await finish(roundId);
      bets += 6;
    }
    expect(await consumers).toEqual(['SIGKILL', 'SIGKILL']);
    await expectAgreement(bets);
    const { rows: [drawn] } = await w.rngDb.pool.query(`select count(*)::int as n from draw_log where round_id = any($1)`, [[...shoes]]);
    expect(drawn.n, 'one shuffle and one salt for each shoe, however often an engine has died over it').toBe(shoes.size * 2);
    console.log(`baccarat under SIGKILL: ${bets} bets, ${shoes.size} shoes, ${killed} engines killed, ${(await rgs!.runtime.status()).rtpConsumer.duplicates} duplicates recognised`);
  });

  it('money wheel: engines killed with SIGKILL after the wheel, in the middle of each bonus, and between payments draw and pay everything once; so do consumers', async () => {
    await start({ pollMs: 3_600_000, games: await developmentGames() });
    const { rounds, advancer } = rgs!.runtime.service;
    const stories: [Kind, number, number][] = [['coin_flip', 2, 3], ['target_hunt', 1, 2], ['pachinko', 4, 7], ['grand_wheel', 7, 7]];
    for (const [kind] of stories) await w.setUpWheel(rgs!, `wheel-${kind.replace('_', '-')}`, { wheel: [EXAMPLE_WHEEL.wheel.indexOf(kind)] });
    const consumers = Promise.all([child('consumer', 2), child('consumer', 4)]);
    let dead = false;
    void consumers.then(() => { dead = true; });
    const state = async (roundId: string) => (await call(rgs!, 'GET', `/v1/rounds/${roundId}`)).body;
    const work = (roundId: string, done: (r: any) => boolean, what: string) => until(async () => { await advancer.runDue(); w.skewMs += 200; return done(await state(roundId)); }, what, 90_000);
    const played: { roundId: string; draws: number }[] = [];
    let bets = 0;
    for (let n = 0; n < 4 || !dead; n++) {
      const [kind, dieAfter, draws] = stories[n % 4]!;
      const tableId = `wheel-${kind.replace('_', '-')}`;
      await until(async () => { await advancer.lockDue(); await advancer.runDue(); await rounds.openDue(); w.skewMs += 1_000; const r = await rounds.current(tableId); return r?.state === 'OPEN' && r.bettingMsLeft > 20_000; }, 'the next round', 60_000);
      const { roundId } = (await rounds.current(tableId))!;
      const ids = await players(6);
      for (const [i, playerId] of ids.entries()) expect((await call(rgs!, 'POST', `/v1/rounds/${roundId}/bets`, { playerId, betKey: 'b', currency: 'USD', amount: '100', selection: { type: i % 2 ? kind : 'number_1' } })).status).toBe(201);
      w.skewMs += 61_000;
      expect(await child('spinner', 1)).toBe('SIGKILL');
      expect(await state(roundId)).toMatchObject({ results: null, draws: [] });
      w.skewMs += 1_000;
      await work(roundId, (r) => r.state === 'BONUS', 'the bonus to be announced');
      w.skewMs += 9_000;
      expect(await child('bonus', dieAfter)).toBe('SIGKILL');
      expect((await state(roundId)).results).toBeNull();
      w.skewMs += 1_000;
      expect(await child('engine', 1 + (n % 5))).toBe('SIGKILL');
      w.skewMs += 1_000;
      await work(roundId, (r) => r.finishedAt !== null, 'the survivor to finish the round');
      bets += 6;
      played.push({ roundId, draws: 3 + draws });
    }
    expect(await consumers).toEqual(['SIGKILL', 'SIGKILL']);
    await work(played[0]!.roundId, () => true, 'the rest');
    await expectAgreement(bets);
    for (const { roundId, draws } of played) expect((await w.rngDb.pool.query('select count(*)::int as n from draw_log where round_id = $1', [roundId])).rows[0].n, 'every draw once, however often an engine has died over it').toBe(draws);
    console.log(`money wheel under SIGKILL: ${bets} bets, ${played.length} bonus rounds, ${played.length * 3} engines killed, ${(await rgs!.runtime.status()).rtpConsumer.duplicates} duplicates recognised`);
  });

  it.skipIf(!CAN_KILL_KAFKA)('Kafka killed under load: rounds go on, and the totals catch up', async () => {
    await start();
    const ids = await players(6);
    await playRound(ids, 5);
    await kafkaControl('kill');
    await playRound(ids, 5);
    expect(await compareRtp(w.rgsDb.pool), 'the totals lag behind').not.toEqual([]);
    await kafkaControl('start');
    await playRound(ids, 5);
    await expectAgreement(90);
  });
});

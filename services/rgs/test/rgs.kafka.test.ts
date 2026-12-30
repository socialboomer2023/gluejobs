import { execFile, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { withTimeout, type Broker } from '@gp/broker';
import { until } from '@gp/broker/testing';
import { CAN_KILL_KAFKA, HAS_KAFKA, testKafka, withTopicPrefix } from '@gp/broker/testing/kafka-env';
import { compareRtp, runVerifyCli, type RuntimeOptions } from '../src/index';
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
  const child = (role: 'consumer' | 'engine', dieAfter: number): Promise<string | null> => new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ['--import', 'tsx', fileURLToPath(new URL('./crash-child.ts', import.meta.url))], {
      env: { ...process.env, CHILD_ROLE: role, CHILD_DB: w.rgsDb.url, CHILD_PREFIX: prefix, CHILD_DIE_AFTER: String(dieAfter), CHILD_SKEW: String(w.skewMs), CHILD_WALLET: w.wallet.url, CHILD_RNG: w.rng.url, CHILD_LEDGER: w.base.ledgerUrl },
      stdio: ['ignore', 'ignore', 'inherit'],
    });
    const timer = setTimeout(() => p.kill('SIGTERM'), 90_000);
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

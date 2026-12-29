import { execFile, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { withTimeout, type Broker } from '@gp/broker';
import { until } from '@gp/broker/testing';
import { CAN_KILL_KAFKA, HAS_KAFKA, testKafka, withTopicPrefix } from '@gp/broker/testing/kafka-env';
import { ErrorCode } from '@gp/contracts';
import { World, retrying, type Instance } from './world';

/** Runs crash-child.ts and resolves with the signal that ended it. */
const runChild = (dbUrl: string, prefix: string, dieAfter: number): Promise<string | null> => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, ['--import', 'tsx', fileURLToPath(new URL('./crash-child.ts', import.meta.url))], {
    env: { ...process.env, CHILD_DB: dbUrl, CHILD_PREFIX: prefix, CHILD_DIE_AFTER: String(dieAfter) }, stdio: ['ignore', 'ignore', 'inherit'],
  });
  const timer = setTimeout(() => child.kill('SIGTERM'), 60_000);
  child.on('error', reject);
  child.on('exit', (_code, signal) => { clearTimeout(timer); resolve(signal); });
});

/** Does not block the event loop: starting the broker takes seconds, in which the query timeouts of the services would run out. */
const kafkaControl = (command: 'kill' | 'start') => promisify(execFile)(process.env.KAFKA_CONTROL!, [command], { timeout: 90_000 });

const LIMIT = 1000n;
const STAKE = 70n;
const ADMITTED = 14; // 14 x 70 = 980

describe.skipIf(!HAS_KAFKA)('rules over real Kafka', () => {
  let w: World;
  let broker: Broker;
  let prefix: string;
  let rules: Instance;
  beforeEach(async () => {
    prefix = `rules-${process.pid}-${Date.now().toString(36)}`;
    broker = withTopicPrefix(testKafka(), prefix);
    w = await World.create('rules_k', broker, 2);
    rules = await w.startRules({ maxEventLagMs: 3_000 });
    await w.open(rules);
  });
  afterEach(async () => {
    // Each with its own limit, so that a shutdown that hangs says where.
    const steps: [string, () => Promise<unknown> | undefined][] = [['rules', () => rules?.stop()], ['world', () => w?.stop()], ['broker', () => broker?.close()]];
    for (const [name, step] of steps) await withTimeout(Promise.resolve(step()), 19_000, () => new Error(`${name} did not stop`));
  });

  const load = async (players: string[], bets: number, onAccepted: () => void = () => undefined) => {
    const wallet = w.wallet(rules);
    await Promise.all(players.map((p) => retrying(() => wallet.deposit({ playerId: p, currency: 'USD', amount: 100_000n, idempotencyKey: `fund-${p}` }))));
    await Promise.all(players.flatMap((p) => Array.from({ length: bets }, async (_, i) => {
      const betId = `${p}-${i}`;
      try {
        await retrying(() => wallet.reserve({ betId, roundId: 'r', playerId: p, currency: 'USD', amount: STAKE }));
      } catch (e) {
        expect(e).toMatchObject({ code: ErrorCode.RULE_VIOLATION, detail: { rule: 'wager_limit' } });
        return;
      }
      onAccepted();
      if (i % 2) await retrying(() => wallet.settleBet(betId, BigInt(i)));
    })));
  };
  const players = async (n: number) => {
    const out: string[] = [];
    for (let i = 0; i < n; i++) {
      const p = await w.player();
      await rules.runtime.service.limits.set({ playerId: p, currency: 'USD', kind: 'wager', period: 'day', amount: LIMIT, actor: 'p', reason: 'r' });
      out.push(p);
    }
    return out;
  };
  const expectExactlyTheLimit = async (ids: string[]) => {
    await w.expectAgreement(rules);
    const { rows } = await w.dbs.rules.pool.query('select player_id, sum(wagered)::int as n from player_counters where player_id = any($1) group by 1', [ids]);
    expect(rows.map((r) => r.n)).toEqual(ids.map(() => Number(STAKE) * ADMITTED));
  };

  it('consumers killed with SIGKILL between effect and offset, under load', async () => {
    const ids = await players(8);
    const children = Promise.all([runChild(w.dbs.rules.url, prefix, 5), runChild(w.dbs.rules.url, prefix, 9)]);
    let done = false;
    const loading = load(ids, 30).then(() => { done = true; });
    // Deposits of ever new players keep events coming on every partition until both children have died.
    const wallet = w.wallet(rules);
    let dead = false;
    void children.then(() => { dead = true; });
    while (!dead) { const playerId = await w.player(); await retrying(() => wallet.deposit({ playerId, currency: 'USD', amount: 1n, idempotencyKey: `extra-${playerId}` })); }
    expect(await children).toEqual(['SIGKILL', 'SIGKILL']);
    await loading;
    expect(done).toBe(true);
    await expectExactlyTheLimit(ids);
    const { counters } = (await rules.runtime.status()).consumers;
    expect(counters.duplicates, 'the effects whose offsets were lost came again').toBeGreaterThanOrEqual(1);
  });

  it.skipIf(!CAN_KILL_KAFKA)('Kafka killed under load: no bets once player data is stale, and nothing is lost', async () => {
    const ids = await players(8);
    let accepted = 0;
    const loading = load(ids, 30, () => { accepted++; });
    await until(() => accepted >= 20, 'bets to flow');
    await kafkaControl('kill');
    await until(() => rules.runtime.service.blocked() === 'stale_player_data', 'the service to refuse');
    const p = ids[0]!;
    await expect(w.wallet(rules).reserve({ betId: `${p}-late`, roundId: 'r', playerId: p, currency: 'USD', amount: 1n })).rejects.toMatchObject({ code: ErrorCode.RULES_UNAVAILABLE });
    await kafkaControl('start');
    await until(() => rules.runtime.service.blocked() === null, 'the service to recover', 60_000);
    await loading;
    await expectExactlyTheLimit(ids);
    console.log(`kafka killed under load: ${accepted} accepted in the end, ${(await rules.runtime.status()).consumers.counters.duplicates} duplicates recognised`);
  });
});

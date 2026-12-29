import { afterAll, beforeAll, expect, it } from 'vitest';
import type { Broker, BrokerMessage } from '@gp/broker';
import { TestBroker, deferred, until } from '@gp/broker/testing';
import { ErrorCode } from '@gp/contracts';
import { World, retrying, type Instance } from './world';

let w: World;
let memory: TestBroker;
let instances: Instance[] = [];
const faults = { duplicated: 0, crashed: 0 };
/** While set, the consumers of the ledger topic stand still. */
let hold: Promise<void> | undefined;

/** Publishes every fifth event twice, and lets consumers "die" now and then between the commit of the effect and that of the offset. */
function faulty(inner: TestBroker): Broker {
  let published = 0;
  let delivered = 0;
  return {
    createTopics: (t) => inner.createTopics(t), lag: (g, t) => inner.lag(g, t), resetOffsets: (g, t, o) => inner.resetOffsets(g, t, o), close: () => inner.close(),
    publish: async (topic, key, e) => {
      await inner.publish(topic, key, e);
      if (++published % 5 === 0) { faults.duplicated++; await inner.publish(topic, key, e); }
    },
    subscribe: (o) => inner.subscribe({ ...o, handler: async (m: BrokerMessage) => {
      if (m.topic === 'ledger.entry') await hold;
      await o.handler(m);
      if (++delivered % 9 === 0 && faults.crashed < 25) { faults.crashed++; throw new Error('died before the offset commit'); }
    } }),
  };
}

beforeAll(async () => {
  memory = new TestBroker();
  w = await World.create('rules_fail', faulty(memory), 2);
  instances = [await w.startRules(), await w.startRules()];
  await w.open(instances[0]!);
});
afterAll(async () => { await Promise.all(instances.map((i) => i.stop())); await w?.stop(); await memory?.close(); });

it('no limit is exceeded and the counters agree with the ledger, whatever fails under load', async () => {
  const LIMIT = 1000n;
  const players = await Promise.all(Array.from({ length: 6 }, () => w.player()));
  for (const p of players) {
    await instances[0]!.runtime.service.limits.set({ playerId: p, currency: 'USD', kind: 'wager', period: 'day', amount: LIMIT, actor: 'p', reason: 'r' });
    await retrying(() => w.wallet(instances[0]!).deposit({ playerId: p, currency: 'USD', amount: 100_000n, idempotencyKey: `fund-${p}` }));
  }
  // The port of the first instance goes to its successor, as behind a load balancer.
  const port = Number(new URL(instances[0]!.url).port);
  const wallets = instances.map((i) => w.wallet(i, 3000));
  let accepted = 0;
  const play = async (p: string, i: number): Promise<void> => {
    const wallet = wallets[i % 2]!;
    const betId = `${p}-${i}`;
    try {
      await retrying(() => wallet.reserve({ betId, roundId: 'r', playerId: p, currency: 'USD', amount: 70n }));
    } catch (e) {
      expect(e).toMatchObject({ code: ErrorCode.RULE_VIOLATION, detail: { rule: 'wager_limit' } });
      return;
    }
    accepted++;
    if (i % 3 === 0) await retrying(() => wallet.settleBet(betId, BigInt(i)));
  };
  const load = Promise.all(players.flatMap((p) => Array.from({ length: 25 }, (_, i) => play(p, i))));

  await until(() => accepted > 10, 'bets to flow');
  // Every database connection of the rules service dies.
  await w.dbs.ledger.pool.query('select pg_terminate_backend(pid) from pg_stat_activity where datname = $1 and pid <> pg_backend_pid()', [new URL(w.dbs.rules.url).pathname.slice(1)]);
  memory.loseNextAck();
  // One instance is replaced while the broker is away.
  memory.setAvailable(false);
  await instances[0]!.stop();
  memory.setAvailable(true);
  instances[0] = await w.startRules({}, port);
  await load;

  await w.expectAgreement(instances[0]!);
  for (const p of players) {
    const { reserved } = await wallets[0]!.balance(p, 'USD');
    const { rows: [c] } = await w.dbs.rules.pool.query('select sum(wagered)::text as wagered from player_counters where player_id = $1', [p]);
    expect(BigInt(c.wagered), 'exactly as many bets as the limit admits').toBe(980n);
    expect(reserved <= 980n).toBe(true);
  }
  expect(accepted).toBe(players.length * 14);
  expect(faults.duplicated).toBeGreaterThan(20);
  expect(faults.crashed).toBeGreaterThan(10);
  expect(Number((await w.dbs.rules.pool.query('select count(*) as n from decisions where kind = $1 and attempt = 1', ['bet'])).rows[0].n)).toBe(players.length * 25);
});

it('stakes go on counting while the relay and the consumers stand still, long after their time-out', async () => {
  const p = await w.player();
  const service = instances[0]!.runtime.service;
  await service.limits.set({ playerId: p, currency: 'USD', kind: 'loss', period: 'day', amount: 100n, actor: 'p', reason: 'r' });
  await w.settled();
  const wallet = w.wallet(instances[0]!);
  await retrying(() => wallet.deposit({ playerId: p, currency: 'USD', amount: 1000n, idempotencyKey: `still-${p}` }));
  await w.settled();
  // Player events still flow, so the service goes on.
  const stuck = deferred();
  hold = stuck.promise;
  try {
    await wallet.reserve({ betId: `${p}-1`, roundId: 'r', playerId: p, currency: 'USD', amount: 100n });
    const checkedAt = (await w.dbs.rules.pool.query('select expires_at from authorizations where bet_id = $1', [`${p}-1`])).rows[0].expires_at;
    w.skewMs = 10 * 60_000;
    await until(async () => (await w.dbs.rules.pool.query('select expires_at from authorizations where bet_id = $1', [`${p}-1`])).rows[0].expires_at > checkedAt, 'the sweeper to look at it');
    await expect(retrying(() => wallet.reserve({ betId: `${p}-2`, roundId: 'r', playerId: p, currency: 'USD', amount: 1n }))).rejects.toMatchObject({ detail: { rule: 'loss_limit' } });
  } finally {
    w.skewMs = 0;
    hold = undefined;
    stuck.resolve();
  }
  await w.expectAgreement(instances[0]!);
});

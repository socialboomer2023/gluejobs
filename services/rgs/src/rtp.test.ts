import { afterAll, beforeAll, expect, it } from 'vitest';
import { until, TestBroker } from '@gp/broker/testing';
import { consume, type Consumer } from '@gp/consumer';
import { outboxLag } from '@gp/outbox';
import { OutboxRelay } from '@gp/outbox-relay';
import { ErrorCode } from '@gp/contracts';
import { Kit, RED, straight } from '../test/kit';
import { RTP_GROUP, RTP_IGNORED, RTP_TOPICS, compareRtp, rtpHandlers } from './index';

let k: Kit;
let broker: TestBroker;
let relay: OutboxRelay;
let consumer: Consumer;
beforeAll(async () => {
  k = await Kit.create('rgs_rtp');
  broker = new TestBroker();
  await broker.createTopics([{ topic: 'rgs.bet', partitions: 4 }, { topic: 'rgs.round', partitions: 4 }]);
  relay = new OutboxRelay({ pool: k.db.pool, broker, producer: 'rgs', pollIntervalMs: 5, backoff: { baseMs: 5, maxMs: 50 } });
  consumer = await consume({ pool: k.db.pool, broker, group: RTP_GROUP, topics: RTP_TOPICS, handlers: rtpHandlers, ignore: RTP_IGNORED });
  relay.start();
});
afterAll(async () => { await relay?.stop(); await consumer?.stop(); await broker?.close(); await k?.stop(); });

const caughtUp = async () => {
  await until(async () => (await outboxLag(k.db.pool)).unpublished === 0, 'the outbox to be published');
  await until(async () => (await broker.lag(RTP_GROUP, RTP_TOPICS)) === 0n, 'the consumer to catch up');
};
const play = async (bets: [selection: unknown, amount: bigint][], number: number, configKey = 'roulette') => {
  const { roundId, tableId } = await k.liveRound(configKey);
  const p = k.player(10n ** 18n);
  for (const [selection, amount] of bets) await k.service.bets.place({ roundId, playerId: p, betKey: k.id('b'), currency: 'USD', amount, selection });
  k.skewMs = 20_000;
  k.rng.next = [number];
  expect(await k.service.advancer.advance(roundId)).toBe('SETTLED');
  k.skewMs = 0;
  return tableId;
};

it('adds up what was wagered and paid, per table, configuration and currency', async () => {
  const a = await play([[straight(17), 100n], [RED, 50n]], 17);
  const b = await play([[RED, 200n]], 1);
  await caughtUp();
  const base = { gameId: 'european-roulette', configKey: 'roulette', configVersion: 1, currency: 'USD' };
  expect(await k.service.rtp({ tableId: a })).toEqual([{ ...base, tableId: a, bets: 2, wagered: 150n, paid: 3600n, rtpPpm: 24_000_000n }]);
  expect(await k.service.rtp({ tableId: b })).toEqual([{ ...base, tableId: b, bets: 1, wagered: 200n, paid: 400n, rtpPpm: 2_000_000n }]);
  expect((await k.service.rtp({ gameId: 'european-roulette' })).length).toBeGreaterThanOrEqual(2);
  expect(await k.service.rtp({ gameId: 'coin-flip' })).toEqual([]);
  expect(await compareRtp(k.db.pool)).toEqual([]);
});

it('counts an event that is delivered twice once, and a voided bet not at all', async () => {
  const table = await play([[RED, 10n]], 2);
  const { roundId, tableId } = await k.liveRound();
  await k.service.bets.place({ roundId, playerId: k.player(), betKey: 'v', currency: 'USD', amount: 7n, selection: RED });
  await k.service.rounds.void({ roundId, actor: 'a', reason: 'b' });
  await k.service.advancer.advance(roundId);
  await caughtUp();
  await k.query(`update outbox set published_at = null where topic like 'rgs.bet.%'`);
  await caughtUp();
  expect(consumer.status().duplicates).toBeGreaterThan(0);
  expect(await k.service.rtp({ tableId: table })).toMatchObject([{ bets: 1, wagered: 10n, paid: 0n, rtpPpm: 0n }]);
  expect(await k.service.rtp({ tableId })).toEqual([]);
  expect(await compareRtp(k.db.pool)).toEqual([]);
});

it('holds sums beyond 64 bits', async () => {
  const { rows: [r] } = await k.db.pool.query(`insert into rtp_totals values ('european-roulette', 'roulette', 1, 'huge', 'USD', 1, 90000000000000000000, 45000000000000000000) returning wagered::text`);
  expect(r.wagered).toBe('90000000000000000000');
  expect(await k.service.rtp({ tableId: 'huge' })).toMatchObject([{ wagered: 90_000_000_000_000_000_000n, rtpPpm: 500_000n }]);
  await k.query(`delete from rtp_totals where table_id = 'huge'`);
});

it('the comparison shows totals that differ from the bets', async () => {
  const table = await play([[RED, 10n]], 2);
  await caughtUp();
  await k.query('update rtp_totals set paid = paid + 1 where table_id = $1', [table]);
  expect(await compareRtp(k.db.pool)).toEqual([{ gameId: 'european-roulette', configKey: 'roulette', configVersion: 1, tableId: table, currency: 'USD', events: { bets: 1, wagered: 10n, paid: 1n }, stored: { bets: 1, wagered: 10n, paid: 0n } }]);
  await k.query('delete from rtp_totals where table_id = $1', [table]);
  expect(await compareRtp(k.db.pool)).toMatchObject([{ tableId: table, events: null, stored: { bets: 1 } }]);
});

it('refuses a filter that makes no sense', async () => { await expect(k.service.rtp({ tableId: 'A B' })).rejects.toMatchObject({ code: ErrorCode.VALIDATION }); });

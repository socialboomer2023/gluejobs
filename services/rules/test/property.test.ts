import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { TestBroker, until } from '@gp/broker/testing';
import { consume, consumerMigrations, type Consumer } from '@gp/consumer';
import { createTestDatabase, type TestDatabase } from '@gp/db';
import { ledgerMigrations, getActivity, postEntry } from '@gp/ledger';
import { outboxMigrations } from '@gp/outbox';
import { OutboxRelay } from '@gp/outbox-relay';
import { PERIOD_KINDS } from '@gp/contracts';
import { COUNTERS_GROUP, COUNTERS_TOPICS, counterHandlers, periodEnd, periodStart, rulesMigrations } from '../src/index';

let ledgerDb: TestDatabase;
let rulesDb: TestDatabase;
let broker: TestBroker;
let relay: OutboxRelay;
let consumer: Consumer;
beforeAll(async () => {
  ledgerDb = await createTestDatabase('rules_prop_l', [outboxMigrations, ledgerMigrations]);
  rulesDb = await createTestDatabase('rules_prop_r', [outboxMigrations, consumerMigrations, rulesMigrations]);
  broker = new TestBroker();
  await broker.createTopics(COUNTERS_TOPICS.map((topic) => ({ topic })));
  relay = new OutboxRelay({ pool: ledgerDb.pool, broker, producer: 'ledger', pollIntervalMs: 1 });
  relay.start();
  consumer = await consume({ pool: rulesDb.pool, broker, group: COUNTERS_GROUP, topics: COUNTERS_TOPICS, handlers: counterHandlers });
});
afterEach(() => { vi.useRealTimers(); });
afterAll(async () => { await relay?.stop(); await consumer?.stop(); await broker?.close(); await ledgerDb?.drop(); await rulesDb?.drop(); });

/** Instants close to the boundaries of days, weeks, months and years, at any offset. */
const instant = fc.tuple(
  fc.constantFrom('2027-12-31T12:00:00Z', '2028-02-29T00:00:00Z', '2028-02-28T00:00:00Z', '2028-03-01T00:00:00Z', '2028-05-01T00:00:00Z', '2028-01-01T00:00:00Z'),
  fc.integer({ min: -2 * 86_400_000, max: 2 * 86_400_000 }), fc.boolean(),
).map(([at, shift, exact]) => new Date(Date.parse(at) + (exact ? Math.round(shift / 900_000) * 900_000 : shift)));
const player = fc.integer({ min: 0, max: 1 });
const amount = fc.bigInt({ min: 1n, max: 5000n });
const currency = fc.constantFrom('USD', 'EUR');
const action = fc.oneof(
  { weight: 4, arbitrary: fc.record({ kind: fc.constant('bet' as const), player, currency, amount, at: instant, end: fc.constantFrom('win', 'lose', 'refund', 'expire', 'open'), payout: amount, closeAt: instant }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('deposit' as const), player, currency, amount, at: instant }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('transfer' as const), player, currency, amount, at: instant }) },
);

let run = 0;
let entries = 0;

it('for any history of bets, refunds, deposits and transfers, every period equals the ledger, and limits see every returned stake at its own time', async () => {
  await fc.assert(fc.asyncProperty(fc.array(action, { minLength: 1, maxLength: 6 }), fc.integer({ min: -48, max: 56 }).map((q) => q * 15), async (actions, offset) => {
    const id = ++run;
    const name = (i: number) => `pp${id}-${i}`;
    const cash = (i: number) => `player:${name(i)}:cash`;
    const reserved = (i: number) => `player:${name(i)}:reserved`;
    const post = async (at: Date, kind: string, key: string, cur: string, postings: [string, bigint][]) => {
      vi.setSystemTime(at);
      await postEntry(ledgerDb.pool, { client: 'wallet', idempotencyKey: `${key}-${id}`, kind, currency: cur, postings: postings.map(([accountId, a]) => ({ accountId, amount: a })) });
      entries++;
    };
    /** What the limits must see: stakes that were not returned, by the time of the stake, and payouts by their own. */
    const expected: { player: number; currency: string; at: Date; wagered: bigint; paid: bigint }[] = [];
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      for (const c of new Set(actions.map((a) => a.currency))) await post(new Date('2020-01-01T00:00:00Z'), 'grant', `grant:${c}`, c, [['house:grants', -200_000n], [cash(0), 100_000n], [cash(1), 100_000n]]);
      for (const [i, a] of actions.entries()) {
        if (a.kind === 'deposit') await post(a.at, 'deposit', `deposit:${i}`, a.currency, [['external:deposits', -a.amount], [cash(a.player), a.amount]]);
        else if (a.kind === 'transfer') await post(a.at, 'transfer', `transfer:${i}`, a.currency, [[cash(a.player), -a.amount], [cash(1 - a.player), a.amount]]);
        else {
          await post(a.at, 'reserve', `reserve:${i}`, a.currency, [[cash(a.player), -a.amount], [reserved(a.player), a.amount]]);
          const returned = a.end === 'refund' || a.end === 'expire';
          expected.push({ player: a.player, currency: a.currency, at: a.at, wagered: returned ? 0n : a.amount, paid: 0n });
          if (returned) await post(a.closeAt, a.end, `close:${i}`, a.currency, [[reserved(a.player), -a.amount], [cash(a.player), a.amount]]);
          else if (a.end !== 'open') {
            await post(a.closeAt, 'settle', `close:${i}`, a.currency, [[reserved(a.player), -a.amount], ['house:wagers', a.amount], ...(a.end === 'win' ? [['house:payouts', -a.payout], [cash(a.player), a.payout]] as [string, bigint][] : [])]);
            if (a.end === 'win') expected.push({ player: a.player, currency: a.currency, at: a.closeAt, wagered: 0n, paid: a.payout });
          }
        }
      }
    } finally { vi.useRealTimers(); }
    await until(() => consumer.status().processed === entries, 'the entries to be counted');

    const instants = [...new Set(actions.flatMap((a) => [a.at.getTime(), ...(a.kind === 'bet' ? [a.closeAt.getTime()] : [])]))].map((t) => new Date(t));
    await Promise.all([0, 1].flatMap((p) => ['USD', 'EUR'].map(async (cur) => {
      const windows = new Map(instants.flatMap((at) => PERIOD_KINDS.map((k) => [periodStart(k, at, offset), periodEnd(k, at, offset)] as const)).map((x) => [`${x[0].getTime()}-${x[1].getTime()}`, x]));
      await Promise.all([...windows.values()].map(async ([from, to]) => {
        const { rows: [c] } = await rulesDb.pool.query(
          `select coalesce(sum(staked), 0) as staked, coalesce(sum(refunded), 0) as refunded, coalesce(sum(paid_out), 0) as "paidOut", coalesce(sum(deposited), 0) as deposited, coalesce(sum(entries), 0) as entries,
                  coalesce(sum(wagered), 0) as wagered, coalesce(sum(net_loss), 0) as loss
           from player_counters where player_id = $1 and currency = $2 and bucket_start >= $3 and bucket_start < $4`, [name(p), cur, from, to]);
        const t = await getActivity(ledgerDb.pool, { playerId: name(p), currency: cur, from, to });
        const inWindow = expected.filter((e) => e.player === p && e.currency === cur && e.at >= from && e.at < to);
        const wagered = inWindow.reduce((s, e) => s + e.wagered, 0n);
        const paid = inWindow.reduce((s, e) => s + e.paid, 0n);
        expect(c).toEqual({
          staked: String(t.staked), refunded: String(t.refunded), paidOut: String(t.paidOut), deposited: String(t.deposited), entries: String(t.entries),
          wagered: String(wagered), loss: String(wagered - paid),
        });
      }));
    })));
  }), { numRuns: 200, seed: 20261229 });
  expect(run).toBeGreaterThanOrEqual(200);
  expect(entries).toBeGreaterThan(1200);
}, 120_000);

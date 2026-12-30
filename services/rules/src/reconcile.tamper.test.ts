import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { consumerMigrations } from '@gp/consumer';
import { createTestDatabase, withTx, type TestDatabase } from '@gp/db';
import { activityDeltas, solePlayerIdOf, type EventOf, type LedgerActivityReader } from '@gp/contracts';
import { Guard } from './errors';
import { counterHandlers } from './handlers';
import { rulesMigrations } from './migrations';
import { BUCKET_MS, bucketStart } from './periods';
import { openForService } from './rebuild';
import { Reconciler } from './reconcile';

/** Every column that a limit is computed from, changed behind the back of the service: each must be found, and must keep the service closed. */
type Entry = EventOf<'ledger.entry.posted@1'>;
const P = 'tamper';
const NOW = new Date(bucketStart(new Date()).getTime() + 1000);
const EARLIER = new Date(NOW.getTime() - 26 * 3_600_000);
const [cash, reserved] = [`player:${P}:cash`, `player:${P}:reserved`];
const entries: Entry['payload'][] = [];
const apply = async (db: TestDatabase, kind: string, key: string, at: Date, postings: [string, number][]) => {
  const list = postings.map(([accountId, amount]) => ({ accountId, amount: String(amount) }));
  const payload = { id: randomUUID(), seq: entries.length + 1, client: 'wallet', idempotencyKey: key, kind, ref: null, currency: 'USD', playerId: solePlayerIdOf(list), createdAt: at.toISOString(), postings: list };
  entries.push(payload);
  await withTx(db.pool, (c) => counterHandlers['ledger.entry.posted@1']!({ id: `ledger:${payload.seq}`, type: 'ledger.entry.posted', version: 1, key: P, occurredAt: payload.createdAt, producer: 'ledger', payload }, c));
};
/** Answers from the entries, as the ledger does from its postings. */
const ledger: LedgerActivityReader = {
  activity: async (q) => {
    const sum = { staked: 0n, refunded: 0n, paidOut: 0n, deposited: 0n };
    const own = entries.filter((e) => new Date(e.createdAt) >= q.from && new Date(e.createdAt) < q.to).map((e) => activityDeltas(e).get(q.playerId)).filter((d) => d !== undefined);
    for (const d of own) for (const k of Object.keys(sum) as (keyof typeof sum)[]) sum[k] += d[k];
    return { ...q, ...sum, entries: own.length, byKind: [], firstAt: null, lastAt: null };
  },
};

let db: TestDatabase;
let reconciler: Reconciler;
beforeAll(async () => {
  db = await createTestDatabase('rules_tamper', [consumerMigrations, rulesMigrations]);
  const reserve = (bet: string, n: number, at: Date) => apply(db, 'reserve', `reserve:${bet}`, at, [[cash, -n], [reserved, n]]);
  await apply(db, 'deposit', 'deposit:1', EARLIER, [['external:deposits', -1000], [cash, 1000]]);
  await reserve('a', 100, EARLIER);
  await reserve('b', 70, EARLIER);
  await apply(db, 'refund', 'close:a', NOW, [[reserved, -100], [cash, 100]]); // on another day than its stake
  await apply(db, 'settle', 'close:b', NOW, [[reserved, -70], ['house:wagers', 70], ['house:payouts', -30], [cash, 30]]);
  await reserve('c', 5, NOW);
  await reserve('d', 10, NOW);
  await reserve('e', 900, EARLIER);
  await apply(db, 'settle', 'close:e', EARLIER, [[reserved, -900], ['house:wagers', 900], ['house:payouts', -700], [cash, 700]]);
  await apply(db, 'refund', 'close:d', NOW, [[reserved, -13], [cash, 13]]); // more than the stake: only 10 are returned
  // The two generated columns become ordinary ones: whoever can alter the table can do the same.
  await db.pool.query('alter table player_counters alter column wagered drop expression, alter column net_loss drop expression');
  reconciler = new Reconciler({ pool: db.pool, ledger, guard: new Guard(), lag: async () => 0n, attempts: 1 });
});
afterAll(async () => { await db?.drop(); });

const open = () => openForService({ pool: db.pool, broker: { lag: async () => 0n }, ledger: { balances: async () => [] }, reconciler, currencies: ['USD'] });
const end = bucketStart(NOW).getTime() + BUCKET_MS;
const compare = () => reconciler.reconcilePlayer(P, 'USD', { from: new Date(end - 3 * 86_400_000), to: new Date(end) });
/** Runs with a changed row and puts it back. */
const tampered = async (table: string, sql: string, work: () => Promise<void>) => {
  const saved = `saved_${table}`;
  await db.pool.query(`create table ${saved} as table ${table}`);
  try {
    expect((await db.pool.query(sql)).rowCount).toBeGreaterThan(0);
    await work();
  } finally {
    await db.pool.query(`delete from ${table}`);
    await db.pool.query(`insert into ${table} select * from ${saved}`);
    await db.pool.query(`drop table ${saved}`);
  }
};
const expectRefused = async (fields: string[]) => {
  const before = Number((await db.pool.query('select count(*) as n from reconciliation_findings')).rows[0].n);
  const r = await compare();
  expect(r.status).toBe('drift');
  expect(Object.keys((r as { differences: object }).differences).sort()).toEqual([...fields].sort());
  await expect(open()).rejects.toThrow(/differ from the ledger/);
  expect((await db.pool.query('select serving from service_state')).rows[0].serving).toBe(false);
  expect(Number((await db.pool.query('select count(*) as n from reconciliation_findings')).rows[0].n)).toBe(before + 2);
};

it('untouched counters are equal, with a stake that was returned on another day', async () => {
  expect(await compare()).toEqual({ status: 'equal' });
  expect(await reconciler.reconcilePlayer(P, 'USD', { from: new Date(end - 86_400_000), to: new Date(end) })).toEqual({ status: 'equal' });
});

describe('one unit more in a single column', () => {
  it.each([
    ['returned', ['returned', 'buckets']], ['wagered', ['wagered', 'buckets']], ['net_loss', ['netLoss', 'buckets']], ['staked', ['staked', 'buckets']],
    ['refunded', ['refunded', 'buckets']], ['paid_out', ['paidOut', 'buckets']], ['deposited', ['deposited', 'buckets']], ['entries', ['entries', 'buckets']],
  ])('%s', async (column, fields) => {
    await tampered('player_counters', `update player_counters set ${column} = ${column} + 1 where bucket_start < now() - interval '1 day'`, () => expectRefused(fields));
  });
});

it('a stake moved to another day, so that all sums are right', async () => {
  await tampered('player_counters', `update player_counters set staked = staked + case when bucket_start < now() - interval '1 day' then 5 else -5 end, wagered = wagered + case when bucket_start < now() - interval '1 day' then 5 else -5 end, net_loss = net_loss + case when bucket_start < now() - interval '1 day' then 5 else -5 end`, () => expectRefused(['buckets']));
});

const moved = (column: string, amount: number) => `${column} = ${column} + case when bucket_start < now() - interval '1 day' then -${amount} else ${amount} end`;
it('payouts moved to today, where they would make the loss limit too loose, although all sums are right', async () => {
  await tampered('player_counters', `update player_counters set ${moved('paid_out', 400)}, net_loss = net_loss - case when bucket_start < now() - interval '1 day' then -400 else 400 end`, () => expectRefused(['buckets']));
});
it('deposits moved to another day', async () => {
  await tampered('player_counters', `update player_counters set ${moved('deposited', 400)}`, () => expectRefused(['buckets']));
});
it.each(['paid_out', 'deposited'])('%s in quarters of an hour without any entry', async (column) => {
  const add = (hours: number, amount: number) => `($1, 'USD', date_bin('15 minutes', $2::timestamptz, 'epoch') - interval '${hours} hours', ${amount}, ${column === 'paid_out' ? -amount : 0}, 0)`;
  await tampered('player_counters', 'update player_counters set staked = staked', async () => {
    await db.pool.query(`insert into player_counters (player_id, currency, bucket_start, ${column}, net_loss, wagered) values ${add(3, 400)}, ${add(30, -400)}`, [P, NOW]);
    const r = await compare();
    expect(r).toEqual({ status: 'drift', differences: { buckets: { counter: '2', ledger: '0' } } });
  });
});
it.each([['paid_out', 'close:e'], ['deposited', 'deposit:1']])('%s of a counted entry that is not that of the ledger', async (column, key) => {
  await tampered('applied_entries', `update applied_entries set ${column} = ${column} + 1 where idempotency_key = '${key}'`, () => expectRefused(['buckets']));
});

describe('entries that were counted before payouts and deposits were kept with them', () => {
  const old = (where: string) => `update applied_entries set paid_out = null, deposited = null where ${where}`;
  const refused = async () => {
    await expect(open()).rejects.toThrow(/1 counted entries.*rebuild/s);
    expect((await db.pool.query('select serving from service_state')).rows[0].serving).toBe(false);
  };
  it('keep the service closed until the counters are rebuilt, but are no difference by themselves', async () => {
    await tampered('applied_entries', old(`idempotency_key = 'close:e'`), async () => { expect(await compare()).toEqual({ status: 'equal' }); await refused(); });
    for (const column of ['paid_out', 'deposited']) await tampered('applied_entries', `update applied_entries set ${column} = null where idempotency_key = 'reserve:c'`, refused);
  });
  it('do not matter once no limit looks back to them', async () => {
    await apply(db, 'deposit', 'deposit:old', new Date(NOW.getTime() - 34 * 86_400_000), [['external:deposits', -1], [cash, 1]]);
    await tampered('applied_entries', old(`idempotency_key = 'deposit:old'`), async () => { await open(); });
    await db.pool.query('update service_state set serving = false');
  });
  it('hide nothing in the other quarters of an hour', async () => {
    await tampered('applied_entries', old(`idempotency_key = 'reserve:c'`), () =>
      tampered('player_counters', `update player_counters set ${moved('deposited', 400)}`, async () => { expect(await compare()).toMatchObject({ status: 'drift', differences: { buckets: { counter: '1' } } }); }));
  });
});

it('the entries from which returned stakes are recomputed are compared with the ledger themselves', async () => {
  await tampered('applied_entries', `update applied_entries set staked = staked + 1 where idempotency_key = 'reserve:c'`, () => expectRefused(['bookedStaked', 'buckets']));
  await tampered('applied_entries', `update applied_entries set refunded = refunded + 1 where idempotency_key = 'close:b'`, () => expectRefused(['bookedRefunded', 'returned', 'wagered', 'netLoss', 'buckets']));
  await tampered('applied_entries', `delete from applied_entries where idempotency_key = 'deposit:1'`, () => expectRefused(['bookedEntries', 'buckets']));
});

it('opens when everything agrees', async () => {
  await open();
  expect((await db.pool.query('select serving from service_state')).rows[0].serving).toBe(true);
});

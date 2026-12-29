import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '@gp/db';
import { drain, outboxMigrations } from '@gp/outbox';
import { ErrorCode, envelopeOf, parseEvent, type ParsedEvent, type PostEntryRequest } from '@gp/contracts';
import { audit, findEntry, getBalance, listBalances, postEntry } from './ledger';
import { computeHash, GENESIS_HASH } from './hash';
import { ledgerMigrations } from './migrations';

let db: TestDatabase;
beforeAll(async () => { db = await createTestDatabase('ledger', [outboxMigrations, ledgerMigrations]); });
afterAll(async () => { await db.drop(); });

const fresh = (name: string) => createTestDatabase(name, [outboxMigrations, ledgerMigrations]);
let n = 0;
const key = () => `k${++n}`;
const deposit = (player: string, amount: bigint, currency = 'USD', k = key()): PostEntryRequest => ({
  client: 't', idempotencyKey: k, kind: 'deposit', currency,
  postings: [{ accountId: 'external:deposits', amount: -amount }, { accountId: `player:${player}:cash`, amount }],
});

describe('postEntry', () => {
  it('posts a balanced entry and updates balances', async () => {
    const { entry, replayed } = await postEntry(db.pool, deposit('a1', 1000n));
    expect(replayed).toBe(false);
    expect(entry.hash).toHaveLength(64);
    expect(await getBalance(db.pool, 'USD', 'player:a1:cash')).toBe(1000n);
    expect(await getBalance(db.pool, 'USD', 'external:deposits')).toBe(-1000n);
  });

  it('rejects unbalanced, single-posting, duplicate-account and bad-account entries', async () => {
    const base = deposit('a2', 10n);
    await expect(postEntry(db.pool, { ...base, idempotencyKey: key(), postings: [{ accountId: 'player:a2:cash', amount: 10n }, { accountId: 'external:deposits', amount: -9n }] }))
      .rejects.toMatchObject({ code: ErrorCode.VALIDATION });
    await expect(postEntry(db.pool, { ...base, idempotencyKey: key(), postings: [{ accountId: 'player:a2:cash', amount: 10n }] }))
      .rejects.toMatchObject({ code: ErrorCode.VALIDATION });
    await expect(postEntry(db.pool, { ...base, idempotencyKey: key(), postings: [{ accountId: 'player:a2:cash', amount: 10n }, { accountId: 'player:a2:cash', amount: -10n }] }))
      .rejects.toMatchObject({ code: ErrorCode.VALIDATION });
    await expect(postEntry(db.pool, { ...base, idempotencyKey: key(), postings: [{ accountId: 'bogus', amount: 10n }, { accountId: 'external:deposits', amount: -10n }] }))
      .rejects.toMatchObject({ code: ErrorCode.VALIDATION });
  });

  it('refuses to overdraw a player account and leaves no trace', async () => {
    await postEntry(db.pool, deposit('a3', 100n));
    const overdraw: PostEntryRequest = {
      client: 't', idempotencyKey: key(), kind: 'bet', currency: 'USD',
      postings: [{ accountId: 'player:a3:cash', amount: -101n }, { accountId: 'house:wagers', amount: 101n }],
    };
    await expect(postEntry(db.pool, overdraw)).rejects.toMatchObject({ code: ErrorCode.INSUFFICIENT_FUNDS });
    expect(await getBalance(db.pool, 'USD', 'player:a3:cash')).toBe(100n);
    expect(await findEntry(db.pool, 't', overdraw.idempotencyKey)).toBeNull();
  });

  it('is idempotent: same key and payload replays; different payload conflicts', async () => {
    const req = deposit('a4', 500n);
    const first = await postEntry(db.pool, req);
    const again = await postEntry(db.pool, req);
    expect(again.replayed).toBe(true);
    expect(again.entry.id).toBe(first.entry.id);
    expect(await getBalance(db.pool, 'USD', 'player:a4:cash')).toBe(500n);
    await expect(postEntry(db.pool, { ...deposit('a4', 501n), idempotencyKey: req.idempotencyKey }))
      .rejects.toMatchObject({ code: ErrorCode.IDEMPOTENCY_CONFLICT });
  });

  it('applies one entry when the same key is posted concurrently', async () => {
    const req = deposit('a5', 250n);
    const results = await Promise.all(Array.from({ length: 8 }, () => postEntry(db.pool, req)));
    expect(new Set(results.map((r) => r.entry.id)).size).toBe(1);
    expect(results.filter((r) => !r.replayed)).toHaveLength(1);
    expect(await getBalance(db.pool, 'USD', 'player:a5:cash')).toBe(250n);
  });

  it('keeps currencies in separate chains and never mixes them', async () => {
    await postEntry(db.pool, deposit('a6', 7n, 'GC'));
    expect(await getBalance(db.pool, 'GC', 'player:a6:cash')).toBe(7n);
    expect(await getBalance(db.pool, 'USD', 'player:a6:cash')).toBe(0n);
    // an account id is bound to a currency per (id, currency), so the same id in two currencies is two accounts
    const a = await audit(db.pool, 'GC');
    expect(a.chainOk && a.currencyNetZero).toBe(true);
  });

  it('lists non-zero balances by prefix', async () => {
    await postEntry(db.pool, deposit('lst', 5n));
    const rows = await listBalances(db.pool, 'USD', 'player:lst');
    expect(rows).toEqual([{ accountId: 'player:lst:cash', balance: 5n }]);
  });
});

describe('database guards', () => {
  it('refuses UPDATE, DELETE and TRUNCATE on ledger tables even for the owner', async () => {
    await postEntry(db.pool, deposit('g1', 1n));
    await expect(db.pool.query("update journal_entries set kind = 'x'")).rejects.toMatchObject({ code: '55000' });
    await expect(db.pool.query('delete from postings')).rejects.toMatchObject({ code: '55000' });
    await expect(db.pool.query('truncate postings, journal_entries cascade')).rejects.toMatchObject({ code: '55000' });
  });

  it('refuses unbalanced postings inserted around the service', async () => {
    const e = await postEntry(db.pool, deposit('g2', 1n));
    await expect(db.pool.query(
      "insert into postings (entry_seq, account_id, currency, amount) values ($1, 'external:deposits', 'USD', 5)", [e.entry.seq],
    )).rejects.toMatchObject({ code: '23514' });
  });
});

describe('audit', () => {
  it('passes on a healthy ledger', async () => {
    const t = await fresh('ledger_healthy');
    try {
      for (let i = 0; i < 4; i++) await postEntry(t.pool, deposit('h1', 10n));
      const report = await audit(t.pool, 'USD');
      expect(report).toMatchObject({ chainOk: true, headMatches: true, brokenAtSeq: null, balanceMismatches: [], currencyNetZero: true, entries: 4 });
      expect(await audit(t.pool, 'GC')).toMatchObject({ chainOk: true, headMatches: true, entries: 0 });
    } finally { await t.drop(); }
  });

  it('detects a tampered entry and a drifted balance', async () => {
    const t = await createTestDatabase('ledger_tamper', [outboxMigrations, ledgerMigrations]);
    try {
      await postEntry(t.pool, deposit('t1', 100n));
      const second = await postEntry(t.pool, deposit('t1', 200n));
      await t.pool.query('alter table journal_entries disable trigger journal_entries_immutable');
      await t.pool.query("update journal_entries set kind = 'tampered' where seq = $1", [second.entry.seq]);
      await t.pool.query("update balances set balance = balance + 1 where account_id = 'player:t1:cash'");
      const report = await audit(t.pool, 'USD');
      expect(report.chainOk).toBe(false);
      expect(report.brokenAtSeq).toBe(second.entry.seq);
      expect(report.balanceMismatches).toEqual([{ accountId: 'player:t1:cash', expected: 300n, actual: 301n }]);
    } finally {
      await t.drop();
    }
  });
});

const unlock = async (pool: TestDatabase['pool']) => {
  await pool.query('alter table journal_entries disable trigger journal_entries_immutable');
  await pool.query('alter table postings disable trigger postings_immutable');
};

describe('audit connection handling', () => {
  it('checks its client out through withClient, so a lost connection cannot crash the process', async () => {
    const t = await fresh('ledger_auditconn');
    try {
      await postEntry(t.pool, deposit('c', 1n));
      const listeners: number[] = [];
      const connect = t.pool.connect.bind(t.pool);
      t.pool.connect = (async () => {
        const c = await connect();
        const query = c.query.bind(c) as (...a: unknown[]) => unknown;
        c.query = ((...a: unknown[]) => { listeners.push(c.listenerCount('error')); return query(...a); }) as typeof c.query;
        return c;
      }) as typeof t.pool.connect;
      expect((await audit(t.pool, 'USD')).chainOk).toBe(true);
      expect(listeners.length).toBeGreaterThan(3);
      expect(listeners.every((n) => n === 1)).toBe(true);
    } finally { await t.drop(); }
  });
});

describe('audit tamper detection', () => {
  const setup = async (name: string) => {
    const t = await fresh(name);
    const es = [];
    for (let i = 0; i < 4; i++) es.push((await postEntry(t.pool, deposit('x', 10n + BigInt(i)))).entry);
    await unlock(t.pool);
    return { t, es };
  };

  it('detects an edited prev_hash', async () => {
    const { t, es } = await setup('lt_prev');
    try {
      await t.pool.query("update journal_entries set prev_hash = $2 where seq = $1", [es[2].seq, GENESIS_HASH]);
      const r = await audit(t.pool, 'USD');
      expect(r.chainOk).toBe(false);
      expect(r.brokenAtSeq).toBe(es[2].seq);
    } finally { await t.drop(); }
  });

  it('detects a deleted middle entry', async () => {
    const { t, es } = await setup('lt_mid');
    try {
      await t.pool.query('delete from postings where entry_seq = $1', [es[1].seq]);
      await t.pool.query('delete from journal_entries where seq = $1', [es[1].seq]);
      const r = await audit(t.pool, 'USD');
      expect(r.chainOk).toBe(false);
      expect(r.brokenAtSeq).toBe(es[2].seq);
    } finally { await t.drop(); }
  });

  it('detects swapped hashes', async () => {
    const { t, es } = await setup('lt_swap');
    try {
      await t.pool.query("update journal_entries set hash = case seq when $1 then $3 else $2 end where seq in ($1, $4)", [es[1].seq, es[1].hash, es[2].hash, es[2].seq]);
      const r = await audit(t.pool, 'USD');
      expect(r.chainOk).toBe(false);
      expect(r.brokenAtSeq).toBe(es[1].seq);
    } finally { await t.drop(); }
  });

  it('detects a tampered posting amount', async () => {
    const { t, es } = await setup('lt_amt');
    try {
      await t.pool.query("update postings set amount = amount + 1 where entry_seq = $1 and amount > 0", [es[1].seq]);
      const r = await audit(t.pool, 'USD');
      expect(r.chainOk).toBe(false);
      expect(r.brokenAtSeq).toBe(es[1].seq);
    } finally { await t.drop(); }
  });

  it('detects tail truncation via the chain head', async () => {
    const { t, es } = await setup('lt_tail');
    try {
      await t.pool.query('delete from postings where entry_seq = $1', [es[3].seq]);
      await t.pool.query('delete from journal_entries where seq = $1', [es[3].seq]);
      const r = await audit(t.pool, 'USD');
      expect(r.headMatches).toBe(false);
      expect(r.chainOk).toBe(false);
      expect(r.brokenAtSeq).toBeNull();
    } finally { await t.drop(); }
  });

  it('detects deletion of every entry when a head remains', async () => {
    const { t } = await setup('lt_all');
    try {
      await t.pool.query('delete from postings');
      await t.pool.query('delete from journal_entries');
      const r = await audit(t.pool, 'USD');
      expect(r.headMatches).toBe(false);
      expect(r.chainOk).toBe(false);
    } finally { await t.drop(); }
  });
});

describe('hash injectivity', () => {
  const base = { prevHash: GENESIS_HASH, id: 'i', client: 'a', idempotencyKey: 'b|c', kind: 'k', ref: null as string | null, currency: 'USD', postings: [], createdAt: new Date(0) };
  it('does not collide when text moves between fields', () => {
    expect(computeHash({ ...base, client: 'a|b', idempotencyKey: 'c' })).not.toBe(computeHash(base));
  });
  it('distinguishes null ref from empty ref', () => {
    expect(computeHash({ ...base, ref: null })).not.toBe(computeHash({ ...base, ref: '' }));
  });
});

describe('concurrency and invariants', () => {
  it('keeps a linear chain and a clean audit under 40 parallel transfers with different keys', async () => {
    const t = await fresh('ledger_conc');
    try {
      await Promise.all(Array.from({ length: 40 }, (_, i) => postEntry(t.pool, deposit(`c${i % 5}`, 3n))));
      expect(await audit(t.pool, 'USD')).toMatchObject({ chainOk: true, headMatches: true, entries: 40, balanceMismatches: [], currencyNetZero: true });
      const rows = (await t.pool.query("select seq, prev_hash, hash from journal_entries where currency = 'USD' order by seq")).rows;
      expect(rows).toHaveLength(40);
      expect(rows[0].prev_hash).toBe(GENESIS_HASH);
      for (let i = 1; i < rows.length; i++) expect(rows[i].prev_hash).toBe(rows[i - 1].hash);
      expect(new Set(rows.map((r) => r.seq)).size).toBe(40);
    } finally { await t.drop(); }
  });

  it('audit sees one consistent snapshot while postings run concurrently', async () => {
    const t = await fresh('ledger_snap');
    try {
      await postEntry(t.pool, deposit('s', 1n));
      let done = false;
      const writers = Promise.all(Array.from({ length: 30 }, (_, i) => postEntry(t.pool, deposit(`s${i % 3}`, 2n)))).finally(() => { done = true; });
      const reports = [];
      while (!done) reports.push(await audit(t.pool, 'USD'));
      await writers;
      reports.push(await audit(t.pool, 'USD'));
      expect(reports.length).toBeGreaterThan(1);
      for (const r of reports) expect(r).toMatchObject({ chainOk: true, headMatches: true, balanceMismatches: [], currencyNetZero: true });
    } finally { await t.drop(); }
  });

  it('lets exactly one of two parallel debits succeed when together they overdraw', async () => {
    const t = await fresh('ledger_overdraw');
    try {
      await postEntry(t.pool, deposit('o', 100n));
      const bet = (): PostEntryRequest => ({ client: 't', idempotencyKey: key(), kind: 'bet', currency: 'USD', postings: [{ accountId: 'player:o:cash', amount: -60n }, { accountId: 'house:wagers', amount: 60n }] });
      const res = await Promise.allSettled([postEntry(t.pool, bet()), postEntry(t.pool, bet())]);
      expect(res.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const rej = res.find((r) => r.status === 'rejected') as PromiseRejectedResult;
      expect(rej.reason).toMatchObject({ code: ErrorCode.INSUFFICIENT_FUNDS });
      expect(await getBalance(t.pool, 'USD', 'player:o:cash')).toBe(40n);
    } finally { await t.drop(); }
  });

  it('never applies one client+key in two currencies', async () => {
    const t = await fresh('ledger_xcur');
    try {
      const k = key();
      const res = await Promise.allSettled([postEntry(t.pool, deposit('x', 5n, 'USD', k)), postEntry(t.pool, deposit('x', 5n, 'GC', k))]);
      expect(res.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const rej = res.find((r) => r.status === 'rejected') as PromiseRejectedResult;
      expect(rej.reason).toMatchObject({ code: ErrorCode.IDEMPOTENCY_CONFLICT });
      expect((await t.pool.query('select count(*)::int as n from journal_entries')).rows[0].n).toBe(1);
    } finally { await t.drop(); }
  });

  it('leaves no journal, posting or outbox rows after INSUFFICIENT_FUNDS', async () => {
    const t = await fresh('ledger_noleak');
    try {
      const req: PostEntryRequest = { client: 't', idempotencyKey: 'nf', kind: 'bet', currency: 'USD', postings: [{ accountId: 'player:z:cash', amount: -1n }, { accountId: 'house:wagers', amount: 1n }] };
      await expect(postEntry(t.pool, req)).rejects.toMatchObject({ code: ErrorCode.INSUFFICIENT_FUNDS });
      for (const tbl of ['journal_entries', 'postings', 'outbox', 'balances']) {
        expect((await t.pool.query(`select count(*)::int as n from ${tbl}`)).rows[0].n).toBe(0);
      }
    } finally { await t.drop(); }
  });

  it('treats _ and % in a balance prefix literally', async () => {
    const t = await fresh('ledger_like');
    try {
      await postEntry(t.pool, deposit('ab', 5n));
      expect(await listBalances(t.pool, 'USD', 'player:a_')).toEqual([]);
      expect(await listBalances(t.pool, 'USD', '%')).toEqual([]);
      expect(await listBalances(t.pool, 'USD', 'player:a')).toHaveLength(1);
    } finally { await t.drop(); }
  });
});

describe('database backstops', () => {
  it('refuses a negative balance for an account that may not go negative', async () => {
    const t = await fresh('ledger_bal');
    try {
      await expect(t.pool.query("insert into balances (account_id, currency, balance, allow_negative) values ('player:q:cash','USD',-1,false)"))
        .rejects.toMatchObject({ code: '23514' });
      await t.pool.query("insert into balances (account_id, currency, balance, allow_negative) values ('external:q','USD',-1,true)");
    } finally { await t.drop(); }
  });

  it('refuses a posting whose currency differs from its entry', async () => {
    const t = await fresh('ledger_cur');
    try {
      const e = await postEntry(t.pool, deposit('m', 1n));
      await t.pool.query("insert into accounts (id, currency, allow_negative) values ('external:deposits','GC',true), ('player:m:cash','GC',false)");
      await expect(t.pool.query(
        `insert into postings (entry_seq, account_id, currency, amount) values ($1,'external:deposits','GC',-1), ($1,'player:m:cash','GC',1)`, [e.entry.seq],
      )).rejects.toMatchObject({ code: '23514' });
    } finally { await t.drop(); }
  });
});

describe('postEntry validation limits', () => {
  const ok = deposit('v', 5n);
  const cases: [string, Partial<PostEntryRequest> | any][] = [
    ['missing postings', { postings: undefined }],
    ['non-array postings', { postings: 'x' }],
    ['amount above int64', { postings: [{ accountId: 'external:deposits', amount: -(2n ** 63n) }, { accountId: 'player:v:cash', amount: 2n ** 63n }] }],
    ['long client', { client: 'c'.repeat(65) }],
    ['long key', { idempotencyKey: 'k'.repeat(201) }],
    ['long kind', { kind: 'k'.repeat(65) }],
    ['long ref', { ref: 'r'.repeat(201) }],
  ];
  for (const [name, patch] of cases) {
    it(`rejects ${name} with VALIDATION`, async () => {
      await expect(postEntry(db.pool, { ...ok, idempotencyKey: key(), ...patch })).rejects.toMatchObject({ code: ErrorCode.VALIDATION });
    });
  }

  const unsafe = { 'high surrogate': 'a\ud800b', 'low surrogate': 'a\udc00b', NUL: 'a\u0000b', space: 'a b', newline: 'a\n', 'non-ASCII letter': 'é', empty: '' };
  for (const [name, value] of Object.entries(unsafe)) {
    it(`rejects ${name} in client, idempotencyKey, kind and ref, and stays audit-clean`, async () => {
      for (const field of ['client', 'idempotencyKey', 'kind', 'ref']) {
        await expect(postEntry(db.pool, { ...ok, idempotencyKey: key(), [field]: value }), field).rejects.toMatchObject({ code: ErrorCode.VALIDATION });
      }
      await postEntry(db.pool, deposit('v', 5n, 'USD', `reserve:legit-${key()}`));
      expect(await audit(db.pool, 'USD')).toMatchObject({ chainOk: true, balanceMismatches: [] });
    });
  }
});

describe('ledger.entry.posted event', () => {
  it('describes the entry completely and is keyed by its player', async () => {
    const own = await fresh('ledger_events');
    try {
      const dep = await postEntry(own.pool, deposit('ev1', 700n, 'USD', 'dep-1'));
      await postEntry(own.pool, deposit('ev1', 700n, 'USD', 'dep-1')); // a replay emits nothing
      const transfer = await postEntry(own.pool, {
        client: 't', idempotencyKey: 'tr', kind: 'transfer', ref: 'r1', currency: 'USD',
        postings: [{ accountId: 'player:ev1:cash', amount: -200n }, { accountId: 'player:ev2:cash', amount: 200n }],
      });
      const house = await postEntry(own.pool, {
        client: 't', idempotencyKey: 'h', kind: 'sweep', currency: 'USD',
        postings: [{ accountId: 'house:wagers', amount: -1n }, { accountId: 'house:payouts', amount: 1n }],
      });
      const events: ParsedEvent[] = [];
      await drain(own.pool, { publish: async (m) => { events.push(parseEvent(JSON.stringify(envelopeOf('ledger', m)))); } });
      expect(events).toMatchObject([
        {
          ok: true, name: 'ledger.entry.posted@1',
          event: {
            key: 'ev1',
            payload: {
              id: dep.entry.id, seq: dep.entry.seq, client: 't', idempotencyKey: 'dep-1', kind: 'deposit', ref: null, currency: 'USD', playerId: 'ev1',
              createdAt: dep.entry.createdAt.toISOString(),
              postings: [{ accountId: 'external:deposits', amount: '-700' }, { accountId: 'player:ev1:cash', amount: '700' }],
            },
          },
        },
        { ok: true, event: { key: transfer.entry.id, payload: { playerId: null, ref: 'r1' } } },
        { ok: true, event: { key: house.entry.id, payload: { playerId: null } } },
      ]);
      expect(await audit(own.pool, 'USD')).toMatchObject({ chainOk: true, entries: 3 });
    } finally {
      await own.drop();
    }
  });

  it('emits a valid event for entries of every shape: no player, one, several, every account type, and the largest amounts', async () => {
    const own = await fresh('ledger_shapes');
    try {
      const max = 9223372036854775807n;
      const long = (n: number, c = 'x') => c.repeat(n);
      const shapes: Record<string, [string, bigint][]> = {
        none: [['house:wagers', -max], ['external:withdrawals', max]],
        fund1: [['external:deposits', -max], ['player:big:cash', max]],
        one: [['player:big:cash', -max], ['player:big:reserved', max]],
        bonus: [['house:bonus_liability', -5n], [`player:${long(64)}:bonus`, 5n]],
        fund2: [['house:payouts', -30n], ['player:a:cash', 10n], ['player:b:cash', 20n]],
        two: [['player:a:cash', -1n], ['player:b:bonus', 1n]],
        pot: [['player:a:cash', -2n], ['player:b:cash', -2n], [`pot:${long(64)}`, 4n]],
        many: [['house:jackpot:j-1', -48n], ...Array.from({ length: 48 }, (_, i): [string, bigint] => [`player:m${i}:cash`, 1n])],
      };
      for (const [name, postings] of Object.entries(shapes)) {
        await postEntry(own.pool, { client: long(64), idempotencyKey: name.padEnd(200, '@'), kind: name.padEnd(64, '/'), ref: long(200, '='), currency: 'USD', postings: postings.map(([accountId, amount]) => ({ accountId, amount })) });
      }
      const keys: string[] = [];
      await drain(own.pool, { publish: async (m) => {
        const r = parseEvent(JSON.stringify(envelopeOf('ledger', m)), { topic: 'ledger.entry', key: m.partitionKey });
        expect(r).toMatchObject({ ok: true });
        const p = m.payload as { id: string };
        keys.push(m.partitionKey === p.id ? '(entry)' : m.partitionKey);
      } });
      expect(keys).toEqual(['(entry)', 'big', 'big', long(64), '(entry)', '(entry)', '(entry)', '(entry)']);
    } finally {
      await own.drop();
    }
  });

  it('every event this file has caused satisfies its contract', async () => {
    let count = 0;
    while (await drain(db.pool, { publish: async (m) => { expect(parseEvent(JSON.stringify(envelopeOf('ledger', m)))).toMatchObject({ ok: true }); count++; } }));
    expect(count).toBeGreaterThan(10);
  });
});

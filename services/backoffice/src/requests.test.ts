import fc from 'fast-check';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Crash } from '../../rgs/test/crash';
import { Kit } from '../test/kit';
import { Requests, adjustmentKey, verifyAudit, type RequestsOptions } from './index';

let k: Kit;
let maker: Awaited<ReturnType<Kit['me']>>;
let checker: Awaited<ReturnType<Kit['me']>>;
beforeAll(async () => { k = await Kit.create('backoffice_requests'); });
afterAll(async () => { await k.app.close(); await k.db.drop(); });
/** People of their own for each test: the cap counts per person. */
const people = async () => { maker = await k.me('finance'); checker = await k.me('finance'); };
afterEach(async () => {
  k.books.faults.length = 0;
  expect((await verifyAudit(k.db.pool)).ok).toBe(true);
  // Money comes from the house account only, once for each executed request.
  const executed = await k.query(`select request_id from requests where kind = 'adjustment' and state = 'EXECUTED'`);
  expect([...k.books.entries.keys()].filter((e) => e.startsWith('adjustment:')).sort()).toEqual(executed.map((r) => adjustmentKey(r.request_id)).sort());
});
const cash = (p: string) => k.books.balanceOf(`player:${p}:cash`);
const adjust = (o: object = {}, r = k.requests, who = maker) => { const player = k.player(); return r.adjust(who.me, who.actor, k.adjustment(player, o)); };
const settle = async (r = k.requests) => {
  for (let i = 0; i < 100; i++) {
    k.books.land();
    const [d] = await k.query('select min(due_at) as at from requests where due_at is not null');
    if (d.at === null) return;
    k.skewMs = Math.max(k.skewMs, d.at.getTime() - Date.now() + 10);
    await r.runDue(100);
  }
  throw new Error('never comes to rest');
};

describe('a small amount', () => {
  it('is executed at once, marked, on the books and in the trail', async () => {
    await people();
    const r = await adjust();
    expect(r).toMatchObject({ state: 'EXECUTED', autoApproved: true, selfApproved: false, amount: '500', direction: 'credit', createdBy: { username: maker.me.username } });
    expect(cash(r.playerId!)).toBe(500n);
    const entry = k.books.entries.get(adjustmentKey(r.requestId))!;
    expect(entry).toMatchObject({ client: 'backoffice', kind: 'adjustment', ref: r.requestId, postings: [{ accountId: 'house:adjustments', amount: -500n }, { accountId: `player:${r.playerId}:cash`, amount: 500n }] });
    expect(await k.auditOf(r.requestId)).toEqual(['request_created', 'request_approved', 'request_executed']);
    const [done] = await k.query(`select before, after, detail from admin_audit where target_id = $1 and action = 'request_executed'`, [r.requestId]);
    expect(done).toMatchObject({ before: { cash: '0' }, after: { cash: '500' }, detail: { playerId: r.playerId, amount: '500' } });
    const [event] = await k.query(`select payload from outbox where msg_key = $1`, [r.requestId]);
    expect(event.payload).toMatchObject({ requestId: r.requestId, direction: 'credit', autoApproved: true, selfApproved: false });
    expect(JSON.stringify(event.payload)).not.toContain('because');
  });
  it('the limit itself is not small any more', async () => {
    await people();
    expect((await adjust({ amount: 999n })).state).toBe('EXECUTED');
    expect((await adjust({ amount: 1_000n })).state).toBe('PENDING');
  });
  it('a debit takes money back, but never more than there is', async () => {
    await people();
    const player = k.player();
    const go = (o: object) => k.requests.adjust(maker.me, maker.actor, k.adjustment(player, o));
    await go({ amount: 300n });
    expect(await go({ amount: 301n, direction: 'debit' })).toMatchObject({ state: 'FAILED', failure: 'insufficient_funds' });
    expect(await go({ amount: 300n, direction: 'debit' })).toMatchObject({ state: 'EXECUTED' });
    expect(cash(player)).toBe(0n);
  });
});

describe('a large amount', () => {
  it('waits for another person, and moves nothing before', async () => {
    await people();
    const r = await adjust({ amount: 5_000n });
    expect(r).toMatchObject({ state: 'PENDING', decidedBy: null });
    expect(cash(r.playerId!)).toBe(0n);
    await expect(k.requests.approve(maker.me, maker.actor, r.requestId, null)).rejects.toMatchObject({ code: 'FORBIDDEN', detail: { reason: 'self_approval' } });
    const { request } = await k.requests.approve(checker.me, checker.actor, r.requestId, 'looks right');
    expect(request).toMatchObject({ state: 'EXECUTED', selfApproved: false, autoApproved: false, decidedBy: { username: checker.me.username }, decisionNote: 'looks right' });
    expect(cash(r.playerId!)).toBe(5_000n);
    await expect(k.requests.approve(checker.me, checker.actor, r.requestId, null)).rejects.toMatchObject({ code: 'INVALID_STATE' });
  });
  it('one person alone can do it only where that is allowed, and it is marked', async () => {
    await people();
    const dev = k.newRequests({ allowSelfApproval: true });
    const r = await adjust({ amount: 5_000n }, dev);
    expect((await dev.approve(maker.me, maker.actor, r.requestId, null)).request).toMatchObject({ state: 'EXECUTED', selfApproved: true });
    const [a] = await k.query(`select detail from admin_audit where target_id = $1 and action = 'request_approved'`, [r.requestId]);
    expect(a.detail).toMatchObject({ selfApproved: true, maker: maker.me.adminId });
  });
  it('of many approvers at once one is right, and the money moves once', async () => {
    await people();
    const others = await Promise.all(Array.from({ length: 5 }, () => k.me('finance')));
    const r = await adjust({ amount: 5_000n });
    const all = await Promise.allSettled([...others, ...others].map((o) => k.requests.approve(o.me, o.actor, r.requestId, null)));
    expect(all.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect(cash(r.playerId!)).toBe(5_000n);
  });
  it('approval and rejection at once: one of them', async () => {
    await people();
    for (let i = 0; i < 5; i++) {
      const r = await adjust({ amount: 1_000n });
      const all = await Promise.allSettled([k.requests.approve(checker.me, checker.actor, r.requestId, null), k.requests.reject(maker.me, maker.actor, r.requestId, 'not needed any more')]);
      expect(all.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
      expect(cash(r.playerId!)).toBe(all[0]!.status === 'fulfilled' ? 1_000n : 0n);
    }
  });
  it('can be rejected by a checker, taken back by the maker, by nobody else, and runs out', async () => {
    await people();
    const support = await k.me('support');
    const [a, b, c] = [await adjust({ amount: 2_000n }), await adjust({ amount: 2_000n }), await adjust({ amount: 2_000n })];
    await expect(k.requests.reject(support.me, support.actor, a.requestId, 'no')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(k.requests.approve(support.me, support.actor, a.requestId, null)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect((await k.requests.reject(checker.me, checker.actor, a.requestId, 'wrong player')).state).toBe('REJECTED');
    expect((await k.requests.reject(maker.me, maker.actor, b.requestId, 'my mistake')).state).toBe('REJECTED');
    k.skewMs += 8 * 24 * 3_600_000;
    await expect(k.requests.approve(checker.me, checker.actor, c.requestId, null)).rejects.toMatchObject({ detail: { state: 'EXPIRED' } });
    await k.requests.runDue();
    expect((await k.requests.get(c.requestId)).state).toBe('EXPIRED');
    expect(cash(c.playerId!)).toBe(0n);
  });
});

describe('what a request needs', () => {
  it.each([[{ reasonCode: 'because' }, 'reason_code'], [{ note: 'short' }, 'note'], [{ note: '          x' }, 'note'], [{ currency: 'EUR' }, 'currency'], [{ overrideReason: 'x' }, 'override_reason']])('refuses %j', async (o, reason) => {
    await people();
    await expect(adjust(o)).rejects.toMatchObject({ code: 'VALIDATION', detail: { reason } });
  });
  it('the same key is the same request, also at the same time; other content is refused', async () => {
    await people();
    const q = k.adjustment(k.player());
    const all = await Promise.all(Array.from({ length: 8 }, () => k.requests.adjust(maker.me, maker.actor, q)));
    expect(new Set(all.map((r) => r.requestId)).size).toBe(1);
    expect(cash(q.playerId)).toBe(500n);
    await expect(k.requests.adjust(maker.me, maker.actor, { ...q, amount: 501n })).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
    expect((await k.requests.adjust(checker.me, checker.actor, q)).requestId).not.toBe(all[0]!.requestId); // keys belong to a person
  });
  it('nobody moves more than the cap in a day, however the requests are timed', async () => {
    await people();
    const all = await Promise.allSettled(Array.from({ length: 80 }, () => adjust({ amount: 900n })));
    const ok = all.filter((r) => r.status === 'fulfilled');
    expect(ok).toHaveLength(55); // 55 * 900 = 49 500 of 50 000
    expect((all.find((r) => r.status === 'rejected') as PromiseRejectedResult).reason).toMatchObject({ code: 'RULE_VIOLATION', detail: { rule: 'daily_cap', max: '500' } });
    await expect(adjust({ amount: 501n, direction: 'debit' })).rejects.toMatchObject({ detail: { rule: 'daily_cap' } }); // both directions
    const pending = await adjust({ amount: 1_000n }, k.requests, checker);
    await k.requests.reject(checker.me, checker.actor, pending.requestId, 'never mind that');
    for (let i = 0; i < 2; i++) await adjust({ amount: 25_000n }, k.requests, checker); // what was rejected does not count
    k.skewMs += 24 * 3_600_000;
    expect((await adjust({ amount: 900n })).state).toBe('EXECUTED');
  });
});

describe('a large amount in small parts', () => {
  it('what an operator has moved alone in a day counts together, in both directions', async () => {
    await people();
    expect(await adjust({ amount: 600n })).toMatchObject({ state: 'EXECUTED', autoApproved: true });
    expect(await adjust({ amount: 399n })).toMatchObject({ state: 'EXECUTED', autoApproved: true }); // 999 of 1 000
    const next = await adjust({ amount: 1n });
    expect(next).toMatchObject({ state: 'PENDING', autoApproved: false });
    await k.requests.reject(checker.me, checker.actor, next.requestId, 'never mind that');
    expect(await adjust({ amount: 1n, direction: 'debit' })).toMatchObject({ state: 'PENDING' });
    expect(await adjust({ amount: 600n }, k.requests, checker)).toMatchObject({ state: 'EXECUTED' }); // a limit for each person
    k.skewMs += 24 * 3_600_000;
    expect(await adjust({ amount: 999n })).toMatchObject({ state: 'EXECUTED' });
  });
  it('what waits counts, what has been decided by somebody else does not, nor what has failed', async () => {
    await people();
    const waits = await adjust({ amount: 1_000n });
    expect(await adjust({ amount: 1n })).toMatchObject({ state: 'PENDING' });
    for (const r of await k.requests.list({ state: 'PENDING', limit: 200 })) if (r.createdBy.adminId === maker.me.adminId) await k.requests.approve(checker.me, checker.actor, r.requestId, null);
    expect((await k.requests.get(waits.requestId)).state).toBe('EXECUTED');
    expect(await adjust({ amount: 900n, direction: 'debit' })).toMatchObject({ state: 'FAILED', autoApproved: true }); // the player has nothing
    expect(await adjust({ amount: 999n })).toMatchObject({ state: 'EXECUTED' });
  });
  it('is counted for each currency, and at the same time as well', async () => {
    await people();
    const two = k.newRequests({ currencies: new Map(['DEMO', 'FUN'].map((c) => [c, { autoApproveBelow: 1_000n, dailyCapPerAdmin: 50_000n }])) });
    expect(await adjust({ amount: 999n }, two)).toMatchObject({ state: 'EXECUTED' });
    expect(await adjust({ amount: 999n, currency: 'FUN' }, two)).toMatchObject({ state: 'EXECUTED' });
    await people();
    const all = await Promise.all(Array.from({ length: 10 }, () => adjust({ amount: 300n })));
    expect(all.filter((r) => r.autoApproved)).toHaveLength(3);
  });
  it('the cap of the day counts what still waits', async () => {
    await people();
    for (const amount of [30_000n, 19_000n]) expect(await adjust({ amount })).toMatchObject({ state: 'PENDING' });
    await expect(adjust({ amount: 1_001n })).rejects.toMatchObject({ code: 'RULE_VIOLATION', detail: { rule: 'daily_cap', max: '1000' } });
    expect(await adjust({ amount: 1_000n })).toMatchObject({ state: 'PENDING' });
  });
});

it('every state that a request reaches is told once, for the counters', async () => {
  await people();
  const seen: string[] = [];
  const own = k.newRequests({ onState: (kind, state) => seen.push(`${kind} ${state}`) });
  const told = () => seen.splice(0);
  await adjust({}, own);
  expect(told()).toEqual(['adjustment PENDING', 'adjustment APPROVED', 'adjustment EXECUTED']);
  const q = k.adjustment(k.player(), { amount: 5_000n });
  const r = await own.adjust(maker.me, maker.actor, q);
  await own.adjust(maker.me, maker.actor, q); // the same again
  expect(told()).toEqual(['adjustment PENDING']);
  await own.approve(checker.me, checker.actor, r.requestId, null);
  expect(told()).toEqual(['adjustment APPROVED', 'adjustment EXECUTED']);
  await own.reject(checker.me, checker.actor, (await adjust({ amount: 2_000n }, own)).requestId, 'no, that is wrong');
  await adjust({ amount: 1n, direction: 'debit' }, own, checker);
  expect(told()).toEqual(['adjustment PENDING', 'adjustment REJECTED', 'adjustment PENDING', 'adjustment APPROVED', 'adjustment FAILED']);
  const boss = await k.me('superadmin');
  await own.changeAdmin(boss.me, boss.actor, { type: 'create', username: 'for.the.counter', roles: ['viewer'] }, 'a reason that is long enough', k.key());
  expect(told()).toEqual(['admin_change PENDING', 'admin_change APPROVED', 'admin_change EXECUTED']);
  await adjust({ amount: 3_000n }, own);
  k.skewMs += 8 * 24 * 3_600_000;
  told();
  await own.runDue(100);
  expect(told()).toContain('adjustment EXPIRED');
});

describe('a maker who is not allowed any more', () => {
  it.each([
    ['is disabled', `update admins set status = 'disabled' where admin_id = $1`], ['has lost the role', `delete from admin_roles where admin_id = $1`], ['has another role now', `update admin_roles set role = 'viewer' where admin_id = $1`], ['has to set up their login again', `update admins set password_hash = null, activation_hash = 'x', activation_expires_at = now() where admin_id = $1`],
  ])('%s: nobody can approve what they have asked for, only reject it', async (_, sql) => {
    await people();
    const r = await adjust({ amount: 5_000n });
    const refund = await k.requests.refund(maker.me, maker.actor, { playerId: k.player(), depositId: 'd', note: 'because the test says so', idempotencyKey: k.key() });
    await k.query(sql, [maker.me.adminId]);
    for (const { requestId } of [r, refund]) await expect(k.requests.approve(checker.me, checker.actor, requestId, null)).rejects.toMatchObject({ code: 'INVALID_STATE', detail: { reason: 'maker' } });
    expect(await k.requests.get(r.requestId)).toMatchObject({ state: 'PENDING' });
    expect(cash(r.playerId!)).toBe(0n);
    expect(await k.requests.reject(checker.me, checker.actor, r.requestId, 'the maker has left')).toMatchObject({ state: 'REJECTED' });
  });
  it('the same for changes to operators', async () => {
    const [a, b] = [await k.me('superadmin'), await k.me('superadmin')];
    const { request } = await k.requests.changeAdmin(a.me, a.actor, { type: 'create', username: 'by.who.left', roles: ['finance'] }, 'a reason that is long enough', k.key());
    await k.query(`update admins set status = 'disabled' where admin_id = $1`, [a.me.adminId]);
    await expect(k.requests.approve(b.me, b.actor, request!.requestId, null)).rejects.toMatchObject({ detail: { reason: 'maker' } });
    expect((await k.admins.list()).some((x) => x.username === 'by.who.left')).toBe(false);
  });
});

describe('players who are blocked or have excluded themselves', () => {
  it.each(['blocked', 'suspended', 'self_excluded'] as const)('%s: a credit needs an explicit exception, a debit does not', async (status) => {
    await people();
    const player = k.player();
    const go = (o: object, r = k.requests) => r.adjust(maker.me, maker.actor, k.adjustment(player, o));
    await go({ amount: 100n });
    k.status.set(player, status);
    await expect(go({})).rejects.toMatchObject({ code: 'RULE_VIOLATION', detail: { rule: 'override_required' } });
    expect(await go({ direction: 'debit', amount: 40n })).toMatchObject({ state: 'EXECUTED' });
    expect(await go({ overrideReason: 'court order 12/2026' })).toMatchObject({ state: 'EXECUTED', overrideReason: 'court order 12/2026' });
    await expect(go({ overrideReason: 'court order 12/2026' }, k.newRequests({ allowCreditOverride: false }))).rejects.toMatchObject({ detail: { rule: 'player_status' } });
  });
  it('the status counts as it is when somebody approves', async () => {
    await people();
    const r = await adjust({ amount: 5_000n });
    k.status.set(r.playerId!, 'self_excluded');
    await expect(k.requests.approve(checker.me, checker.actor, r.requestId, null)).rejects.toMatchObject({ detail: { rule: 'override_required' } });
    expect((await k.requests.get(r.requestId)).state).toBe('PENDING');
    expect(cash(r.playerId!)).toBe(0n);
  });
});

describe('when the ledger does not answer', () => {
  it.each(['before', 'after', 'late'] as const)('the posting fails %s it takes effect: executed once', async (at) => {
    await people();
    k.books.faults.push(at, 'before');
    const r = await adjust();
    await settle();
    expect((await k.requests.get(r.requestId)).state).toBe('EXECUTED');
    expect(cash(r.playerId!)).toBe(500n);
  });
  it('a refusal after an attempt without an answer is not final while that attempt can still land', async () => {
    await people();
    const player = k.player();
    await k.requests.adjust(maker.me, maker.actor, k.adjustment(player, { amount: 100n }));
    k.books.faults.push('late');
    const debit = await k.requests.adjust(maker.me, maker.actor, k.adjustment(player, { amount: 200n, direction: 'debit' }));
    k.skewMs += 1_000;
    await k.requests.runDue();
    expect((await k.requests.get(debit.requestId)).state).toBe('APPROVED'); // refused now, but the first one is on its way
    await k.requests.adjust(maker.me, maker.actor, k.adjustment(player, { amount: 100n }));
    k.books.land(); // and now it succeeds
    await settle();
    expect((await k.requests.get(debit.requestId)).state).toBe('EXECUTED');
    expect(cash(player)).toBe(0n);
  });
  it('a refusal does not end a request while another worker is posting it', async () => {
    await people();
    const player = k.player();
    let second!: () => void;
    const begun = new Promise<void>((ok) => { second = ok; });
    let calls = 0;
    const ledger = { ...k.books.ledger, post: async (q: Parameters<typeof k.books.ledger.post>[0]) => {
      if (++calls === 1) { await begun; return k.books.ledger.post(q); } // refused: there is no money yet
      second();
      await new Promise((ok) => setTimeout(ok, 100));
      k.books.entries.set(`gift:${player}`, { client: 'wallet', idempotencyKey: 'gift', kind: 'deposit', currency: 'DEMO', postings: [{ accountId: `player:${player}:cash`, amount: 700n }] });
      return k.books.ledger.post(q);
    } };
    const r = k.newRequests({ ledger, timings: { leaseMs: 1, retry: { baseMs: 1, maxMs: 1 } } });
    const asking = r.adjust(maker.me, maker.actor, k.adjustment(player, { direction: 'debit' }));
    for (let i = 0; i < 200 && calls < 1; i++) await new Promise((ok) => setTimeout(ok, 1));
    k.skewMs += 100;
    await r.runDue();
    const { requestId } = await asking;
    await settle();
    expect((await k.requests.get(requestId)).state).toBe('EXECUTED');
    expect(cash(player)).toBe(200n);
  });
  it('a service that dies at any boundary: another one finishes, once', async () => {
    let n = 0;
    for (; n < 60; n++) {
      await people();
      const crash = new Crash(n);
      const doomed: Requests = k.newRequests({ admins: k.newAdmins({ pool: crash.pool(k.db.pool) }), ledger: crash.remote('ledger', k.books.ledger) as RequestsOptions['ledger'], inlineWaitMs: 60_000 });
      const q = k.adjustment(k.player());
      await doomed.adjust(maker.me, maker.actor, q).catch((e) => { if (!crash.dead) throw e; });
      await k.requests.adjust(maker.me, maker.actor, q); // the operator tries again
      await settle();
      expect((await k.requests.adjust(maker.me, maker.actor, q)).state, `boundary ${n}: ${crash.trace.at(-1)}`).toBe('EXECUTED');
      expect(cash(q.playerId)).toBe(500n);
      if (!crash.dead) break;
    }
    expect(n).toBeGreaterThan(8);
    expect(n).toBeLessThan(60);
  });
  it('random histories end with books and requests that agree', async () => {
    await fc.assert(fc.asyncProperty(fc.array(fc.constantFrom('before', 'after', 'late'), { maxLength: 6 }), fc.array(fc.tuple(fc.constantFrom('credit', 'debit'), fc.integer({ min: 1, max: 900 }), fc.constantFrom('work', 'land', 'both', 'nothing')), { minLength: 1, maxLength: 8 }), async (faults, steps) => {
      await people();
      k.books.faults.length = 0;
      k.books.faults.push(...(faults as 'before'[]));
      const player = k.player();
      const generous = k.newRequests({ currencies: new Map([['DEMO', { autoApproveBelow: 10_000n, dailyCapPerAdmin: 50_000n }]]) }); // nothing has to wait for a person
      for (const [direction, amount, then] of steps) {
        await generous.adjust(maker.me, maker.actor, k.adjustment(player, { direction, amount: BigInt(amount) }));
        k.skewMs += 5;
        if (then === 'work') await k.requests.runDue(100);
        if (then === 'land') k.books.land();
        if (then === 'both') await Promise.all([k.requests.runDue(100), k.requests.runDue(100)]);
      }
      k.books.faults.length = 0;
      await settle();
      const rows = await k.query('select state, direction, amount from requests where player_id = $1', [player]);
      expect(rows.every((r) => r.state === 'EXECUTED' || r.state === 'FAILED')).toBe(true);
      expect(cash(player)).toBe(rows.filter((r) => r.state === 'EXECUTED').reduce((a, r) => a + (r.direction === 'credit' ? 1n : -1n) * BigInt(r.amount), 0n));
      expect(cash(player)).toBeGreaterThanOrEqual(0n);
    }), { numRuns: 30 });
  });
});

describe('the refund of a deposit', () => {
  const ask = () => k.requests.refund(maker.me, maker.actor, { playerId: k.player(), depositId: 'd-1', note: 'the customer asked for it', idempotencyKey: k.key() });
  it('always takes a second person, and is asked of the cashier by the id of the request', async () => {
    await people();
    const r = await ask();
    expect(r).toMatchObject({ state: 'PENDING', kind: 'deposit_refund', depositId: 'd-1', amount: '500' });
    expect(k.refunds).toEqual([]);
    expect((await k.requests.approve(checker.me, checker.actor, r.requestId, null)).request.state).toBe('EXECUTED');
    expect(k.refunds).toEqual([r.requestId]);
  });
  it('fails when the cashier refuses, and waits while it is pending', async () => {
    await people();
    k.refundAnswer = 'refused';
    const a = await ask();
    expect((await k.requests.approve(checker.me, checker.actor, a.requestId, null)).request).toMatchObject({ state: 'FAILED', failure: 'refund_refused' });
    k.refundAnswer = 'pending';
    const b = await ask();
    expect((await k.requests.approve(checker.me, checker.actor, b.requestId, null)).request.state).toBe('APPROVED');
    k.refundAnswer = 'done';
    k.skewMs += 2_000;
    await k.requests.runDue();
    expect((await k.requests.get(b.requestId)).state).toBe('EXECUTED');
  });
});

describe('changes to operators', () => {
  const change = (who: Awaited<ReturnType<Kit['me']>>, c: Parameters<Requests['changeAdmin']>[2], r = k.requests) => r.changeAdmin(who.me, who.actor, c, 'a reason that is long enough', k.key());
  it('one superadmin alone may not make a second one or remove themselves; with two, both are needed for superadmins', async () => {
    const own = await Kit.create('backoffice_supers');
    const go = (who: Awaited<ReturnType<Kit['me']>>, c: Parameters<Requests['changeAdmin']>[2]) => own.requests.changeAdmin(who.me, who.actor, c, 'a reason that is long enough', own.key());
    const a = await own.me('superadmin');
    await expect(go(a, { type: 'disable', adminId: a.me.adminId })).rejects.toMatchObject({ detail: { reason: 'own_account' } });
    // Else one person would hold both. The second comes from the command line.
    await expect(go(a, { type: 'create', username: 'second.super', roles: ['superadmin'] })).rejects.toMatchObject({ detail: { reason: 'second_superadmin_required' } });
    const b = await own.me('superadmin');
    // Now there are two.
    const viewer = await go(a, { type: 'create', username: 'a.viewer', roles: ['viewer'] });
    expect(viewer.request).toBeNull();
    for (const c of [{ type: 'create', username: 'third.super', roles: ['superadmin'] }, { type: 'set_roles', adminId: viewer.credentials!.adminId, roles: ['superadmin'] }, { type: 'disable', adminId: b.me.adminId }, { type: 'reset_credentials', adminId: b.me.adminId }] as const) {
      const r = await go(a, { ...c, ...('roles' in c ? { roles: [...(c.roles as readonly string[])] } : {}) } as never);
      expect(r, c.type).toMatchObject({ request: { state: 'PENDING', kind: 'admin_change' }, credentials: c.type === 'disable' ? null : { part: 'first' } });
      await expect(own.requests.approve(a.me, a.actor, r.request!.requestId, null)).rejects.toMatchObject({ detail: { reason: 'self_approval' } });
      if (c.type === 'create') {
        const done = await own.requests.approve(b.me, b.actor, r.request!.requestId, null);
        expect(done).toMatchObject({ request: { state: 'EXECUTED' }, credentials: { username: 'third.super', part: 'second' } });
        await own.admins.activate({ username: 'third.super', code: r.credentials!.activationCode + done.credentials!.activationCode, password: 'a password of their own' }, { address: '10.0.0.1' });
      } else await own.requests.reject(b.me, b.actor, r.request!.requestId, 'no, that is wrong');
    }
    expect((await own.admins.list()).filter((x) => x.roles.includes('superadmin')).map((x) => x.username).sort()).toEqual([a.me.username, b.me.username, 'third.super'].sort());
    expect(JSON.stringify(await own.query('select * from admin_audit')) + JSON.stringify(await own.query('select * from requests'))).not.toContain(viewer.credentials!.activationCode);
    expect((await verifyAudit(own.db.pool)).ok).toBe(true);
    await own.db.drop();
  });
  it('the last superadmin stays, also when two are disabled at the same time', async () => {
    const own = await Kit.create('backoffice_last');
    const [a, b] = [await own.me('superadmin'), await own.me('superadmin')];
    const dev = own.newRequests({ allowSelfApproval: true });
    const asked = await Promise.all([[a, b], [b, a]].map(async ([x, y]) => ({ x: x!, id: (await dev.changeAdmin(x!.me, x!.actor, { type: 'disable', adminId: y!.me.adminId }, 'a reason that is long enough', own.key())).request!.requestId })));
    const r = await Promise.allSettled(asked.map(({ x, id }) => dev.approve(x.me, x.actor, id, null)));
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect((r.find((x) => x.status === 'rejected') as PromiseRejectedResult).reason).toMatchObject({ detail: { reason: 'last_superadmin' } });
    await own.db.drop();
  });
  it('nobody gives a role above their own, or touches somebody above them', async () => {
    // As the roles are, only superadmins manage operators. They are data, so the rule must hold for others too.
    await k.query(`insert into role_permissions values ('support', 'admin.manage') on conflict do nothing`);
    const s = await k.me('support');
    const f = await k.me('finance');
    await expect(change(s, { type: 'create', username: 'new.finance', roles: ['finance'] })).rejects.toMatchObject({ code: 'FORBIDDEN', detail: { reason: 'rank' } });
    await expect(change(s, { type: 'create', username: 'new.viewer', roles: ['viewer', 'superadmin'] })).rejects.toMatchObject({ detail: { reason: 'rank' } });
    await expect(change(s, { type: 'reset_credentials', adminId: f.me.adminId })).rejects.toMatchObject({ detail: { reason: 'rank' } });
    await expect(change(s, { type: 'set_roles', adminId: s.me.adminId, roles: ['viewer'] })).rejects.toMatchObject({ detail: { reason: 'own_account' } });
    await expect(change(s, { type: 'create', username: 'new.nothing', roles: ['emperor'] })).rejects.toMatchObject({ detail: { reason: 'roles' } });
    expect((await change(s, { type: 'create', username: 'new.viewer', roles: ['viewer'] })).credentials).not.toBeNull();
    await k.query(`delete from role_permissions where role = 'support' and permission = 'admin.manage'`);
  });
  it('new credentials end the old ones; disabling ends the sessions', async () => {
    await k.query(`update admins set status = 'disabled' where admin_id in (select admin_id from admin_roles where role = 'superadmin')`);
    const boss = await k.me('superadmin');
    const v = await k.me('viewer');
    const { credentials } = await change(boss, { type: 'reset_credentials', adminId: v.me.adminId });
    await expect(k.admins.authenticate(v.token)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    await expect(k.login(v.me.username)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    await k.admins.activate({ username: v.me.username, code: credentials!.activationCode, password: 'a password of their own' }, { address: '10.0.0.1' });
    const token = await k.login(v.me.username, 'a password of their own');
    await change(boss, { type: 'disable', adminId: v.me.adminId });
    await expect(k.admins.authenticate(token)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    await change(boss, { type: 'enable', adminId: v.me.adminId });
    await expect(k.login(v.me.username, 'a password of their own')).resolves.toBeTypeOf('string');
    expect(await k.auditOf(v.me.adminId)).toContain('admin_reset_credentials');
  });
});

it('the database refuses to skip a decision or to change a request', async () => {
  await people();
  const { requestId } = await adjust({ amount: 5_000n });
  const sql = (set: string) => k.query(`update requests set ${set} where request_id = $1`, [requestId]);
  await expect(sql(`state = 'EXECUTED', decided_by = '${checker.me.adminId}'`)).rejects.toThrow('cannot become');
  await expect(sql(`state = 'APPROVED'`)).rejects.toThrow('check constraint');
  await expect(sql(`state = 'APPROVED', decided_by = created_by`)).rejects.toThrow('check constraint');
  for (const set of ['amount = 1', `player_id = 'x'`, `direction = 'debit'`, `note = 'other'`]) await expect(sql(set), set).rejects.toThrow('cannot be changed');
  await expect(k.query('delete from requests where request_id = $1', [requestId])).rejects.toThrow('not allowed');
});

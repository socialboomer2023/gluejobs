import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { CARD, Kit, down } from '../test/kit';

let k: Kit;
beforeAll(async () => { k = await Kit.create('cashier'); });
afterAll(async () => { await k.db.drop(); });
afterEach(async () => {
  k.books.rule = null;
  k.books.faults.queued.length = 0;
  await k.settle();
  const c = await k.conservation();
  expect(c.unexplained).toEqual([]);
  expect(c.charged).toBe(c.credited);
  expect(k.books.total()).toBe(0n);
  k.failures.length = 0;
  k.books.faults.calls.length = 0;
});

describe('the ordinary way', () => {
  it('asks the rules, charges the card, credits the player, once', async () => {
    const q = await k.request();
    const d = await k.deposits.create(q);
    expect(d).toMatchObject({ state: 'CREDITED', reason: null, amount: '500', replayed: false, card: { brand: 'visa', last4: '4242', expMonth: 12, expYear: 2090 }, refund: null });
    expect(k.books.balance(q.playerId)).toBe(500n);
    expect(await k.states(d.depositId)).toEqual(['CREATED', 'AUTHORIZING', 'AUTHORIZED', 'CREDITED']);
    expect(k.books.faults.calls.filter((c) => c !== 'currencies')).toEqual(['rules', 'charge', 'credit']);
    expect(k.books.checks.at(-1)).toMatchObject({ depositId: d.depositId, amount: 500n, currencyKind: 'real' });
    const events = await k.query(`select payload->>'from' as f, payload->>'to' as t from outbox where msg_key = $1 order by id`, [d.depositId]);
    expect(events).toEqual([{ f: null, t: 'CREATED' }, { f: 'CREATED', t: 'AUTHORIZING' }, { f: 'AUTHORIZING', t: 'AUTHORIZED' }, { f: 'AUTHORIZED', t: 'CREDITED' }]);
  });
  it('every state is told once, for the counters', async () => {
    const seen: string[] = [];
    const own = k.cashier({ onState: (s) => seen.push(s) });
    const q = await k.request();
    await Promise.all([own.create(q), own.create(q), own.create(q)]);
    await k.settle(own);
    expect(seen).toEqual(['CREATED', 'AUTHORIZING', 'AUTHORIZED', 'CREDITED']);
    await own.create(await k.request(CARD.declined));
    expect(seen.slice(4)).toEqual(['CREATED', 'AUTHORIZING', 'DECLINED']);
  });
  it('the same key is the same deposit; with other content it is refused', async () => {
    const q = await k.request();
    const all = await Promise.all(Array.from({ length: 10 }, () => k.deposits.create(q)));
    expect(new Set(all.map((d) => d.depositId)).size).toBe(1);
    expect(all.filter((d) => !d.replayed)).toHaveLength(1);
    await k.settle();
    expect(k.books.balance(q.playerId)).toBe(500n);
    expect(k.books.faults.count('charge')).toBe(1);
    for (const change of [{ amount: 501n }, { cardToken: await k.token(q.playerId) }]) await expect(k.deposits.create({ ...q, ...change })).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
  });
  it.each([['declined', 'card_declined'], ['funds', 'insufficient_funds'], ['expired', 'expired_card']] as const)('a card that is %s gives no money', async (card, reason) => {
    const q = await k.request(CARD[card]);
    expect(await k.deposits.create(q)).toMatchObject({ state: 'DECLINED', reason });
    expect(k.books.balance(q.playerId)).toBe(0n);
    expect(k.books.faults.count('credit')).toBe(0);
  });
  it('a card in processing is credited when the provider has decided, not before', async () => {
    const q = await k.request(CARD.processing);
    const d = await k.cashierWith({ pendingPollMs: 1_000 }).create(q);
    expect(d.state).toBe('AUTHORIZING');
    expect(k.books.balance(q.playerId)).toBe(0n);
    await k.settle();
    expect((await k.deposits.get(q.playerId, d.depositId)).state).toBe('CREDITED');
    expect(k.books.faults.count('charge')).toBe(1);
  });
});

describe('refusals before anything is charged', () => {
  it('a rule: the card is never touched', async () => {
    k.books.rule = 'deposit_limit';
    const d = await k.deposits.create(await k.request());
    expect(d).toMatchObject({ state: 'DECLINED', reason: 'rules:deposit_limit' });
    expect(k.books.faults.count('charge')).toBe(0);
    k.books.rule = null; // final for this deposit
    await k.settle();
    expect((await k.deposits.get(d.playerId, d.depositId)).state).toBe('DECLINED');
  });
  it('amount, currency, card and number of open deposits', async () => {
    const q = await k.request();
    const refused = (change: object) => expect(k.deposits.create({ ...q, ...change }));
    await refused({ amount: 99n }).rejects.toMatchObject({ code: 'VALIDATION', detail: { reason: 'amount', min: '100', max: '100000' } });
    await refused({ amount: 100_001n }).rejects.toMatchObject({ detail: { reason: 'amount' } });
    await refused({ currency: 'USD' }).rejects.toMatchObject({ detail: { reason: 'currency_not_offered' } });
    await refused({ currency: 'XXX', amount: 5n }).rejects.toMatchObject({ detail: { reason: 'currency_not_offered' } });
    await refused({ currency: 'OFF', amount: 5n }).rejects.toMatchObject({ code: 'CURRENCY_INACTIVE' });
    await refused({ cardToken: 'tok_not_there_at_all' }).rejects.toMatchObject({ detail: { reason: 'unknown_card' } });
    await refused({ cardToken: await k.token('somebody-else') }).rejects.toMatchObject({ detail: { reason: 'unknown_card' } });
    const slow = k.cashierWith({ pendingPollMs: 60_000 });
    const open = await Promise.allSettled(Array.from({ length: 6 }, async () => slow.create({ ...q, depositKey: k.id('key'), cardToken: await k.token(q.playerId, CARD.processing) })));
    expect(open.filter((r) => r.status === 'fulfilled')).toHaveLength(3);
  });
  it('no provider: nothing is stored', async () => {
    const q = await k.request();
    await expect(k.cashier({ provider: null }).create(q)).rejects.toMatchObject({ code: 'PAYMENTS_UNAVAILABLE', detail: { retryable: false } });
    expect(await k.deposits.list(q.playerId)).toEqual([]);
  });
  it('an outage of the rules leaves the deposit open and the card alone', async () => {
    k.books.faults.next('rules', 'before', 'before', 'before');
    const q = await k.request();
    const d = await k.deposits.create(q);
    expect(d.state).toBe('CREATED');
    await k.settle();
    expect((await k.deposits.get(q.playerId, d.depositId)).state).toBe('CREDITED');
  });
  it('a deposit that could not even begin expires', async () => {
    k.books.faults.next('rules', 'before');
    const d = await k.deposits.create(await k.request());
    k.skewMs += 31 * 60_000;
    await k.deposits.runDue(100);
    expect(await k.deposits.get(d.playerId, d.depositId)).toMatchObject({ state: 'EXPIRED', reason: 'timeout' });
    expect(k.books.faults.count('charge')).toBe(0);
  });
});

describe('the answer of the provider is lost', () => {
  it.each(['before', 'after', 'late'] as const)('charge fails %s it takes effect: charged and credited once', async (at) => {
    k.books.faults.next('charge', at);
    const q = await k.request();
    const d = await k.deposits.create(q);
    await k.settle();
    expect((await k.deposits.get(q.playerId, d.depositId)).state).toBe('CREDITED');
    expect(k.books.balance(q.playerId)).toBe(500n);
    expect(await k.query('select 1 from sandbox_charges where charge_key = $1', [`charge:${d.depositId}`])).toHaveLength(1);
  });
  it('before it charges again it asks the rules again: a player who is excluded meanwhile is not charged', async () => {
    k.books.faults.next('charge', 'before');
    k.books.faults.next('status', 'before');
    const d = await k.cashierWith({}, { inlineWaitMs: 1 }).create(await k.request());
    k.books.rule = 'self_exclusion';
    await k.settle();
    expect(await k.deposits.get(d.playerId, d.depositId)).toMatchObject({ state: 'DECLINED', reason: 'rules:self_exclusion' });
    expect(await k.query('select 1 from sandbox_charges where charge_key = $1', [`charge:${d.depositId}`])).toHaveLength(0);
  });
  it('a charge that lands after the deposit was given up is refunded', async () => {
    // Every attempt disappears, and the last one arrives long after the deposit has expired.
    const q = await k.request();
    k.books.faults.next('charge', 'late');
    const c = k.cashierWith({ retry: { baseMs: 1, maxMs: 1 } });
    k.books.faults.next('status', ...Array(5).fill('before'));
    const d = await c.create(q);
    k.skewMs += 40 * 60_000;
    for (let i = 0; i < 10; i++) { await c.runDue(100); k.skewMs += 10; }
    expect(await k.deposits.get(q.playerId, d.depositId)).toMatchObject({ state: 'EXPIRED', refund: null });
    await k.books.faults.land();
    expect(await c.wake(k.db.pool, d.depositId)).toBe(true); // the notification of the provider
    await k.settle();
    expect(await k.deposits.get(q.playerId, d.depositId)).toMatchObject({ state: 'EXPIRED', refund: { state: 'done', cause: 'late_charge' } });
    expect(k.books.balance(q.playerId)).toBe(0n);
  });
  it('a charge that the provider decides too late is refunded without a notification too', async () => {
    const q = await k.request(CARD.processing);
    const slow = k.cashierWith({ expireMs: 1_000, pendingPollMs: 2_000 });
    const d = await slow.create(q);
    k.skewMs += 2_500;
    await slow.runDue(100);
    expect((await k.deposits.get(q.playerId, d.depositId)).state).toBe('EXPIRED');
    await k.settle(slow);
    expect(await k.deposits.get(q.playerId, d.depositId)).toMatchObject({ state: 'EXPIRED', refund: { state: 'done', cause: 'late_charge' } });
  });
});

describe('charged, but the credit is in doubt or refused', () => {
  it.each(['before', 'after', 'late'] as const)('the credit fails %s it takes effect: credited once', async (at) => {
    k.books.faults.next('credit', at, 'before');
    const q = await k.request();
    const d = await k.deposits.create(q);
    await k.settle();
    expect((await k.deposits.get(q.playerId, d.depositId)).state).toBe('CREDITED');
    expect(k.books.balance(q.playerId)).toBe(500n);
  });
  it('refused at the first attempt: the card gets its money back at once, and an alarm is raised', async () => {
    const q = await k.request();
    const d = await k.cashier({ rules: { checkDeposit: async () => { k.books.rule = 'self_exclusion'; return { allowed: true }; } } }).create(q);
    expect(d).toMatchObject({ state: 'FAILED', reason: 'rules:self_exclusion', refund: { state: 'done', cause: 'credit_denied' } });
    expect(k.books.balance(q.playerId)).toBe(0n);
    expect(k.failures).toContainEqual(expect.objectContaining({ operation: 'credit', depositId: d.depositId, code: 'RULE_VIOLATION' }));
  });
  it('refused after an attempt without an answer: no refund before that attempt can no longer land', async () => {
    const q = await k.request();
    k.books.faults.next('credit', 'late');
    k.books.faults.next('rules', 'after'); // delays the first round
    const c = k.cashierWith({ retry: { baseMs: 1, maxMs: 1 } });
    const d = await c.create(q);
    for (let i = 0; i < 50 && k.books.faults.count('credit') < 1; i++) { k.skewMs += 5; await c.runDue(100); }
    k.books.rule = 'self_exclusion';
    for (let i = 0; i < 10; i++) { k.skewMs += 5; await c.runDue(100); }
    expect(await k.deposits.get(q.playerId, d.depositId)).toMatchObject({ state: 'AUTHORIZED', refund: null });
    const attempts = k.books.faults.count('credit');
    k.books.rule = null;
    await k.books.faults.land(); // now it does
    k.skewMs += 11 * 60_000;
    await c.runDue(100);
    expect(await k.deposits.get(q.playerId, d.depositId)).toMatchObject({ state: 'CREDITED', refund: null });
    expect(k.books.faults.count('credit')).toBe(attempts); // and nobody tried again
  });
  it('a credit that lands even after the refund raises an alarm', async () => {
    const q = await k.request();
    k.books.faults.next('credit', 'late');
    const c = k.cashierWith({ retry: { baseMs: 1, maxMs: 1 } });
    const d = await c.create(q);
    k.books.rule = 'self_exclusion';
    for (let i = 0; i < 10; i++) { k.skewMs += 5; await c.runDue(100); }
    k.skewMs += 11 * 60_000;
    await c.runDue(100);
    expect(await k.deposits.get(q.playerId, d.depositId)).toMatchObject({ state: 'FAILED', refund: { state: 'done' } });
    k.books.rule = null;
    await k.books.faults.land();
    k.skewMs += 25 * 3_600_000;
    await c.runDue(100);
    expect(k.failures).toContainEqual(expect.objectContaining({ code: 'CREDITED_AND_REFUNDED', depositId: d.depositId }));
    k.books.entries.delete(`wallet:deposit:${d.depositId}`); // so that the books of the other tests still agree
  });
  it('a refund that fails is tried until it has worked', async () => {
    k.books.faults.next('refund', 'before', 'after', 'before');
    const q = await k.request();
    const d = await k.cashier({ rules: { checkDeposit: async () => { k.books.rule = 'self_exclusion'; return { allowed: true }; } } }).create(q);
    await k.settle();
    expect(await k.deposits.get(q.playerId, d.depositId)).toMatchObject({ state: 'FAILED', refund: { state: 'done' } });
  });
});

describe('two workers on one deposit', () => {
  it('one is refused and the other one lands: not refunded', async () => {
    // Both ask the wallet at the same time. The first is told no, by rules that change, the second yes.
    const q = await k.request();
    let calls = 0;
    let release!: () => void;
    const both = new Promise<void>((ok) => { release = ok; });
    const wallet = { ...k.books.wallet, deposit: async (d: Parameters<typeof k.books.wallet.deposit>[0]) => {
      const mine = ++calls;
      if (calls === 2) release();
      if (mine <= 2) await Promise.race([both, new Promise((ok) => setTimeout(ok, 300))]);
      if (mine === 1) throw Object.assign(down(), { code: 'RULE_VIOLATION', detail: { rule: 'loss_limit' } });
      if (mine === 2) await new Promise((ok) => setTimeout(ok, 100)); // still on its way while the first draws its conclusion
      return k.books.wallet.deposit(d);
    } };
    const c = k.cashier({ wallet, timings: { leaseMs: 1, retry: { baseMs: 1, maxMs: 1 }, pendingPollMs: 1 } });
    const creating = c.create(q);
    for (let i = 0; i < 100 && calls < 1; i++) await new Promise((ok) => setTimeout(ok, 2));
    k.skewMs += 100; // the lease of the first has run out
    await c.runDue(100);
    const d = await creating;
    k.skewMs += 11 * 60_000;
    await c.runDue(100);
    expect(calls).toBeGreaterThanOrEqual(2);
    expect(await k.deposits.get(q.playerId, d.depositId)).toMatchObject({ state: 'CREDITED', refund: null });
    expect(k.books.balance(q.playerId)).toBe(500n);
  });
});

describe('decisions that rest on something that has changed', () => {
  /** A pool that holds the statements that match until `n` of them have come, so that all have read the same row before. */
  const together = (pattern: RegExp, n: number) => {
    let waiting: (() => void)[] = [];
    return new Proxy(k.db.pool, { get: (pool, name) => {
      if (name !== 'query') { const v = Reflect.get(pool, name, pool) as unknown; return typeof v === 'function' ? v.bind(pool) : v; }
      return async (text: string, params?: unknown[]) => {
        if (pattern.test(text)) await new Promise<void>((go) => { waiting.push(go); if (waiting.length >= n) { for (const w of waiting) w(); waiting = []; } setTimeout(go, 500); });
        return pool.query(text, params);
      };
    } });
  };
  it('two workers that both take their attempt for the first: one of them learns of the other', async () => {
    const q = await k.request();
    let calls = 0;
    const wallet = { ...k.books.wallet, deposit: async (d: Parameters<typeof k.books.wallet.deposit>[0]) => {
      if (++calls === 1) throw Object.assign(down(), { code: 'RULE_VIOLATION', detail: { rule: 'loss_limit' } });
      await new Promise((ok) => setTimeout(ok, 100));
      return k.books.wallet.deposit(d);
    } };
    const c = k.cashier({ pool: together(/set credit_attempts/, 2), wallet, timings: { leaseMs: 1, retry: { baseMs: 1, maxMs: 1 }, pendingPollMs: 1 } });
    const creating = c.create(q);
    for (let i = 0; i < 200 && (await k.query('select 1 from deposits where player_id = $1 and state = $2', [q.playerId, 'AUTHORIZED'])).length === 0; i++) await new Promise((ok) => setTimeout(ok, 1));
    k.skewMs += 100;
    await c.runDue(100);
    const d = await creating;
    k.skewMs += 11 * 60_000;
    await c.runDue(100);
    const [r] = await k.query('select state, refund_state from deposits where deposit_id = $1', [d.depositId]);
    // Credited and refunded would be a gift; so would be neither.
    expect(k.books.balance(q.playerId)).toBe(r.state === 'CREDITED' ? 500n : 0n);
    expect(r.refund_state === null).toBe(r.state === 'CREDITED');
  });
  it('a charge without an answer is not taken for none while it can still arrive', async () => {
    const q = await k.request();
    k.books.faults.next('charge', 'late');
    const c = k.cashierWith({ retry: { baseMs: 1, maxMs: 1 } });
    k.books.faults.next('status', 'before');
    const d = await c.create(q);
    k.books.rule = 'self_exclusion';
    for (let i = 0; i < 10; i++) { k.skewMs += 5; await c.runDue(100); }
    expect((await k.deposits.get(q.playerId, d.depositId)).state).toBe('AUTHORIZING');
    await k.books.faults.land();
    await k.settle();
    expect(await k.deposits.get(q.playerId, d.depositId)).toMatchObject({ state: 'FAILED', refund: { state: 'done' } });
    expect(k.books.balance(q.playerId)).toBe(0n);
  });
});

describe('refund by an operator', () => {
  const credited = async () => { const q = await k.request(); const d = await k.deposits.create(q); expect(d.state).toBe('CREDITED'); return { q, d }; };
  const A = '11111111-1111-4111-8111-111111111111';
  const B = '22222222-2222-4222-8222-222222222222';
  const request = (n: number) => `33333333-3333-4333-8333-${String(n).padStart(12, '0')}`;

  it('takes the money from the player, then returns it to the card, once', async () => {
    const { q, d } = await credited();
    const r = await Promise.all([1, 2, 3].map(() => k.deposits.requestRefund(q.playerId, d.depositId, A)));
    await k.settle();
    expect(await k.deposits.get(q.playerId, d.depositId)).toMatchObject({ state: 'REFUNDED', refund: { state: 'done', cause: 'operator' } });
    expect(r).toHaveLength(3);
    expect(k.books.balance(q.playerId)).toBe(0n);
    await expect(k.deposits.requestRefund(q.playerId, d.depositId, B)).rejects.toMatchObject({ code: 'INVALID_STATE' });
    await expect(k.deposits.requestRefund(q.playerId, d.depositId, A)).resolves.toMatchObject({ state: 'REFUNDED' });
  });
  it('is refused when the player has already spent the money', async () => {
    const { q, d } = await credited();
    k.books.entries.set('wallet:spent', { kind: 'reserve', postings: [{ accountId: `player:${q.playerId}:cash`, amount: -1n }, { accountId: 'house:wagers', amount: 1n }] });
    expect(await k.deposits.requestRefund(q.playerId, d.depositId, request(1))).toMatchObject({ state: 'CREDITED', refund: { state: 'refused' } });
    expect(k.books.balance(q.playerId)).toBe(499n);
    expect(k.books.faults.count('refund')).toBe(0);
  });
  it('a debit whose answer was lost is not taken for one that was refused', async () => {
    const { q, d } = await credited();
    k.books.faults.next('debit', 'late', 'before');
    await k.deposits.requestRefund(q.playerId, d.depositId, request(2));
    await k.settle();
    expect(await k.deposits.get(q.playerId, d.depositId)).toMatchObject({ state: 'REFUNDED' });
    expect(k.books.balance(q.playerId)).toBe(0n);
  });
  it('nor for one that failed, when the player has spent the money meanwhile', async () => {
    const { q, d } = await credited();
    k.books.faults.next('debit', 'late');
    const c = k.cashierWith({ retry: { baseMs: 1, maxMs: 1 } });
    await c.requestRefund(q.playerId, d.depositId, request(6));
    const spent = `wallet:spent:${d.depositId}`;
    k.books.entries.set(spent, { kind: 'reserve', postings: [{ accountId: `player:${q.playerId}:cash`, amount: -1n }, { accountId: 'house:wagers', amount: 1n }] });
    for (let i = 0; i < 10; i++) { k.skewMs += 5; await c.runDue(100); }
    expect((await k.deposits.get(q.playerId, d.depositId)).refund).toMatchObject({ state: 'pending' });
    k.books.entries.delete(spent); // the stake came back, and now the first request arrives
    await k.books.faults.land();
    await k.settle();
    expect(await k.deposits.get(q.playerId, d.depositId)).toMatchObject({ state: 'REFUNDED' });
    expect(k.books.balance(q.playerId)).toBe(0n);
  });
  it('the player gets the money back when the provider refuses', async () => {
    const { q, d } = await credited();
    const c = k.cashier({ provider: { ...k.provider, refund: async () => ({ status: 'refused' }) } });
    k.books.faults.next('reverse', 'before', 'after');
    await c.requestRefund(q.playerId, d.depositId, request(3));
    await k.settle(c);
    expect(await k.deposits.get(q.playerId, d.depositId)).toMatchObject({ state: 'CREDITED', refund: { state: 'refused' } });
    expect(k.books.balance(q.playerId)).toBe(500n);
  });
  it('only a credited deposit, and only by its own player', async () => {
    const declined = await k.deposits.create(await k.request(CARD.declined));
    await expect(k.deposits.requestRefund(declined.playerId, declined.depositId, request(4))).rejects.toMatchObject({ code: 'INVALID_STATE' });
    const { d } = await credited();
    await expect(k.deposits.requestRefund('p-other', d.depositId, request(5))).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(k.deposits.get('p-other', d.depositId)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('the database itself', () => {
  it('refuses to skip a step, to change what was asked for, and to touch the history', async () => {
    const d = await k.deposits.create(await k.request(CARD.declined));
    const sql = (text: string) => k.query(text.replace('$id', `'${d.depositId}'`));
    for (const to of ['CREDITED', 'AUTHORIZED', 'CREATED']) await expect(sql(`update deposits set state = '${to}' where deposit_id = $id`), to).rejects.toThrow('cannot become');
    for (const set of ['amount = 1', `player_id = 'x'`, `currency = 'USD'`]) await expect(sql(`update deposits set ${set} where deposit_id = $id`), set).rejects.toThrow('cannot be changed');
    await expect(sql('delete from deposits where deposit_id = $id')).rejects.toThrow('not allowed');
    await expect(sql('delete from deposit_transitions where deposit_id = $id')).rejects.toThrow('not allowed');
    await expect(sql(`update deposit_transitions set to_state = 'CREDITED' where deposit_id = $id`)).rejects.toThrow('not allowed');
  });
});

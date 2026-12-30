import fc from 'fast-check';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Crash } from '../../rgs/test/crash';
import type { Deposits } from '../src/index';
import { CARD, Kit, type Fault } from './kit';

let k: Kit;
beforeAll(async () => { k = await Kit.create('cashier_crash'); });
afterAll(async () => { await k.db.drop(); });

/**
 * A cashier that dies at a given boundary: before or after a commit, a write, or a call to anybody else. Another one goes on. The
 * customer repeats the request with the same key, or does not.
 */
async function story(card: string, at: number, retry: boolean, refund = false): Promise<{ crashed: boolean; state: string | undefined }> {
  const crash = new Crash(at);
  const doomed = k.cashier({ pool: crash.pool(k.db.pool), provider: crash.remote('provider', k.provider), rules: crash.remote('rules', k.books.rules), wallet: crash.remote('wallet', k.books.wallet), ledger: crash.remote('ledger', k.books.ledger), inlineWaitMs: 60_000, clock: k.clock });
  const q = await k.request(card);
  const attempt = async (c: Deposits) => {
    const d = await c.create(q);
    if (refund && d.state === 'CREDITED') await c.requestRefund(q.playerId, d.depositId, d.depositId);
  };
  await attempt(doomed).catch((e) => { if (!crash.dead) throw e; });
  if (retry) await attempt(k.deposits);
  await k.settle();
  if (retry && refund) { const [d] = await k.deposits.list(q.playerId); if (d!.state === 'CREDITED') await k.deposits.requestRefund(q.playerId, d!.depositId, d!.depositId); await k.settle(); }
  const list = await k.deposits.list(q.playerId);
  expect(list.length).toBeLessThanOrEqual(1);
  const c = await k.conservation();
  expect(c.unexplained, crash.trace.at(-1)).toEqual([]);
  expect(c.charged).toBe(c.credited);
  const charges = await k.query('select 1 from sandbox_charges ch join sandbox_cards ca using (token) where ca.player_id = $1', [q.playerId]);
  expect(charges.length).toBeLessThanOrEqual(1);
  return { crashed: crash.dead, state: list[0]?.state };
}

describe('a cashier that dies', () => {
  it.each([['approve', true, 'CREDITED'], ['approve', false, 'CREDITED'], ['processing', true, 'CREDITED'], ['declined', true, 'DECLINED']] as const)('%s, retry %s: at every boundary the card and the player agree', async (card, retry, expected) => {
    let n = 0;
    for (; n < 100; n++) {
      const r = await story(CARD[card], n, retry);
      if (r.state !== undefined) expect(r.state, `boundary ${n}`).toBe(expected);
      if (retry) expect(r.state).toBeDefined();
      if (!r.crashed) break;
    }
    expect(n).toBeGreaterThan(card === 'declined' ? 12 : 14);
    expect(n).toBeLessThan(100);
  });
  it('during a refund: the money ends on one side', async () => {
    let n = 0;
    for (; n < 100; n++) {
      const r = await story(CARD.approve, n, true, true);
      expect(r.state).toBe('REFUNDED');
      if (!r.crashed) break;
    }
    expect(n).toBeGreaterThan(28);
    expect(n).toBeLessThan(100);
  });
});

it('random histories: lost calls, changing rules, two workers and an impatient customer never make or lose money', async () => {
  const op = fc.constantFrom('charge', 'status', 'credit', 'rules', 'find', 'refund', 'debit', 'reverse');
  const fault = fc.tuple(op, fc.constantFrom<Fault>('before', 'after', 'late'));
  await fc.assert(fc.asyncProperty(
    fc.record({ card: fc.constantFrom(...Object.values(CARD)), faults: fc.array(fault, { maxLength: 8 }), actions: fc.array(fc.constantFrom('retry', 'work', 'work2', 'land', 'exclude', 'allow', 'hour', 'wake', 'refund'), { maxLength: 14 }) }),
    async ({ card, faults, actions }) => {
      const { books } = k;
      books.faults.queued.length = 0;
      books.rule = null;
      for (const [o, at] of faults) books.faults.next(o, at);
      const q = await k.request(card);
      const c = k.cashierWith({ leaseMs: 1 });
      const d = await c.create(q);
      for (const a of actions) {
        k.skewMs += 5;
        if (a === 'retry') await c.create(q);
        if (a === 'work') await c.runDue(100);
        if (a === 'work2') await Promise.all([c.runDue(100), k.deposits.runDue(100)]);
        if (a === 'land') await books.faults.land();
        if (a === 'exclude') books.rule = 'self_exclusion';
        if (a === 'allow') books.rule = null;
        if (a === 'hour') { await books.faults.land(); k.skewMs += 3_600_000; } // the timings assume that no request lives that long
        if (a === 'wake') await c.wake(k.db.pool, d.depositId);
        if (a === 'refund') await c.requestRefund(q.playerId, d.depositId, d.depositId).catch((e) => { if (e.code !== 'INVALID_STATE') throw e; });
      }
      books.faults.queued.length = 0;
      await k.settle();
      const r = await k.conservation();
      expect(r.unexplained).toEqual([]);
      expect(r.charged).toBe(r.credited);
      expect(books.total()).toBe(0n);
      expect(['CREDITED', 'DECLINED', 'FAILED', 'EXPIRED', 'REFUNDED']).toContain((await k.deposits.get(q.playerId, d.depositId)).state);
      expect([0n, 500n]).toContain(books.balance(q.playerId));
    },
  ), { numRuns: 60 });
});

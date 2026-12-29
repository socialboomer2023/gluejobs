import { afterAll, beforeAll, describe, it } from 'vitest';
import fc from 'fast-check';
import { createTestDatabase, type TestDatabase } from '@gp/db';
import { outboxMigrations } from '@gp/outbox';
import { PlatformError } from '@gp/contracts';
import { audit, getBalance, postEntry } from './ledger';
import { ledgerMigrations } from './migrations';

let db: TestDatabase;
beforeAll(async () => { db = await createTestDatabase('ledger_prop', [outboxMigrations, ledgerMigrations]); });
afterAll(async () => { await db.drop(); });

const accounts = ['player:p1:cash', 'player:p2:cash', 'player:p3:cash', 'house:wagers'];
const transfer = fc.record({
  from: fc.constantFrom(...accounts),
  to: fc.constantFrom(...accounts),
  amount: fc.bigInt({ min: 1n, max: 5_000n }),
});

describe('ledger invariants (property)', () => {
  it('keeps every currency at net zero, never overdraws players, and keeps balances equal to postings', async () => {
    let run = 0;
    await fc.assert(
      fc.asyncProperty(fc.array(transfer, { minLength: 1, maxLength: 25 }), async (transfers) => {
        run++;
        const currency = `P${run}`;
        await postEntry(db.pool, {
          client: 'prop', idempotencyKey: `seed-${currency}`, kind: 'seed', currency,
          postings: [{ accountId: 'external:deposits', amount: -10_000n }, { accountId: 'player:p1:cash', amount: 10_000n }],
        });
        for (const [i, t] of transfers.entries()) {
          if (t.from === t.to) continue;
          try {
            await postEntry(db.pool, {
              client: 'prop', idempotencyKey: `${currency}-${i}`, kind: 'move', currency,
              postings: [{ accountId: t.from, amount: -t.amount }, { accountId: t.to, amount: t.amount }],
            });
          } catch (e) {
            if (!(e instanceof PlatformError) || e.code !== 'INSUFFICIENT_FUNDS') throw e;
          }
        }
        const report = await audit(db.pool, currency);
        if (!report.chainOk || !report.headMatches || !report.currencyNetZero || report.balanceMismatches.length) throw new Error(`audit failed: ${JSON.stringify(report, (_, v) => (typeof v === 'bigint' ? v.toString() : v))}`);
        for (const a of accounts.filter((x) => x.startsWith('player:'))) {
          if ((await getBalance(db.pool, currency, a)) < 0n) throw new Error(`${a} went negative`);
        }
      }),
      { numRuns: 25 },
    );
  });
});

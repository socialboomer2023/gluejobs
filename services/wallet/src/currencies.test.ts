import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '@gp/db';
import { outboxMigrations } from '@gp/outbox';
import { defineCurrency, listCurrencies } from './currencies';
import { walletMigrations } from './migrations';

let db: TestDatabase;
beforeAll(async () => { db = await createTestDatabase('wallet_currencies', [outboxMigrations, walletMigrations]); });
afterAll(async () => { await db.drop(); });

it('lists currencies as data, with the exponent that is needed to show amounts', async () => {
  expect(await listCurrencies(db.pool)).toContainEqual({ code: 'USD', kind: 'real', exponent: 2, active: true });
});
it('adds one, may be repeated, and never changes what amounts mean', async () => {
  const fun = { code: 'FUN', kind: 'virtual', exponent: 2, cashoutAllowed: false } as const;
  expect(await defineCurrency(db.pool, fun)).toBe(true);
  expect(await defineCurrency(db.pool, fun)).toBe(false);
  await expect(defineCurrency(db.pool, { ...fun, exponent: 0 })).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
  await expect(defineCurrency(db.pool, { ...fun, kind: 'real' })).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
  await expect(defineCurrency(db.pool, { ...fun, code: 'fun' })).rejects.toMatchObject({ code: 'VALIDATION' });
});

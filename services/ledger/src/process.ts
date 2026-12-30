import { outboxMigrations } from '@gp/outbox';
import { defineService } from '@gp/service-kit';
import { buildLedgerApp } from './app';
import { ledgerMigrations } from './migrations';

export const ledgerProcess = defineService({
  name: 'ledger',
  env: {},
  migrations: [outboxMigrations, ledgerMigrations],
  start: async ({ pool, appOptions }) => ({ app: buildLedgerApp(pool, appOptions) }),
});

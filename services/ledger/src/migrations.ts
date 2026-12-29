import { fileURLToPath } from 'node:url';
import type { MigrationSource } from '@gp/db';

export const ledgerMigrations: MigrationSource = {
  name: 'ledger',
  dir: fileURLToPath(new URL('../migrations', import.meta.url)),
};

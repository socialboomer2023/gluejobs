import { fileURLToPath } from 'node:url';
import type { MigrationSource } from '@gp/db';

export const walletMigrations: MigrationSource = {
  name: 'wallet',
  dir: fileURLToPath(new URL('../migrations', import.meta.url)),
};

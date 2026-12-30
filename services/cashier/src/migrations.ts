import { fileURLToPath } from 'node:url';
import type { MigrationSource } from '@gp/db';

export const cashierMigrations: MigrationSource = { name: 'cashier', dir: fileURLToPath(new URL('../migrations', import.meta.url)) };

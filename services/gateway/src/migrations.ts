import { fileURLToPath } from 'node:url';
import type { MigrationSource } from '@gp/db';

export const gatewayMigrations: MigrationSource = { name: 'gateway', dir: fileURLToPath(new URL('../migrations', import.meta.url)) };

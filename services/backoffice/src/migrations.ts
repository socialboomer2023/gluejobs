import { fileURLToPath } from 'node:url';
import type { MigrationSource } from '@gp/db';

export const backofficeMigrations: MigrationSource = { name: 'backoffice', dir: fileURLToPath(new URL('../migrations', import.meta.url)) };

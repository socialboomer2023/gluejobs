import { fileURLToPath } from 'node:url';
import type { MigrationSource } from '@gp/db';

export const rngMigrations: MigrationSource = {
  name: 'rng',
  dir: fileURLToPath(new URL('../migrations', import.meta.url)),
};

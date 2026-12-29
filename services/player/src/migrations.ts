import { fileURLToPath } from 'node:url';
import type { MigrationSource } from '@gp/db';

export const playerMigrations: MigrationSource = {
  name: 'player',
  dir: fileURLToPath(new URL('../migrations', import.meta.url)),
};

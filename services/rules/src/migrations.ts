import { fileURLToPath } from 'node:url';
import type { MigrationSource } from '@gp/db';

export const rulesMigrations: MigrationSource = {
  name: 'rules',
  dir: fileURLToPath(new URL('../migrations', import.meta.url)),
};

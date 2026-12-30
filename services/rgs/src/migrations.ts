import { fileURLToPath } from 'node:url';
import type { MigrationSource } from '@gp/db';

export const rgsMigrations: MigrationSource = {
  name: 'rgs',
  dir: fileURLToPath(new URL('../migrations', import.meta.url)),
};

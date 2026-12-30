import { defineService, secretKey } from '@gp/service-kit';
import { buildRngApp } from './app';
import { createDrawService } from './draws';
import { rngMigrations } from './migrations';
import { OsEntropySeedSource } from './seed';

export const rngProcess = defineService({
  name: 'rng',
  env: {
    /** Seals the server seeds of provably-fair rounds. Without it, stored rounds cannot be opened any more. */
    RNG_SEAL_KEY: secretKey(),
  },
  migrations: [rngMigrations],
  async start({ env, pool, log, appOptions }) {
    const draws = await createDrawService({ pool, seedSource: new OsEntropySeedSource(), sealKey: env.RNG_SEAL_KEY, onFailure: ({ operation, code, causeMessage }) => log.error({ operation, code, reason: causeMessage }, 'failure') });
    return { app: buildRngApp(draws, appOptions), stop: () => draws.shutdown() };
  },
});

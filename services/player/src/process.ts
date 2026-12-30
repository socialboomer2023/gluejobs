import { outboxMigrations } from '@gp/outbox';
import { ConfigError, defineService, integer } from '@gp/service-kit';
import { buildPlayerApp } from './app';
import { playerMigrations } from './migrations';
import { PlayerService } from './player';

const HOUR_MS = 3_600_000;

export const playerProcess = defineService({
  name: 'player',
  env: {
    /** What the licence demands. The default is a placeholder. */
    MIN_SELF_EXCLUSION_HOURS: integer(1, 876_600).default('24'),
    MAX_SELF_EXCLUSION_HOURS: integer(1, 876_600).default('876600'),
  },
  migrations: [outboxMigrations, playerMigrations],
  check: (e) => { if (e.MAX_SELF_EXCLUSION_HOURS < e.MIN_SELF_EXCLUSION_HOURS) throw new ConfigError('invalid configuration: MAX_SELF_EXCLUSION_HOURS is below MIN_SELF_EXCLUSION_HOURS'); },
  start: async ({ env, pool, appOptions }) => ({
    app: buildPlayerApp(new PlayerService(pool, { minSelfExclusionMs: env.MIN_SELF_EXCLUSION_HOURS * HOUR_MS, maxSelfExclusionMs: env.MAX_SELF_EXCLUSION_HOURS * HOUR_MS }), appOptions),
  }),
});

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ConfigError } from '@gp/service-kit';
import { ENV_FILE, ROOT, databaseUrl, loadLocalEnv, portsFrom } from './local-env';
import { environments, type AppService } from './settings';

/** The settings of the stack that `dev:stack` has started, for the commands that work on it. */
export function currentStack() {
  if (!existsSync(join(ROOT, ENV_FILE))) throw new ConfigError('there is no .env.local yet: run npm run dev:stack first');
  const { env, secrets } = loadLocalEnv();
  const adminUrl = env.DATABASE_ADMIN_URL ?? (env.GP_POSTGRES_PASSWORD ? `postgres://postgres:${env.GP_POSTGRES_PASSWORD}@localhost:${env.GP_POSTGRES_PORT ?? 55432}/postgres` : undefined);
  if (!adminUrl) throw new ConfigError('neither DATABASE_ADMIN_URL nor a database in Docker is known: run npm run dev:stack first');
  const ports = portsFrom(env);
  const envs = environments({ secrets, ports, broker: env.BROKER === 'kafka' ? 'kafka' : 'memory', databaseUrl: (s: AppService) => databaseUrl(adminUrl, s) });
  return { env, secrets, adminUrl, ports, envs };
}

/** Runs a command and gives failures one readable line. */
export function command(run: () => Promise<void>): void {
  run().catch((e) => { console.error(`FAILED: ${e instanceof Error ? e.message : String(e)}${(e as { cause?: { code?: string } })?.cause?.code === 'ECONNREFUSED' ? ' (is the stack running?)' : ''}`); process.exitCode = 1; });
}

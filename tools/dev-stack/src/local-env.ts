import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ConfigError } from '@gp/service-kit';
import { APP_SERVICES, DEFAULT_PORTS, SECRET_NAMES, completeSecrets, type AppService, type Ports, type Secrets } from './settings';

export const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
export const ENV_FILE = '.env.local';
export const CREDENTIALS_FILE = 'dev-credentials.txt';
export const databaseName = (service: AppService): string => `gp_dev_${service}`;

type Env = Record<string, string | undefined>;

/** `NAME=value` lines. Accepts the line endings of Windows, comments and quotes. */
export function parseEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const m = /^\s*([A-Z][A-Z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (m) out[m[1]!] = m[2]!.replace(/^(["'])(.*)\1$/, '$2');
  }
  return out;
}

const HEADER = `# Made by the development stack on its first start. Everything in it is random and only for this machine.
# Never commit it, and never use it anywhere else. Deleting it makes the development databases useless: run "npm run dev:reset" then.
# Settings of your own may be added, for example:
#   DATABASE_ADMIN_URL=postgres://postgres:your-password@localhost:5432/postgres
#   BROKER=kafka
#   GP_PORT_GATEWAY=8085
`;

export interface LocalEnv { env: Env; secrets: Secrets; created: boolean }
/** Variables of the shell win over the file. Missing secrets are made and written into it. */
export function loadLocalEnv(root = ROOT, shell: Env = process.env): LocalEnv {
  if (shell.NODE_ENV !== undefined && shell.NODE_ENV !== '' && shell.NODE_ENV !== 'development' && shell.NODE_ENV !== 'test') throw new ConfigError(`the development stack does not run with NODE_ENV=${shell.NODE_ENV}`);
  const file = join(root, ENV_FILE);
  const there = existsSync(file);
  const stored = there ? parseEnvFile(readFileSync(file, 'utf8')) : {};
  const have = Object.fromEntries(Object.entries(stored).filter(([k]) => SECRET_NAMES.includes(k)));
  const secrets = completeSecrets(have);
  const missing = Object.keys(secrets).filter((k) => !(k in have));
  if (missing.length > 0) {
    const before = there ? readFileSync(file, 'utf8').replace(/\n?$/, '\n') : HEADER;
    writeFileSync(file, before + missing.map((k) => `${k}=${secrets[k]}\n`).join(''), { mode: 0o600 });
    try { chmodSync(file, 0o600); } catch { /* Windows keeps it to the user's profile */ }
  }
  return { env: { ...stored, ...Object.fromEntries(Object.entries(shell).filter(([, v]) => v !== undefined && v !== '')) }, secrets, created: !there };
}

export function portsFrom(env: Env): Ports {
  const ports = { ...DEFAULT_PORTS };
  for (const name of Object.keys(ports) as (keyof Ports)[]) {
    const key = `GP_PORT_${name.replace(/([A-Z])/g, '_$1').toUpperCase()}`;
    const v = env[key];
    if (v === undefined) continue;
    if (!/^\d{1,5}$/.test(v) || Number(v) < 1 || Number(v) > 65_535) throw new ConfigError(`${key} must be a port`);
    ports[name] = Number(v);
  }
  if (new Set(Object.values(ports)).size !== Object.keys(ports).length) throw new ConfigError('two services have the same port');
  return ports;
}

/** The URL of one development database on the server of `adminUrl`. */
export function databaseUrl(adminUrl: string, service: AppService): string {
  const u = new URL(adminUrl);
  u.pathname = `/${databaseName(service)}`;
  return u.toString();
}
export const ALL_DATABASES = APP_SERVICES.map((s) => databaseName(s));

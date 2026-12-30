import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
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

/** PowerShell 5 writes UTF-16 with `>`. Read as UTF-8, the file would look as if it held nothing. */
const readText = (file: string): string => { const b = readFileSync(file); return b[0] === 0xff && b[1] === 0xfe ? b.subarray(2).toString('utf16le') : b.toString('utf8').replace(/^\uFEFF/, ''); };
/** Readable for the owner only. On Windows the mode means nothing: there the rights of the folder count. */
const writeText = (file: string, text: string): void => { writeFileSync(file, text, { mode: 0o600 }); if (process.platform !== 'win32') chmodSync(file, 0o600); };
const withEnd = (text: string): string => (text === '' || text.endsWith('\n') ? text : `${text}\n`);

/** The passwords of the demo accounts. In the folder of the user and not in the repository: nothing that serves or packs the repository can find it, and on Windows other accounts cannot read it there. */
export const credentialsFile = (shell: Env = process.env): string => join(shell.GP_DEV_HOME || join(homedir(), '.gp-dev'), CREDENTIALS_FILE);
export const readCredentialsFile = (file = credentialsFile()): string | null => (existsSync(file) ? readText(file) : null);
export function addCredentials(text: string, file = credentialsFile()): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const before = readCredentialsFile(file);
  writeText(file, before === null ? `Demo accounts of this machine, with random passwords. Not for any other use.\n\n${text}` : `${withEnd(before)}\n${text}`);
}
/** Also the one that earlier versions wrote into the repository. */
export function removeCredentials(root = ROOT, file = credentialsFile()): void { for (const f of [file, join(root, CREDENTIALS_FILE)]) rmSync(f, { force: true }); }

/** Adds one line to the file. */
export function saveSetting(name: string, value: string, root = ROOT): void {
  const file = join(root, ENV_FILE);
  writeText(file, `${withEnd(readText(file))}${name}=${value}\n`);
}

export interface LocalEnv { env: Env; secrets: Secrets; created: boolean }
/** Variables of the shell win over the file. Missing secrets are made and written into it. */
export function loadLocalEnv(root = ROOT, shell: Env = process.env): LocalEnv {
  if (shell.NODE_ENV !== undefined && shell.NODE_ENV !== '' && shell.NODE_ENV !== 'development' && shell.NODE_ENV !== 'test') throw new ConfigError(`the development stack does not run with NODE_ENV=${shell.NODE_ENV}`);
  const file = join(root, ENV_FILE);
  const there = existsSync(file);
  const text = there ? readText(file) : HEADER;
  const stored = parseEnvFile(there ? text : '');
  const have = Object.fromEntries(Object.entries(stored).filter(([k]) => SECRET_NAMES.includes(k)));
  const secrets = completeSecrets(have);
  const missing = Object.keys(secrets).filter((k) => !(k in have));
  const complete = missing.length > 0 ? withEnd(text) + missing.map((k) => `${k}=${secrets[k]}\n`).join('') : text;
  if (!there || complete !== readFileSync(file, 'utf8')) writeText(file, complete);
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

/** Where the databases of the stack are, as far as the settings say. */
export const adminUrlFrom = (env: Env): string | null => env.DATABASE_ADMIN_URL ?? (env.GP_POSTGRES_PASSWORD ? `postgres://postgres:${env.GP_POSTGRES_PASSWORD}@localhost:${env.GP_POSTGRES_PORT ?? 55432}/postgres` : null);
/** What `dev:reset` works on. Without `.env.local` it goes by the shell, and does not make the file. */
export function resetTarget(root = ROOT, shell: Env = process.env): { adminUrl: string | null; ports: Ports } {
  const env = existsSync(join(root, ENV_FILE)) ? loadLocalEnv(root, shell).env : shell;
  return { adminUrl: adminUrlFrom(env), ports: portsFrom(env) };
}
export const RESET_BY_HAND = [
  'There is no .env.local that says where the databases are, so nothing was dropped there. If there are any:',
  '  a) with Docker:      docker compose -p gp-dev down --volumes',
  '                       (deletes the database server of the development stack with everything in it)',
  '  b) with PostgreSQL:  write this line into a new .env.local, with your password, and run  npm run dev:reset  again:',
  '                       DATABASE_ADMIN_URL=postgres://postgres:YOUR-PASSWORD@localhost:5432/postgres',
  'Then  npm run dev:up  begins anew.',
];

/** The URL of one development database on the server of `adminUrl`. */
export function databaseUrl(adminUrl: string, service: AppService): string {
  const u = new URL(adminUrl);
  u.pathname = `/${databaseName(service)}`;
  return u.toString();
}
export const ALL_DATABASES = APP_SERVICES.map((s) => databaseName(s));

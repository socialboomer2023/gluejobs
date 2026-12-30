import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { APP_SERVICES, addCredentials, credentialsFile, readCredentialsFile, removeCredentials, RESET_BY_HAND, resetTarget, DEFAULT_PORTS, SECRET_NAMES, databaseUrl, environments, fromNpm, loadLocalEnv, parseEnvFile, portsFrom, completeSecrets, saveSetting, ROOT } from '../src/index';

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'gp-env-')); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

describe('.env.local', () => {
  it('is made once, with secrets that nobody else has', () => {
    const a = loadLocalEnv(dir, {});
    expect(a.created).toBe(true);
    expect(Object.keys(a.secrets).sort()).toEqual([...SECRET_NAMES].sort());
    const b = loadLocalEnv(dir, {});
    expect(b.created).toBe(false);
    expect(b.secrets).toEqual(a.secrets);
    rmSync(join(dir, '.env.local'));
    const c = loadLocalEnv(dir, {});
    for (const n of SECRET_NAMES) expect(c.secrets[n], n).not.toBe(a.secrets[n]);
    if (process.platform !== 'win32') expect(statSync(join(dir, '.env.local')).mode & 0o077).toBe(0);
  });
  it('keeps what somebody has added, also with the line endings of Windows, and completes what is missing', () => {
    writeFileSync(join(dir, '.env.local'), '\uFEFF# mine\r\nDATABASE_ADMIN_URL="postgres://me:p=w@localhost:5432/postgres"\r\nGP_PORT_WEB=6000');
    const { env, secrets } = loadLocalEnv(dir, { GP_PORT_WEB: '7000', EMPTY: '' });
    expect(env).toMatchObject({ DATABASE_ADMIN_URL: 'postgres://me:p=w@localhost:5432/postgres', GP_PORT_WEB: '7000' });
    const file = parseEnvFile(readFileSync(join(dir, '.env.local'), 'utf8'));
    expect(file).toMatchObject({ GP_PORT_WEB: '6000', ...secrets });
  });
  it('is read as PowerShell writes it with `>`, in UTF-16, and is UTF-8 from then on', () => {
    const file = join(dir, '.env.local');
    writeFileSync(file, Buffer.from('\uFEFFDATABASE_ADMIN_URL=postgres://me@localhost/x\r\n', 'utf16le'));
    expect(loadLocalEnv(dir, {}).env.DATABASE_ADMIN_URL).toBe('postgres://me@localhost/x');
    expect(readFileSync(file, 'utf8')).toMatch(/^DATABASE_ADMIN_URL=postgres:\/\/me@localhost\/x\r?\n/);
    expect(loadLocalEnv(dir, {}).env.DATABASE_ADMIN_URL).toBe('postgres://me@localhost/x');
  });
  it('keeps settings apart when the last line has no end', () => {
    loadLocalEnv(dir, {});
    const file = join(dir, '.env.local');
    writeFileSync(file, `${readFileSync(file, 'utf8')}GP_PORT_WEB=6000`);
    saveSetting('GP_POSTGRES_PASSWORD', 'x', dir);
    expect(loadLocalEnv(dir, {}).env).toMatchObject({ GP_PORT_WEB: '6000', GP_POSTGRES_PASSWORD: 'x' });
  });
  it('a reset works without the file: it takes the server from the shell, or says what to do, and makes no new file', () => {
    expect(resetTarget(dir, { DATABASE_ADMIN_URL: 'postgres://me@localhost/x', GP_PORT_LEDGER: '7100' })).toMatchObject({ adminUrl: 'postgres://me@localhost/x', ports: { ledger: 7100 } });
    expect(resetTarget(dir, {})).toMatchObject({ adminUrl: null, ports: { ledger: 7001 } });
    expect(existsSync(join(dir, '.env.local'))).toBe(false);
    writeFileSync(join(dir, '.env.local'), 'GP_POSTGRES_PASSWORD=abc\nGP_POSTGRES_PORT=55499\n');
    expect(resetTarget(dir, {}).adminUrl).toBe('postgres://postgres:abc@localhost:55499/postgres');
    const steps = RESET_BY_HAND.join('\n');
    for (const s of ['docker compose -p gp-dev down --volumes', '.env.local', 'DATABASE_ADMIN_URL=postgres://postgres:YOUR-PASSWORD@localhost:5432/postgres', 'npm run dev:reset']) expect(steps).toContain(s);
  });
  it('is refused in production', () => { for (const NODE_ENV of ['production', 'staging']) expect(() => loadLocalEnv(dir, { NODE_ENV })).toThrow('NODE_ENV'); });
  it('the passwords of the demo accounts are outside of the repository, for the user alone, and gone after a reset', () => {
    expect(credentialsFile({}).startsWith(ROOT)).toBe(false);
    const file = credentialsFile({ GP_DEV_HOME: join(dir, 'home') });
    expect(readCredentialsFile(file)).toBeNull();
    addCredentials('one\n', file);
    addCredentials('two\n', file);
    expect(readCredentialsFile(file)).toMatch(/^Demo accounts.*\n\none\n\ntwo\n$/);
    if (process.platform !== 'win32') { expect(statSync(file).mode & 0o777).toBe(0o600); expect(statSync(join(dir, 'home')).mode & 0o777).toBe(0o700); }
    writeFileSync(join(dir, 'dev-credentials.txt'), 'from an earlier version');
    removeCredentials(dir, file);
    expect([existsSync(file), existsSync(join(dir, 'dev-credentials.txt'))]).toEqual([false, false]);
  });
  it('and the files with passwords are not for the repository', () => {
    const ignored = readFileSync(join(ROOT, '.gitignore'), 'utf8').split('\n');
    expect(ignored).toEqual(expect.arrayContaining(['.env.local', 'dev-credentials.txt', '.dev/']));
  });
});

describe('settings', () => {
  it('ports can be chosen, but not twice', () => {
    expect(portsFrom({})).toEqual(DEFAULT_PORTS);
    expect(portsFrom({ GP_PORT_GATEWAY_INTERNAL: '9001', GP_PORT_WEB: '80' })).toMatchObject({ gatewayInternal: 9001, web: 80 });
    expect(() => portsFrom({ GP_PORT_WEB: '7001' })).toThrow('same port');
    for (const v of ['0', '70000', 'x']) expect(() => portsFrom({ GP_PORT_WEB: v })).toThrow('GP_PORT_WEB');
  });
  it('each service gets a database of its own and only its own secrets', () => {
    const secrets = completeSecrets({});
    const envs = environments({ secrets, ports: DEFAULT_PORTS, broker: 'memory', databaseUrl: (s) => databaseUrl('postgres://u:p@h:1/postgres?sslmode=x', s) });
    expect(new Set(APP_SERVICES.map((s) => envs[s].DATABASE_URL)).size).toBe(APP_SERVICES.length);
    expect(envs.rng.DATABASE_URL).toBe('postgres://u:p@h:1/gp_dev_rng?sslmode=x');
    const holders = (name: string) => APP_SERVICES.filter((s) => JSON.stringify(envs[s]).includes(secrets[name]!));
    expect(holders('RNG_SEAL_KEY')).toEqual(['rng']);
    expect(holders('PLAYER_JWT_KEY')).toEqual(['gateway']);
    expect(holders('ADMIN_JWT_KEY')).toEqual(['backoffice']);
    expect(holders('PSP_WEBHOOK_SECRET')).toEqual(['cashier']);
    expect(holders('SERVICE_KEY_OPERATOR')).toEqual([]);
    for (const s of APP_SERVICES) expect(holders(`SERVICE_KEY_${s.toUpperCase()}`)).toEqual([s]);
  });
});

it('options that PowerShell has given to npm are put together again', () => {
  expect(fromNpm(['create', 'bob', 'superadmin', 'finance'], { npm_config_username: 'true', npm_config_role: 'true\n\ntrue', npm_config_totp: 'true' })).toEqual(['create', '--username', 'bob', '--role', 'superadmin', '--role', 'finance', '--totp']);
  expect(fromNpm(['create', '--username', 'bob', '--role', 'viewer'], { npm_config_username: 'x' })).toEqual(['create', '--username', 'bob', '--role', 'viewer']);
  expect(fromNpm(['create'], {})).toEqual(['create']);
});

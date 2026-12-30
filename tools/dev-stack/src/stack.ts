/**
 * `npm run dev:stack`: PostgreSQL (your own, or in Docker), all services, and the web pages, with one command on Windows, macOS and
 * Linux. `npm run dev:up` also fills it with demo data. Settings: `.env.local` or the environment, see docs/guides/.
 */
import { fork, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFileSync, createWriteStream, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { join } from 'node:path';
import { errorText } from '@gp/broker';
import { ConfigError } from '@gp/service-kit';
import { createDatabases } from './databases';
import { ENV_FILE, ROOT, databaseUrl, loadLocalEnv, portsFrom } from './local-env';
import { DEFAULT_PORTS, environments, type AppService, type Ports } from './settings';

const LOGS = join(ROOT, '.dev', 'logs');
const COMPOSE = ['compose', '-f', join(ROOT, 'docker-compose.dev.yml')];
const say = (line: string) => console.log(line);
const children: { name: string; child: ChildProcess }[] = [];
let stopping = false;

/** Output goes to a file; warnings and errors also to the screen, readable. */
function follow(name: string, child: ChildProcess): void {
  const file = createWriteStream(join(LOGS, `${name}.log`), { flags: 'w' });
  let rest = '';
  const read = (d: Buffer) => {
    file.write(d);
    const lines = (rest + String(d)).split(/\r?\n/);
    rest = lines.pop()!;
    for (const l of lines) {
      let m: { level?: number; service?: string; msg?: string; reason?: string; operation?: string; err?: { message?: string } } | undefined;
      try { m = JSON.parse(l); } catch { if (name !== 'web' && l.trim()) say(`[${name}] ${l}`); continue; }
      if ((m?.level ?? 0) >= 40) say(`[${m!.service ?? name}] ${[m!.msg, m!.operation, m!.reason ?? m!.err?.message].filter(Boolean).join(': ')}`);
    }
  };
  child.stdout?.on('data', read);
  child.stderr?.on('data', read);
  children.push({ name, child });
  child.on('exit', (code) => {
    if (stopping) return;
    say(`\n${name} has ended (exit code ${code ?? 'none'}). See ${join(LOGS, `${name}.log`)}`);
    void stop(1);
  });
}

async function stop(code: number): Promise<void> {
  if (stopping) return;
  stopping = true;
  if (children.length > 0) say('\nStopping ...');
  await Promise.all(children.map(({ child }) => new Promise<void>((ok) => {
    if (child.exitCode !== null || child.signalCode !== null) return ok();
    const kill = setTimeout(() => child.kill('SIGKILL'), 45_000);
    child.on('exit', () => { clearTimeout(kill); ok(); });
    // The message works on Windows, where a process cannot send a signal that the other one could handle.
    if (child.connected) child.send('shutdown', () => undefined); else child.kill();
  })));
  if (children.length > 0) say('Stopped.');
  process.exit(code);
}

const docker = (args: string[], env: Record<string, string> = {}) => spawnSync('docker', args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', env: { ...process.env, ...env }, windowsHide: true });

/** Whether somebody listens there: then we could not. */
const busy = (port: number): Promise<boolean> => new Promise((ok) => {
  const s = connect(port, '127.0.0.1');
  s.once('connect', () => { s.destroy(); ok(true); });
  s.once('error', () => {
    const probe = createServer();
    probe.once('error', () => ok(true));
    probe.listen(port, '127.0.0.1', () => probe.close(() => ok(false)));
  });
});

/** The server to use: the one that is configured, or one in Docker. */
async function postgres(env: Record<string, string | undefined>, kafka: boolean): Promise<string> {
  const services = [...(env.DATABASE_ADMIN_URL ? [] : ['postgres']), ...(kafka && !env.KAFKA_BROKERS ? ['kafka'] : [])];
  let password = env.GP_POSTGRES_PASSWORD;
  if (services.length > 0) {
    const up = docker(['info', '--format', '{{.ServerVersion}}']);
    if (up.error || up.status !== 0) {
      throw new ConfigError([
        `Docker is ${up.error ? 'not installed' : 'not running'}, and ${env.DATABASE_ADMIN_URL ? 'KAFKA_BROKERS' : 'DATABASE_ADMIN_URL'} is not set. One of these is needed:`,
        '  - start Docker Desktop and run this again, or',
        `  - install PostgreSQL 16 and put its address into ${ENV_FILE}:`,
        '      DATABASE_ADMIN_URL=postgres://postgres:your-password@localhost:5432/postgres',
        '    With BROKER=memory (the default) nothing else is needed.',
      ].join('\n'));
    }
    if (!password && services.includes('postgres')) {
      password = randomBytes(18).toString('base64url');
      appendFileSync(join(ROOT, ENV_FILE), `GP_POSTGRES_PASSWORD=${password}\n`);
    }
    say(`Starting ${services.join(' and ')} in Docker (the first time takes some minutes) ...`);
    const r = docker([...COMPOSE, 'up', '-d', '--wait', ...services], { GP_POSTGRES_PASSWORD: password ?? 'unused' });
    if (r.status !== 0) throw new Error(`docker compose failed:\n${r.stderr.slice(-2_000)}`);
  }
  return env.DATABASE_ADMIN_URL ?? `postgres://postgres:${password}@localhost:${env.GP_POSTGRES_PORT ?? 55432}/postgres`;
}

async function healthy(urls: Record<string, string>): Promise<void> {
  const deadline = Date.now() + 120_000;
  for (const [name, url] of Object.entries(urls)) {
    for (;;) {
      if (stopping) return;
      const ok = await fetch(url, { signal: AbortSignal.timeout(2_000) }).then((r) => r.ok, () => false);
      if (ok) break;
      if (Date.now() > deadline) throw new Error(`${name} does not answer at ${url}`);
      await new Promise((r) => setTimeout(r, 200));
    }
  }
}

const childOptions = (env: Record<string, string | undefined>) => ({ cwd: ROOT, execArgv: ['--import', 'tsx'], env: env as NodeJS.ProcessEnv, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] as ('ignore' | 'pipe' | 'ipc')[], windowsHide: true });
/** What a process needs of the shell, and nothing else: the services read only what is meant for them. */
const base = () => Object.fromEntries(['PATH', 'Path', 'SystemRoot', 'TEMP', 'TMP', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA'].filter((k) => process.env[k] !== undefined).map((k) => [k, process.env[k]]));

function startHost(envs: Record<AppService, object>): void {
  const child = fork(join(ROOT, 'tools/dev-stack/src/host.ts'), [], childOptions({ ...base(), NODE_ENV: 'development' }));
  child.send(envs);
  follow('services', child);
}
function startSeparately(envs: Record<AppService, Record<string, string | undefined>>): void {
  for (const [name, env] of Object.entries(envs)) follow(name, fork(join(ROOT, `services/${name}/src/main.ts`), ['--migrate'], childOptions({ ...base(), ...env })));
}
function startWeb(ports: Ports): void {
  const vite = join(ROOT, 'node_modules/vite/bin/vite.js');
  follow('web', spawn(process.execPath, [vite, '--clearScreen', 'false'], { cwd: join(ROOT, 'apps/web'), env: { ...base(), GP_WEB_PORT: String(ports.web), GP_GATEWAY_PORT: String(ports.gateway), GP_BACKOFFICE_PORT: String(ports.backoffice) } as NodeJS.ProcessEnv, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }));
}

async function main(): Promise<void> {
  const [major] = process.versions.node.split('.').map(Number);
  if (major! < 22) throw new ConfigError(`Node 22 or later is needed, this is ${process.versions.node}`);
  mkdirSync(LOGS, { recursive: true });
  const { env, secrets, created } = loadLocalEnv();
  if (created) say(`Made ${ENV_FILE} with random secrets for this machine.`);
  const ports = portsFrom(env);
  const broker = env.BROKER ?? 'memory';
  if (broker !== 'memory' && broker !== 'kafka') throw new ConfigError('BROKER must be memory or kafka');
  const web = env.GP_WEB !== 'off' && existsSync(join(ROOT, 'apps/web/vite.config.ts'));
  for (const [name, port] of Object.entries(ports)) {
    if ((name !== 'web' || web) && (await busy(port))) throw new ConfigError(`port ${port} (${name}) is in use. Is the stack running already? Otherwise choose another one: ${`GP_PORT_${name.replace(/([A-Z])/g, '_$1').toUpperCase()}`}=...`);
  }
  const adminUrl = await postgres(env, broker === 'kafka');
  let createdDbs: string[];
  try { createdDbs = await createDatabases(adminUrl); } catch (e) { throw new Error(`PostgreSQL does not let us in: ${errorText(e)}. Check DATABASE_ADMIN_URL; its user must be allowed to create databases.`); }
  if (createdDbs.length > 0) say(`Created ${createdDbs.length} databases (gp_dev_...).`);

  process.on('SIGINT', () => void stop(0));
  process.on('SIGTERM', () => void stop(0));
  process.on('SIGBREAK', () => void stop(0));
  if (process.send) { process.on('message', (m) => { if (m === 'shutdown') void stop(0); }); process.on('disconnect', () => void stop(0)); }

  const envs = environments({
    secrets, ports, broker, databaseUrl: (s) => databaseUrl(adminUrl, s),
    common: { ...(env.LOG_LEVEL ? { LOG_LEVEL: env.LOG_LEVEL } : {}), ...(broker === 'kafka' ? { KAFKA_BROKERS: env.KAFKA_BROKERS ?? `localhost:${env.GP_KAFKA_PORT ?? 19092}` } : {}) },
  });
  say(`Starting ${Object.keys(envs).length} services (${broker === 'memory' ? 'in one process, events in memory' : 'each in its own process, events over Kafka'}) ...`);
  if (broker === 'memory') startHost(envs); else startSeparately(envs);
  if (web) startWeb(ports);
  const at = (p: keyof typeof DEFAULT_PORTS) => `http://localhost:${ports[p]}`;
  await healthy({
    ...Object.fromEntries((Object.keys(envs) as AppService[]).map((s) => [s, `http://127.0.0.1:${ports[s]}/health`])), ...(web ? { web: `http://localhost:${ports.web}/` } : {}),
  });
  if (stopping) return;
  if (process.argv.includes('seed')) {
    const code = await new Promise<number | null>((ok) => spawn(process.execPath, ['--import', 'tsx', join(ROOT, 'tools/dev-stack/src/seed.ts')], { cwd: ROOT, stdio: 'inherit', windowsHide: true }).on('exit', ok));
    if (code !== 0) throw new Error('the demo data could not be loaded');
  }
  const { version } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { version?: string };
  say(['', `The stack is running${version ? ` (${version})` : ''}.`, ...(web ? [`  Players:        ${at('web')}/`, `  Admin console:  ${at('web')}/admin/`] : []), `  Player API:     ${at('gateway')}`, `  Admin API:      ${at('backoffice')}`, `  Logs:           ${LOGS}`,
    '', ...(process.argv.includes('seed') ? [] : ['The first time: open another terminal and run  npm run dev:seed']), 'Check it with  npm run dev:smoke  (in another terminal). Stop with Ctrl+C.', ''].join('\n'));
  process.send?.('ready');
}

main().catch((e) => {
  say(`\nThe stack did not start.\n${e instanceof Error ? e.message : String(e)}`);
  void stop(1);
});

import { readdirSync } from 'node:fs';
import type { ZodRawShape, z } from 'zod';
import type { DestinationStream } from 'pino';
import { InMemoryBroker, KafkaBroker, errorText, kafkaConfigFromEnv, withTimeout, type Broker } from '@gp/broker';
import { EVENTS, EVENT_NAMES, type EventName } from '@gp/contracts';
import { createTransportPool, migrate, type MigrationSource, type Pool } from '@gp/db';
import { METRICS_CONTENT_TYPE, Metrics, createServiceIdentity, internalAuth, type CreateAppOptions, type FastifyInstance, type HeaderSource } from '@gp/http-kit';
import { OutboxRelay } from '@gp/outbox-relay';
import { ACCESS } from './access';
import { COMMON_ENV, ConfigError, checkCommon, isDevelopment, readEnv, type CommonEnv, type EnvSource } from './config';
import { createLogger, loggerOptions, type Logger } from './logger';

export interface ServiceContext<S extends ZodRawShape> {
  env: CommonEnv & z.infer<z.ZodObject<S>>;
  pool: Pool;
  /** Another pool on the same database, closed with the service. */
  extraPool(max: number): Pool;
  broker: Broker;
  log: Logger;
  /** True only while NODE_ENV is exactly `development` or `test`. */
  development: boolean;
  /** Credentials of this service for calls to another one. */
  headersFor(audience: string): HeaderSource;
  /** For `buildXApp`: authentication of callers, logs, request ids, shutdown. */
  appOptions: CreateAppOptions;
  /** For a listener that is not internal: the same without the service tokens. */
  publicAppOptions: CreateAppOptions;
  /** For what the service counts itself. Labels are for outcomes and states, never for ids, names or amounts. */
  metrics: Metrics;
  /** Reports a failure that no caller is told about. */
  report(operation: string, e: unknown, fields?: Record<string, unknown>): void;
}

export interface Listener { app: FastifyInstance; port: number; host?: string }
export interface Started {
  app: FastifyInstance;
  /** Which app shows `/metrics`: one that only other services reach. Default: `app`. Null: none does. */
  internal?: FastifyInstance | null;
  /** Further ports of the service. */
  others?: Listener[];
  ready?: () => Promise<{ ready: boolean; reasons: string[] }>;
  /** Called after the apps are closed and before the relay and the pools are. */
  stop?: () => Promise<unknown>;
}

export interface ServiceDefinition<S extends ZodRawShape = ZodRawShape> {
  name: string;
  /** Variables beyond the common ones. */
  env: S;
  migrations: MigrationSource[];
  /** Whether it consumes events. A service that emits some gets a broker and a relay in any case. */
  consumes?: boolean;
  /** Checks that concern several variables. Throws ConfigError. */
  check?(env: CommonEnv & z.infer<z.ZodObject<S>>): void;
  start(ctx: ServiceContext<S>): Promise<Started>;
}
export const defineService = <S extends ZodRawShape>(d: ServiceDefinition<S>): ServiceDefinition<S> => d;

export interface Running {
  name: string;
  url: string;
  /** Of `others`, in their order. */
  urls: string[];
  stop(): Promise<void>;
}

export interface StartOptions {
  /** Shared by the services of one process. Not closed with the service. Default: made from the environment. */
  broker?: Broker;
  logStream?: DestinationStream;
  /** Applies migrations first. Refused in production. */
  migrate?: boolean;
  /** Longest wait for each step of a stop. Default 25 000. */
  stopStepMs?: number;
}

/** For apps that ask for a login wherever a route does not say this. */
const OPEN = { config: { public: true } as object };

const topicsOf = (names: readonly EventName[]) => [...new Set(names.map((n) => EVENTS[n].topic))].map((topic) => ({ topic }));

/** Names of migrations that have not been applied. */
export async function pendingMigrations(pool: Pool, sources: MigrationSource[]): Promise<string[]> {
  const known = (await pool.query(`select to_regclass('schema_migrations') is not null as there`)).rows[0].there;
  const applied = new Set(known ? (await pool.query('select name from schema_migrations')).rows.map((r) => r.name) : []);
  return sources.flatMap((s) => readdirSync(s.dir).filter((f) => f.endsWith('.sql')).map((f) => `${s.name}/${f}`)).filter((n) => !applied.has(n)).sort();
}

const configure = <S extends ZodRawShape>(def: ServiceDefinition<S>, source: EnvSource) => {
  const env = readEnv({ ...COMMON_ENV, ...def.env }, source) as CommonEnv & z.infer<z.ZodObject<S>>;
  checkCommon(env);
  def.check?.(env);
  return env;
};

export async function migrateService(def: ServiceDefinition<any>, source: EnvSource): Promise<string[]> {
  const { DATABASE_URL } = readEnv({ DATABASE_URL: COMMON_ENV.DATABASE_URL }, source);
  const pool = createTransportPool(DATABASE_URL, { max: 3 });
  try { return await migrate(pool, def.migrations); } finally { await pool.end(); }
}

/** Starts a service from its variables. When it fails, nothing is left running. */
export async function startService<S extends ZodRawShape>(def: ServiceDefinition<S>, source: EnvSource, o: StartOptions = {}): Promise<Running> {
  const env = configure(def, source);
  const development = isDevelopment(env.NODE_ENV);
  if (o.migrate && !development) throw new ConfigError('--migrate is refused outside development: run `migrate` as a step of its own');
  const log = createLogger(def.name, env.LOG_LEVEL, o.logStream);
  const metrics = new Metrics();
  metrics.gauge('gp_process_start_time_seconds', 'When the service started, as Unix time').set({}, Date.now() / 1000);
  const failures = metrics.counter('gp_failures_total', 'Failures that no caller is told about', ['operation']);
  const report = (operation: string, e: unknown, fields: Record<string, unknown> = {}) => { failures.inc({ operation }); log.error({ operation, reason: errorText(e), ...fields }, 'failure'); };

  /** What to undo, last first. */
  const undo: [string, () => Promise<unknown>][] = [];
  let stopping: Promise<void> | undefined;
  const stop = () => (stopping ??= (async () => {
    for (const [what, fn] of undo.reverse()) {
      try { await withTimeout((async () => fn())(), o.stopStepMs ?? 25_000, () => new Error('took too long')); } catch (e) { report(`stop ${what}`, e); }
    }
    log.info('stopped');
  })());

  try {
    const pools: Pool[] = [];
    const connections = metrics.gauge('gp_db_pool_connections', 'Connections to the database; waiting: requests that wait for one', ['state']);
    metrics.collect(() => { for (const [state, of] of [['total', 'totalCount'], ['idle', 'idleCount'], ['waiting', 'waitingCount']] as const) connections.set({ state }, pools.reduce((a, p) => a + p[of], 0)); });
    const newPool = (max: number): Pool => {
      const p = createTransportPool(env.DATABASE_URL, { max, onError: (e) => report('pool', e) });
      undo.push(['pool', () => p.end()]);
      pools.push(p);
      return p;
    };
    const pool = newPool(env.DB_POOL_MAX);
    if (o.migrate) await migrate(pool, def.migrations);
    const pending = await pendingMigrations(pool, def.migrations);
    if (pending.length > 0) throw new ConfigError(`the database lacks ${pending.length} migration(s), the first is ${pending[0]}: run \`migrate\``);

    const emitted = EVENT_NAMES.filter((n) => EVENTS[n].producer === def.name);
    let broker = o.broker;
    if (!broker && (emitted.length > 0 || def.consumes)) {
      broker = env.BROKER === 'memory' ? new InMemoryBroker() : new KafkaBroker(kafkaConfigFromEnv(source as Record<string, string | undefined>, def.name));
      const own = broker;
      undo.push(['broker', () => own.close()]);
    }
    if (broker) await broker.createTopics(topicsOf(def.consumes ? EVENT_NAMES : emitted));
    if (emitted.length > 0) {
      const relay = new OutboxRelay({ pool, broker: broker!, producer: def.name, pollIntervalMs: 50, hooks: { onError: (e) => log.error({ operation: 'relay', stage: e.stage, reason: e.message, failures: e.consecutiveFailures }, 'failure') } });
      relay.start();
      undo.push(['relay', () => relay.stop()]);
      const [backlog, age] = [metrics.gauge('gp_outbox_unpublished', 'Events that wait to be published'), metrics.gauge('gp_outbox_oldest_age_seconds', 'Age of the oldest of them')];
      metrics.collect(async () => { const l = await relay.lag(); backlog.set({}, l.unpublished); age.set({}, (l.oldestAgeMs ?? 0) / 1000); });
    }

    const identity = env.INTERNAL_AUTH === 'required' ? createServiceIdentity(def.name, env.SERVICE_PRIVATE_KEY!) : undefined;
    const base: CreateAppOptions = { logger: loggerOptions(def.name, env.LOG_LEVEL, o.logStream) as unknown as NonNullable<CreateAppOptions['logger']>, closeGraceMs: env.CLOSE_GRACE_MS, metrics };
    const auth = env.INTERNAL_AUTH === 'required' ? internalAuth({ audience: def.name, publicKeys: env.SERVICE_PUBLIC_KEYS!, allow: ACCESS[def.name as keyof typeof ACCESS] ?? { monitor: ['GET /metrics'] } }) : 'off';
    const started = await def.start({
      env, pool, extraPool: newPool, broker: broker!, log, development, report, metrics,
      headersFor: (audience) => identity?.headersFor(audience) ?? (() => ({})),
      appOptions: { ...base, requestIds: 'accept', auth },
      publicAppOptions: { ...base, requestIds: 'own', auth: 'public' },
    });
    if (started.stop) undo.push(['service', started.stop]);

    const ready = async () => {
      const reasons: string[] = [];
      try { await pool.query('select 1'); } catch { reasons.push('database_unavailable'); }
      const own = started.ready ? await started.ready() : undefined;
      if (own && !own.ready) reasons.push(...own.reasons);
      return { ready: reasons.length === 0, reasons };
    };
    const internal = started.internal === undefined ? started.app : started.internal;
    // Asked here as well, in case this app is one that does not know its callers.
    internal?.get('/metrics', { ...OPEN, onRequest: async (req) => { if (typeof auth === 'object') auth.check(req); } }, async (_req, reply) => reply.type(METRICS_CONTENT_TYPE).send(await metrics.render()));
    const listeners: Listener[] = [{ app: started.app, port: env.PORT }, ...(started.others ?? [])];
    const urls: string[] = [];
    for (const { app, port, host } of listeners) {
      undo.push(['http', () => app.close()]);
      if (!app.hasRoute({ method: 'GET', url: '/health' })) app.get('/health', OPEN, async () => ({ status: 'ok' }));
      if (!app.hasRoute({ method: 'GET', url: '/ready' })) app.get('/ready', OPEN, async (_req, reply) => { const r = await ready(); return reply.status(r.ready ? 200 : 503).send(r); });
      urls.push((await app.listen({ port, host: host ?? env.HOST })).replace('[::1]', 'localhost'));
    }
    log.info({ url: urls[0] }, 'started');
    return { name: def.name, url: urls[0]!, urls: urls.slice(1), stop };
  } catch (e) {
    await stop();
    throw e;
  }
}

/** Longest time from the signal to the end of the process, whatever hangs. */
const EXIT_AFTER_MS = 40_000;

/** Ends the process on Ctrl+C, SIGTERM and Ctrl+Break, on the message `shutdown`, and when the process that started this one is gone. */
export function onShutdown(stop: () => Promise<unknown>, log: Pick<Logger, 'error'>): void {
  let begun = false;
  const end = () => {
    if (begun) return;
    begun = true;
    setTimeout(() => process.exit(1), EXIT_AFTER_MS).unref();
    void stop().then(() => process.exit(process.exitCode ?? 0), () => process.exit(1));
  };
  for (const s of ['SIGINT', 'SIGTERM', 'SIGBREAK', 'SIGHUP'] as const) process.on(s, end);
  // Windows has no signal that a process can send to another one and that the other can handle.
  if (process.send) { process.on('message', (m) => { if (m === 'shutdown') end(); }); process.on('disconnect', end); }
  const crashed = (e: unknown) => { log.error({ operation: 'uncaught', reason: errorText(e) }, 'failure'); process.exitCode = 1; end(); };
  process.on('uncaughtException', crashed);
  process.on('unhandledRejection', crashed);
}

/** The main program of a service: `main.ts` starts it, `main.ts --migrate` migrates first (development), `main.ts migrate` only migrates. */
export async function runService(def: ServiceDefinition<any>, argv = process.argv.slice(2), env: EnvSource = process.env): Promise<void> {
  try {
    if (argv.length > 1 || (argv[0] !== undefined && argv[0] !== 'migrate' && argv[0] !== '--migrate')) throw new ConfigError('usage: main.ts [migrate | --migrate]');
    if (argv[0] === 'migrate') {
      const applied = await migrateService(def, env);
      console.log(`${def.name}: ${applied.length} migration(s) applied`);
      return;
    }
    const running = await startService(def, env, { migrate: argv[0] === '--migrate' });
    onShutdown(running.stop, createLogger(def.name, 'error'));
    process.send?.({ ready: def.name, url: running.url });
  } catch (e) {
    console.error(`${def.name}: ${errorText(e)}`);
    process.exit(1);
  }
}

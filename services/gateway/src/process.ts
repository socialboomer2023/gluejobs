import { z } from 'zod';
import { JwtIssuer, PasswordHasher, authMigrations } from '@gp/auth-kit';
import { consume, consumerMigrations } from '@gp/consumer';
import { ErrorCode, PlatformError } from '@gp/contracts';
import { ConfigError, Loop, Upstream, defineService, flag, httpUrl, integer, isDevelopment, list, path, text, type ServiceContext } from '@gp/service-kit';
import { Accounts, type PlayerDirectory } from './accounts';
import { buildGatewayApp, buildGatewayInternalApp, type Upstreams } from './app';
import { gatewayMigrations } from './migrations';
import { REALTIME_GROUP, REALTIME_IGNORED, REALTIME_TOPICS, RealtimeStore, realtimeHandlers } from './realtime';
import { Sockets } from './sockets';

const env = {
  INTERNAL_PORT: integer(0, 65_535),
  PLAYER_URL: httpUrl(), WALLET_URL: httpUrl(), LEDGER_URL: httpUrl(), RULES_URL: httpUrl(), RGS_URL: httpUrl(), CASHIER_URL: httpUrl(),
  /** Ed25519, base64 of DER. Signs the access tokens of players. */
  PLAYER_JWT_KEY: text(500),
  ALLOWED_ORIGINS: list(),
  COOKIE_SECURE: flag().default('true'),
  COOKIE_PATH: z.string().regex(/^\/[A-Za-z0-9/_-]*$/).default('/v1/auth'),
  ADDRESS_PEPPER: z.string().min(32),
  /** Proxies in front whose X-Forwarded-For is believed. */
  TRUSTED_PROXIES: integer(0, 5).default('0'),
  /** Where players may come from, the first being the default. Licence data. */
  JURISDICTIONS: list(),
  /** KYC level of a new account. There is no KYC provider yet. */
  REGISTRATION_KYC_LEVEL: integer(0, 5).default('0'),
  EXCLUSION_DAYS: list().default('1,7,30,182,365,1825'),
  SCRYPT_LOG_N: integer(10, 20).default('17'),
  RATE_ADDRESS_PER_SECOND: integer(1, 100_000).default('50'),
};
type Context = ServiceContext<typeof env>;

export function createUpstreams({ env: e, headersFor, log }: Context): Upstreams {
  const to = (name: string, url: string) => new Upstream({ name, url, headers: headersFor(name), timeoutMs: 15_000, onFailure: (f) => log.warn({ ...f }, 'upstream failed') });
  return { player: to('player', e.PLAYER_URL), wallet: to('wallet', e.WALLET_URL), ledger: to('ledger', e.LEDGER_URL), rules: to('rules', e.RULES_URL), rgs: to('rgs', e.RGS_URL), cashier: to('cashier', e.CASHIER_URL) };
}

/** The player service, asked in a way that can be repeated: a reference that exists already is looked up. */
export const playerDirectory = (player: Upstream, kycLevel: number): PlayerDirectory => ({
  async ensure(externalRef, jurisdiction) {
    const find = async () => (await player.call('GET', '/v1/players', { query: { externalRef } })).player;
    const known = await find();
    if (known) return known;
    try { return await player.call('POST', '/v1/players', { body: { externalRef, jurisdiction, kycLevel } }); } catch (e) {
      if (!(e instanceof PlatformError) || e.code !== ErrorCode.IDEMPOTENCY_CONFLICT) throw e;
      return (await find()) ?? (() => { throw e; })();
    }
  },
  get: (playerId) => player.call('GET', path`/v1/players/${playerId}`),
});

export const gatewayProcess = defineService({
  name: 'gateway',
  env,
  consumes: true,
  migrations: [consumerMigrations, authMigrations, gatewayMigrations],
  check(e) {
    const bad = (m: string) => { throw new ConfigError(`invalid configuration: ${m}`); };
    if (!e.COOKIE_SECURE && !isDevelopment(e.NODE_ENV)) bad('COOKIE_SECURE: false is refused outside development');
    if (e.SCRYPT_LOG_N < 15 && e.NODE_ENV !== 'test') bad('SCRYPT_LOG_N: below 15 is refused outside tests');
    if (e.ALLOWED_ORIGINS.length === 0 || !e.ALLOWED_ORIGINS.every((o) => { try { return new URL(o).origin === o; } catch { return false; } })) bad('ALLOWED_ORIGINS needs origins such as https://play.example.com');
    if (!isDevelopment(e.NODE_ENV) && e.ALLOWED_ORIGINS.some((o) => !o.startsWith('https://'))) bad('ALLOWED_ORIGINS must be https outside development');
    if (e.JURISDICTIONS.length === 0 || !e.JURISDICTIONS.every((j) => /^[A-Z]{2}(-[A-Z0-9]{1,3})?$/.test(j))) bad('JURISDICTIONS needs ISO 3166 codes');
    if (e.EXCLUSION_DAYS.length === 0 || !e.EXCLUSION_DAYS.every((d) => /^[1-9]\d{0,4}$/.test(d))) bad('EXCLUSION_DAYS needs whole numbers');
  },
  async start(ctx) {
    const { env: e, pool, broker, log, report } = ctx;
    const up = createUpstreams(ctx);
    const accounts = new Accounts({
      pool, players: playerDirectory(up.player, e.REGISTRATION_KYC_LEVEL), hasher: new PasswordHasher({ logN: e.SCRYPT_LOG_N }), jurisdictions: e.JURISDICTIONS,
      jwt: new JwtIssuer({ privateKey: e.PLAYER_JWT_KEY, issuer: 'gp-gateway', audience: 'gp-player', ttlMs: 10 * 60_000 }),
    });
    const logins = ctx.metrics.counter('gp_logins_total', 'Logins of players by outcome', ['outcome']);
    const store = new RealtimeStore(pool, accounts);
    const app = buildGatewayApp(accounts, up, {
      realtime: store, onLogin: (outcome) => logins.inc({ outcome }),
      allowedOrigins: e.ALLOWED_ORIGINS, secureCookies: e.COOKIE_SECURE, cookiePath: e.COOKIE_PATH, addressPepper: e.ADDRESS_PEPPER, jurisdictions: e.JURISDICTIONS, exclusionDays: e.EXCLUSION_DAYS.map(Number),
      limits: { address: { capacity: e.RATE_ADDRESS_PER_SECOND * 4, perSecond: e.RATE_ADDRESS_PER_SECOND } },
    }, { ...ctx.publicAppOptions, trustedProxies: e.TRUSTED_PROXIES });
    const sockets = new Sockets({ store, allowedOrigins: e.ALLOWED_ORIGINS, onError: (x) => report('realtime', x) });
    sockets.attach(app);
    const live = ctx.metrics.gauge('gp_realtime_connections', 'Open live connections of players on this instance');
    ctx.metrics.collect(() => live.set({}, sockets.size));
    const lag = ctx.metrics.gauge('gp_consumer_lag', 'Events that a group has not processed', ['group']);
    ctx.metrics.collect(async () => lag.set({ group: REALTIME_GROUP }, Number(await broker.lag(REALTIME_GROUP, REALTIME_TOPICS))));
    const consumer = await consume({
      pool, broker, group: REALTIME_GROUP, topics: REALTIME_TOPICS, ignore: REALTIME_IGNORED, handlers: realtimeHandlers(() => sockets.wake()),
      hooks: { onDeadLetter: ({ id, eventId, reason }) => log.error({ operation: 'consume', deadLetter: id, eventId, reason }, 'event dead-lettered') },
    });
    const janitor = new Loop(3_600_000, () => accounts.prune(), (x) => report('prune', x)).start();
    const internal = buildGatewayInternalApp(accounts, ctx.appOptions);
    return { app, internal, others: [{ app: internal, port: e.INTERNAL_PORT }], stop: () => Promise.all([janitor.stop(), consumer.stop()]) };
  },
});

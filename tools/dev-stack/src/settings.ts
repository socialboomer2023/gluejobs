import { createPrivateKey, createPublicKey, randomBytes } from 'node:crypto';
import { generateServiceKey } from '@gp/http-kit';
import { SERVICES, type EnvSource, type ServiceName } from '@gp/service-kit';

/** Everything secret that a development stack needs: made at random on the first start, kept in `.env.local`, never in the repository. */
export type Secrets = Record<string, string>;

const HEX_SECRETS = ['RNG_SEAL_KEY', 'ADMIN_SEAL_KEY', 'PSP_WEBHOOK_SECRET', 'ADDRESS_PEPPER'] as const;
const KEY_PAIRS = ['PLAYER_JWT_KEY', 'ADMIN_JWT_KEY', ...SERVICES.map((s) => `SERVICE_KEY_${s.toUpperCase()}`)];

/** `have`, completed by whatever is missing. */
export function completeSecrets(have: Secrets): Secrets {
  const out = { ...have };
  for (const name of HEX_SECRETS) out[name] ??= randomBytes(32).toString('hex');
  for (const name of KEY_PAIRS) out[name] ??= generateServiceKey().privateKey;
  return out;
}
export const SECRET_NAMES: readonly string[] = [...HEX_SECRETS, ...KEY_PAIRS];

export const publicKeyOf = (privateKey: string): string =>
  createPublicKey(createPrivateKey({ key: Buffer.from(privateKey, 'base64'), format: 'der', type: 'pkcs8' })).export({ format: 'der', type: 'spki' }).toString('base64');

export const serviceKey = (secrets: Secrets, service: ServiceName): string => secrets[`SERVICE_KEY_${service.toUpperCase()}`]!;

/** Local ports. `gatewayInternal` and `backofficeInternal` are second listeners, for other services. */
export const DEFAULT_PORTS = { ledger: 7001, wallet: 7002, player: 7003, rng: 7004, rules: 7005, rgs: 7006, cashier: 7007, gateway: 8080, gatewayInternal: 8081, backoffice: 8090, backofficeInternal: 8091, web: 5173 };
export type Ports = typeof DEFAULT_PORTS;
export type AppService = Exclude<ServiceName, 'operator' | 'monitor'>;
export const APP_SERVICES = SERVICES.filter((s): s is AppService => s !== 'operator' && s !== 'monitor');

/** Demo currencies. FUN is play money; DEMO behaves like real money for limits and rules, but is worth nothing. */
export const DEMO_CURRENCIES = [
  { code: 'DEMO', kind: 'real', exponent: 2, cashoutAllowed: false },
  { code: 'FUN', kind: 'virtual', exponent: 2, cashoutAllowed: false },
] as const;

/** A placeholder: which places a licence covers is not decided. */
export const DEMO_JURISDICTIONS = ['MT'];
export const webOrigins = (ports: Pick<Ports, 'web'>): string[] => ['localhost', '127.0.0.1'].map((h) => `http://${h}:${ports.web}`);

export interface StackSettings {
  secrets: Secrets;
  ports: Ports;
  databaseUrl: (service: AppService) => string;
  broker: 'memory' | 'kafka';
  /** Added to every service, for example LOG_LEVEL or KAFKA_BROKERS. */
  common?: EnvSource;
  /** Added to one. */
  only?: Partial<Record<AppService, EnvSource>>;
  nodeEnv?: 'development' | 'test';
}

/** The complete configuration of every service. */
export function environments({ secrets, ports, databaseUrl, broker, common = {}, only = {}, nodeEnv = 'development' }: StackSettings): Record<AppService, EnvSource> {
  const publicKeys = JSON.stringify(Object.fromEntries(SERVICES.map((s) => [s, publicKeyOf(serviceKey(secrets, s))])));
  const at = (port: number) => `http://127.0.0.1:${port}`;
  const own: Record<AppService, EnvSource> = {
    ledger: {},
    wallet: { LEDGER_URL: at(ports.ledger), RULES_URL: at(ports.rules) },
    player: {},
    rng: { RNG_SEAL_KEY: secrets.RNG_SEAL_KEY },
    rules: { LEDGER_URL: at(ports.ledger), AUTO_OPEN_CURRENCIES: DEMO_CURRENCIES.map((c) => c.code).join(',') },
    rgs: { RNG_URL: at(ports.rng), WALLET_URL: at(ports.wallet), LEDGER_URL: at(ports.ledger) },
    cashier: {
      LEDGER_URL: at(ports.ledger), RULES_URL: at(ports.rules), WALLET_URL: at(ports.wallet), PAYMENTS_MODE: 'sandbox', PSP_WEBHOOK_SECRET: secrets.PSP_WEBHOOK_SECRET,
      CASHIER_CURRENCIES: JSON.stringify(Object.fromEntries(DEMO_CURRENCIES.map((c) => [c.code, { provider: 'sandbox', min: '100', max: '1000000' }]))),
    },
    gateway: {
      INTERNAL_PORT: String(ports.gatewayInternal), PLAYER_URL: at(ports.player), WALLET_URL: at(ports.wallet), LEDGER_URL: at(ports.ledger), RULES_URL: at(ports.rules), RGS_URL: at(ports.rgs), CASHIER_URL: at(ports.cashier),
      PLAYER_JWT_KEY: secrets.PLAYER_JWT_KEY, ADDRESS_PEPPER: secrets.ADDRESS_PEPPER, ALLOWED_ORIGINS: webOrigins(ports).join(','), JURISDICTIONS: DEMO_JURISDICTIONS.join(','),
      // Plain HTTP on this machine, and the API below /api of the web server.
      COOKIE_SECURE: 'false', COOKIE_PATH: '/api/v1/auth', TRUSTED_PROXIES: '1', ...(nodeEnv === 'test' ? { SCRYPT_LOG_N: '10' } : {}),
    },
    backoffice: {
      INTERNAL_PORT: String(ports.backofficeInternal), PLAYER_URL: at(ports.player), WALLET_URL: at(ports.wallet), LEDGER_URL: at(ports.ledger), RULES_URL: at(ports.rules), RGS_URL: at(ports.rgs), CASHIER_URL: at(ports.cashier), GATEWAY_INTERNAL_URL: at(ports.gatewayInternal),
      ADMIN_JWT_KEY: secrets.ADMIN_JWT_KEY, ADMIN_SEAL_KEY: secrets.ADMIN_SEAL_KEY, ALLOWED_ORIGINS: webOrigins(ports).join(','), TRUSTED_PROXIES: '1',
      // Placeholders: 100.00 without a second person, 10 000.00 per person and day.
      ADJUSTMENT_CURRENCIES: JSON.stringify(Object.fromEntries(DEMO_CURRENCIES.map((c) => [c.code, { autoApproveBelow: '10000', dailyCapPerAdmin: '1000000' }]))),
      // So that one person can try everything alone. Every such approval is marked. Production refuses both.
      ADMIN_2FA: 'optional', ALLOW_SELF_APPROVAL: 'true', ...(nodeEnv === 'test' ? { SCRYPT_LOG_N: '10' } : {}),
    },
  };
  return Object.fromEntries(APP_SERVICES.map((s) => [s, {
    NODE_ENV: nodeEnv, BROKER: broker, INTERNAL_AUTH: 'required', LOG_LEVEL: 'warn', DB_POOL_MAX: '6', PORT: String(ports[s]), DATABASE_URL: databaseUrl(s),
    SERVICE_PRIVATE_KEY: serviceKey(secrets, s), SERVICE_PUBLIC_KEYS: publicKeys, ...own[s], ...common, ...only[s],
  }])) as unknown as Record<AppService, EnvSource>;
}

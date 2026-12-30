import { z } from 'zod';
import { JwtIssuer, PasswordHasher, authMigrations } from '@gp/auth-kit';
import { AmountString } from '@gp/contracts';
import { createApp } from '@gp/http-kit';
import { HttpLedgerClient } from '@gp/ledger-client';
import { isCurrencyCode } from '@gp/money';
import { outboxMigrations } from '@gp/outbox';
import { ConfigError, Loop, Upstream, defineService, flag, httpUrl, integer, isDevelopment, json, list, path, secretKey, text } from '@gp/service-kit';
import { Admins } from './admins';
import { buildBackofficeApp } from './app';
import { backofficeMigrations } from './migrations';
import { PlayerDesk } from './players';
import { Requests, type AdjustmentCurrency } from './requests';

const amount = AmountString.refine((s) => !s.startsWith('-'), 'must not be negative');
const DEFAULT_REASONS = [
  { code: 'goodwill', label: 'Goodwill' }, { code: 'complaint', label: 'Settlement of a complaint' }, { code: 'technical_error', label: 'Correction of a technical error' }, { code: 'unpaid_win', label: 'Winning that could not be paid' },
  { code: 'duplicate', label: 'Correction of a duplicate' }, { code: 'fraud', label: 'Fraud or abuse' }, { code: 'test', label: 'Test' },
];

/** What logins need, also from the command line. */
export const ADMIN_ENV = {
  /** Seals the secrets for one-time codes. Without it, nobody with a second factor can log in any more. */
  ADMIN_SEAL_KEY: secretKey(),
  ADMIN_2FA: z.enum(['required', 'optional']).default('required'),
  SCRYPT_LOG_N: integer(10, 20).default('17'),
};
export function checkAdminEnv(e: { NODE_ENV: string; ADMIN_2FA: string; SCRYPT_LOG_N: number }): void {
  if (e.ADMIN_2FA === 'optional' && !isDevelopment(e.NODE_ENV)) throw new ConfigError('invalid configuration: ADMIN_2FA: optional is refused outside development');
  if (e.SCRYPT_LOG_N < 15 && e.NODE_ENV !== 'test') throw new ConfigError('invalid configuration: SCRYPT_LOG_N: below 15 is refused outside tests');
}

export const backofficeProcess = defineService({
  name: 'backoffice',
  env: {
    ...ADMIN_ENV,
    /** Ed25519, base64 of DER. Another one than that for players. */
    ADMIN_JWT_KEY: text(500),
    PLAYER_URL: httpUrl(), WALLET_URL: httpUrl(), LEDGER_URL: httpUrl(), RULES_URL: httpUrl(), RGS_URL: httpUrl(), CASHIER_URL: httpUrl(),
    /** The listener of the gateway that is not public. */
    GATEWAY_INTERNAL_URL: httpUrl(),
    ALLOWED_ORIGINS: list(),
    TRUSTED_PROXIES: integer(0, 5).default('0'),
    /** A listener for other services, which has the metrics. Without it there are none. */
    INTERNAL_PORT: integer(0, 65_535).optional(),
    /** `{"EUR": {"autoApproveBelow": "5000", "dailyCapPerAdmin": "100000"}}`, in minor units. A currency that is not named cannot be adjusted. */
    ADJUSTMENT_CURRENCIES: json(z.record(z.object({ autoApproveBelow: amount, dailyCapPerAdmin: amount }).strict())).default('{}'),
    ADJUSTMENT_REASONS: json(z.array(z.object({ code: z.string().regex(/^[a-z0-9_]{1,40}$/), label: text(100) }).strict()).min(1)).default(JSON.stringify(DEFAULT_REASONS)),
    ALLOW_CREDIT_OVERRIDE: flag().default('true'),
    /** DEVELOPMENT ONLY: one person may decide their own requests. */
    ALLOW_SELF_APPROVAL: flag().default('false'),
  },
  migrations: [outboxMigrations, authMigrations, backofficeMigrations],
  check(e) {
    const bad = (m: string) => { throw new ConfigError(`invalid configuration: ${m}`); };
    checkAdminEnv(e);
    if (e.ALLOW_SELF_APPROVAL && !isDevelopment(e.NODE_ENV)) bad('ALLOW_SELF_APPROVAL: true is refused outside development');
    if (e.ALLOWED_ORIGINS.length === 0 || !e.ALLOWED_ORIGINS.every((o) => { try { return new URL(o).origin === o; } catch { return false; } })) bad('ALLOWED_ORIGINS needs origins such as https://console.example.com');
    if (!isDevelopment(e.NODE_ENV) && e.ALLOWED_ORIGINS.some((o) => !o.startsWith('https://'))) bad('ALLOWED_ORIGINS must be https outside development');
    if (!Object.keys(e.ADJUSTMENT_CURRENCIES).every(isCurrencyCode)) bad('ADJUSTMENT_CURRENCIES holds something that is not a currency code');
  },
  async start(ctx) {
    const { env: e, pool, log, report, headersFor, metrics } = ctx;
    const to = (name: string, url: string) => new Upstream({ name, url, headers: headersFor(name), timeoutMs: 15_000, onFailure: (f) => log.warn({ ...f }, 'upstream failed') });
    const cashier = to('cashier', e.CASHIER_URL);
    const desk = new PlayerDesk({ player: to('player', e.PLAYER_URL), wallet: to('wallet', e.WALLET_URL), ledger: to('ledger', e.LEDGER_URL), rules: to('rules', e.RULES_URL), rgs: to('rgs', e.RGS_URL), cashier, gateway: to('gateway', e.GATEWAY_INTERNAL_URL) });
    const logins = metrics.counter('gp_admin_logins_total', 'Logins of operators by outcome', ['outcome']);
    const states = metrics.counter('gp_admin_requests_total', 'Requests that operators decide, by the state that they have reached', ['kind', 'state']);
    const admins = new Admins({
      onLogin: (outcome) => logins.inc({ outcome }),
      pool, hasher: new PasswordHasher({ logN: e.SCRYPT_LOG_N }), sealKey: e.ADMIN_SEAL_KEY, twoFactor: e.ADMIN_2FA,
      jwt: new JwtIssuer({ privateKey: e.ADMIN_JWT_KEY, issuer: 'gp-backoffice', audience: 'gp-admin', ttlMs: 15 * 60_000 }),
    });
    const currencies = new Map<string, AdjustmentCurrency>(Object.entries(e.ADJUSTMENT_CURRENCIES).map(([code, c]) => [code, { autoApproveBelow: BigInt(c.autoApproveBelow), dailyCapPerAdmin: BigInt(c.dailyCapPerAdmin) }]));
    const requests = new Requests({
      onState: (kind, state) => states.inc({ kind, state }),
      admins, currencies, reasons: e.ADJUSTMENT_REASONS, allowSelfApproval: e.ALLOW_SELF_APPROVAL, allowCreditOverride: e.ALLOW_CREDIT_OVERRIDE,
      ledger: new HttpLedgerClient(e.LEDGER_URL, 5_000, headersFor('ledger')),
      playerStatus: async (id) => (await desk.get(id)).status,
      deposit: (playerId, depositId) => cashier.call('GET', path`/v1/players/${playerId}/deposits/${depositId}`),
      refundDeposit: async ({ playerId, depositId, requestId }) => (await cashier.call('POST', path`/v1/players/${playerId}/deposits/${depositId}/refund`, { body: { requestId } })).refund.state,
      onFailure: (f) => log.error({ ...f }, 'failure'),
    });
    const loops = [new Loop(1_000, () => requests.runDue(), (x) => report('requests', x)).start(), new Loop(3_600_000, () => admins.prune(), (x) => report('prune', x)).start()];
    const app = buildBackofficeApp({ admins, requests, desk }, { allowedOrigins: e.ALLOWED_ORIGINS, secure: !isDevelopment(e.NODE_ENV), currencies, reasons: e.ADJUSTMENT_REASONS, allowSelfApproval: e.ALLOW_SELF_APPROVAL, twoFactor: e.ADMIN_2FA }, { ...ctx.publicAppOptions, trustedProxies: e.TRUSTED_PROXIES });
    const internal = e.INTERNAL_PORT === undefined ? null : createApp(ctx.appOptions);
    return { app, internal, others: internal ? [{ app: internal, port: e.INTERNAL_PORT! }] : [], stop: async () => { await Promise.all(loops.map((l) => l.stop())); await requests.idle(); } };
  },
});

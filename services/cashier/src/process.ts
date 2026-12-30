import { z } from 'zod';
import { AmountString } from '@gp/contracts';
import { HttpLedgerClient } from '@gp/ledger-client';
import { isCurrencyCode } from '@gp/money';
import { outboxMigrations } from '@gp/outbox';
import { HttpRulesClient } from '@gp/rules-client';
import { ConfigError, Loop, Upstream, defineService, httpUrl, integer, isDevelopment, json } from '@gp/service-kit';
import { buildCashierApp } from './app';
import { Deposits, type CashierCurrency, type DepositWallet, type WalletCurrency } from './deposits';
import { cashierMigrations } from './migrations';
import { SandboxProvider } from './sandbox';
import { Webhooks } from './webhooks';

const positive = AmountString.refine((s) => /^[1-9]/.test(s), 'must be positive');
/** `{"DEMO": {"provider": "sandbox", "min": "100", "max": "100000"}}`, in minor units. A currency that is not named takes no deposits. */
const Currencies = z.record(z.object({ provider: z.enum(['sandbox']), min: positive, max: positive }).strict());

export const cashierProcess = defineService({
  name: 'cashier',
  env: {
    LEDGER_URL: httpUrl(),
    RULES_URL: httpUrl(),
    WALLET_URL: httpUrl(),
    /** `none`: no deposits. `sandbox`: the dummy provider with its test cards, only in development. There is no real provider yet. */
    PAYMENTS_MODE: z.enum(['none', 'sandbox']).default('none'),
    CASHIER_CURRENCIES: json(Currencies).default('{}'),
    PSP_WEBHOOK_SECRET: z.string().min(32).optional(),
    WORKER_INTERVAL_MS: integer(10, 60_000).default('500'),
    SANDBOX_PROCESSING_MS: integer(0, 600_000).default('5000'),
  },
  migrations: [outboxMigrations, cashierMigrations],
  check(e) {
    if (e.PAYMENTS_MODE === 'sandbox' && !isDevelopment(e.NODE_ENV)) throw new ConfigError('invalid configuration: PAYMENTS_MODE: sandbox is refused outside development');
    for (const [code, c] of Object.entries(e.CASHIER_CURRENCIES)) if (!isCurrencyCode(code) || BigInt(c.min) > BigInt(c.max)) throw new ConfigError('invalid configuration: CASHIER_CURRENCIES holds an invalid currency or amounts in the wrong order');
  },
  async start({ env, pool, log, report, headersFor, appOptions, metrics }) {
    const upstream = new Upstream({ name: 'wallet', url: env.WALLET_URL, headers: headersFor('wallet'), timeoutMs: 15_000 });
    const wallet: DepositWallet = {
      currencies: async () => (await upstream.call<{ currencies: WalletCurrency[] }>('GET', '/v1/currencies')).currencies,
      deposit: async (d) => { await upstream.call('POST', '/v1/deposits', { body: d }); },
    };
    const provider = env.PAYMENTS_MODE === 'sandbox' ? new SandboxProvider({ pool, paymentsMode: env.PAYMENTS_MODE, nodeEnv: env.NODE_ENV, processingMs: env.SANDBOX_PROCESSING_MS }) : null;
    const currencies = new Map<string, CashierCurrency>(Object.entries(env.CASHIER_CURRENCIES).map(([code, c]) => [code, { provider: c.provider, min: BigInt(c.min), max: BigInt(c.max) }]));
    const states = metrics.counter('gp_deposits_total', 'Deposits by the state that they have reached', ['state']);
    const deposits = new Deposits({
      onState: (state) => states.inc({ state }),
      pool, provider, wallet, currencies, rules: new HttpRulesClient(env.RULES_URL, 5_000, headersFor('rules')), ledger: new HttpLedgerClient(env.LEDGER_URL, 5_000, headersFor('ledger')),
      onFailure: (f) => log.error({ ...f }, 'failure'),
    });
    const webhooks = provider && env.PSP_WEBHOOK_SECRET ? new Webhooks({ pool, secret: env.PSP_WEBHOOK_SECRET, provider: provider.name, deposits }) : null;
    const worker = new Loop(env.WORKER_INTERVAL_MS, (signal) => deposits.runDue(20, signal), (e) => report('worker', e)).start();
    return { app: buildCashierApp({ deposits, vault: provider, webhooks, mode: env.PAYMENTS_MODE, currencies, wallet }, appOptions), stop: async () => { await worker.stop(); await deposits.idle(); } };
  },
});

import { outboxMigrations } from '@gp/outbox';
import { HttpLedgerClient } from '@gp/ledger-client';
import { HttpRulesClient } from '@gp/rules-client';
import { Loop, defineService, httpUrl, integer } from '@gp/service-kit';
import { buildWalletApp } from './app';
import { listCurrencies } from './currencies';
import { walletMigrations } from './migrations';
import { reconcileReserved } from './reconcile';
import { Wallet } from './wallet';

export const walletProcess = defineService({
  name: 'wallet',
  env: {
    LEDGER_URL: httpUrl(),
    RULES_URL: httpUrl(),
    REAPER_INTERVAL_MS: integer(100, 3_600_000).default('30000'),
    /** Open reservations against the reserved balances of the ledger. Differences are only reported. */
    RECONCILE_INTERVAL_MS: integer(1_000, 86_400_000).default('900000'),
  },
  migrations: [outboxMigrations, walletMigrations],
  async start({ env, pool, log, report, headersFor, appOptions }) {
    const ledger = new HttpLedgerClient(env.LEDGER_URL, 5_000, headersFor('ledger'));
    const wallet = new Wallet({ pool, ledger, rules: new HttpRulesClient(env.RULES_URL, 5_000, headersFor('rules')), onError: (betId, e) => report('reaper', e, { betId }) });
    /** Differences seen in the last pass. One that is still there in the next is not a bet on its way. */
    let suspects = new Set<string>();
    const loops = [
      new Loop(env.REAPER_INTERVAL_MS, () => wallet.expireStale(), (e) => report('reaper', e)).start(),
      new Loop(env.RECONCILE_INTERVAL_MS, async () => {
        const found = new Set<string>();
        for (const { code } of await listCurrencies(pool)) {
          for (const m of await reconcileReserved(pool, ledger, code)) {
            const key = `${code} ${m.playerId} ${m.walletReserved} ${m.ledgerReserved}`;
            found.add(key);
            if (suspects.has(key)) log.error({ operation: 'reconcile', currency: code, playerId: m.playerId, wallet: String(m.walletReserved), ledger: String(m.ledgerReserved) }, 'reserved balances differ');
          }
        }
        suspects = found;
      }, (e) => report('reconcile', e)).start(),
    ];
    return { app: buildWalletApp(wallet, appOptions), stop: () => Promise.all(loops.map((l) => l.stop())) };
  },
});

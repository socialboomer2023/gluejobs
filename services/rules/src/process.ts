import { errorText } from '@gp/broker';
import { consumerMigrations } from '@gp/consumer';
import { HttpLedgerClient } from '@gp/ledger-client';
import { isCurrencyCode } from '@gp/money';
import { outboxMigrations } from '@gp/outbox';
import { ConfigError, Loop, defineService, httpUrl, integer, isDevelopment, list } from '@gp/service-kit';
import { buildRulesApp } from './app';
import { COUNTERS_GROUP, ELIGIBILITY_GROUP } from './checks';
import { COUNTERS_TOPICS, ELIGIBILITY_TOPICS } from './handlers';
import { rulesMigrations } from './migrations';
import { openForService } from './rebuild';
import { RulesRuntime } from './runtime';

export const rulesProcess = defineService({
  name: 'rules',
  env: {
    LEDGER_URL: httpUrl(),
    MAX_EVENT_LAG_MS: integer(1_000, 3_600_000).default('60000'),
    /**
     * DEVELOPMENT ONLY. Opens a new installation without an operator, once its counters agree with the ledger in these currencies.
     * Elsewhere: `scripts/rebuild-counters.ts open`.
     */
    AUTO_OPEN_CURRENCIES: list().default(''),
  },
  consumes: true,
  migrations: [outboxMigrations, consumerMigrations, rulesMigrations],
  check(e) {
    if (e.AUTO_OPEN_CURRENCIES.length > 0 && !isDevelopment(e.NODE_ENV)) throw new ConfigError('invalid configuration: AUTO_OPEN_CURRENCIES is refused outside development');
    if (!e.AUTO_OPEN_CURRENCIES.every(isCurrencyCode)) throw new ConfigError('invalid configuration: AUTO_OPEN_CURRENCIES holds something that is not a currency code');
  },
  async start({ env, pool, broker, log, headersFor, appOptions, metrics }) {
    const ledger = new HttpLedgerClient(env.LEDGER_URL, 5_000, headersFor('ledger'));
    const runtime = new RulesRuntime({
      pool, broker, ledger, maxEventLagMs: env.MAX_EVENT_LAG_MS,
      onFailure: ({ operation, code, retryable, causeMessage }) => log.error({ operation, code, retryable, reason: causeMessage }, 'failure'),
      onDrift: ({ playerId, currency }) => log.error({ operation: 'reconcile', playerId, currency }, 'counters differ from the ledger'),
      consumerHooks: { onDeadLetter: ({ id, eventId, reason }) => log.error({ operation: 'consume', deadLetter: id, eventId, reason }, 'event dead-lettered') },
    });
    await runtime.start();
    const lag = metrics.gauge('gp_consumer_lag', 'Events that a group has not processed', ['group']);
    for (const [group, topics] of [[COUNTERS_GROUP, COUNTERS_TOPICS], [ELIGIBILITY_GROUP, ELIGIBILITY_TOPICS]] as const) metrics.collect(async () => lag.set({ group }, Number(await broker.lag(group, [...topics]))));
    let open = env.AUTO_OPEN_CURRENCIES.length === 0;
    const opener = new Loop(1_000, async (signal) => {
      if (open || signal.aborted) return;
      open = (await pool.query('select serving from service_state')).rows[0].serving;
      if (open) return;
      await openForService({ pool, broker, ledger, reconciler: runtime.service.reconciler, currencies: env.AUTO_OPEN_CURRENCIES });
      open = true;
      log.info('open for service');
    }, (e) => log.info({ reason: errorText(e) }, 'not open for service yet')).start();
    return { app: buildRulesApp(runtime.service, appOptions), stop: async () => { await opener.stop(); await runtime.stop(); } };
  },
});

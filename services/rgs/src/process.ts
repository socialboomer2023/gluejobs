import { consumerMigrations } from '@gp/consumer';
import { HttpLedgerClient } from '@gp/ledger-client';
import { outboxMigrations } from '@gp/outbox';
import { HttpRngClient } from '@gp/rng-client';
import { defineService, httpUrl, integer } from '@gp/service-kit';
import { HttpWalletClient } from '@gp/wallet-client';
import { buildRgsApp } from './app';
import { productionGames } from './games';
import { rgsMigrations } from './migrations';
import { RTP_GROUP, RTP_TOPICS } from './rtp';
import { RgsRuntime } from './runtime';

export const rgsProcess = defineService({
  name: 'rgs',
  env: { RNG_URL: httpUrl(), WALLET_URL: httpUrl(), LEDGER_URL: httpUrl(), POLL_MS: integer(10, 60_000).default('100') },
  consumes: true,
  migrations: [outboxMigrations, consumerMigrations, rgsMigrations],
  async start({ env, pool, broker, log, headersFor, appOptions, metrics }) {
    const runtime = new RgsRuntime({
      pool, broker, games: productionGames(), pollMs: env.POLL_MS,
      rng: new HttpRngClient(env.RNG_URL, 5_000, headersFor('rng')), wallet: new HttpWalletClient(env.WALLET_URL, 10_000, headersFor('wallet')), ledger: new HttpLedgerClient(env.LEDGER_URL, 5_000, headersFor('ledger')),
      onFailure: ({ causeMessage, ...f }) => log.error({ ...f, reason: causeMessage }, 'failure'),
      consumerHooks: { onDeadLetter: ({ id, eventId, reason }) => log.error({ operation: 'consume', deadLetter: id, eventId, reason }, 'event dead-lettered') },
    });
    await runtime.start();
    const lag = metrics.gauge('gp_consumer_lag', 'Events that a group has not processed', ['group']);
    for (const [group, topics] of [[RTP_GROUP, RTP_TOPICS]] as const) metrics.collect(async () => lag.set({ group }, Number(await broker.lag(group, [...topics]))));
    return { app: buildRgsApp(runtime.service, appOptions), stop: () => runtime.stop() };
  },
});

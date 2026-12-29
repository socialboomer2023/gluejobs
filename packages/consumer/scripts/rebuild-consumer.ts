/**
 * npx tsx packages/consumer/scripts/rebuild-consumer.ts --group rules-counters --topic ledger.entry --clear-table player_activity [--execute]
 *
 * Needs CONSUMER_DATABASE_URL and KAFKA_BROKERS (KAFKA_SSL, KAFKA_CLIENT_ID as for the services). For a cluster with SASL, call
 * `rebuildConsumer` from a script that has the credentials. Procedure: docs/runbooks/transport-operations.md.
 */
import { createPool } from '@gp/db';
import { KafkaBroker, kafkaConfigFromEnv } from '@gp/broker';
import { runRebuildCli } from '../src/rebuild-cli';

const url = process.env.CONSUMER_DATABASE_URL;
if (!url) throw new Error('CONSUMER_DATABASE_URL is required');
// Deleting a large table can take minutes.
const pool = createPool(url, { statementTimeoutMs: 1_800_000, queryTimeoutMs: 1_810_000 });
const broker = new KafkaBroker(kafkaConfigFromEnv(process.env, 'rebuild-consumer'));
try {
  process.exitCode = await runRebuildCli(process.argv.slice(2), { pool, broker, print: (line) => console.log(line) });
} finally {
  await broker.close();
  await pool.end();
}

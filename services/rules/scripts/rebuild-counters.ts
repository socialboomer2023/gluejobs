/**
 * npx tsx services/rules/scripts/rebuild-counters.ts rebuild [--execute]
 * npx tsx services/rules/scripts/rebuild-counters.ts open --currency USD --currency EUR
 *
 * Needs RULES_DATABASE_URL, LEDGER_URL and KAFKA_BROKERS (KAFKA_SSL, KAFKA_CLIENT_ID as for the services). For a cluster with
 * SASL, call `runRulesCli` from a script that has the credentials. Procedure: docs/runbooks/rules-operations.md.
 */
import { KafkaBroker, kafkaConfigFromEnv } from '@gp/broker';
import { createPool } from '@gp/db';
import { HttpLedgerClient } from '@gp/ledger-client';
import { runRulesCli } from '../src/rebuild-cli';

const { RULES_DATABASE_URL, LEDGER_URL } = process.env;
if (!RULES_DATABASE_URL || !LEDGER_URL) throw new Error('RULES_DATABASE_URL and LEDGER_URL are required');
// Copying and deleting large tables can take minutes.
const pool = createPool(RULES_DATABASE_URL, { statementTimeoutMs: 1_800_000, queryTimeoutMs: 1_810_000 });
const broker = new KafkaBroker(kafkaConfigFromEnv(process.env, 'rules-rebuild'));
try {
  process.exitCode = await runRulesCli(process.argv.slice(2), { pool, broker, ledger: new HttpLedgerClient(LEDGER_URL, 30_000), print: (line) => console.log(line) });
} finally {
  await broker.close();
  await pool.end();
}

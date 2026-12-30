/**
 * npx tsx services/rgs/scripts/verify-rounds.ts --round <roundId>
 * npx tsx services/rgs/scripts/verify-rounds.ts --from 2026-12-01T00:00:00Z [--to 2026-12-02T00:00:00Z] [--overdue-minutes 10] [--rtp]
 *
 * Needs RGS_DATABASE_URL (a role that may only read is enough), RNG_URL and LEDGER_URL. See docs/runbooks/rgs-operations.md.
 */
import { createPool } from '@gp/db';
import { HttpLedgerClient } from '@gp/ledger-client';
import { HttpRngClient } from '@gp/rng-client';
import { createVerifier } from '../src/games';
import { compareRtp } from '../src/rtp';
import { runVerifyCli } from '../src/verify-cli';

const { RGS_DATABASE_URL, RNG_URL, LEDGER_URL } = process.env;
if (!RGS_DATABASE_URL || !RNG_URL || !LEDGER_URL) throw new Error('RGS_DATABASE_URL, RNG_URL and LEDGER_URL are required');
const pool = createPool(RGS_DATABASE_URL, { statementTimeoutMs: 60_000, queryTimeoutMs: 65_000 });
try {
  const verifier = createVerifier({ pool, rng: new HttpRngClient(RNG_URL, 15_000), ledger: new HttpLedgerClient(LEDGER_URL, 15_000) });
  process.exitCode = await runVerifyCli(process.argv.slice(2), { verifier, print: (line) => console.log(line), rtp: () => compareRtp(pool) });
} finally {
  await pool.end();
}

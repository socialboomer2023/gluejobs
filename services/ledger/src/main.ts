/** npx tsx services/ledger/src/main.ts [migrate | --migrate]. Configuration: only from the environment, see docs/runbooks/gateway-operations.md. */
import { runService } from '@gp/service-kit';
import { ledgerProcess } from './process';

await runService(ledgerProcess);

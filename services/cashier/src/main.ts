/** npx tsx services/cashier/src/main.ts [migrate | --migrate]. Configuration: only from the environment, see docs/runbooks/cashier-operations.md. */
import { runService } from '@gp/service-kit';
import { cashierProcess } from './process';

await runService(cashierProcess);

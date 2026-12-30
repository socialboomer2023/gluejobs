/** npx tsx services/rng/src/main.ts [migrate | --migrate]. Configuration: only from the environment, see docs/runbooks/gateway-operations.md. */
import { runService } from '@gp/service-kit';
import { rngProcess } from './process';

await runService(rngProcess);

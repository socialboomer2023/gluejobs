/** npx tsx services/rgs/src/main.ts [migrate | --migrate]. Configuration: only from the environment, see docs/runbooks/gateway-operations.md. */
import { runService } from '@gp/service-kit';
import { rgsProcess } from './process';

await runService(rgsProcess);

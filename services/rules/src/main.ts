/** npx tsx services/rules/src/main.ts [migrate | --migrate]. Configuration: only from the environment, see docs/runbooks/gateway-operations.md. */
import { runService } from '@gp/service-kit';
import { rulesProcess } from './process';

await runService(rulesProcess);

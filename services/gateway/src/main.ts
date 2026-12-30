/** npx tsx services/gateway/src/main.ts [migrate | --migrate]. Configuration: only from the environment, see docs/runbooks/gateway-operations.md. */
import { runService } from '@gp/service-kit';
import { gatewayProcess } from './process';

await runService(gatewayProcess);

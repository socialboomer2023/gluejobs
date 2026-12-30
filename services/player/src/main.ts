/** npx tsx services/player/src/main.ts [migrate | --migrate]. Configuration: only from the environment, see docs/runbooks/gateway-operations.md. */
import { runService } from '@gp/service-kit';
import { playerProcess } from './process';

await runService(playerProcess);

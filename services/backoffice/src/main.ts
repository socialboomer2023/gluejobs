/** npx tsx services/backoffice/src/main.ts [migrate | --migrate]. Configuration: only from the environment, see docs/runbooks/backoffice-operations.md. */
import { runService } from '@gp/service-kit';
import { backofficeProcess } from './process';

await runService(backofficeProcess);

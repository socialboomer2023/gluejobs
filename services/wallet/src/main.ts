/** npx tsx services/wallet/src/main.ts [migrate | --migrate]. Configuration: only from the environment, see docs/runbooks/gateway-operations.md. */
import { runService } from '@gp/service-kit';
import { walletProcess } from './process';

await runService(walletProcess);

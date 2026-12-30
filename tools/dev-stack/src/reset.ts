/** `npm run dev:reset`: drops the development databases (gp_dev_...) and nothing else. */
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { command, currentStack } from './context';
import { dropDatabases } from './databases';
import { CREDENTIALS_FILE, ROOT } from './local-env';

command(async () => {
  const { adminUrl, ports } = currentStack();
  if (await fetch(`http://127.0.0.1:${ports.ledger}/health`).then(() => true, () => false)) throw new Error('the stack is running: stop it first (Ctrl+C in its terminal)');
  const dropped = await dropDatabases(adminUrl);
  rmSync(join(ROOT, CREDENTIALS_FILE), { force: true });
  console.log(dropped.length > 0 ? `Dropped ${dropped.join(', ')}. The next dev:stack begins anew.` : 'There were no development databases.');
});

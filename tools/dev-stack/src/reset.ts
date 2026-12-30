/** `npm run dev:reset`: drops the development databases (gp_dev_...) and nothing else. */
import { command } from './context';
import { dropDatabases } from './databases';
import { RESET_BY_HAND, removeCredentials, resetTarget } from './local-env';

command(async () => {
  const { adminUrl, ports } = resetTarget();
  if (await fetch(`http://127.0.0.1:${ports.ledger}/health`).then(() => true, () => false)) throw new Error('the stack is running: stop it first (Ctrl+C in its terminal)');
  if (adminUrl === null) { removeCredentials(); for (const line of RESET_BY_HAND) console.log(line); return; }
  const dropped = await dropDatabases(adminUrl);
  removeCredentials();
  console.log(dropped.length > 0 ? `Dropped ${dropped.join(', ')}. The next dev:stack begins anew.` : 'There were no development databases.');
});

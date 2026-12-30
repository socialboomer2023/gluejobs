/** `npm run dev:smoke`: the most important things that people do, against a running and seeded stack. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createServiceIdentity } from '@gp/http-kit';
import { command, currentStack } from './context';
import { CREDENTIALS_FILE, ROOT } from './local-env';
import { serviceKey, webOrigins } from './settings';
import { smoke } from './smoke-test';

/** User names and passwords in the file that `dev:seed` has written. The last one of a name counts. */
export function readCredentials(text: string): Map<string, string> {
  return new Map([...text.matchAll(/user name: (\S+)\s+password: +(\S+)/g)].map((m) => [m[1]!, m[2]!]));
}

command(async () => {
  const { secrets, ports } = currentStack();
  let known: Map<string, string>;
  try { known = readCredentials(readFileSync(join(ROOT, CREDENTIALS_FILE), 'utf8')); } catch { throw new Error(`${CREDENTIALS_FILE} is missing: run npm run dev:seed first (after npm run dev:reset, if the demo accounts exist already)`); }
  const login = (username: string) => { const password = known.get(username); return password === undefined ? undefined : { username, password }; };
  const admin = login('demo.admin');
  if (!admin) throw new Error(`${CREDENTIALS_FILE} does not name demo.admin`);
  const operator = createServiceIdentity('operator', serviceKey(secrets, 'operator')).headersFor('ledger');
  await smoke({
    gateway: `http://127.0.0.1:${ports.gateway}`, backoffice: `http://127.0.0.1:${ports.backoffice}`, origin: webOrigins(ports)[0]!, admin, approver: login('demo.approver'), say: (l) => console.log(`ok  ${l}`),
    ledgerAudit: async (currency) => (await fetch(`http://127.0.0.1:${ports.ledger}/v1/audit/${currency}`, { headers: operator() })).json() as never,
  });
  console.log('The smoke test has passed.');
});

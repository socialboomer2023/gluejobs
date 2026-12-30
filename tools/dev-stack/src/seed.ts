/** `npm run dev:seed`: demo data for a running stack. */
import { command, currentStack } from './context';
import { addCredentials, credentialsFile } from './local-env';
import { seed } from './seed-data';

command(async () => {
  const { env, secrets, ports, envs } = currentStack();
  const say = (line: string) => console.log(line);
  const r = await seed({ secrets, ports, envs, say, ...(env.GP_TABLE_WINDOW_MS ? { windowMs: Number(env.GP_TABLE_WINDOW_MS) } : {}) });
  const file = credentialsFile();
  const made = [['Player', r.player], ['Admin (superadmin, finance)', r.admin], ['Second admin (finance, support)', r.approver]].filter((x): x is [string, { username: string; password: string }] => x[1] !== null);
  if (made.length === 0) { say(`The demo accounts exist already. Their passwords are in ${file}, if it is still there; otherwise start over with npm run dev:reset.`); return; }
  const text = made.map(([who, l]) => `${who}\n  user name: ${l.username}\n  password:  ${l.password}\n`).join('\n');
  addCredentials(text, file);
  say(`\n${text}\nAlso in ${file}. This is shown only once.`);
});

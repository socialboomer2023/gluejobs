/// <reference path="./qrcode-terminal.d.ts" />
import { hostname, userInfo } from 'node:os';
import { parseArgs } from 'node:util';
import qrcode from 'qrcode-terminal';
import { JwtIssuer, PasswordHasher } from '@gp/auth-kit';
import { errorText } from '@gp/broker';
import { createTransportPool } from '@gp/db';
import { generateServiceKey } from '@gp/http-kit';
import { COMMON_ENV, pendingMigrations, readEnv, type EnvSource } from '@gp/service-kit';
import { Admins } from './admins';
import { verifyAudit } from './audit';
import { ADMIN_ENV, backofficeProcess, checkAdminEnv } from './process';

export const ADMIN_CLI_USAGE = `usage:
  create --username <name> --role <role> [--role <role> ...] [--totp] [--must-change-password]
      Creates an operator. Roles: superadmin, finance, risk, support, viewer.
      Asks for the password, or takes it from ADMIN_BOOTSTRAP_PASSWORD. --totp: with a second factor, which is
      always created when ADMIN_2FA is "required" (the default).
  reset-credentials --username <name>
  set-roles --username <name> --role <role> [--role <role> ...]
  enable --username <name>
      For what takes two superadmins in the console, when there is only one. Prints a code if the operator has to set up
      their login again. Written to the audit trail with the user of this machine.
  verify-audit
      Works out the chain of the audit trail again. Exit code 1 if it is broken.
If your shell swallows the options (PowerShell does that to "npm run ... --"), call the script with node directly.`;

export interface AdminCliIo {
  print(line: string): void;
  /** Asks without showing what is typed. Null: there is nobody to ask. */
  askHidden(question: string): Promise<string | null>;
}

const osUser = (): string => { try { return userInfo().username; } catch { return 'unknown'; } };

/** The command behind `npm run admin:create`. Needs DATABASE_URL and ADMIN_SEAL_KEY of the back office. Returns the exit code: 0 done, 1 failed, 2 wrong usage. */
export async function runAdminCli(argv: string[], env: EnvSource, io: AdminCliIo): Promise<number> {
  const usage = (why?: string) => { if (why) io.print(why); io.print(ADMIN_CLI_USAGE); return 2; };
  const [command, ...rest] = argv;
  let q: { username?: string | undefined; role?: string[] | undefined; totp?: boolean | undefined; 'must-change-password'?: boolean | undefined };
  try {
    q = parseArgs({ args: rest, options: { username: { type: 'string' }, role: { type: 'string', multiple: true }, totp: { type: 'boolean' }, 'must-change-password': { type: 'boolean' } } }).values;
  } catch (e) { return usage(errorText(e)); }
  const change = command === 'reset-credentials' || command === 'set-roles' || command === 'enable';
  const fits = command === 'create' ? !!q.username && !!q.role?.length : change ? !!q.username && (command === 'set-roles') === !!q.role?.length && !q.totp && !q['must-change-password'] : command === 'verify-audit' && rest.length === 0;
  if (!fits) return usage();
  try {
    const e = readEnv({ NODE_ENV: COMMON_ENV.NODE_ENV, DATABASE_URL: COMMON_ENV.DATABASE_URL, ...ADMIN_ENV }, env);
    checkAdminEnv(e);
    const pool = createTransportPool(e.DATABASE_URL, { max: 2 });
    try {
      if ((await pendingMigrations(pool, backofficeProcess.migrations)).length > 0) throw new Error('the database of the back office is not migrated: start the stack once, or run its `migrate`');
      if (command === 'verify-audit') {
        const r = await verifyAudit(pool);
        io.print(r.ok ? `The audit trail is unbroken: ${r.entries} entries.` : `THE AUDIT TRAIL IS BROKEN ${r.brokenAt === null ? 'at its end' : `at entry ${r.brokenAt}`}.`);
        return r.ok ? 0 : 1;
      }
      // Signs nothing here; the class needs a key.
      const admins = new Admins({ pool, sealKey: e.ADMIN_SEAL_KEY, twoFactor: e.ADMIN_2FA, hasher: new PasswordHasher({ logN: e.SCRYPT_LOG_N }), jwt: new JwtIssuer({ privateKey: generateServiceKey().privateKey, issuer: 'cli', audience: 'none', ttlMs: 1_000 }) });
      const actor = { id: null, name: `cli:${osUser()}@${hostname()}` };
      if (change) {
        const username = q.username!;
        const code = await admins.byCommand(command === 'set-roles' ? { type: 'set_roles', username, roles: q.role! } : { type: command === 'enable' ? 'enable' : 'reset_credentials', username }, actor);
        io.print(`Done: ${command} of ${username}.`);
        if (code) io.print(`They set up their login again in the console, under "First login", with this code. It is shown only now and good until ${code.expiresAt}:\n${code.activationCode}`);
        return 0;
      }
      let password = env.ADMIN_BOOTSTRAP_PASSWORD || null;
      if (password === null) {
        password = await io.askHidden('Password (at least 12 characters, not shown): ');
        if (password === null) throw new Error('no terminal to ask for the password: set ADMIN_BOOTSTRAP_PASSWORD');
        if (password !== (await io.askHidden('The same again: '))) throw new Error('the two are not the same');
      }
      const created = await admins.bootstrap(
        { username: q.username!, password, roles: q.role!, totp: q.totp === true || e.ADMIN_2FA === 'required', mustChangePassword: q['must-change-password'] === true },
        actor,
      );
      io.print(`Created ${created.username} (${q.role!.join(', ')}), id ${created.adminId}.`);
      if (created.otpauthUri) {
        io.print('Scan this with an app for one-time codes. It is shown only now:');
        qrcode.generate(created.otpauthUri, { small: true }, (code: string) => io.print(code));
        io.print(created.otpauthUri);
      }
      return 0;
    } finally { await pool.end(); }
  } catch (e) {
    io.print(`FAILED: ${errorText(e)}`);
    return 1;
  }
}

/** Reads a line from the terminal without showing it. Works in cmd, PowerShell and POSIX terminals. */
export async function askHidden(question: string): Promise<string | null> {
  const { stdin, stdout } = process;
  if (!stdin.isTTY) return null;
  stdout.write(question);
  stdin.setRawMode(true);
  stdin.setEncoding('utf8');
  stdin.resume();
  return new Promise((resolve, reject) => {
    let text = '';
    const end = () => { stdin.off('data', read); stdin.setRawMode(false); stdin.pause(); stdout.write('\n'); };
    const read = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') { end(); return resolve(text); }
        if (ch === '\u0003') { end(); return reject(new Error('cancelled')); }
        if (ch === '\u007f' || ch === '\b') text = [...text].slice(0, -1).join('');
        else if (ch >= ' ') text += ch;
      }
    };
    stdin.on('data', read);
  });
}

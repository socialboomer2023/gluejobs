import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { JwtIssuer, totpCode } from '@gp/auth-kit';
import { COMMON_ENV, readEnv } from '@gp/service-kit';
import { KEY, Kit, PASSWORD, SEAL } from '../test/kit';
import { ADMIN_CLI_USAGE, SESSION_MS, backofficeProcess, runAdminCli, verifyAudit } from './index';

let k: Kit;
beforeAll(async () => { k = await Kit.create('backoffice_admins'); });
afterAll(async () => { await k.app.close(); await k.db.drop(); });
const MINUTE = 60_000;
/** The secret in what an app would scan. */
const secretOf = (uri: string): Buffer => {
  const text = /secret=([A-Z2-7]+)/.exec(uri)![1]!;
  const bits = [...text].map((c) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')).join('');
  return Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => parseInt(b, 2)));
};
const at = { address: '10.0.0.1' };
const code = (secret: Buffer, steps = 0) => totpCode(secret, Math.floor((Date.now() + k.skewMs) / 30_000) + steps);

describe('login', () => {
  it('there is no operator until somebody creates one', async () => {
    const fresh = await Kit.create('backoffice_empty');
    expect(await fresh.admins.list()).toEqual([]);
    for (const [username, password] of [['admin', 'admin'], ['admin', 'password'], ['root', ''], ['superadmin', 'superadmin']]) await expect(fresh.admins.login({ username: username!, password: password! }, at)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    await fresh.db.drop();
  });
  it('says the same to an unknown name, a wrong password and a disabled account, and records which it was', async () => {
    const a = await k.admin(['viewer']);
    const off = await k.admin(['viewer']);
    await k.query(`update admins set status = 'disabled' where admin_id = $1`, [off.adminId]);
    const say = (username: string, password: string) => k.admins.login({ username, password }, at).catch((e) => ({ code: e.code, message: e.message, detail: e.detail }));
    const answers = [await say('nobody.here', PASSWORD), await say(a.username, 'wrong password!'), await say(off.username, PASSWORD)];
    expect(answers[1]).toEqual(answers[0]);
    expect(answers[2]).toEqual(answers[0]);
    const reasons = (await k.query(`select detail->>'reason' as r from admin_audit where action = 'login_failed' order by seq desc limit 3`)).map((r) => r.r);
    expect(reasons).toEqual(['disabled', 'password', 'unknown']);
    expect(await k.login(a.username.toUpperCase())).toBeTypeOf('string');
  });
  it('never keeps a name that nobody has: it could be a password in the wrong field', async () => {
    const typed = 'My-Secret-Passw0rd!';
    await expect(k.admins.login({ username: typed, password: 'x' }, at)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    for (let i = 0; i < 6; i++) await k.admins.login({ username: `${typed}2`, password: 'x' }, { address: `10.2.0.${i}` }).catch(() => undefined);
    await expect(k.admins.startActivation({ username: typed, code: 'x' }, at)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    expect(JSON.stringify(await k.query('select * from admin_audit')).toLowerCase()).not.toContain('secret-passw0rd');
    expect(await k.query(`select 1 from admin_audit where action = 'login_failed' and actor_id is null and actor_name = 'unknown' and detail->>'reason' = 'too_many_attempts'`)).not.toEqual([]);
    // Somebody who exists is named as the account is, also while they have to wait.
    const a = await k.admin(['viewer']);
    for (let i = 0; i < 6; i++) await k.admins.login({ username: a.username.toUpperCase(), password: 'x' }, { address: `10.3.0.${i}` }).catch(() => undefined);
    expect(await k.query(`select distinct actor_name, actor_id from admin_audit where target_id = $1`, [a.adminId])).toEqual(expect.arrayContaining([{ actor_name: a.username, actor_id: a.adminId }]));
    expect(await k.query(`select 1 from admin_audit where actor_id = $1 and detail->>'reason' = 'too_many_attempts'`, [a.adminId])).toHaveLength(1);
  });
  it('an IPv6 network has one count of attempts, whatever its addresses', async () => {
    const all = await Promise.allSettled(Array.from({ length: 30 }, (_, i) => k.admins.login({ username: `v6.nobody${i}`, password: 'x' }, { address: `2001:db8:77:1::${i + 1}` })));
    expect(all.filter((r) => (r as PromiseRejectedResult).reason.code === 'RATE_LIMITED')).toHaveLength(10);
    await expect(k.admins.login({ username: 'v6.nobody', password: 'x' }, { address: '2001:db8:77:2::1' })).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  });
  it('a flood of guesses leaves some entries and a sum in the trail, not an entry for each', async () => {
    const own = await Kit.create('backoffice_flood');
    const a = await own.admin(['viewer']);
    const rows = async (reason: string) => Number((await own.query(`select count(*) as n from admin_audit where action = 'login_failed' and detail->>'reason' = $1`, [reason]))[0].n);
    const flood = (n: number, username: (i: number) => string) => Promise.allSettled(Array.from({ length: n }, (_, i) => own.admins.login({ username: username(i), password: 'x' }, { address: `10.9.${i % 200}.${Math.floor(i / 200)}` })));
    await flood(150, (i) => `nobody.${i}`);
    expect(await rows('unknown')).toBe(20);
    await flood(100, () => a.username);
    expect([await rows('password'), await rows('too_many_attempts')]).toEqual([5, 3]);
    await own.admins.prune();
    const sums = () => own.query(`select target_id, detail from admin_audit where action = 'login_failed_sum' order by target_id nulls first`);
    expect(await sums()).toEqual([]); // the hour is not over
    own.skewMs += 3_600_000;
    await Promise.all([own.admins.prune(), own.admins.prune()]);
    expect(await sums()).toEqual([{ target_id: a.adminId, detail: { attempts: 95, entries: 3, hour: expect.any(String) } }, { target_id: null, detail: { attempts: 150, entries: 20, hour: expect.any(String) } }].sort((x, y) => (x.target_id === null ? -1 : 0) - (y.target_id === null ? -1 : 0)));
    expect(await own.query('select * from admin_login_failures')).toEqual([]);
    await flood(1, () => 'nobody.again');
    own.skewMs += 3_600_000;
    await own.admins.prune();
    expect(await sums()).toHaveLength(2); // all of it is there already
    expect((await verifyAudit(own.db.pool)).ok).toBe(true);
    await own.db.drop();
  });
  it('outcomes are told for the counters, and nothing else about them', async () => {
    const seen: unknown[][] = [];
    const admins = k.newAdmins({ onLogin: (...x) => seen.push(x) });
    const a = await k.admin(['viewer']);
    const go = (password: string) => admins.login({ username: a.username, password }, { address: '10.8.0.1' }).catch(() => undefined);
    await go(PASSWORD);
    for (let i = 0; i < 6; i++) await go('wrong password!');
    expect(seen).toEqual([['ok'], ...Array(5).fill(['failed']), ['throttled']]);
  });
  it('a hundred guesses at once are five', async () => {
    const a = await k.admin(['viewer']);
    const all = await Promise.allSettled(Array.from({ length: 100 }, (_, i) => k.admins.login({ username: a.username, password: `guess number ${i}` }, { address: `10.1.0.${i}` })));
    const codes = all.map((r) => (r as PromiseRejectedResult).reason.code);
    expect([codes.filter((c) => c === 'UNAUTHENTICATED').length, codes.filter((c) => c === 'RATE_LIMITED').length]).toEqual([5, 95]);
    await expect(k.login(a.username)).rejects.toMatchObject({ code: 'RATE_LIMITED' });
    k.skewMs += 61_000;
    await expect(k.login(a.username)).resolves.toBeTypeOf('string');
  });
});

describe('the second factor', () => {
  it('is asked for after the password, works once, and is stored sealed', async () => {
    const username = k.name();
    const { otpauthUri, adminId } = await k.admins.bootstrap({ username, password: PASSWORD, roles: ['finance'], totp: true, mustChangePassword: false }, { id: null, name: 'test' });
    const secret = secretOf(otpauthUri!);
    const login = (c?: string) => k.admins.login({ username, password: PASSWORD, ...(c === undefined ? {} : { code: c }) }, at);
    await expect(login()).rejects.toMatchObject({ code: 'UNAUTHENTICATED', detail: { reason: 'code_required' } });
    await expect(login('000000')).rejects.toMatchObject({ code: 'UNAUTHENTICATED', detail: {} });
    await expect(k.admins.login({ username, password: 'wrong password!', code: code(secret) }, at)).rejects.toMatchObject({ detail: {} });
    const c = code(secret);
    const twice = await Promise.allSettled([login(c), login(c)]);
    expect(twice.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    await expect(login(c)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    k.skewMs += 31_000;
    await expect(login(code(secret))).resolves.toBeDefined();
    const [row] = await k.query('select totp_sealed from admins where admin_id = $1', [adminId]);
    expect(Buffer.from(row.totp_sealed, 'base64url').includes(secret)).toBe(false);
  });
  it('is required unless development says otherwise: nobody gets in without one', async () => {
    const strict = k.newAdmins({ twoFactor: 'required' });
    const a = await k.admin(['viewer']);
    await expect(strict.login({ username: a.username, password: PASSWORD }, at)).rejects.toMatchObject({ code: 'FORBIDDEN', detail: { reason: 'no_second_factor' } });
    await expect(strict.bootstrap({ username: k.name(), password: PASSWORD, roles: ['viewer'], totp: false, mustChangePassword: false }, { id: null, name: 't' })).rejects.toMatchObject({ detail: { reason: 'totp' } });
  });
});

describe('sessions', () => {
  const works = (token: string) => k.admins.authenticate(token).then(() => true, () => false);
  it('end after 15 minutes without use and after 8 hours in any case', async () => {
    const a = await k.admin(['viewer']);
    let token = await k.login(a.username);
    k.skewMs += 14 * MINUTE;
    expect(await works(token)).toBe(true);
    for (let used = 14; used < SESSION_MS / MINUTE; used += 10) {
      token = (await k.admins.renew(await k.admins.authenticate(token))).token;
      k.skewMs += 10 * MINUTE;
      expect(await works(token), `${used + 10} minutes`).toBe(used + 10 < SESSION_MS / MINUTE);
    }
    const b = await k.login(a.username);
    const lazy = await k.login(a.username);
    k.skewMs += 8 * MINUTE;
    expect(await works(b)).toBe(true);
    k.skewMs += 8 * MINUTE; // the token of `lazy` has expired too; ask with a new one to see that it is the session
    const claims = JSON.parse(Buffer.from(lazy.split('.')[1]!, 'base64url').toString());
    expect(await works((await k.jwt.sign({ sub: claims.sub, sid: claims.sid, jti: claims.jti })).token)).toBe(false);
  });
  it('a renewed token replaces the old one', async () => {
    const a = await k.admin(['viewer']);
    const old = await k.login(a.username);
    const { token } = await k.admins.renew(await k.admins.authenticate(old));
    expect([await works(old), await works(token)]).toEqual([true, true]); // for requests on their way
    k.skewMs += 31_000;
    expect([await works(old), await works(token)]).toEqual([false, true]);
  });
  it('tokens for players, of other keys and for other sessions are refused', async () => {
    const [a, b] = [await k.admin(['superadmin']), await k.admin(['viewer'])];
    const { sid, jti } = JSON.parse(Buffer.from((await k.login(b.username)).split('.')[1]!, 'base64url').toString());
    const sign = async (o: object, claims: object = {}) => (await new JwtIssuer({ privateKey: KEY, issuer: 'gp-backoffice', audience: 'gp-admin', ttlMs: MINUTE, now: () => Date.now() + k.skewMs, ...o }).sign({ sub: b.adminId, sid, jti, ...claims })).token;
    expect(await works(await sign({}))).toBe(true);
    expect(await works(await sign({ audience: 'gp-player' }))).toBe(false);
    expect(await works(await sign({ issuer: 'gp-gateway' }))).toBe(false);
    expect(await works(await sign({}, { sub: a.adminId }))).toBe(false); // somebody else's session
    expect(await works(await sign({}, { jti: 'x' }))).toBe(false);
    expect(await works(await sign({}, { jti: undefined }))).toBe(false);
  });
  it('end at once with a logout, a disabled account, a new password elsewhere', async () => {
    const a = await k.admin(['viewer']);
    const [one, two] = [await k.login(a.username), await k.login(a.username)];
    const me = await k.admins.authenticate(one);
    const actor = { id: me.adminId, name: me.username };
    await expect(k.admins.changePassword(me, actor, 'wrong password!', 'another good password')).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    await expect(k.admins.changePassword(me, actor, PASSWORD, PASSWORD)).rejects.toMatchObject({ detail: { reason: 'same_password' } });
    await expect(k.admins.changePassword(me, actor, PASSWORD, 'short')).rejects.toMatchObject({ detail: { reason: 'too_short' } });
    await k.admins.changePassword(me, actor, PASSWORD, 'another good password');
    expect([await works(one), await works(two)]).toEqual([true, false]);
    await k.admins.logout(me, actor);
    expect(await works(one)).toBe(false);
    const three = await k.login(a.username, 'another good password');
    await k.query(`update admins set status = 'disabled' where admin_id = $1`, [a.adminId]);
    expect(await works(three)).toBe(false);
    expect(await k.auditOf(a.adminId)).toEqual(['admin_created', 'login', 'login', 'password_change_failed', 'password_changed', 'logout', 'login']);
  });
});

describe('the audit trail', () => {
  it('is a chain that shows changes, gaps and a cut end, and cannot be changed by the service', async () => {
    expect(await verifyAudit(k.db.pool)).toMatchObject({ ok: true, brokenAt: null, headMatches: true });
    for (const sql of [`update admin_audit set actor_name = 'x'`, 'delete from admin_audit', 'truncate admin_audit']) await expect(k.query(sql)).rejects.toThrow('not allowed');
    const tamper = async (sql: string) => {
      const c = await k.db.pool.connect();
      try {
        await c.query('alter table admin_audit disable trigger all');
        await c.query('create table backup as table admin_audit');
        await c.query(sql);
        const r = await verifyAudit(k.db.pool);
        await c.query('delete from admin_audit');
        await c.query('insert into admin_audit select * from backup');
        await c.query('drop table backup');
        await c.query('alter table admin_audit enable trigger all');
        return r;
      } finally { c.release(); }
    };
    expect(await tamper(`update admin_audit set actor_name = 'nobody' where seq = 3`)).toMatchObject({ ok: false, brokenAt: 3 });
    expect(await tamper(`update admin_audit set detail = '{"a":1}' where seq = 4`)).toMatchObject({ ok: false, brokenAt: 4 });
    expect(await tamper('delete from admin_audit where seq = 5')).toMatchObject({ ok: false, brokenAt: 6 });
    expect(await tamper('delete from admin_audit where seq = (select max(seq) from admin_audit)')).toMatchObject({ ok: false, brokenAt: null, headMatches: false });
    expect((await verifyAudit(k.db.pool)).ok).toBe(true);
  });
  it('holds no password, code, secret or token', async () => {
    const dump = JSON.stringify(await k.query('select * from admin_audit'));
    expect(dump).not.toContain(PASSWORD);
    expect(dump).not.toMatch(/otpauth|scrypt|eyJ/);
  });
});

describe('the command line', () => {
  const run = async (argv: string[], env: object = {}, answers: (string | null)[] = []) => {
    const lines: string[] = [];
    const exit = await runAdminCli(argv, { NODE_ENV: 'test', DATABASE_URL: k.db.url, ADMIN_SEAL_KEY: SEAL.toString('hex'), ADMIN_2FA: 'optional', SCRYPT_LOG_N: '10', ...env }, { print: (l) => lines.push(l), askHidden: async () => answers.shift() ?? null });
    return { exit, text: lines.join('\n') };
  };
  it('creates an operator who can log in, with a password that is asked for twice', async () => {
    const r = await run(['create', '--username', 'first.admin', '--role', 'superadmin', '--role', 'finance'], {}, [PASSWORD, PASSWORD]);
    expect(r.exit, r.text).toBe(0);
    expect(r.text).not.toContain(PASSWORD);
    expect((await k.admins.authenticate(await k.login('first.admin'))).roles).toEqual(['finance', 'superadmin']);
    expect(await run(['create', '--username', 'other.admin', '--role', 'viewer'], {}, [PASSWORD, 'something else!'])).toMatchObject({ exit: 1, text: expect.stringContaining('not the same') });
    expect(await run(['create', '--username', 'first.admin', '--role', 'viewer'], {}, [PASSWORD, PASSWORD])).toMatchObject({ exit: 1, text: expect.stringContaining('in use') });
  });
  it('takes the password from the environment, and shows the second factor once', async () => {
    const r = await run(['create', '--username', 'ci.admin', '--role', 'viewer', '--must-change-password'], { ADMIN_BOOTSTRAP_PASSWORD: PASSWORD, ADMIN_2FA: 'required' });
    expect(r.exit, r.text).toBe(0);
    expect(r.text).toMatch(/otpauth:\/\/totp\/.*secret=/);
    expect(r.text).toMatch(/[█▀▄]{5}/);
    expect((await k.admins.list()).find((a) => a.username === 'ci.admin')).toMatchObject({ twoFactor: true, mustChangePassword: true });
  });
  it.each([
    [['create', '--username', 'x.admin', '--role', 'viewer'], { ADMIN_BOOTSTRAP_PASSWORD: 'admin1234567' }, 1, 'first that anybody tries'], [['create', '--username', 'x.admin', '--role', 'viewer'], { ADMIN_BOOTSTRAP_PASSWORD: 'short' }, 1, 'at least 12'],
    [['create', '--username', 'x.admin', '--role', 'emperor'], { ADMIN_BOOTSTRAP_PASSWORD: PASSWORD }, 1, 'role'], [['create', '--username', 'x.admin', '--role', 'viewer'], {}, 1, 'ADMIN_BOOTSTRAP_PASSWORD'],
    [['create', '--username', 'x.admin', '--role', 'viewer'], { NODE_ENV: 'production', ADMIN_BOOTSTRAP_PASSWORD: PASSWORD }, 1, 'ADMIN_2FA'], [['create', '--username', 'x.admin', '--role', 'viewer'], { ADMIN_SEAL_KEY: '' }, 1, 'ADMIN_SEAL_KEY'],
    [['create', '--username', 'x.admin'], {}, 2, 'usage'], [[], {}, 2, 'usage'], [['create', '--password', 'x'], {}, 2, 'usage'], [['drop'], {}, 2, 'usage'],
  ])('%j with %j: exit %i', async (argv, env, exit, says) => {
    const r = await run(argv, env);
    expect(r.text).toContain(says);
    expect(r.exit).toBe(exit);
    expect((await k.admins.list()).some((a) => a.username === 'x.admin')).toBe(false);
  });
  it('does alone what takes two superadmins in the console, with a code for the operator, and is on record', async () => {
    const a = await k.admin(['viewer']);
    const token = await k.login(a.username);
    const r = await run(['set-roles', '--username', a.username, '--role', 'superadmin']);
    expect(r.exit, r.text).toBe(0);
    const code = /^([A-Z2-7]{4}-){7}[A-Z2-7]{4}$/m.exec(r.text)![0];
    await expect(k.admins.authenticate(token)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    await k.admins.activate({ username: a.username, code, password: PASSWORD }, { address: '10.0.0.1' });
    expect((await k.admins.authenticate(await k.login(a.username))).roles).toEqual(['superadmin']);
    const again = await run(['reset-credentials', '--username', a.username]);
    expect(again.text).toMatch(/([A-Z2-7]{4}-){7}/);
    await expect(k.login(a.username)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    const off = await k.admin(['finance']);
    await k.query(`update admins set status = 'disabled' where admin_id = $1`, [off.adminId]);
    expect(await run(['enable', '--username', off.username])).toMatchObject({ exit: 0, text: expect.not.stringContaining('code') });
    await expect(k.login(off.username)).resolves.toBeTypeOf('string');
    expect((await k.query(`select action from admin_audit where actor_name like 'cli:%' and target_id = any($1) order by seq`, [[a.adminId, off.adminId]])).map((x) => x.action)).toEqual(['admin_set_roles', 'admin_reset_credentials', 'admin_enable']);
    expect(await run(['enable', '--username', 'no.such.one'])).toMatchObject({ exit: 1, text: expect.stringContaining('unknown operator') });
    expect(await run(['set-roles', '--username', a.username, '--role', 'emperor'])).toMatchObject({ exit: 1 });
    for (const bad of [['enable'], ['set-roles', '--username', 'x.y'], ['enable', '--username', 'x.y', '--role', 'viewer'], ['reset-credentials', '--username', 'x.y', '--totp']]) expect((await run(bad)).exit, bad.join(' ')).toBe(2);
  });
  it('checks the audit trail', async () => { expect(await run(['verify-audit'])).toMatchObject({ exit: 0, text: expect.stringContaining('unbroken') }); expect(ADMIN_CLI_USAGE).toContain('verify-audit'); });
});

describe('configuration in production', () => {
  const env = {
    NODE_ENV: 'production', PORT: '0', DATABASE_URL: 'postgres://x', KAFKA_BROKERS: 'x:1', ...Object.fromEntries(['PLAYER', 'WALLET', 'LEDGER', 'RULES', 'RGS', 'CASHIER', 'GATEWAY_INTERNAL'].map((s) => [`${s}_URL`, 'http://x'])),
    ADMIN_JWT_KEY: 'x', ADMIN_SEAL_KEY: 'a1'.repeat(32), ALLOWED_ORIGINS: 'https://console.example.com',
  };
  const check = (o: object) => () => backofficeProcess.check!(readEnv({ ...COMMON_ENV, ...backofficeProcess.env }, { ...env, ...o }) as never);
  it.each([[{ ADMIN_2FA: 'optional' }, 'ADMIN_2FA'], [{ ALLOW_SELF_APPROVAL: 'true' }, 'ALLOW_SELF_APPROVAL'], [{ SCRYPT_LOG_N: '12' }, 'SCRYPT_LOG_N'], [{ ALLOWED_ORIGINS: 'http://console.example.com' }, 'https'], [{ ALLOWED_ORIGINS: '' }, 'ALLOWED_ORIGINS'], [{ ADJUSTMENT_CURRENCIES: '{"eur":{"autoApproveBelow":"1","dailyCapPerAdmin":"1"}}' }, 'ADJUSTMENT_CURRENCIES'], [{ ADJUSTMENT_CURRENCIES: '{"EUR":{"autoApproveBelow":"-1","dailyCapPerAdmin":"1"}}' }, 'ADJUSTMENT_CURRENCIES']])('%j does not start', (o, says) => { expect(check(o)).toThrow(says); });
  it('is fine otherwise, with two factors and without self-approval', () => {
    expect(check({})).not.toThrow();
    expect(readEnv({ ...COMMON_ENV, ...backofficeProcess.env }, env)).toMatchObject({ ADMIN_2FA: 'required', ALLOW_SELF_APPROVAL: false });
  });
});

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { totpCode } from '@gp/auth-kit';
import { withTx } from '@gp/db';
import { Kit } from '../test/kit';
import { ACTIVATION_MS, verifyAudit, type Activation, type AdminChange, type Admins, type Requests } from './index';

/** Production: two factors, and nobody approves what they have asked for. */
let k: Kit;
let admins: Admins;
let requests: Requests;
type Who = Awaited<ReturnType<Kit['me']>>;
const FROM = { address: '10.0.0.7' };
const NOTE = 'a reason that is long enough';
const PASSWORD = 'a password of their own';
const change = (who: Who, c: AdminChange, r = requests, key = k.key()) => r.changeAdmin(who.me, who.actor, c, NOTE, key);
const approve = (who: Who, id: string, r = requests) => r.approve(who.me, who.actor, id, null);
const secretOf = (uri: string) => new URL(uri).searchParams.get('secret')!;
const code = (secret: string) => totpCode(Buffer.from([...secret].map((x) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(x).toString(2).padStart(5, '0')).join('').match(/.{8}/g)!.map((b) => parseInt(b, 2))), Math.floor((Date.now() + k.skewMs) / 30_000));
const status = async (adminId: string) => (await k.query('select * from admins where admin_id = $1', [adminId]))[0];
const inTheWay = async () => { await k.query(`update admins set status = 'disabled' where admin_id in (select admin_id from admin_roles where role in ('superadmin', 'support'))`); };
/** What the operator does with the codes that they were given. */
const activate = async (username: string, given: string, password = PASSWORD, a = admins) => {
  const { otpauthUri } = await a.startActivation({ username, code: given }, FROM);
  const secret = otpauthUri && secretOf(otpauthUri);
  await a.activate({ username, code: given, password, ...(secret ? { totp: code(secret) } : {}) }, FROM);
  return secret;
};
beforeAll(async () => { k = await Kit.create('backoffice_operators'); admins = k.newAdmins({ twoFactor: 'required' }); requests = k.newRequests({ admins }); });
afterAll(async () => { expect((await verifyAudit(k.db.pool)).ok).toBe(true); await k.app.close(); await k.db.drop(); });

describe('one superadmin cannot get hold of accounts that move money', () => {
  it('neither by creating, promoting, resetting nor enabling one: every way ends in a request that somebody else decides', async () => {
    const [a, b] = [await k.me('superadmin'), await k.me('superadmin')];
    const finance = await k.admin(['finance']);
    const off = await k.admin(['finance', 'viewer']);
    await k.query(`update admins set status = 'disabled' where admin_id = $1`, [off.adminId]);
    // This one they may make alone, and know its password.
    const puppet = (await change(a, { type: 'create', username: 'the.puppet', roles: ['viewer'] })).credentials!;
    expect(puppet).toMatchObject({ part: 'whole' });
    await activate('the.puppet', puppet.activationCode);

    const before = await k.query('select admin_id, username, status, password_hash, totp_sealed from admins order by username');
    const tries: AdminChange[] = [
      { type: 'create', username: 'a.finance.one', roles: ['finance'] }, { type: 'create', username: 'a.finance.two', roles: ['viewer', 'finance'] }, { type: 'create', username: 'a.super', roles: ['superadmin'] },
      { type: 'reset_credentials', adminId: finance.adminId }, { type: 'enable', adminId: off.adminId }, { type: 'reset_credentials', adminId: off.adminId },
      { type: 'set_roles', adminId: puppet.adminId!, roles: ['viewer', 'finance'] }, { type: 'reset_credentials', adminId: b.me.adminId }, { type: 'set_roles', adminId: puppet.adminId!, roles: ['superadmin'] },
    ];
    for (const c of tries) {
      const label = JSON.stringify(c);
      const r = await change(a, c);
      expect(r.request, label).toMatchObject({ state: 'PENDING', kind: 'admin_change' });
      // No password and no second factor, only a half of a code that does nothing.
      expect(Object.keys(r.credentials ?? {}).filter((x) => !['adminId', 'username', 'activationCode', 'part', 'expiresAt'].includes(x)), label).toEqual([]);
      if (c.type === 'enable') expect(r.credentials).toBeNull(); else expect(r.credentials, label).toMatchObject({ part: 'first' });
      await expect(approve(a, r.request!.requestId), label).rejects.toMatchObject({ code: 'FORBIDDEN', detail: { reason: 'self_approval' } });
      if (r.credentials) {
        for (const code of [r.credentials.activationCode, r.credentials.activationCode.repeat(2)]) {
          await expect(admins.startActivation({ username: r.credentials.username, code }, FROM), label).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
          await expect(admins.activate({ username: r.credentials.username, code, password: PASSWORD, totp: '000000' }, FROM), label).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
        }
        await expect(admins.login({ username: r.credentials.username, password: r.credentials.activationCode }, FROM), label).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
        await k.query('delete from auth_throttle');
      }
    }
    expect(await k.query('select admin_id, username, status, password_hash, totp_sealed from admins order by username')).toEqual(before);
    expect(await k.query('select 1 from requests where kind = $1', ['adjustment'])).toEqual([]);
    // The half and its hash are not to be read either.
    expect(JSON.stringify(await requests.list({ limit: 200 }))).not.toMatch(/activation|first/);
  });
  it('also not when the other one approves in good faith: neither of them has the whole code, and an account that they know is set up again', async () => {
    const [a, b] = [await k.me('superadmin'), await k.me('superadmin')];
    const mine = (await change(a, { type: 'create', username: 'known.to.a', roles: ['viewer'] })).credentials!;
    const secret = (await activate('known.to.a', mine.activationCode))!;
    k.skewMs += 60_000;
    const { token } = await admins.login({ username: 'known.to.a', password: PASSWORD, code: code(secret) }, FROM);

    const asked = await change(a, { type: 'set_roles', adminId: mine.adminId!, roles: ['finance'] });
    const done = await approve(b, asked.request!.requestId);
    expect(done).toMatchObject({ request: { state: 'EXECUTED', selfApproved: false }, credentials: { part: 'second', username: 'known.to.a' } });
    await expect(admins.authenticate(token)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    k.skewMs += 60_000;
    await expect(admins.login({ username: 'known.to.a', password: PASSWORD, code: code(secret) }, FROM)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    for (const half of [asked.credentials!.activationCode, done.credentials!.activationCode]) await expect(admins.startActivation({ username: 'known.to.a', code: half }, FROM)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    // Both together, in the hands of the operator.
    await activate('known.to.a', `${asked.credentials!.activationCode} ${done.credentials!.activationCode.toLowerCase()}`);
    expect((await admins.list()).find((x) => x.username === 'known.to.a')).toMatchObject({ roles: ['finance'], twoFactor: true, awaitingActivation: false, mustChangePassword: false });
  });
  it('nobody approves rights for themselves, but may agree to a new login or to be disabled', async () => {
    const [a, b] = [await k.me('superadmin'), await k.me('superadmin')];
    const grant = await change(a, { type: 'set_roles', adminId: b.me.adminId, roles: ['superadmin', 'finance'] });
    await expect(approve(b, grant.request!.requestId)).rejects.toMatchObject({ code: 'FORBIDDEN', detail: { reason: 'own_account' } });
    expect(await requests.get(grant.request!.requestId)).toMatchObject({ state: 'PENDING' });
    const reset = await change(a, { type: 'reset_credentials', adminId: b.me.adminId });
    expect((await approve(b, reset.request!.requestId)).credentials).toMatchObject({ part: 'second' });
    await expect(admins.authenticate(b.token)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  });
  it('what counts are the rights of a role and not its name; taking rights away needs nobody else', async () => {
    const a = await k.me('superadmin');
    const risk = await k.admin(['risk']);
    const roles = await k.admin(['finance', 'viewer']);
    expect((await change(a, { type: 'reset_credentials', adminId: risk.adminId })).request).toBeNull();
    for (const permission of ['refund.create', 'adjustment.create', 'admin.manage', 'admin.approve']) {
      await k.query(`insert into role_permissions values ('risk', $1)`, [permission]);
      try { expect((await change(a, { type: 'reset_credentials', adminId: risk.adminId })).request, permission).toMatchObject({ state: 'PENDING' }); } finally { await k.query(`delete from role_permissions where role = 'risk' and permission = $1`, [permission]); }
    }
    // Nothing that moves money is new here.
    expect(await change(a, { type: 'set_roles', adminId: roles.adminId, roles: ['finance', 'support'] })).toEqual({ request: null, credentials: null });
    expect(await change(a, { type: 'disable', adminId: roles.adminId })).toEqual({ request: null, credentials: null });
    expect((await status(roles.adminId)).password_hash).not.toBeNull();
  });
  it('a request is refused when what it does has changed since it was made', async () => {
    const [a, b] = [await k.me('superadmin'), await k.me('superadmin')];
    const x = await k.admin(['superadmin']);
    const asked = await change(a, { type: 'set_roles', adminId: x.adminId, roles: ['superadmin', 'viewer'] }); // gives nothing new now
    expect(asked).toMatchObject({ request: { state: 'PENDING' }, credentials: null });
    await k.query(`delete from admin_roles where admin_id = $1`, [x.adminId]);
    await k.query(`insert into admin_roles values ($1, 'viewer')`, [x.adminId]);
    await expect(approve(b, asked.request!.requestId)).rejects.toMatchObject({ code: 'INVALID_STATE', detail: { reason: 'changed' } });
  });
});

describe('with one superadmin', () => {
  it('production refuses what needs two and points to the command line; the rest goes on', async () => {
    await inTheWay();
    const a = await k.me('superadmin');
    const f = await k.admin(['finance']);
    const viewer = await k.admin(['viewer']);
    // Another one who has not set up their login yet, or whom somebody has disabled, can decide nothing.
    const other = await k.admin(['superadmin']);
    await k.query(`update admins set password_hash = null, activation_hash = 'x', activation_expires_at = now() + interval '1 day' where admin_id = $1`, [other.adminId]);
    for (const c of [{ type: 'create', username: 'x.finance', roles: ['finance'] }, { type: 'create', username: 'x.super', roles: ['superadmin'] }, { type: 'reset_credentials', adminId: f.adminId }, { type: 'enable', adminId: f.adminId }, { type: 'set_roles', adminId: viewer.adminId, roles: ['finance'] }] as AdminChange[]) {
      await expect(change(a, c), JSON.stringify(c)).rejects.toMatchObject({ code: 'INVALID_STATE', detail: { reason: 'second_superadmin_required' } });
    }
    expect((await change(a, { type: 'create', username: 'x.support', roles: ['support'] })).credentials).toMatchObject({ part: 'whole' });
    expect(await change(a, { type: 'disable', adminId: f.adminId })).toEqual({ request: null, credentials: null });
    // A second one who would have to approve their own rights does not count.
    const b = await k.me('superadmin');
    await expect(change(a, { type: 'set_roles', adminId: b.me.adminId, roles: ['superadmin', 'finance'] })).rejects.toMatchObject({ detail: { reason: 'second_superadmin_required' } });
  });
  it('the last superadmin who can log in stays, even if one who cannot is still on the list', async () => {
    await inTheWay();
    const [a, b] = [await k.me('superadmin'), await k.me('superadmin')];
    await k.query(`update admins set password_hash = null, activation_hash = 'x', activation_expires_at = now() where admin_id = $1`, [b.me.adminId]);
    for (const c of [{ type: 'disable', adminId: a.me.adminId }, { type: 'reset_credentials', adminId: a.me.adminId }, { type: 'set_roles', adminId: a.me.adminId, roles: ['viewer'] }] as AdminChange[]) {
      await expect(withTx(k.db.pool, (x) => admins.examine(x, b.me, c)), c.type).rejects.toMatchObject({ detail: { reason: 'last_superadmin' } });
    }
  });
  it('development goes on alone, and the trail says so', async () => {
    await inTheWay();
    const a = await k.me('superadmin');
    const dev = k.newRequests({ allowSelfApproval: true });
    const r = await change(a, { type: 'create', username: 'dev.finance', roles: ['finance'] }, dev);
    expect(r).toMatchObject({ request: null, credentials: { part: 'whole' } });
    await activate('dev.finance', r.credentials!.activationCode, PASSWORD, k.admins);
    await expect(k.login('dev.finance', PASSWORD)).resolves.toBeTypeOf('string');
    // With two of them it waits, and may be approved by its maker: that is marked too.
    await k.me('superadmin');
    const asked = await change(a, { type: 'create', username: 'dev.finance.two', roles: ['finance'] }, dev);
    const own = await approve(a, asked.request!.requestId, dev);
    expect(own).toMatchObject({ request: { selfApproved: true }, credentials: { part: 'second' } });
    const plain = await change(a, { type: 'create', username: 'dev.viewer', roles: ['viewer'] }, dev);
    const detail = async (id: string) => (await k.query(`select detail from admin_audit where target_id = $1 and action = 'admin_created'`, [id]))[0].detail;
    expect(await detail(r.credentials!.adminId!)).toMatchObject({ withoutSecondPerson: true });
    expect(await detail(own.credentials!.adminId!)).toMatchObject({ withoutSecondPerson: true });
    expect(await detail(plain.credentials!.adminId!)).not.toHaveProperty('withoutSecondPerson');
  });
});

describe('the first login', () => {
  const fresh = async (username: string, roles = ['viewer']) => { await inTheWay(); return (await change(await k.me('superadmin'), { type: 'create', username, roles })).credentials! as Activation; };
  it('nothing works before it; then the operator alone knows the password and the second factor', async () => {
    const c = await fresh('first.login');
    expect(c.activationCode).toMatch(/^[A-Z2-7]{4}(-[A-Z2-7]{4}){7}$/);
    expect(await status(c.adminId!)).toMatchObject({ password_hash: null, totp_sealed: null });
    expect(JSON.stringify(await k.query('select * from admins')) + JSON.stringify(await k.query('select * from admin_audit')) + JSON.stringify(await k.query('select * from requests'))).not.toContain(c.activationCode);
    await expect(admins.login({ username: c.username, password: c.activationCode }, FROM)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    await expect(admins.activate({ username: c.username, code: c.activationCode, password: PASSWORD, totp: '123456' }, FROM)).rejects.toMatchObject({ detail: { reason: 'activation_not_started' } });
    const one = await admins.startActivation({ username: 'FIRST.login', code: c.activationCode }, FROM);
    expect(await admins.startActivation({ username: c.username, code: c.activationCode }, FROM)).toEqual(one); // a page that is loaded again
    const secret = secretOf(one.otpauthUri!);
    const go = (o: object) => admins.activate({ username: c.username, code: c.activationCode, password: PASSWORD, totp: code(secret), ...o }, FROM);
    await expect(go({ totp: '000000' })).rejects.toMatchObject({ code: 'VALIDATION', detail: { reason: 'totp' } });
    await expect(go({ totp: undefined })).rejects.toMatchObject({ detail: { reason: 'totp' } });
    await expect(go({ password: 'short' })).rejects.toMatchObject({ code: 'VALIDATION' });
    expect((await status(c.adminId!)).password_hash).toBeNull();
    const both = await Promise.allSettled([go({}), go({ password: 'another password entirely' })]);
    expect(both.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    await expect(go({})).rejects.toMatchObject({ code: 'UNAUTHENTICATED' }); // once
    await expect(admins.startActivation({ username: c.username, code: c.activationCode }, FROM)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    expect(await status(c.adminId!)).toMatchObject({ activation_hash: null, activation_totp_sealed: null, must_change_password: false });
    expect(await k.auditOf(c.adminId!)).toEqual(expect.arrayContaining(['admin_created', 'login_failed', 'admin_activated']));
    expect(JSON.stringify(await k.query('select * from admin_audit'))).not.toContain(secret);
  });
  it('is done once, also without a second factor and at the same moment', async () => {
    const c = await fresh('both.at.once');
    const r = await Promise.allSettled(['the first password here', 'the other password here'].map((password) => k.admins.activate({ username: c.username, code: c.activationCode, password }, FROM)));
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
  });
  it('is refused after its time, for a disabled account and after five guesses, and says the same each time', async () => {
    const [late, off, guessed] = [await fresh('too.late'), await fresh('is.off'), await fresh('is.guessed')];
    await k.query(`update admins set status = 'disabled' where admin_id = $1`, [off.adminId]);
    const start = (username: string, code: string) => admins.startActivation({ username, code }, FROM);
    const no = await start('no.such.name', late.activationCode).catch((e) => e);
    expect(no).toMatchObject({ code: 'UNAUTHENTICATED' });
    expect((await start(off.username, off.activationCode).catch((e) => e)).message).toBe(no.message);
    k.skewMs += ACTIVATION_MS - 60_000;
    await start(late.username, late.activationCode);
    k.skewMs += 61_000;
    expect((await start(late.username, late.activationCode).catch((e) => e)).message).toBe(no.message);
    await k.query('delete from auth_throttle');
    for (let i = 0; i < 5; i++) await expect(start(guessed.username, 'AAAA')).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    await expect(start(guessed.username, guessed.activationCode)).rejects.toMatchObject({ code: 'RATE_LIMITED' });
    expect((await k.query(`select actor_name from admin_audit where action = 'activation_failed' and actor_name = 'no.such.name'`))).toEqual([]);
    await k.query('delete from auth_throttle');
  });
  it('over the API: public, strict, and without the secret in an answer to anybody else', async () => {
    const c = await fresh('over.api');
    const app = k.newApp({ twoFactor: 'required' }, requests, admins);
    const post = (path: string, body: object) => k.request('POST', `/v1/auth/activation${path}`, { app, body });
    expect((await post('', { username: c.username, code: c.activationCode, extra: 1 })).status).toBe(400);
    const s = await post('', { username: c.username, code: c.activationCode });
    expect(s).toMatchObject({ status: 200, body: { username: 'over.api', otpauthUri: expect.stringContaining('otpauth://') } });
    expect((await post('/complete', { username: c.username, code: c.activationCode, password: PASSWORD, totp: code(secretOf(s.body.otpauthUri)) })).status).toBe(200);
    await app.close();
  });
});

it('a change that is made at once is made once for each key', async () => {
  const a = await k.me('superadmin');
  const key = k.key();
  const c: AdminChange = { type: 'create', username: 'only.once', roles: ['viewer'] };
  const all = await Promise.all([1, 2, 3].map(() => change(a, c, requests, key)));
  expect(all.filter((r) => r.credentials)).toHaveLength(1); // the code is in the first answer only
  expect(await change(a, c, requests, key)).toMatchObject({ request: { state: 'EXECUTED' }, credentials: null });
  await expect(change(a, { ...c, username: 'other.name' }, requests, key)).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
  const reset: AdminChange = { type: 'reset_credentials', adminId: all.find((r) => r.credentials)!.credentials!.adminId! };
  const second = k.key();
  await change(a, reset, requests, second);
  const { activation_hash } = await status(reset.adminId);
  await change(a, reset, requests, second);
  expect((await status(reset.adminId)).activation_hash).toBe(activation_hash);
});

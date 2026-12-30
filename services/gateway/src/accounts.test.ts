import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PassThrough } from 'node:stream';
import { JwtIssuer, PasswordHasher } from '@gp/auth-kit';
import { generateServiceKey } from '@gp/http-kit';
import { loggerOptions } from '@gp/service-kit';
import { KEY, Kit, ORIGIN } from '../test/kit';
import { maskEmail, readCookie } from './index';

let k: Kit;
beforeAll(async () => { k = await Kit.create('gateway_accounts'); });
afterAll(async () => { await k.app.close(); await k.db.drop(); });
const PASSWORD = 'a long enough password';

describe('registration', () => {
  it('creates account, player and session', async () => {
    const r = await k.register();
    expect(k.players.byRef.size).toBeGreaterThan(0);
    expect((await k.request('GET', '/v1/auth/sessions', { token: r.token })).body.sessions).toEqual([expect.objectContaining({ current: true })]);
    expect((await k.login(r.username)).body.playerId).toBe(r.playerId);
    expect((await k.login(`${r.username.toUpperCase()}@example.com`)).body.playerId).toBe(r.playerId);
  });
  it.each([
    [{ username: 'ab' }, 'username'], [{ username: 'a b c' }, 'username'], [{ username: 'x'.repeat(31) }, 'username'], [{ username: 'a@b.example' }, 'username'], [{ email: 'nobody' }, 'email'], [{ email: 'a@b' }, 'email'], [{ email: 'a b@c.de' }, 'email'],
    [{ password: 'short' }, 'too_short'], [{ password: 'password1234' }, 'too_common'], [{ jurisdiction: 'US' }, 'jurisdiction'],
  ])('refuses %j', async (change, reason) => {
    const r = await k.request('POST', '/v1/auth/register', { body: { username: 'somebody', email: 'some@example.com', password: PASSWORD, ageConfirmed: true, ...change } });
    expect(r).toMatchObject({ status: 400, body: { error: { detail: { reason } } } });
  });
  it('needs the confirmation of age, and takes no other field: nobody chooses a player id, a level or a status', async () => {
    const body = { username: 'somebody', email: 'some@example.com', password: PASSWORD, ageConfirmed: true };
    for (const bad of [{ ...body, ageConfirmed: false }, { ...body, ageConfirmed: undefined }, { ...body, playerId: 'x' }, { ...body, kycLevel: 5 }]) expect((await k.request('POST', '/v1/auth/register', { body: bad })).status).toBe(400);
  });
  it('one account per name and per address, however it is written, also at the same time', async () => {
    const r = await k.register();
    for (const o of [{ username: r.username.toUpperCase() }, { email: `${r.username.toUpperCase()}@EXAMPLE.com` }]) {
      expect(await k.request('POST', '/v1/auth/register', { body: { username: k.name(), email: `${k.name()}@example.com`, password: PASSWORD, ageConfirmed: true, ...o } })).toMatchObject({ status: 409, body: { error: { detail: { reason: 'account_exists' } } } });
    }
    const same = { username: k.name(), email: 'same@example.com', password: PASSWORD, ageConfirmed: true };
    const all = await Promise.all(Array.from({ length: 8 }, () => k.request('POST', '/v1/auth/register', { body: same })));
    expect(all.map((x) => x.status).sort()).toEqual([201, ...Array(7).fill(409)]);
  });
  it.each(['before', 'after'] as const)('interrupted %s the player was created: the next login finishes it, with one player', async (at) => {
    const username = k.name();
    const before = k.players.byRef.size;
    k.players.failNext = [at];
    expect((await k.request('POST', '/v1/auth/register', { body: { username, email: `${username}@example.com`, password: PASSWORD, ageConfirmed: true } })).status).toBe(503);
    k.players.failNext = ['before'];
    expect((await k.login(username)).status).toBe(503);
    const a = await k.login(username);
    const b = await k.login(username);
    expect([a.status, a.body.playerId]).toEqual([200, b.body.playerId]);
    expect(k.players.byRef.size).toBe(before + 1);
  });
});

describe('guessing passwords', () => {
  it('nobody can tell an unknown name from a wrong password', async () => {
    const { username } = await k.register();
    const wrong = await k.login(username, 'wrong password here');
    const unknown = await k.login('nobody.at.all', 'wrong password here');
    expect(wrong.status).toBe(401);
    expect(unknown.body).toEqual(wrong.body);
    expect(unknown.status).toBe(401);
    let work = 0;
    const counting = new (class extends PasswordHasher { protected override derive(...a: Parameters<PasswordHasher['derive']>) { work++; return super.derive(...a); } })({ logN: 10 });
    const accounts = k.newAccounts({ hasher: counting });
    await expect(accounts.login('nobody.at.all.either', 'x', { addressKey: 'a', device: 'd' })).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
    expect(work).toBe(1);
  });
  it('the outcome of each login is told for the counters', async () => {
    const seen: unknown[][] = [];
    const app = k.newApp({ onLogin: (...x) => seen.push(x) });
    const { username, playerId } = await k.register();
    const go = (password: string) => k.request('POST', '/v1/auth/login', { app, body: { identifier: username, password } });
    await go(PASSWORD);
    for (let i = 0; i < 6; i++) await go('wrong password here');
    k.skewMs += 3_600_000;
    const [ref, player] = [...k.players.byRef].find(([, p]) => p.id === playerId)!;
    k.players.byRef.delete(ref); // the player service does not know them
    await go(PASSWORD);
    k.players.byRef.set(ref, { ...player, status: 'blocked' });
    await go(PASSWORD);
    await k.request('POST', '/v1/auth/login', { app, body: {} }); // not a login at all
    expect(seen.map((x) => x[0])).toEqual(['ok', ...Array(5).fill('wrong'), 'throttled', 'error', 'closed']);
    expect(seen.every((x) => x.length === 1)).toBe(true);
    await app.close();
  });
  it('user name and e-mail address have one count of attempts together', async () => {
    const { username } = await k.register();
    const row = async () => (await k.login(username)).status;
    const email = (await k.db.pool.query('select email from accounts where username = $1', [username])).rows[0].email as string;
    for (let i = 0; i < 5; i++) expect((await k.login(i % 2 ? email.toUpperCase() : username, 'wrong password here')).status, String(i)).toBe(401);
    for (const name of [username, email]) expect((await k.login(name)).status).toBe(429);
    k.skewMs += 61_000;
    expect(await row()).toBe(200); // and a success ends the count for both
    for (let i = 0; i < 4; i++) expect((await k.login(email, 'wrong password here')).status).toBe(401);
    expect(await row()).toBe(200);
  });
  it('a hundred guesses at once are not more than five, for names that exist and names that do not', async () => {
    const { username } = await k.register();
    for (const name of [username, 'no.such.player']) {
      const all = await Promise.all(Array.from({ length: 100 }, (_, i) => k.login(name, `guess number ${i} of many`)));
      expect([all.filter((r) => r.status === 401).length, all.filter((r) => r.status === 429).length], name).toEqual([5, 95]);
      expect(all.find((r) => r.status === 429)!.headers['retry-after']).toMatch(/^\d+$/);
    }
    expect((await k.login(username)).status).toBe(429); // the right password does not help either
    k.skewMs += 61_000;
    expect((await k.login(username)).status).toBe(200);
    expect((await k.login(username)).status).toBe(200);
  });
  it('one address cannot try many names', async () => {
    await k.db.pool.query('delete from auth_throttle');
    const accounts = k.newAccounts({ freeAddressAttempts: 10 });
    const app = k.newApp({}, accounts);
    const r = [];
    for (let i = 0; i < 12; i++) r.push((await k.login(`victim-${i}`, 'wrong password here', app)).status);
    expect(r).toEqual([...Array(10).fill(401), 429, 429]);
    await app.close();
    await k.db.pool.query('delete from auth_throttle');
  });
});

describe('access tokens', () => {
  it('open the API until they expire, are changed, or the session ends', async () => {
    const r = await k.register();
    const get = (token?: string) => k.request('GET', '/v1/auth/sessions', token ? { token } : {});
    expect((await get(r.token)).status).toBe(200);
    expect((await get()).status).toBe(401);
    expect((await get(`${r.token.slice(0, -3)}abc`)).status).toBe(401);
    k.skewMs += 601_000;
    expect((await get(r.token)).status).toBe(401);
  });
  it('one of the back office, of another key, or for a session that does not belong to the player is refused', async () => {
    const r = await k.register();
    const other = await k.register();
    const sid = JSON.parse(Buffer.from(r.token.split('.')[1]!, 'base64url').toString()).sid;
    const sign = async (o: object, claims = { sub: r.playerId, sid }) => (await new JwtIssuer({ privateKey: KEY, issuer: 'gp-gateway', audience: 'gp-player', ttlMs: 600_000, now: () => Date.now() + k.skewMs, ...o }).sign(claims)).token;
    const status = async (token: string) => (await k.request('GET', '/v1/auth/sessions', { token })).status;
    expect(await status(await sign({}))).toBe(200);
    expect(await status(await sign({ audience: 'gp-admin' }))).toBe(401);
    expect(await status(await sign({ issuer: 'gp-backoffice' }))).toBe(401);
    expect(await status(await sign({ privateKey: generateServiceKey().privateKey }))).toBe(401);
    expect(await status(await sign({}, { sub: other.playerId, sid }))).toBe(401);
    expect(await status(await sign({}, { sub: r.playerId, sid: 'not-a-session' }))).toBe(401);
  });
  it('are worthless at once after logout', async () => {
    const r = await k.register();
    const out = await k.request('POST', '/v1/auth/logout', { token: r.token });
    expect(out.cookie).toContain('gp_refresh=;');
    expect((await k.request('GET', '/v1/auth/sessions', { token: r.token })).status).toBe(401);
    expect((await k.refresh(r.refresh)).status).toBe(401);
  });
});

describe('refresh tokens', () => {
  it('live in a cookie that scripts and other sites cannot use, never in an answer', async () => {
    const { username } = await k.register();
    const r = await k.login(username);
    expect(r.cookie).toMatch(/^__Secure-gp_refresh=[\w-]{43}; Path=\/v1\/auth; Expires=[^;]+; HttpOnly; SameSite=Strict; Secure$/);
    expect(Object.keys(r.body).sort()).toEqual(['accessToken', 'expiresAt', 'playerId']);
    const dump = JSON.stringify([await k.db.pool.query('select * from refresh_tokens').then((x) => x.rows), await k.db.pool.query('select * from sessions').then((x) => x.rows)]);
    expect(dump).not.toContain(r.refresh);
  });
  it('are good once; the second use ends the session for everybody who holds a part of it', async () => {
    const r = await k.register();
    const a = await k.refresh(r.refresh);
    expect(a.status).toBe(200);
    const b = await k.refresh(a.refresh);
    expect(b.status).toBe(200);
    expect((await k.refresh(a.refresh)).status).toBe(401); // a copy
    expect((await k.refresh(b.refresh)).status).toBe(401);
    expect((await k.request('GET', '/v1/auth/sessions', { token: b.body.accessToken })).status).toBe(401);
    expect((await k.db.pool.query(`select revoke_reason from sessions where revoke_reason = 'refresh_reuse'`)).rowCount).toBe(1);
    expect((await k.login(r.username)).status).toBe(200); // the player just logs in again
  });
  it('two uses at the same time are one too many', async () => {
    const r = await k.register();
    const all = await Promise.all([1, 2, 3, 4].map(() => k.refresh(r.refresh)));
    expect(all.filter((x) => x.status === 200)).toHaveLength(1);
    expect((await k.refresh(all.find((x) => x.status === 200)!.refresh)).status).toBe(401);
  });
  it('are refused from other sites, from nowhere, and without or with a wrong cookie', async () => {
    const r = await k.register();
    expect((await k.refresh(r.refresh, { origin: 'https://evil.example' })).status).toBe(403);
    expect((await k.refresh(r.refresh, {})).status).toBe(403);
    expect((await k.refresh(undefined)).status).toBe(401);
    expect((await k.refresh('x'.repeat(43))).status).toBe(401);
    expect((await k.refresh(r.refresh)).status).toBe(200); // none of that used it up
  });
  it('end after two weeks without use, and the session after thirty days whatever happens', async () => {
    const DAY = 86_400_000;
    const idle = await k.register();
    const busy = await k.register();
    let token = busy.refresh;
    const step = async (days: number) => { k.skewMs += days * DAY; const r = await k.refresh(token); token = r.refresh!; return r.status; };
    expect(await step(13)).toBe(200);
    expect(await step(2)).toBe(200);
    expect((await k.refresh(idle.refresh)).status).toBe(401);
    expect(await step(13)).toBe(200);
    expect(await step(3)).toBe(401);
  });
  it('a cookie is read exactly', () => {
    expect(readCookie('a=1; gp_refresh=x=y; b=2', 'gp_refresh')).toBe('x=y');
    expect(readCookie('xgp_refresh=1', 'gp_refresh')).toBeUndefined();
    expect(readCookie(undefined, 'gp_refresh')).toBeUndefined();
  });
});

describe('sessions and password', () => {
  it('a player sees and ends own sessions, and nobody else\'s', async () => {
    const a = await k.register();
    const phone = await k.login(a.username);
    const b = await k.register();
    const list = async (token: string) => (await k.request('GET', '/v1/auth/sessions', { token })).body.sessions as { sessionId: string; current: boolean }[];
    const other = (await list(a.token)).find((s) => !s.current)!;
    expect((await k.request('DELETE', `/v1/auth/sessions/${other.sessionId}`, { token: b.token })).status).toBe(404);
    expect((await k.request('GET', '/v1/auth/sessions', { token: phone.body.accessToken })).status).toBe(200);
    expect((await k.request('DELETE', `/v1/auth/sessions/${other.sessionId}`, { token: a.token })).status).toBe(200);
    expect((await k.request('GET', '/v1/auth/sessions', { token: phone.body.accessToken })).status).toBe(401);
    expect(await list(a.token)).toHaveLength(1);
  });
  it('keeps at most ten', async () => {
    const a = await k.register();
    for (let i = 0; i < 11; i++) expect((await k.login(a.username)).status).toBe(200);
    expect((await k.request('GET', '/v1/auth/sessions', { token: a.token })).status).toBe(401);
    expect((await k.db.pool.query(`select count(*)::int as n from sessions s join accounts a using (account_id) where a.player_id = $1 and revoked_at is null`, [a.playerId])).rows[0].n).toBe(10);
  });
  it('a new password needs the old one and ends every other session', async () => {
    const a = await k.register();
    const phone = await k.login(a.username);
    const change = (currentPassword: string, newPassword: string) => k.request('POST', '/v1/auth/password', { token: a.token, body: { currentPassword, newPassword } });
    expect((await change('not the password', 'another good password')).status).toBe(401);
    expect((await change(PASSWORD, 'short')).status).toBe(400);
    expect((await change(PASSWORD, 'another good password')).status).toBe(200);
    expect((await k.request('GET', '/v1/auth/sessions', { token: phone.body.accessToken })).status).toBe(401);
    expect((await k.request('GET', '/v1/auth/sessions', { token: a.token })).status).toBe(200);
    expect((await k.login(a.username)).status).toBe(401);
    expect((await k.login(a.username, 'another good password')).status).toBe(200);
  });
  it('a closed account cannot log in, and is told so only with the right password', async () => {
    const a = await k.register();
    [...k.players.byRef.values()].find((p) => p.id === a.playerId)!.status = 'blocked';
    expect(await k.login(a.username)).toMatchObject({ status: 403, body: { error: { detail: { reason: 'account_closed' } } } });
    expect((await k.login(a.username, 'wrong password here')).status).toBe(401);
    [...k.players.byRef.values()].find((p) => p.id === a.playerId)!.status = 'self_excluded';
    expect((await k.login(a.username)).status).toBe(200);
  });
});

it('no password, token or e-mail address reaches the log', async () => {
  const lines: string[] = [];
  const stream = new PassThrough();
  stream.on('data', (d) => lines.push(String(d)));
  const app = k.newApp({}, k.accounts, { logger: loggerOptions('gateway', 'debug', stream) as never });
  const username = k.name();
  const body = { username, email: `${username}@example.com`, password: 'SECRET-a-long-password', ageConfirmed: true };
  const r = await k.request('POST', '/v1/auth/register', { body, app });
  await k.request('POST', '/v1/auth/login', { body: { identifier: username, password: 'SECRET-wrong-password' }, app });
  await k.request('GET', '/v1/me?token=SECRET', { token: r.body.accessToken, app });
  await k.request('POST', '/v1/auth/refresh', { headers: { origin: ORIGIN, cookie: `__Secure-gp_refresh=${r.refresh}` }, app });
  expect(lines.length).toBeGreaterThan(6);
  for (const secret of ['SECRET', r.refresh!, r.body.accessToken, body.email]) expect(lines.join('')).not.toContain(secret);
  await app.close();
});

it('the search of the back office finds names and shows addresses only in part', async () => {
  const a = await k.register();
  expect(await k.accounts.search(a.username.toUpperCase())).toContainEqual(expect.objectContaining({ playerId: a.playerId, username: a.username, email: 'p***@example.com' }));
  expect((await k.accounts.search(`${a.username}@example.com`)).map((x) => x.playerId)).toEqual([a.playerId]);
  expect(await k.accounts.search('%')).toEqual([]);
  expect(maskEmail('jo@x.org')).toBe('j***@x.org');
});

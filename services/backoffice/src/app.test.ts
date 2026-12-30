import { randomUUID } from 'node:crypto';
import { PassThrough } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loggerOptions } from '@gp/service-kit';
import { Kit, ORIGIN, PASSWORD } from '../test/kit';

let k: Kit;
const ROLES = ['superadmin', 'finance', 'risk', 'support', 'viewer'] as const;
type Role = (typeof ROLES)[number];
const people = {} as Record<Role, Awaited<ReturnType<Kit['me']>>>;
let player: string;
beforeAll(async () => { k = await Kit.create('backoffice_app'); for (const r of ROLES) people[r] = await k.me(r); player = k.player(); });
afterAll(async () => { await k.app.close(); await k.db.drop(); });

const NOTE = 'a note that is long enough';
const all: Role[] = [...ROLES];
const none = () => ({});
/** Who may do what, written out by hand: a change of roles or routes must be made here too. */
const MATRIX: [method: 'GET' | 'POST' | 'PUT', route: string, allowed: Role[], body?: () => object][] = [
  ['GET', '/v1/me', all], ['GET', '/v1/config', all], ['POST', '/v1/auth/renew', all, none], ['POST', '/v1/auth/password', all, () => ({ currentPassword: 'x', newPassword: 'y' })],
  ['GET', '/v1/players?q=some', all], ['GET', '/v1/players/:player', all],
  ['PUT', '/v1/players/:player/status', ['risk', 'support'], () => ({ status: 'active', reason: 'a reason of the test' })],
  ['PUT', '/v1/players/:player/limits', ['support'], () => ({ currency: 'DEMO', kind: 'loss', period: 'day', amount: '5', reason: 'a reason of the test' })],
  ['POST', '/v1/players/:player/adjustments', ['finance'], () => ({ currency: 'DEMO', amount: '5', direction: 'credit', reasonCode: 'goodwill', note: NOTE, idempotencyKey: k.key() })],
  ['POST', '/v1/players/:player/deposits/d/refund', ['finance'], () => ({ note: NOTE, idempotencyKey: k.key() })],
  ['GET', '/v1/requests', ['superadmin', 'finance', 'risk', 'viewer']], ['GET', '/v1/requests/:request', ['superadmin', 'finance', 'risk', 'viewer']],
  ['POST', '/v1/requests/:request/approve', ['finance'], none], ['POST', '/v1/requests/:request/reject', ['finance'], () => ({ note: NOTE })],
  ['GET', '/v1/admins', ['superadmin']], ['POST', '/v1/admins', ['superadmin'], () => ({ username: k.name(), roles: ['viewer'], note: NOTE, idempotencyKey: k.key() })],
  ['PUT', '/v1/admins/:admin/roles', ['superadmin'], () => ({ roles: ['viewer'], note: NOTE, idempotencyKey: k.key() })],
  ...(['disable', 'enable', 'reset-credentials'] as const).map((x) => ['POST', `/v1/admins/:admin/${x}`, ['superadmin'], () => ({ note: NOTE, idempotencyKey: k.key() })] as ['POST', string, Role[], () => object]),
  ['GET', '/v1/audit', ['superadmin', 'risk']], ['GET', '/v1/audit/verify', ['superadmin', 'risk']],
  ['POST', '/v1/auth/logout', all, none],
];
const PUBLIC = ['POST /v1/auth/login', 'POST /v1/auth/activation', 'POST /v1/auth/activation/complete'];

describe('who may do what', () => {
  it.each(MATRIX.map(([m, r, a, b]) => ({ name: `${m} ${r}`, m, r, a, b })))('$name', async ({ m, r, a, b }) => {
    for (const role of ROLES) {
      let url = r.replace(':player', player);
      // Something of its own to decide or to change, so that the one before does not get in the way.
      if (r.includes(':request')) {
        const maker = await k.me('finance');
        url = url.replace(':request', (await k.requests.adjust(maker.me, maker.actor, k.adjustment(player, { amount: 5_000n }))).requestId);
      }
      if (r.includes(':admin')) url = url.replace(':admin', (await k.admin(['viewer'])).adminId);
      const token = r.startsWith('/v1/auth/') ? (await k.me(role)).token : people[role].token;
      const res = await k.request(m, url, { token, ...(b ? { body: b() } : {}) });
      if (a.includes(role)) expect(res.status, `${role}: ${JSON.stringify(res.body)}`).toBeLessThan(r === '/v1/auth/password' ? 402 : 300);
      else expect(res, role).toMatchObject({ status: 403, body: { error: { code: 'FORBIDDEN', detail: { reason: 'permission' } } } });
    }
    expect((await k.request(m, r.replace(/:\w+/g, 'x'), b ? { body: b() } : {})).status).toBe(401);
    expect((await k.request(m, r.replace(/:\w+/g, 'x'), { token: 'nonsense', ...(b ? { body: b() } : {}) })).status).toBe(401);
  });
  it('the table names every route there is', () => {
    const found: string[] = [];
    const stack: string[] = [];
    for (const line of k.app.printRoutes({ commonPrefix: false }).split('\n')) {
      const m = /^((?:[│ ] {3})*)[├└]── (\S+)(?: \(([^)]+)\))?/.exec(line);
      if (!m) continue;
      stack.length = m[1]!.length / 4;
      stack.push(m[2]!);
      for (const method of m[3]?.split(', ') ?? []) found.push(`${method} ${stack.join('')}`);
    }
    const norm = (s: string) => s.split('?')[0]!.replace(/:\w+/g, ':x').replace(/deposits\/d\//, 'deposits/:x/');
    expect(found.map(norm).sort()).toEqual([...MATRIX.map(([m, r]) => norm(`${m} ${r}`)), ...PUBLIC].sort());
  });
  it('a route that does not say who may use it cannot be added', () => {
    const app = k.newApp();
    expect(() => app.get('/v1/forgotten', async () => ({}))).toThrow('does not say who may use it');
  });
  it('a role that is taken away is gone with the next request, and refusals are on record', async () => {
    const a = await k.me('finance');
    expect((await k.request('GET', '/v1/requests', { token: a.token })).status).toBe(200);
    await k.query('delete from admin_roles where admin_id = $1', [a.me.adminId]);
    expect((await k.request('GET', '/v1/requests', { token: a.token })).status).toBe(403);
    const [r] = await k.query(`select detail, address, request_id from admin_audit where actor_id = $1 and action = 'access_denied'`, [a.me.adminId]);
    expect(r).toMatchObject({ detail: { route: 'GET /v1/requests', permission: 'request.read' }, address: '127.0.0.1', request_id: expect.any(String) });
  });
  it('whoever has to choose a password can do nothing else', async () => {
    const username = k.name();
    await k.admins.bootstrap({ username, password: PASSWORD, roles: ['superadmin'], totp: false, mustChangePassword: true }, { id: null, name: 't' });
    const token = await k.login(username);
    expect(await k.request('GET', '/v1/admins', { token })).toMatchObject({ status: 403, body: { error: { detail: { reason: 'password_change_required' } } } });
    expect((await k.request('GET', '/v1/me', { token })).body).toMatchObject({ mustChangePassword: true });
    expect((await k.request('POST', '/v1/auth/password', { token, body: { currentPassword: PASSWORD, newPassword: 'another good password' } })).status).toBe(200);
    expect((await k.request('GET', '/v1/admins', { token })).status).toBe(200);
    await k.query(`update admins set status = 'disabled' where username = $1`, [username]);
  });
});

describe('players', () => {
  it('are found by id, name and address, and shown on one page', async () => {
    const { token } = people.viewer;
    expect((await k.request('GET', `/v1/players?q=${player}`, { token })).body.players).toEqual([{ playerId: player, username: 'somebody', email: null }]);
    expect((await k.request('GET', `/v1/players?q=${randomUUID()}`, { token })).body).toEqual({ players: [] });
    expect((await k.request('GET', '/v1/players?q=somebody', { token })).body.players).toHaveLength(1);
    const d = await k.request('GET', `/v1/players/${player}`, { token });
    expect(d.body).toMatchObject({ player: { id: player, status: 'active' }, account: { username: 'somebody' }, balances: [{ currency: 'DEMO', exponent: 2 }], limits: [], history: [], deposits: [], unavailable: [] });
    expect(d.body.requests.length).toBeGreaterThan(0);
    expect(JSON.stringify(d.body.entries)).not.toMatch(/idempotencyKey|"client"/);
    expect(await k.auditOf(player)).toContain('player_viewed');
    for (const id of [randomUUID(), 'x', '%2e%2e']) expect((await k.request('GET', `/v1/players/${id}`, { token })).status, id).toBe(404);
  });
  it('every search is on record: who, what kind and whom it showed, but not the text', async () => {
    const { token } = people.viewer;
    const last = async () => (await k.query(`select actor_id, detail from admin_audit where action = 'player_searched' order by seq desc limit 1`))[0];
    const search = async (q: string) => { await k.request('GET', `/v1/players?q=${encodeURIComponent(q)}`, { token }); return last(); };
    const a = await search('Somebody.Private@example.com');
    expect(a).toEqual({ actor_id: people.viewer.me.adminId, detail: { kind: 'email', length: 28, search: expect.stringMatching(/^[0-9a-f]{16}$/), players: [player], failed: false } });
    expect((await search(' somebody.private@EXAMPLE.com ')).detail.search).toBe(a.detail.search); // the same search can be found again
    expect((await search('somebody.else')).detail).toMatchObject({ kind: 'name', search: expect.not.stringMatching(a.detail.search) });
    expect((await search(player)).detail).toMatchObject({ kind: 'player_id' });
    k.down.add('gateway');
    try { expect((await search('while it is away')).detail).toMatchObject({ failed: true, players: [] }); } finally { k.down.clear(); }
    expect(JSON.stringify(await k.query('select * from admin_audit')).toLowerCase()).not.toMatch(/somebody\.private|somebody\.else|while it is away/);
  });
  it('a service that is away leaves a gap and not an error, except for the player itself', async () => {
    const { token } = people.viewer;
    k.down.add('rgs').add('wallet');
    expect((await k.request('GET', `/v1/players/${player}`, { token })).body).toMatchObject({ history: null, balances: null, limits: [], unavailable: ['balances', 'history'] });
    k.down.add('player');
    expect((await k.request('GET', `/v1/players/${player}`, { token })).status).toBe(503);
    k.down.clear();
  });
  it('a block is passed on with the name of the operator, and recorded before and after', async () => {
    const p = k.player();
    const r = await k.request('PUT', `/v1/players/${p}/status`, { token: people.risk.token, body: { status: 'blocked', reason: 'chargeback fraud' } });
    expect(r.body.status).toBe('blocked');
    expect(k.calls.find((c) => c.method === 'PUT' && c.path === `/v1/players/${p}/status`)!.body).toEqual({ status: 'blocked', reason: 'chargeback fraud', actor: `admin:${people.risk.me.adminId}` });
    const rows = await k.query('select action, before, after from admin_audit where target_id = $1 order by seq', [p]);
    expect(rows).toEqual([{ action: 'player_status_requested', before: { status: 'active' }, after: { status: 'blocked' } }, { action: 'player_status_changed', before: { status: 'active' }, after: { status: 'blocked' } }]);
    for (const status of ['self_excluded', 'gone']) expect((await k.request('PUT', `/v1/players/${p}/status`, { token: people.risk.token, body: { status, reason: 'a reason of the test' } })).status).toBe(400);
  });
});

describe('adding money, from request to result', () => {
  const post = (token: string, p: string, o: object = {}) => k.request('POST', `/v1/players/${p}/adjustments`, { token, body: { currency: 'DEMO', amount: '700', direction: 'credit', reasonCode: 'goodwill', note: NOTE, idempotencyKey: k.key(), ...o } });
  it('by one person below the limit, by two above it', async () => {
    const [a, b] = [await k.me('finance'), await k.me('finance')];
    const p = k.player();
    expect(await post(a.token, p)).toMatchObject({ status: 201, body: { state: 'EXECUTED', autoApproved: true } });
    const big = await post(a.token, p, { amount: '2500' });
    expect(big.body.state).toBe('PENDING');
    expect(await k.request('POST', `/v1/requests/${big.body.requestId}/approve`, { token: a.token, body: {} })).toMatchObject({ status: 403, body: { error: { detail: { reason: 'self_approval' } } } });
    expect((await k.request('GET', '/v1/requests?state=PENDING', { token: b.token })).body.requests.map((r: any) => r.requestId)).toContain(big.body.requestId);
    expect(await k.request('POST', `/v1/requests/${big.body.requestId}/approve`, { token: b.token, body: { note: 'fine' } })).toMatchObject({ status: 200, body: { request: { state: 'EXECUTED', decidedBy: { username: b.me.username } } } });
    expect(k.books.balanceOf(`player:${p}:cash`)).toBe(3_200n);
  });
  it('is strict about what it takes', async () => {
    const { token } = people.finance;
    for (const o of [{ amount: 700 }, { amount: '0' }, { amount: '-1' }, { amount: '1.5' }, { direction: 'gift' }, { currency: 'demo' }, { idempotencyKey: 'short' }, { state: 'EXECUTED' }, { selfApproved: true }, { note: 'short' }, { reasonCode: 'x' }]) expect((await post(token, player, o)).status, JSON.stringify(o)).toBe(400);
    expect((await post(token, randomUUID())).status).toBe(404);
    expect((await post(token, player, { note: 'x'.repeat(70_000) })).status).toBe(413);
  });
});

describe('the outside', () => {
  it('answers only pages of the console', async () => {
    expect((await k.request('OPTIONS', '/v1/requests', { headers: { origin: ORIGIN } })).headers['access-control-allow-origin']).toBe(ORIGIN);
    expect((await k.request('GET', '/v1/config', { headers: { origin: 'https://play.example.com' }, token: people.viewer.token })).status).toBe(403);
    expect((await k.request('GET', '/v1/config')).headers).toMatchObject({ 'x-frame-options': 'DENY', 'cache-control': 'no-store', 'strict-transport-security': expect.any(String) });
  });
  it('counts an IPv6 network as one address, like the gateway', async () => {
    const app = k.newApp({ limits: { address: { capacity: 2, perSecond: 0.001 } } }, k.requests, k.admins, { trustedProxies: 1 });
    const from = async (address: string) => (await k.request('GET', '/v1/me', { app, headers: { 'x-forwarded-for': address } })).status;
    expect([await from('2001:db8:1:2::1'), await from('2001:db8:1:2:ffff::2'), await from('2001:db8:1:2:3::3'), await from('2001:db8:1:3::1')]).toEqual([401, 401, 429, 401]);
    await app.close();
  });
  it('has limits for logins and for changes', async () => {
    const app = k.newApp({ limits: { address: { capacity: 1e6, perSecond: 1 }, login: { capacity: 2, perSecond: 0.001 }, admin: { capacity: 2, perSecond: 0.001 } } });
    const login = () => k.request('POST', '/v1/auth/login', { app, body: { username: 'nobody.here', password: 'x' } }).then((r) => r.status);
    expect([await login(), await login(), await login()]).toEqual([401, 401, 429]);
    const renew = () => k.request('POST', '/v1/auth/renew', { app, token: people.viewer.token, body: {} });
    const a = await renew();
    expect([a.status, (await k.request('POST', '/v1/auth/renew', { app, token: a.body.token, body: {} })).status, (await k.request('POST', '/v1/auth/renew', { app, token: a.body.token, body: {} })).status]).toEqual([200, 200, 429]);
    await app.close();
  });
  it('writes no password, code, token or note into the log', async () => {
    const lines: string[] = [];
    const stream = new PassThrough();
    stream.on('data', (d) => lines.push(String(d)));
    const app = k.newApp({}, k.requests, k.admins, { logger: loggerOptions('backoffice', 'debug', stream) as never });
    const a = await k.admin(['finance']);
    const r = await k.request('POST', '/v1/auth/login', { app, body: { username: a.username, password: PASSWORD, code: '123456' } });
    await k.request('POST', '/v1/auth/login', { app, body: { username: a.username, password: 'SECRET-wrong' } });
    await k.request('POST', `/v1/players/${player}/adjustments`, { app, token: r.body.token, body: { currency: 'DEMO', amount: '7', direction: 'credit', reasonCode: 'goodwill', note: 'SECRET-note of an operator', idempotencyKey: k.key() } });
    await k.request('GET', '/v1/players?q=SECRET%40example.com', { app, token: r.body.token });
    expect(lines.length).toBeGreaterThan(7);
    for (const s of ['SECRET', PASSWORD, r.body.token, '123456']) expect(lines.join('')).not.toContain(s);
    await app.close();
  });
  it('shows and checks the audit trail', async () => {
    const { token } = people.risk;
    const page = (await k.request('GET', '/v1/audit?limit=5', { token })).body;
    expect(page.entries).toHaveLength(5);
    expect(page.next).toBe(page.entries[4].seq);
    const next = (await k.request('GET', `/v1/audit?limit=5&before=${page.next}`, { token })).body;
    expect(next.entries[0].seq).toBe(page.next - 1);
    expect((await k.request('GET', '/v1/audit/verify', { token })).body).toMatchObject({ ok: true });
    expect((await k.request('GET', '/v1/audit?limit=5000', { token })).status).toBe(400);
  });
});

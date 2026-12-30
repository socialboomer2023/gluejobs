import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEST_CARDS } from '@gp/cashier';
import { createServiceIdentity } from '@gp/http-kit';
import { serviceKey, smoke, until, webOrigins, type Login, type Ports } from '../src/index';
import { startPlatform, type Platform } from './platform';

let platform: Platform;
let dbs: Platform['dbs'];
let secrets: Platform['secrets'];
let log: string[];
let ports: Ports;
let people: Platform['people'];
let origin: string;
/** Whatever must not turn up anywhere. */
const confidential: string[] = [];

beforeAll(async () => {
  platform = await startPlatform('e2e', { only: { cashier: { SANDBOX_PROCESSING_MS: '500' } }, seed: { windowMs: 3_000, pauseMs: 500 } });
  ({ dbs, secrets, log, ports, people } = platform);
  origin = webOrigins(ports)[0]!;
}, 60_000);
afterAll(async () => { await platform?.stop(); }, 60_000);

const http = async (port: keyof Ports, method: string, path: string, token?: string, body?: object, headers: Record<string, string> = {}) => {
  const r = await fetch(`http://127.0.0.1:${ports[port]}${path}`, { method, headers: { origin, ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, body: (await r.json().catch(() => null)) as any, cookie: r.headers.get('set-cookie') ?? '' };
};
const operatorCall = async (service: 'ledger', path: string) => (await fetch(`http://127.0.0.1:${ports[service]}${path}`, { headers: createServiceIdentity('operator', serviceKey(secrets, 'operator')).headersFor(service)() })).json() as any;
let n = 0;
async function register() {
  const username = `e2e.player${++n}`;
  const password = `the password of player ${n}`;
  const r = await http('gateway', 'POST', '/v1/auth/register', undefined, { username, email: `${username}@example.com`, password, ageConfirmed: true });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  confidential.push(password, r.body.accessToken, /gp_refresh=([^;]+)/.exec(r.cookie)![1]!, `${username}@example.com`);
  const get = async (path: string): Promise<any> => (await http('gateway', 'GET', path, r.body.accessToken)).body;
  // The rules hear of a new player through an event. Until then they refuse with a 503 that can be repeated.
  await until(async () => (await http('gateway', 'GET', '/v1/play-session', r.body.accessToken)).status === 200, 'the rules to know the player');
  return {
    username, password, token: r.body.accessToken as string, playerId: r.body.playerId as string, get,
    cash: async () => BigInt((await get('/v1/balances')).balances.find((b: any) => b.currency === 'DEMO').cash),
    /** Until it is decided. */
    deposit: async (amount: string, number = '4242424242424242') => {
      const card = await http('gateway', 'POST', '/v1/cashier/card-tokens', r.body.accessToken, { number, expMonth: 11, expYear: 2088, cvv: '739' });
      const d = await http('gateway', 'POST', '/v1/deposits', r.body.accessToken, { depositKey: randomUUID(), currency: 'DEMO', amount, cardToken: card.body.token });
      expect(d.status, JSON.stringify(d.body)).toBe(201);
      let now = d.body;
      await until(async () => { now = await get(`/v1/deposits/${d.body.depositId}`); return !['CREATED', 'AUTHORIZING', 'AUTHORIZED'].includes(now.state); }, 'the deposit');
      return now;
    },
  };
}
const enter = async (who: Login) => { const r = await http('backoffice', 'POST', '/v1/auth/login', undefined, who); confidential.push(r.body.token); return r.body.token as string; };

describe('the platform', () => {
  it('registration, deposit, roulette, credit by an operator: everybody sees the same balance', async () => {
    confidential.push(people.admin!.password, people.approver!.password, people.player!.password);
    const lines: string[] = [];
    await smoke({
      gateway: `http://127.0.0.1:${ports.gateway}`, backoffice: `http://127.0.0.1:${ports.backoffice}`, origin, admin: people.admin!, approver: people.approver!, say: (l) => lines.push(l),
      ledgerAudit: (c) => operatorCall('ledger', `/v1/audit/${c}`),
    });
    expect(lines).toHaveLength(5);
    expect(lines[3]).toContain('added 12.34 alone and 200.00 with a second person');
  }, 60_000);

  it('an exclusion holds everywhere: no deposit, no bet, and a credit only as an exception', async () => {
    const p = await register();
    expect((await p.deposit('5000')).state).toBe('CREDITED');
    const x = await http('gateway', 'POST', '/v1/self-exclusion', p.token, { days: 7, confirm: true });
    expect(x.body.status).toBe('self_excluded');
    let d: any;
    await until(async () => { d = await p.deposit('100'); return d.state === 'DECLINED'; }, 'the exclusion to arrive at the rules');
    expect(d.reason).toMatch(/^rules:(player_status|self_exclusion)$/);
    let round: any;
    await until(async () => { round = (await p.get('/v1/tables/roulette-live/round')).round; return round.state === 'OPEN' && round.bettingMsLeft > 1_000; }, 'a round');
    const bet = await http('gateway', 'POST', `/v1/rounds/${round.roundId}/bets`, p.token, { betKey: randomUUID(), currency: 'DEMO', amount: '100', selection: { type: 'red' } });
    expect(bet).toMatchObject({ status: 403, body: { error: { code: 'RULE_VIOLATION' } } });
    const admin = await enter(people.admin!);
    const adjust = (o: object) => http('backoffice', 'POST', `/v1/players/${p.playerId}/adjustments`, admin, { currency: 'DEMO', amount: '100', direction: 'credit', reasonCode: 'goodwill', note: 'end to end test', idempotencyKey: randomUUID(), ...o });
    expect(await adjust({})).toMatchObject({ status: 403, body: { error: { detail: { rule: 'override_required' } } } });
    expect((await adjust({ overrideReason: 'a winning from before' })).body.state).toBe('EXECUTED');
    expect((await adjust({ direction: 'debit', amount: '50' })).body.state).toBe('EXECUTED');
    expect((await adjust({ direction: 'debit', amount: '6000' })).body).toMatchObject({ state: 'FAILED', failure: 'insufficient_funds' });
    expect((await http('gateway', 'POST', '/v1/auth/login', undefined, { identifier: p.username, password: p.password })).status).toBe(200); // looking is allowed
  }, 60_000);

  it('a deposit is refunded by two people, and the money leaves the player', async () => {
    const p = await register();
    const d = await p.deposit('3000');
    const [admin, approver] = [await enter(people.admin!), await enter(people.approver!)];
    const r = await http('backoffice', 'POST', `/v1/players/${p.playerId}/deposits/${d.depositId}/refund`, admin, { note: 'the player asked for it', idempotencyKey: randomUUID() });
    expect(r.body).toMatchObject({ state: 'PENDING', amount: '3000' });
    const done = await http('backoffice', 'POST', `/v1/requests/${r.body.requestId}/approve`, approver, {});
    expect(done.body.request.state).toBe('EXECUTED');
    expect(await p.cash()).toBe(0n);
    expect((await p.get(`/v1/deposits/${d.depositId}`))).toMatchObject({ state: 'REFUNDED', refund: { state: 'done' } });
    expect((await p.get('/v1/statement')).entries.map((e: any) => e.kind)).toEqual(['deposit_refund', 'deposit']);
  }, 30_000);

  it('a processing card is credited later, and a deposit limit counts deposits but no credits by operators', async () => {
    const p = await register();
    const put = await http('gateway', 'PUT', '/v1/limits', p.token, { currency: 'DEMO', kind: 'deposit', period: 'day', amount: '1000' });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    // Not the one from above: what one operator may do alone counts for the whole day.
    const admin = await enter(people.approver!);
    expect((await http('backoffice', 'POST', `/v1/players/${p.playerId}/adjustments`, admin, { currency: 'DEMO', amount: '5000', direction: 'credit', reasonCode: 'goodwill', note: 'end to end test', idempotencyKey: randomUUID() })).body.state).toBe('EXECUTED');
    expect((await p.deposit('1000', '4000000000000077')).state).toBe('CREDITED');
    expect(await p.deposit('100')).toMatchObject({ state: 'DECLINED', reason: 'rules:deposit_limit' });
    expect(await p.cash()).toBe(6_000n);
  }, 40_000);

  it('one player gets nowhere with what belongs to another', async () => {
    const [a, b] = [await register(), await register()];
    const d = await a.deposit('1000');
    for (const path of [`/v1/deposits/${d.depositId}`, `/v1/players/${a.playerId}/balances/DEMO`, `/v1/bets/${randomUUID()}`]) expect((await http('gateway', 'GET', path, b.token)).status, path).toBe(404);
    expect((await b.get('/v1/deposits')).deposits).toEqual([]);
    await http('gateway', 'POST', '/v1/play-session', a.token, {});
    const { session } = await a.get('/v1/play-session');
    expect((await http('gateway', 'POST', `/v1/play-session/${session.id}/end`, b.token, {})).status).toBe(404);
    const { token } = (await http('gateway', 'POST', '/v1/cashier/card-tokens', a.token, { number: '4242424242424242', expMonth: 11, expYear: 2088, cvv: '739' })).body;
    expect(await http('gateway', 'POST', '/v1/deposits', b.token, { depositKey: 'k', currency: 'DEMO', amount: '500', cardToken: token })).toMatchObject({ status: 400, body: { error: { detail: { reason: 'unknown_card' } } } });
  }, 30_000);

  it('an operator who blocks a player ends the sessions', async () => {
    const p = await register();
    const approver = await enter(people.approver!); // support may do that
    expect((await http('backoffice', 'PUT', `/v1/players/${p.playerId}/status`, approver, { status: 'blocked', reason: 'end to end test' })).body.status).toBe('blocked');
    await until(async () => (await http('gateway', 'GET', '/v1/me', p.token)).status === 401, 'the session to end');
    expect((await http('gateway', 'POST', '/v1/auth/login', undefined, { identifier: p.username, password: p.password })).status).toBe(403);
    const page = (await http('backoffice', 'GET', `/v1/players/${p.playerId}`, approver)).body;
    expect(page).toMatchObject({ player: { status: 'blocked' }, account: { username: p.username }, unavailable: [] });
  }, 30_000);
});

describe('from outside', () => {
  it('no internal service answers without a token of a service, nor with one of a player', async () => {
    const { token } = await register();
    for (const [port, path] of [['ledger', '/v1/balances/DEMO'], ['wallet', '/v1/currencies'], ['player', '/v1/players?externalRef=x'], ['rng', '/v1/audit'], ['rules', '/v1/configs/effective'], ['rgs', '/v1/tables'], ['cashier', '/v1/config'], ['gatewayInternal', '/v1/accounts?q=e2e']] as const) {
      for (const headers of [{}, { authorization: `Bearer ${token}` }, { 'x-gp-service-token': token }] as Record<string, string>[]) expect((await http(port, 'GET', path, undefined, undefined, headers)).status, port).toBe(401);
    }
  });
  it('the gateway cannot configure games, even with its own key', async () => {
    const headers = createServiceIdentity('gateway', serviceKey(secrets, 'gateway')).headersFor('rgs')();
    expect((await http('rgs', 'GET', '/v1/tables', undefined, undefined, headers)).status).toBe(200);
    expect((await http('rgs', 'POST', '/v1/platform/rtp-bounds', undefined, { version: 3, rtpFloorBps: 0, rtpCeilingBps: 10_000, loosen: true, createdBy: 'x', reason: 'x' }, headers)).status).toBe(403);
  });
});

it('the metrics tell what has happened, and nothing about anybody', async () => {
  const all = new Map<string, string>();
  for (const [s, port] of [['ledger', 'ledger'], ['wallet', 'wallet'], ['player', 'player'], ['rng', 'rng'], ['rules', 'rules'], ['rgs', 'rgs'], ['cashier', 'cashier'], ['gateway', 'gatewayInternal'], ['backoffice', 'backofficeInternal']] as const) {
    const r = await fetch(`http://127.0.0.1:${ports[port]}/metrics`, { headers: createServiceIdentity('monitor', serviceKey(secrets, 'monitor')).headersFor(s)() });
    expect(r.status, s).toBe(200);
    all.set(s, await r.text());
  }
  expect(all.get('gateway')).toMatch(/gp_logins_total\{outcome="ok"\} [1-9]/);
  expect(all.get('gateway')).toMatch(/gp_realtime_connections \d/);
  expect(all.get('cashier')).toMatch(/gp_deposits_total\{state="CREDITED"\} [1-9][\s\S]*|gp_deposits_total\{state="DECLINED"\} [1-9]/);
  expect(all.get('backoffice')).toMatch(/gp_admin_logins_total\{outcome="ok"\} [1-9]/);
  for (const state of ['PENDING', 'APPROVED', 'EXECUTED', 'FAILED']) expect(all.get('backoffice')).toMatch(new RegExp(`gp_admin_requests_total\\{kind="adjustment",state="${state}"\\} [1-9]`));
  for (const [s, text] of all) {
    // Ids, names and addresses would give each player a line of their own.
    expect(text, s).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-|@|e2e\.player|demo\.|smoke\.|127\.0\.0\.1/);
    for (const m of new Set([...text.matchAll(/^(gp_\w+?)(?:_bucket|_sum|_count)?(?=\{| )/gm)].map((x) => x[1]!))) expect(text.split('\n').filter((l) => new RegExp(`^${m}(\\{| )`).test(l)).length, `${s} ${m}`).toBeLessThan(120);
  }
});

it('at the end: the books balance, nothing was lost on the way, and nothing confidential is in a database or a log', async () => {
  for (const currency of ['DEMO', 'FUN']) expect(await operatorCall('ledger', `/v1/audit/${currency}`)).toMatchObject({ chainOk: true, headMatches: true, currencyNetZero: true, balanceMismatches: [] });
  const dead: string[] = [];
  let dump = '';
  for (const [name, db] of dbs) {
    const tables = (await db.pool.query(`select table_name as t from information_schema.tables where table_schema = 'public'`)).rows.map((r) => r.t as string);
    if (tables.includes('dead_letters')) dead.push(...(await db.pool.query('select * from dead_letters')).rows.map((r) => `${name}: ${JSON.stringify(r)}`));
    // The address is the account itself: it belongs into this one table, and nowhere else.
    for (const t of tables) dump += JSON.stringify((await db.pool.query(`select * from "${t}"${name === 'gateway' && t === 'accounts' ? ' where false' : ''}`)).rows);
  }
  expect(dead).toEqual([]);
  const logs = log.join('');
  expect(log.length).toBeGreaterThan(200);
  expect(dump.length).toBeGreaterThan(50_000);
  expect(confidential.length).toBeGreaterThan(20);
  for (const secret of [...confidential, ...TEST_CARDS.map((c) => c.number), '4111111111111111', ...Object.values(secrets)]) {
    expect(logs.includes(secret), `in the logs: ${secret.slice(0, 6)}...`).toBe(false);
    expect(dump.includes(secret), `in a database: ${secret.slice(0, 6)}...`).toBe(false);
  }
  expect(logs).not.toMatch(/ticket=|"cvv"|"739"/);
  // Two alarms belong to it. A player who has just registered is not known to the rules for some milliseconds, and requests wait for
  // that. And the exclusion can arrive between the charge and the credit of a deposit, which is then refunded.
  const errors = log.filter((l) => JSON.parse(l).level >= 50 && !/"code":"RULES_UNAVAILABLE"|"operation":"credit".*"code":"RULE_VIOLATION"/.test(l));
  expect(errors).toEqual([]);
});

import { randomBytes } from 'node:crypto';
import { until } from './wait';
import { PasswordHasher, JwtIssuer } from '@gp/auth-kit';
import { Admins } from '@gp/backoffice';
import { createTransportPool } from '@gp/db';
import { createServiceIdentity } from '@gp/http-kit';
import type { EnvSource } from '@gp/service-kit';
import { defineCurrency } from '@gp/wallet';
import { DEMO_BACCARAT, DEMO_BLACKJACK, DEMO_GAME, DEMO_RTP_BOUNDS, DEMO_RULES, DEMO_WHEEL, demoTables } from './demo-data';
import { DEMO_CURRENCIES, serviceKey, type AppService, type Ports, type Secrets } from './settings';

export interface SeedOptions { secrets: Secrets; ports: Ports; envs: Record<AppService, EnvSource>; windowMs?: number; pauseMs?: number; say?: (line: string) => void }
export interface Login { username: string; password: string }
export interface SeedResult { /** Made just now. What was there before keeps its password, which nobody can look up. */ player: Login | null; admin: Login | null; approver: Login | null }

/** For people to type: 20 characters, 100 bits. */
const newPassword = (): string => randomBytes(16).toString('hex').replace(/(.{5})(.{5})(.{5})(.{5}).*/, '$1-$2-$3-$4');

/** Everything that a new installation needs before anybody can play, as an operator would set it up. Can be repeated. */
export async function seed({ secrets, ports, envs, windowMs = 20_000, pauseMs, say = () => undefined }: SeedOptions): Promise<SeedResult> {
  const operator = createServiceIdentity('operator', serviceKey(secrets, 'operator'));
  const call = async (service: 'rules' | 'rgs', method: string, path: string, body?: object, accept: number[] = []) => {
    const res = await fetch(`http://127.0.0.1:${ports[service]}${path}`, { method, headers: { ...operator.headersFor(service)(), ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const answer = (await res.json()) as any;
    if (!res.ok && !accept.includes(res.status)) throw new Error(`${service} ${method} ${path}: ${res.status} ${answer?.error?.message ?? ''} ${JSON.stringify(answer?.error?.detail ?? {})}`);
    return answer;
  };

  const wallet = createTransportPool(envs.wallet.DATABASE_URL!, { max: 1 });
  try { for (const c of DEMO_CURRENCIES) await defineCurrency(wallet, { ...c }); } finally { await wallet.end(); }
  say(`Currencies: ${DEMO_CURRENCIES.map((c) => `${c.code} (${c.kind})`).join(', ')}. Neither is worth anything.`);

  // 409: another version is in force, which somebody has set since. That one stays.
  await call('rules', 'POST', '/v1/configs', { scope: 'global', scopeKey: '*', version: 1, rules: DEMO_RULES, createdBy: 'dev-seed' }, [409]);
  const { versions } = await call('rgs', 'GET', '/v1/platform/rtp-bounds');
  for (const b of DEMO_RTP_BOUNDS) if (versions.length < b.version) await call('rgs', 'POST', '/v1/platform/rtp-bounds', b);
  for (const g of [DEMO_GAME, ...DEMO_BLACKJACK, ...DEMO_BACCARAT, DEMO_WHEEL]) await call('rgs', 'POST', '/v1/game-configs', g, [409]);
  const { tables } = await call('rgs', 'GET', '/v1/tables');
  for (const t of demoTables(windowMs, pauseMs)) if (!tables.some((x: { tableId: string }) => x.tableId === t.tableId)) await call('rgs', 'POST', '/v1/tables', t);
  say('Rules, RTP bounds, roulette, blackjack, baccarat, the money wheel and their tables: PLACEHOLDER values for development.');

  await until(async () => (await fetch(`http://127.0.0.1:${ports.rules}/ready`)).ok, 'the rules service to open', 60_000);

  const b = envs.backoffice;
  const pool = createTransportPool(b.DATABASE_URL!, { max: 2 });
  const operators: (Login | null)[] = [];
  try {
    const admins = new Admins({
      pool, twoFactor: 'optional', sealKey: Buffer.from(b.ADMIN_SEAL_KEY!, 'hex'), hasher: new PasswordHasher({ logN: Number(b.SCRYPT_LOG_N ?? 17) }), jwt: new JwtIssuer({ privateKey: b.ADMIN_JWT_KEY!, issuer: 'seed', audience: 'none', ttlMs: 1_000 }),
    });
    const there = new Set((await admins.list()).map((a) => a.username));
    for (const [username, roles] of [['demo.admin', ['superadmin', 'finance']], ['demo.approver', ['finance', 'support']]] as const) {
      if (there.has(username)) { operators.push(null); continue; }
      const password = newPassword();
      await admins.bootstrap({ username, password, roles: [...roles], totp: false, mustChangePassword: false }, { id: null, name: 'dev-seed' });
      operators.push({ username, password });
    }
  } finally { await pool.end(); }

  const player: Login = { username: 'demo.player', password: newPassword() };
  const r = await fetch(`http://127.0.0.1:${ports.gateway}/v1/auth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...player, email: 'demo.player@example.com', ageConfirmed: true }) });
  if (r.status !== 201 && r.status !== 409) throw new Error(`the demo player could not be registered: ${r.status} ${await r.text()}`);
  return { player: r.status === 201 ? player : null, admin: operators[0]!, approver: operators[1]! };
}

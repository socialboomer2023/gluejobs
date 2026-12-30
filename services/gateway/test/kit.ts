import { DbClock, JwtIssuer, PasswordHasher, authMigrations } from '@gp/auth-kit';
import { consumerMigrations } from '@gp/consumer';
import { ErrorCode, PlatformError } from '@gp/contracts';
import { createTestDatabase, type TestDatabase } from '@gp/db';
import { generateServiceKey, type FastifyInstance } from '@gp/http-kit';
import { randomUUID } from 'node:crypto';
import type { Upstream } from '@gp/service-kit';
import { Accounts, buildGatewayApp, gatewayMigrations, type AccountsOptions, type GatewayAppOptions, type PlayerDirectory, type Upstreams } from '../src/index';

export const ORIGIN = 'https://play.example.com';
export interface Call { service: string; method: string; path: string; body?: any; query?: any }

/** The services behind the gateway, as a list of the calls that arrive there. */
export class Behind {
  readonly calls: Call[] = [];
  /** By `service METHOD /path`; the longest one that the call begins with counts. */
  readonly answers = new Map<string, (c: Call) => unknown>();
  readonly up: Upstreams;
  constructor() {
    this.up = Object.fromEntries(['player', 'wallet', 'ledger', 'rules', 'rgs', 'cashier'].map((service) => [service, {
      call: async (method: string, path: string, o: { body?: object; query?: object } = {}) => {
        const c: Call = { service, method, path, ...(o.body ? { body: o.body } : {}), ...(o.query ? { query: o.query } : {}) };
        this.calls.push(c);
        const key = [...this.answers.keys()].filter((k) => `${service} ${method} ${path}`.startsWith(k)).sort((a, b) => b.length - a.length)[0];
        return key ? this.answers.get(key)!(c) : {};
      },
    } as unknown as Upstream])) as unknown as Upstreams;
  }
}

export class Players implements PlayerDirectory {
  readonly byRef = new Map<string, { id: string; status: string }>();
  failNext: ('before' | 'after')[] = [];
  async ensure(ref: string) {
    const fail = this.failNext.shift();
    if (fail === 'before') throw new PlatformError(ErrorCode.UPSTREAM_UNAVAILABLE, 'away', { retryable: true });
    if (!this.byRef.has(ref)) this.byRef.set(ref, { id: randomUUID(), status: 'active' });
    if (fail === 'after') throw new PlatformError(ErrorCode.UPSTREAM_UNAVAILABLE, 'away', { retryable: true });
    return this.byRef.get(ref)!;
  }
  async get(id: string) { return [...this.byRef.values()].find((p) => p.id === id) ?? (() => { throw new PlatformError(ErrorCode.NOT_FOUND, 'player not found'); })(); }
}

export const KEY = generateServiceKey().privateKey;
export const WIDE = { address: { capacity: 1e6, perSecond: 1e6 }, login: { capacity: 1e6, perSecond: 1e6 }, money: { capacity: 1e6, perSecond: 1e6 } };

export class Kit {
  skewMs = 0;
  readonly players = new Players();
  readonly behind = new Behind();
  readonly accounts: Accounts;
  readonly app: FastifyInstance;
  private n = 0;
  constructor(readonly db: TestDatabase, readonly log: string[] = []) { this.accounts = this.newAccounts(); this.app = this.newApp(); }
  static async create(label: string): Promise<Kit> { return new Kit(await createTestDatabase(label, [consumerMigrations, authMigrations, gatewayMigrations])); }
  readonly jwt = new JwtIssuer({ privateKey: KEY, issuer: 'gp-gateway', audience: 'gp-player', ttlMs: 600_000, now: () => Date.now() + this.skewMs });
  newAccounts(o: Partial<AccountsOptions> = {}): Accounts {
    return new Accounts({ pool: this.db.pool, players: this.players, jwt: this.jwt, hasher: new PasswordHasher({ logN: 10, maxQueue: 1000 }), clock: new DbClock(() => this.skewMs), jurisdictions: ['MT', 'DE'], freeAddressAttempts: 1000, ...o });
  }
  newApp(o: Partial<GatewayAppOptions> = {}, accounts = this.accounts, opts = {}): FastifyInstance {
    return buildGatewayApp(accounts, this.behind.up, { allowedOrigins: [ORIGIN], secureCookies: true, addressPepper: 'pepper', jurisdictions: ['MT', 'DE'], exclusionDays: [1, 7], limits: WIDE, ...o }, opts);
  }
  name(): string { return `player.${++this.n}`; }
  async request(method: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'OPTIONS', url: string, o: { token?: string; body?: unknown; headers?: Record<string, string>; app?: FastifyInstance } = {}) {
    const r = await (o.app ?? this.app).inject({ method, url, headers: { ...(o.token ? { authorization: `Bearer ${o.token}` } : {}), ...o.headers }, ...(o.body === undefined ? {} : { payload: o.body as object }) });
    let body: any;
    try { body = r.json(); } catch { body = r.body; }
    const cookie = [r.headers['set-cookie']].flat()[0];
    return { status: r.statusCode, body, headers: r.headers, cookie, refresh: /gp_refresh=([^;]*)/.exec(cookie ?? '')?.[1] };
  }
  async register(o: Record<string, unknown> = {}) {
    const username = this.name();
    const r = await this.request('POST', '/v1/auth/register', { body: { username, email: `${username}@example.com`, password: 'a long enough password', ageConfirmed: true, ...o } });
    if (r.status !== 201) throw new Error(JSON.stringify(r.body));
    return { username, playerId: r.body.playerId as string, token: r.body.accessToken as string, refresh: r.refresh! };
  }
  login(identifier: string, password = 'a long enough password', app?: FastifyInstance) { return this.request('POST', '/v1/auth/login', { body: { identifier, password }, ...(app ? { app } : {}) }); }
  refresh(token: string | undefined, headers: Record<string, string> = { origin: ORIGIN }) { return this.request('POST', '/v1/auth/refresh', { headers: { ...headers, ...(token ? { cookie: `other=1; __Secure-gp_refresh=${token}` } : {}) } }); }
}

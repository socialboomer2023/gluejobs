import { randomUUID } from 'node:crypto';
import { DbClock, JwtIssuer, PasswordHasher, authMigrations } from '@gp/auth-kit';
import { ErrorCode, PlatformError, type PlayerStatus, type PostEntryRequest, type PostResult } from '@gp/contracts';
import { createTestDatabase, type TestDatabase } from '@gp/db';
import { generateServiceKey, type FastifyInstance } from '@gp/http-kit';
import { outboxMigrations } from '@gp/outbox';
import type { Upstream } from '@gp/service-kit';
import { Admins, PlayerDesk, Requests, backofficeMigrations, buildBackofficeApp, type Actor, type AdminsOptions, type BackofficeAppOptions, type Me, type PlayerSources, type RequestsOptions } from '../src/index';

export const ORIGIN = 'https://console.example.com';
export const PASSWORD = 'a long enough password';
export const KEY = generateServiceKey().privateKey;
export const SEAL = Buffer.alloc(32, 9);
const away = () => new PlatformError(ErrorCode.LEDGER_UNAVAILABLE, 'away');

/** The ledger, with answers that get lost and requests that arrive late. */
export class Books {
  readonly entries = new Map<string, PostEntryRequest>();
  readonly faults: ('before' | 'after' | 'late')[] = [];
  posts = 0;
  private late: (() => void)[] = [];
  balanceOf(account: string): bigint { return [...this.entries.values()].flatMap((e) => e.postings).filter((p) => p.accountId === account).reduce((a, p) => a + p.amount, 0n); }
  private book(q: PostEntryRequest): void {
    if (this.entries.has(q.idempotencyKey)) return;
    for (const p of q.postings) if (p.accountId.startsWith('player:') && this.balanceOf(p.accountId) + p.amount < 0n) throw new PlatformError(ErrorCode.INSUFFICIENT_FUNDS, 'no money');
    this.entries.set(q.idempotencyKey, q);
  }
  land(): void { for (const run of this.late.splice(0)) try { run(); } catch { /* refused, and nobody hears of it */ } }
  readonly ledger = {
    balance: async (_c: string, account: string) => this.balanceOf(account),
    post: async (q: PostEntryRequest): Promise<PostResult> => {
      this.posts++;
      const f = this.faults.shift();
      if (f === 'before') throw away();
      if (f === 'late') { this.late.push(() => this.book(q)); throw away(); }
      this.book(q);
      if (f === 'after') throw away();
      return { replayed: false } as PostResult;
    },
  };
}

export class Kit {
  skewMs = 0;
  readonly clock = new DbClock(() => this.skewMs);
  readonly books = new Books();
  readonly status = new Map<string, PlayerStatus>();
  readonly refunds: string[] = [];
  refundAnswer: 'pending' | 'done' | 'refused' = 'done';
  readonly calls: { service: string; method: string; path: string; body?: any }[] = [];
  /** Services that do not answer. */
  readonly down = new Set<string>();
  readonly failures: unknown[] = [];
  readonly jwt = new JwtIssuer({ privateKey: KEY, issuer: 'gp-backoffice', audience: 'gp-admin', ttlMs: 15 * 60_000, now: () => Date.now() + this.skewMs });
  readonly admins: Admins;
  readonly desk: PlayerDesk;
  readonly requests: Requests;
  readonly app: FastifyInstance;
  private n = 0;
  private constructor(readonly db: TestDatabase) { this.admins = this.newAdmins(); this.desk = this.newDesk(); this.requests = this.newRequests(); this.app = this.newApp(); }
  static async create(label: string): Promise<Kit> { return new Kit(await createTestDatabase(label, [outboxMigrations, authMigrations, backofficeMigrations])); }

  newAdmins(o: Partial<AdminsOptions> = {}): Admins { return new Admins({ pool: this.db.pool, jwt: this.jwt, hasher: new PasswordHasher({ logN: 10, maxQueue: 1000 }), sealKey: SEAL, twoFactor: 'optional', clock: this.clock, ...o }); }
  newRequests(o: Partial<RequestsOptions> = {}): Requests {
    return new Requests({
      admins: this.admins, ledger: this.books.ledger, playerStatus: async (id) => this.status.get(id)!, refundDeposit: async (q) => { this.refunds.push(q.requestId); return this.refundAnswer; }, deposit: async () => ({ currency: 'DEMO', amount: '500', state: 'CREDITED' }),
      currencies: new Map([['DEMO', { autoApproveBelow: 1_000n, dailyCapPerAdmin: 50_000n }]]), reasons: [{ code: 'goodwill', label: 'Goodwill' }], allowSelfApproval: false, allowCreditOverride: true,
      timings: { retry: { baseMs: 1, maxMs: 2 } }, onFailure: (f) => this.failures.push(f), ...o,
    });
  }
  private newDesk(): PlayerDesk {
    const answer = (service: string, method: string, path: string, o: { body?: any }): unknown => {
      const id = /\/(?:players|accounts)\/([^/?]+)/.exec(path)?.[1] ?? '';
      if (service === 'player') {
        if (!this.status.has(id)) throw new PlatformError(ErrorCode.NOT_FOUND, 'player not found');
        if (method === 'PUT') this.status.set(id, o.body.status);
        return { id, status: this.status.get(id), selfExcludedUntil: null, jurisdiction: 'MT', kycLevel: 0 };
      }
      if (path === '/v1/currencies') return { currencies: [{ code: 'DEMO', kind: 'real', exponent: 2, active: true }] };
      if (path.includes('/balances/')) return { cash: this.books.balanceOf(`player:${id}:cash`).toString(), reserved: '0' };
      if (path.endsWith('/limits')) return { limits: [] };
      if (path.endsWith('/entries')) return { entries: [...this.books.entries.values()].map((e) => ({ id: e.idempotencyKey, client: e.client, kind: e.kind, currency: e.currency, ref: e.ref ?? null, createdAt: 'now', cash: '1', reserved: '0' })) };
      if (path.endsWith('/history')) return { items: [] };
      if (path.endsWith('/deposits')) return { deposits: [] };
      if (path === '/v1/accounts') return { accounts: [{ playerId: [...this.status.keys()][0], username: 'somebody', email: 's***@example.com' }] };
      return { account: { username: 'somebody', email: 'somebody@example.com' } };
    };
    const up = (service: string) => ({ call: async (method: string, path: string, o: { body?: any } = {}) => {
      this.calls.push({ service, method, path, ...(o.body ? { body: o.body } : {}) });
      if (this.down.has(service)) throw new PlatformError(ErrorCode.UPSTREAM_UNAVAILABLE, 'away');
      return answer(service, method, path, o);
    } } as unknown as Upstream);
    return new PlayerDesk(Object.fromEntries(['player', 'wallet', 'ledger', 'rules', 'rgs', 'cashier', 'gateway'].map((s) => [s, up(s)])) as unknown as PlayerSources);
  }
  newApp(o: Partial<BackofficeAppOptions> = {}, requests = this.requests, admins = this.admins, opts = {}): FastifyInstance {
    const wide = { capacity: 1e6, perSecond: 1e6 };
    return buildBackofficeApp({ admins, requests, desk: this.desk }, { allowedOrigins: [ORIGIN], secure: true, currencies: new Map([['DEMO', { autoApproveBelow: 1_000n, dailyCapPerAdmin: 50_000n }]]), reasons: [{ code: 'goodwill', label: 'Goodwill' }], allowSelfApproval: false, twoFactor: 'optional', limits: { address: wide, login: wide, admin: wide }, ...o }, opts);
  }

  player(status: PlayerStatus = 'active'): string { const id = randomUUID(); this.status.set(id, status); return id; }
  name(): string { return `operator.${++this.n}`; }
  key(): string { return `key-${String(++this.n).padStart(8, '0')}`; }
  async admin(roles: string[], admins = this.admins): Promise<{ adminId: string; username: string; roles: string[] }> {
    const username = this.name();
    return { ...(await admins.bootstrap({ username, password: PASSWORD, roles, totp: false, mustChangePassword: false }, { id: null, name: 'test' })), roles };
  }
  /** An operator who is logged in, for calls below the HTTP API. */
  async me(...roles: string[]): Promise<{ me: Me; actor: Actor; token: string }> {
    const a = await this.admin(roles);
    const token = await this.login(a.username);
    const me = await this.admins.authenticate(token);
    return { me, token, actor: { id: me.adminId, name: me.username, address: '10.0.0.1', requestId: 'r' } };
  }
  async login(username: string, password = PASSWORD): Promise<string> { return (await this.admins.login({ username, password }, { address: '10.0.0.1' })).token; }
  async request(method: 'GET' | 'POST' | 'PUT' | 'OPTIONS' | 'DELETE', url: string, o: { token?: string; body?: unknown; headers?: Record<string, string>; app?: FastifyInstance } = {}) {
    const r = await (o.app ?? this.app).inject({ method, url, headers: { ...(o.token ? { authorization: `Bearer ${o.token}` } : {}), ...o.headers }, ...(o.body === undefined ? {} : { payload: o.body as object }) });
    let body: any;
    try { body = r.json(); } catch { body = r.body; }
    return { status: r.statusCode, body, headers: r.headers };
  }
  async query(sql: string, params: unknown[] = []): Promise<any[]> { return (await this.db.pool.query(sql, params)).rows; }
  async auditOf(targetId: string): Promise<string[]> { return (await this.query('select action from admin_audit where target_id = $1 order by seq', [targetId])).map((r) => r.action); }
  adjustment(playerId: string, o: object = {}) { return { playerId, currency: 'DEMO', amount: 500n, direction: 'credit' as const, reasonCode: 'goodwill', note: 'because the test says so', idempotencyKey: this.key(), ...o }; }
}

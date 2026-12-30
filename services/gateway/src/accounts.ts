import { randomUUID } from 'node:crypto';
import { DbClock, JwtIssuer, PasswordHasher, Throttle, checkPassword, hashToken, randomToken, unauthenticated, type ThrottleKey } from '@gp/auth-kit';
import { ErrorCode, PlatformError } from '@gp/contracts';
import { withTx, type Pool, type PoolClient } from '@gp/db';

/** What the gateway needs of the player service. Both can be repeated. */
export interface PlayerDirectory {
  /** The player with this reference; created if there is none. */
  ensure(externalRef: string, jurisdiction: string): Promise<{ id: string; status: string }>;
  get(playerId: string): Promise<{ id: string; status: string }>;
}

export interface AccountsOptions {
  pool: Pool;
  players: PlayerDirectory;
  jwt: JwtIssuer;
  hasher: PasswordHasher;
  clock?: DbClock;
  breached?: (password: string) => Promise<boolean>;
  /** Allowed at registration, the first being the default. */
  jurisdictions: readonly string[];
  /** A refresh token that is not used for this long is worthless. Default 14 days. */
  refreshTtlMs?: number;
  /** A session ends after this, however often it is used. Default 30 days. */
  sessionTtlMs?: number;
  /** The oldest ends when there are more. Default 10. */
  maxSessions?: number;
  /** Attempts per name before it has to wait. Default 5. */
  freeAttempts?: number;
  /** Attempts per address, over all names. Default 50. */
  freeAddressAttempts?: number;
}

/** Where a request comes from. */
export interface Origin { addressKey: string; device: string }
export interface Identity { accountId: string; playerId: string; sessionId: string }
export interface Tokens { accessToken: string; expiresAt: string; refreshToken: string; refreshExpiresAt: Date; playerId: string }

const MINUTE = 60_000;
const DAY = 86_400_000;
export const USERNAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{2,29}$/;
export const EMAIL_RE = /^[^\s@"<>]{1,64}@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;
/** What makes two names the same. */
const keyOf = (name: string): string => name.normalize('NFKC').trim().toLowerCase();
const wrong = () => new PlatformError(ErrorCode.UNAUTHENTICATED, 'user name or password is not correct');
const bad = (reason: string, message: string) => new PlatformError(ErrorCode.VALIDATION, message, { reason });

/** Statuses with which nobody may log in. Players who have excluded themselves may: they can look, and cannot play or deposit. */
const CLOSED: ReadonlySet<string> = new Set(['blocked', 'suspended']);

/** Accounts, passwords and sessions of players. */
export class Accounts {
  readonly clock: DbClock;
  readonly db: Pool;
  private readonly throttle: Throttle;
  private readonly refreshTtlMs: number;
  private readonly sessionTtlMs: number;
  constructor(private readonly o: AccountsOptions) {
    this.clock = o.clock ?? new DbClock();
    this.db = o.pool;
    this.throttle = new Throttle(o.pool, this.clock);
    this.refreshTtlMs = o.refreshTtlMs ?? 14 * DAY;
    this.sessionTtlMs = o.sessionTtlMs ?? 30 * DAY;
  }

  private nameKey(scope: string, key: string): ThrottleKey { return { scope, key, free: this.o.freeAttempts ?? 5, baseMs: MINUTE, maxMs: 60 * MINUTE, forgetMs: DAY }; }
  private addressKey(scope: string, key: string): ThrottleKey { return { scope, key, free: this.o.freeAddressAttempts ?? 50, baseMs: MINUTE, maxMs: 60 * MINUTE, forgetMs: 60 * MINUTE }; }

  // ---- registration and login ----

  async register(q: { username: string; email: string; password: string; jurisdiction?: string | undefined }, from: Origin): Promise<Tokens> {
    if (!USERNAME_RE.test(q.username)) throw bad('username', 'a user name has 3 to 30 letters, digits, dots, dashes or underscores');
    if (q.email.length > 254 || !EMAIL_RE.test(q.email)) throw bad('email', 'this is not an e-mail address');
    const jurisdiction = q.jurisdiction ?? this.o.jurisdictions[0]!;
    if (!this.o.jurisdictions.includes(jurisdiction)) throw bad('jurisdiction', 'players from this place are not accepted');
    await checkPassword(q.password, { username: q.username, breached: this.o.breached });
    // Counted always: this is also what limits how many names somebody can try out.
    await this.throttle.attempt([this.addressKey('register', from.addressKey)]);
    const taken = () => new PlatformError(ErrorCode.INVALID_STATE, 'this user name or e-mail address is already in use', { reason: 'account_exists' });
    if ((await this.o.pool.query('select 1 from accounts where username_key = $1 or email_key = $2', [keyOf(q.username), keyOf(q.email)])).rowCount) throw taken();
    const hash = await this.o.hasher.hash(q.password);
    const now = await this.clock.now(this.o.pool);
    const accountId = randomUUID();
    const { rowCount } = await this.o.pool.query(
      `insert into accounts (account_id, username, username_key, email, email_key, password_hash, password_changed_at, jurisdiction, age_confirmed_at, created_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$7,$7) on conflict do nothing`,
      [accountId, q.username, keyOf(q.username), q.email.trim(), keyOf(q.email), hash, now, jurisdiction],
    );
    if (!rowCount) throw taken();
    const playerId = await this.link(accountId, jurisdiction);
    return this.open(accountId, playerId, from);
  }

  /** The second step of a registration. If it was missed, the next login makes up for it. */
  private async link(accountId: string, jurisdiction: string): Promise<string> {
    const player = await this.o.players.ensure(accountId, jurisdiction);
    await this.o.pool.query('update accounts set player_id = $2 where account_id = $1 and player_id is null', [accountId, player.id]);
    return player.id;
  }

  /** `identifier`: user name or e-mail address. The answer to a wrong one is the same as to a wrong password, and takes as long. */
  async login(identifier: string, password: string, from: Origin): Promise<Tokens> {
    const { rows: [a] } = await this.o.pool.query('select * from accounts where username_key = $1 or email_key = $1', [keyOf(identifier)]);
    // User name and address of one account count together: five attempts for each would be ten.
    const name = a ? this.nameKey('login_account', a.account_id) : this.nameKey('login', keyOf(identifier));
    const address = this.addressKey('login_address', from.addressKey);
    await this.throttle.attempt([address, name]);
    const { ok, outdated } = await this.o.hasher.verify(password, a?.password_hash ?? null);
    if (!a || !ok) throw wrong();
    await this.throttle.succeeded([name], [address]);
    if (outdated) await this.o.pool.query('update accounts set password_hash = $2 where account_id = $1 and password_hash = $3', [a.account_id, await this.o.hasher.hash(password), a.password_hash]);
    const playerId: string = a.player_id ?? (await this.link(a.account_id, a.jurisdiction));
    const { status } = await this.o.players.get(playerId);
    if (CLOSED.has(status)) throw new PlatformError(ErrorCode.FORBIDDEN, 'this account is closed, contact support', { reason: 'account_closed' });
    return this.open(a.account_id, playerId, from);
  }

  // ---- sessions ----

  private async open(accountId: string, playerId: string, from: Origin): Promise<Tokens> {
    const sessionId = randomUUID();
    const refresh = await withTx(this.o.pool, async (c) => {
      const now = await this.clock.now(c);
      await c.query('update accounts set last_login_at = $2 where account_id = $1', [accountId, now]); // also serialises the logins of one account
      await c.query('insert into sessions (session_id, account_id, created_at, last_used_at, expires_at, device, address_key) values ($1,$2,$3,$3,$4,$5,$6)', [sessionId, accountId, now, new Date(now.getTime() + this.sessionTtlMs), from.device.slice(0, 200), from.addressKey]);
      await c.query(
        `update sessions set revoked_at = $2, revoke_reason = 'too_many' where revoked_at is null and session_id in (select session_id from sessions where account_id = $1 and revoked_at is null order by created_at desc, session_id offset $3)`,
        [accountId, now, this.o.maxSessions ?? 10],
      );
      return this.newRefreshToken(c, sessionId, now, new Date(now.getTime() + this.sessionTtlMs));
    });
    return this.tokens(playerId, sessionId, refresh);
  }

  private async newRefreshToken(c: PoolClient, sessionId: string, now: Date, sessionEnd: Date): Promise<{ token: string; expiresAt: Date }> {
    const token = randomToken();
    const expiresAt = new Date(Math.min(now.getTime() + this.refreshTtlMs, sessionEnd.getTime()));
    await c.query('insert into refresh_tokens (token_hash, session_id, created_at, expires_at) values ($1,$2,$3,$4)', [hashToken(token), sessionId, now, expiresAt]);
    return { token, expiresAt };
  }

  private async tokens(playerId: string, sessionId: string, refresh: { token: string; expiresAt: Date }): Promise<Tokens> {
    const { token, expiresAt } = await this.o.jwt.sign({ sub: playerId, sid: sessionId });
    return { accessToken: token, expiresAt: expiresAt.toISOString(), refreshToken: refresh.token, refreshExpiresAt: refresh.expiresAt, playerId };
  }

  /** Exchanges a refresh token for new tokens. A token that was used before ends the session for whoever holds the others. */
  async refresh(token: string): Promise<Tokens> {
    // The outcome is returned and not thrown: an exception would undo the end of the session.
    const next = await withTx(this.o.pool, async (c) => {
      const { rows: [r] } = await c.query(
        `select t.used_at, t.expires_at, s.session_id, s.expires_at as session_end, s.revoked_at, a.player_id from refresh_tokens t join sessions s using (session_id) join accounts a using (account_id) where t.token_hash = $1 for update of t, s`,
        [hashToken(token)],
      );
      if (!r) return null;
      const now = await this.clock.now(c);
      if (r.used_at !== null) { await this.end(c, r.session_id, 'refresh_reuse', now); return null; }
      if (r.revoked_at !== null || r.expires_at <= now || r.session_end <= now || r.player_id === null) return null;
      await c.query('update refresh_tokens set used_at = $2 where token_hash = $1', [hashToken(token), now]);
      await c.query('update sessions set last_used_at = $2 where session_id = $1', [r.session_id, now]);
      return { playerId: r.player_id as string, sessionId: r.session_id as string, refresh: await this.newRefreshToken(c, r.session_id, now, r.session_end) };
    });
    if (!next) throw unauthenticated();
    return this.tokens(next.playerId, next.sessionId, next.refresh);
  }

  /** Who sends this access token. Looks the session up every time, so that a logout holds at once. */
  async authenticate(token: unknown): Promise<Identity> {
    const { sub, sid } = await this.o.jwt.verify(token);
    const [s] = await this.alive([sid]);
    if (!s || s.playerId !== sub) throw unauthenticated();
    return s;
  }

  /** Those of the sessions that have not ended. */
  async alive(sessionIds: string[]): Promise<Identity[]> {
    const now = await this.clock.now(this.o.pool);
    const { rows } = await this.o.pool.query('select s.session_id, s.account_id, a.player_id from sessions s join accounts a using (account_id) where s.session_id::text = any($1) and s.revoked_at is null and s.expires_at > $2 and a.player_id is not null', [sessionIds, now]);
    return rows.map((r) => ({ sessionId: r.session_id, accountId: r.account_id, playerId: r.player_id }));
  }

  private async end(db: Pick<PoolClient, 'query'>, sessionId: string, reason: string, now: Date): Promise<boolean> {
    return !!(await db.query('update sessions set revoked_at = $2, revoke_reason = $3 where session_id = $1 and revoked_at is null', [sessionId, now, reason])).rowCount;
  }

  async logout(me: Identity): Promise<void> { await this.end(this.o.pool, me.sessionId, 'logout', await this.clock.now(this.o.pool)); }

  async sessions(me: Identity): Promise<{ sessionId: string; device: string; createdAt: string; lastUsedAt: string; current: boolean }[]> {
    const now = await this.clock.now(this.o.pool);
    const { rows } = await this.o.pool.query('select * from sessions where account_id = $1 and revoked_at is null and expires_at > $2 order by last_used_at desc', [me.accountId, now]);
    return rows.map((r) => ({ sessionId: r.session_id, device: r.device, createdAt: r.created_at.toISOString(), lastUsedAt: r.last_used_at.toISOString(), current: r.session_id === me.sessionId }));
  }

  /** Ends one of the player's own sessions. */
  async revoke(me: Identity, sessionId: string): Promise<void> {
    const own = (await this.sessions(me)).some((s) => s.sessionId === sessionId);
    if (!own) throw new PlatformError(ErrorCode.NOT_FOUND, 'unknown session');
    await this.end(this.o.pool, sessionId, 'revoked', await this.clock.now(this.o.pool));
  }

  /** Ends every other session too: whoever knew the old password must not stay logged in. */
  async changePassword(me: Identity, current: string, next: string): Promise<void> {
    const { rows: [a] } = await this.o.pool.query('select username, password_hash from accounts where account_id = $1', [me.accountId]);
    const key = this.nameKey('password', me.accountId);
    await this.throttle.attempt([key]);
    if (!(await this.o.hasher.verify(current, a.password_hash)).ok) throw wrong();
    await checkPassword(next, { username: a.username, breached: this.o.breached });
    const hash = await this.o.hasher.hash(next);
    await withTx(this.o.pool, async (c) => {
      const now = await this.clock.now(c);
      const { rowCount } = await c.query('update accounts set password_hash = $2, password_changed_at = $3 where account_id = $1 and password_hash = $4', [me.accountId, hash, now, a.password_hash]);
      if (!rowCount) throw new PlatformError(ErrorCode.INVALID_STATE, 'the password has just been changed');
      await c.query(`update sessions set revoked_at = $2, revoke_reason = 'password_changed' where account_id = $1 and session_id <> $3 and revoked_at is null`, [me.accountId, now, me.sessionId]);
    });
    await this.throttle.succeeded([key]);
  }

  /** For an account that an operator has closed. Runs in the transaction of the event. */
  static async endAll(db: { query(text: string, params?: unknown[]): Promise<unknown> }, playerId: string, reason: string): Promise<void> {
    await db.query('update sessions set revoked_at = clock_timestamp(), revoke_reason = $2 where revoked_at is null and account_id in (select account_id from accounts where player_id = $1)', [playerId, reason]);
  }

  async profile(me: Identity): Promise<{ username: string; email: string }> {
    const { rows: [a] } = await this.o.pool.query('select username, email from accounts where account_id = $1', [me.accountId]);
    return { username: a.username, email: a.email };
  }

  /** Removes what has expired long ago. */
  async prune(): Promise<void> {
    const now = await this.clock.now(this.o.pool);
    await this.o.pool.query('delete from sessions where expires_at < $1', [new Date(now.getTime() - 30 * DAY)]);
    await this.throttle.prune(2 * DAY);
  }

  // ---- for the back office ----

  /** By exact e-mail address, or by the beginning of the user name. */
  async search(text: string, limit = 20): Promise<{ playerId: string; username: string; email: string; createdAt: string }[]> {
    const key = keyOf(text);
    const { rows } = await this.o.pool.query(
      `select * from accounts where player_id is not null and (email_key = $1 or username_key like $2 escape '\\') order by username_key <> $1, username_key limit $3`,
      [key, `${key.replace(/[\\%_]/g, '\\$&')}%`, limit],
    );
    return rows.map((r) => ({ playerId: r.player_id, username: r.username, email: maskEmail(r.email), createdAt: r.created_at.toISOString() }));
  }
  async byPlayer(playerId: string): Promise<{ playerId: string; username: string; email: string; createdAt: string; lastLoginAt: string | null } | null> {
    const { rows: [r] } = await this.o.pool.query('select * from accounts where player_id = $1', [playerId]);
    return r ? { playerId: r.player_id, username: r.username, email: r.email, createdAt: r.created_at.toISOString(), lastLoginAt: r.last_login_at?.toISOString() ?? null } : null;
  }
}

/** `m***@example.com`: enough to recognise an address that one knows. */
export const maskEmail = (email: string): string => email.replace(/^(.).*(@.*)$/, '$1***$2');

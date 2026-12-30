import { randomBytes, randomUUID } from 'node:crypto';
import { DbClock, JwtIssuer, PasswordHasher, Throttle, checkPassword, newTotpSecret, open, otpauthUri, seal, unauthenticated, verifyTotp, type ThrottleKey } from '@gp/auth-kit';
import { ErrorCode, PlatformError } from '@gp/contracts';
import { withTx, type Pool, type PoolClient } from '@gp/db';
import { audit, type Actor, type AuditInput } from './audit';

export interface Admin { adminId: string; username: string; status: 'active' | 'disabled'; roles: string[]; mustChangePassword: boolean; twoFactor: boolean; createdAt: string; lastLoginAt: string | null }
export interface Me extends Admin { sessionId: string; permissions: ReadonlySet<string>; /** The highest of their roles. */ rank: number }
export interface Token { token: string; expiresAt: string }
/** Shown once, to whoever hands them over. */
export interface Credentials { adminId: string; username: string; password: string | null; otpauthUri: string | null }

export interface AdminsOptions {
  pool: Pool;
  jwt: JwtIssuer;
  hasher: PasswordHasher;
  /** Seals the secrets for one-time codes. */
  sealKey: Uint8Array;
  /** `optional`: whoever has no second factor may log in without. Refused as configuration in production. */
  twoFactor: 'required' | 'optional';
  clock?: DbClock;
  breached?: (password: string) => Promise<boolean>;
  /** The name that apps for one-time codes show. */
  issuer?: string;
  idleMs?: number;
  sessionMs?: number;
}

const MINUTE = 60_000;
export const IDLE_MS = 15 * MINUTE;
export const SESSION_MS = 8 * 60 * MINUTE;
/** How long a token is accepted after it has been replaced. */
const ROTATION_GRACE_MS = 30_000;
/** Use is written down at most this often. */
const TOUCH_MS = 30_000;
export const USERNAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{2,29}$/;
const keyOf = (name: string): string => name.normalize('NFKC').trim().toLowerCase();
const wrong = () => new PlatformError(ErrorCode.UNAUTHENTICATED, 'the login is not correct');
export const refuse = (code: ErrorCode, message: string, detail: Record<string, unknown> = {}): never => { throw new PlatformError(code, message, detail); };

const SELECT = `
  select a.*, coalesce((select array_agg(r.role order by r.role) from admin_roles r where r.admin_id = a.admin_id), '{}') as roles,
         coalesce((select max(x.rank) from admin_roles r join roles x using (role) where r.admin_id = a.admin_id), 0) as rank
  from admins a`;
const toAdmin = (r: any): Admin => ({
  adminId: r.admin_id, username: r.username, status: r.status, roles: r.roles, mustChangePassword: r.must_change_password, twoFactor: r.totp_sealed !== null, createdAt: r.created_at.toISOString(), lastLoginAt: r.last_login_at?.toISOString() ?? null,
});

/** What an operator may ask to be done with an account of the back office. */
export type AdminChange =
  | { type: 'create'; username: string; roles: string[] }
  | { type: 'set_roles'; adminId: string; roles: string[] }
  | { type: 'disable' | 'enable' | 'reset_credentials'; adminId: string };

/** Accounts, logins and sessions of operators: a realm of its own that shares nothing with that of the players. */
export class Admins {
  readonly clock: DbClock;
  readonly pool: Pool;
  private readonly throttle: Throttle;
  constructor(private readonly o: AdminsOptions) {
    this.pool = o.pool;
    this.clock = o.clock ?? new DbClock();
    this.throttle = new Throttle(o.pool, this.clock);
  }

  private async note(actor: Actor, input: AuditInput): Promise<void> { await withTx(this.pool, async (c) => audit(c, await this.clock.now(c), actor, input)); }

  // ---- login and sessions ----

  async login(q: { username: string; password: string; code?: string | undefined }, from: { address: string; requestId?: string }): Promise<Token> {
    const nobody: Actor = { id: null, name: q.username, ...from };
    const name: ThrottleKey = { scope: 'admin', key: keyOf(q.username), free: 5, baseMs: MINUTE, maxMs: 60 * MINUTE, forgetMs: 24 * 60 * MINUTE };
    const address: ThrottleKey = { scope: 'admin_address', key: from.address, free: 20, baseMs: MINUTE, maxMs: 60 * MINUTE, forgetMs: 60 * MINUTE };
    try { await this.throttle.attempt([address, name]); } catch (e) {
      await this.note(nobody, { action: 'login_failed', detail: { reason: 'too_many_attempts' } });
      throw e;
    }
    const failed = async (reason: string, answer: PlatformError, a?: any): Promise<never> => {
      await this.note(a ? { ...nobody, id: a.admin_id } : nobody, { action: 'login_failed', ...(a ? { target: { type: 'admin', id: a.admin_id } } : {}), detail: { reason } });
      throw answer;
    };
    const { rows: [a] } = await this.pool.query('select * from admins where username_key = $1', [keyOf(q.username)]);
    const { ok } = await this.o.hasher.verify(q.password, a?.password_hash ?? null);
    if (!a || !ok) return failed(a ? 'password' : 'unknown', wrong(), a);
    if (a.status !== 'active') return failed('disabled', wrong(), a);
    if (a.totp_sealed === null && this.o.twoFactor === 'required') return failed('no_second_factor', new PlatformError(ErrorCode.FORBIDDEN, 'this account has no second factor; it must be set up again', { reason: 'no_second_factor' }), a);

    const sessionId = randomUUID();
    const tokenId = randomUUID();
    const result = await withTx(this.pool, async (c) => {
      const { rows: [fresh] } = await c.query('select * from admins where admin_id = $1 for update', [a.admin_id]);
      const now = await this.clock.now(c);
      if (fresh.status !== 'active' || fresh.password_hash !== a.password_hash) return 'changed';
      if (fresh.totp_sealed !== null) {
        if (q.code === undefined) return 'code_required';
        const step = verifyTotp(open(this.o.sealKey, fresh.totp_sealed, `admin:${a.admin_id}`), q.code, now.getTime(), fresh.totp_last_step === null ? null : Number(fresh.totp_last_step));
        if (step === null) return 'code';
        await c.query('update admins set totp_last_step = $2 where admin_id = $1', [a.admin_id, step]); // under the lock of the row: a code works once
      }
      await c.query('update admins set last_login_at = $2 where admin_id = $1', [a.admin_id, now]);
      await c.query('insert into admin_sessions (session_id, admin_id, token_id, rotated_at, created_at, last_used_at, expires_at, address) values ($1,$2,$3,$4,$4,$4,$5,$6)', [sessionId, a.admin_id, tokenId, now, new Date(now.getTime() + (this.o.sessionMs ?? SESSION_MS)), from.address]);
      await audit(c, now, { id: a.admin_id, name: a.username, ...from }, { action: 'login', target: { type: 'admin', id: a.admin_id }, detail: { twoFactor: fresh.totp_sealed !== null } });
      return 'ok';
    });
    if (result === 'code_required') return failed('code_missing', new PlatformError(ErrorCode.UNAUTHENTICATED, 'enter the code of your app', { reason: 'code_required' }), a);
    if (result !== 'ok') return failed(result === 'code' ? 'code' : 'changed', wrong(), a);
    await this.throttle.succeeded([name], [address]);
    return this.token(a.admin_id, sessionId, tokenId);
  }

  private async token(adminId: string, sessionId: string, tokenId: string): Promise<Token> {
    const { token, expiresAt } = await this.o.jwt.sign({ sub: adminId, sid: sessionId, jti: tokenId });
    return { token, expiresAt: expiresAt.toISOString() };
  }

  /** Who sends this token, with the rights that they have now. Counts as use of the session. */
  async authenticate(raw: unknown): Promise<Me> {
    const { sub, sid, jti } = await this.o.jwt.verify(raw);
    const { rows: [r] } = await this.pool.query(
      `select a.*, s.session_id, s.token_id, s.previous_token_id, s.rotated_at, s.last_used_at, s.expires_at, s.revoked_at,
              coalesce((select array_agg(p.permission) from admin_roles x join role_permissions p using (role) where x.admin_id = a.admin_id), '{}') as permissions
       from (${SELECT}) a join admin_sessions s on s.admin_id = a.admin_id where s.session_id::text = $1 and a.admin_id::text = $2`, [sid, sub]);
    if (!r) throw unauthenticated();
    const now = await this.clock.now(this.pool);
    const current = jti === r.token_id || (jti !== undefined && jti === r.previous_token_id && now.getTime() - r.rotated_at.getTime() < ROTATION_GRACE_MS);
    const idle = now.getTime() - r.last_used_at.getTime();
    if (!current || r.status !== 'active' || r.revoked_at !== null || r.expires_at <= now || idle >= (this.o.idleMs ?? IDLE_MS)) throw unauthenticated();
    if (idle >= TOUCH_MS) await this.pool.query('update admin_sessions set last_used_at = greatest(last_used_at, $2) where session_id = $1', [r.session_id, now]);
    return { ...toAdmin(r), sessionId: r.session_id, permissions: new Set(r.permissions), rank: r.rank };
  }

  /** A new token for a session in use. The old one ends some seconds later. */
  async renew(me: Me): Promise<Token> {
    const tokenId = randomUUID();
    const now = await this.clock.now(this.pool);
    const { rowCount } = await this.pool.query('update admin_sessions set previous_token_id = token_id, token_id = $2, rotated_at = $3 where session_id = $1 and revoked_at is null', [me.sessionId, tokenId, now]);
    if (!rowCount) throw unauthenticated();
    return this.token(me.adminId, me.sessionId, tokenId);
  }

  private endSessions(c: Pick<PoolClient, 'query'>, adminId: string, reason: string, now: Date, except: string | null = null) {
    return c.query('update admin_sessions set revoked_at = $2, revoke_reason = $3 where admin_id = $1 and revoked_at is null and session_id::text is distinct from $4', [adminId, now, reason, except]);
  }

  async logout(me: Me, actor: Actor): Promise<void> {
    await withTx(this.pool, async (c) => {
      const now = await this.clock.now(c);
      await c.query(`update admin_sessions set revoked_at = $2, revoke_reason = 'logout' where session_id = $1 and revoked_at is null`, [me.sessionId, now]);
      await audit(c, now, actor, { action: 'logout', target: { type: 'admin', id: me.adminId } });
    });
  }

  async changePassword(me: Me, actor: Actor, current: string, next: string): Promise<void> {
    const key: ThrottleKey = { scope: 'admin_password', key: me.adminId, free: 5, baseMs: MINUTE, maxMs: 60 * MINUTE, forgetMs: 24 * 60 * MINUTE };
    await this.throttle.attempt([key]);
    const { rows: [a] } = await this.pool.query('select password_hash from admins where admin_id = $1', [me.adminId]);
    if (!(await this.o.hasher.verify(current, a.password_hash)).ok) {
      await this.note(actor, { action: 'password_change_failed', target: { type: 'admin', id: me.adminId } });
      throw wrong();
    }
    if (current === next) refuse(ErrorCode.VALIDATION, 'choose another password than the present one', { reason: 'same_password' });
    await checkPassword(next, { username: me.username, breached: this.o.breached });
    const hash = await this.o.hasher.hash(next);
    await withTx(this.pool, async (c) => {
      const now = await this.clock.now(c);
      const { rowCount } = await c.query('update admins set password_hash = $2, must_change_password = false where admin_id = $1 and password_hash = $3', [me.adminId, hash, a.password_hash]);
      if (!rowCount) refuse(ErrorCode.INVALID_STATE, 'the password has just been changed');
      await this.endSessions(c, me.adminId, 'password_changed', now, me.sessionId);
      await audit(c, now, actor, { action: 'password_changed', target: { type: 'admin', id: me.adminId } });
    });
    await this.throttle.succeeded([key]);
  }

  // ---- accounts ----

  async list(): Promise<Admin[]> { return (await this.pool.query(`${SELECT} order by a.username_key`)).rows.map(toAdmin); }
  async roles(): Promise<{ role: string; rank: number; permissions: string[] }[]> {
    return (await this.pool.query('select r.role, r.rank, array_agg(p.permission order by p.permission) as permissions from roles r left join role_permissions p using (role) group by r.role, r.rank order by r.rank desc, r.role')).rows;
  }

  /** From the command line, by somebody who has access to the machine: there may be no operator yet who could do it. */
  async bootstrap(q: { username: string; password: string; roles: string[]; totp: boolean; mustChangePassword: boolean }, actor: Actor): Promise<Credentials> {
    await checkPassword(q.password, { username: q.username, breached: this.o.breached });
    if (this.o.twoFactor === 'required' && !q.totp) refuse(ErrorCode.VALIDATION, 'a second factor is required (ADMIN_2FA)', { reason: 'totp' });
    const hash = await this.o.hasher.hash(q.password);
    return withTx(this.pool, async (c) => {
      const now = await this.clock.now(c);
      const created = await this.insert(c, now, { username: q.username, roles: q.roles, hash, totp: q.totp, mustChange: q.mustChangePassword, by: actor.name });
      await audit(c, now, actor, { action: 'admin_created', target: { type: 'admin', id: created.adminId }, after: { username: q.username, roles: [...q.roles].sort(), twoFactor: q.totp } });
      return { ...created, password: null };
    });
  }

  private async insert(c: PoolClient, now: Date, q: { username: string; roles: string[]; hash: string; totp: boolean; mustChange: boolean; by: string }): Promise<Omit<Credentials, 'password'>> {
    if (!USERNAME_RE.test(q.username)) refuse(ErrorCode.VALIDATION, 'a user name has 3 to 30 letters, digits, dots, dashes or underscores', { reason: 'username' });
    const adminId = randomUUID();
    const totp = q.totp ? newTotpSecret() : null;
    const { rowCount } = await c.query(
      `insert into admins (admin_id, username, username_key, password_hash, status, must_change_password, totp_sealed, created_by, created_at) values ($1,$2,$3,$4,'active',$5,$6,$7,$8) on conflict (username_key) do nothing`,
      [adminId, q.username, keyOf(q.username), q.hash, q.mustChange, totp && seal(this.o.sealKey, totp, `admin:${adminId}`), q.by, now],
    );
    if (!rowCount) refuse(ErrorCode.INVALID_STATE, 'this user name is in use', { reason: 'username_in_use' });
    await this.writeRoles(c, adminId, q.roles);
    return { adminId, username: q.username, otpauthUri: totp && otpauthUri(this.o.issuer ?? 'GP back office', q.username, totp) };
  }

  private async ranks(c: Pick<PoolClient, 'query'>, roles: string[]): Promise<number> {
    const { rows } = await c.query('select role, rank from roles where role = any($1)', [roles]);
    if (roles.length === 0 || rows.length !== new Set(roles).size) refuse(ErrorCode.VALIDATION, 'name at least one role, and only those that exist', { reason: 'roles' });
    return Math.max(...rows.map((r) => r.rank));
  }
  private async writeRoles(c: PoolClient, adminId: string, roles: string[]): Promise<void> {
    await this.ranks(c, roles);
    await c.query('delete from admin_roles where admin_id = $1', [adminId]);
    for (const role of new Set(roles)) await c.query('insert into admin_roles (admin_id, role) values ($1,$2)', [adminId, role]);
  }

  /** Serialises everything that adds or removes superadmins. */
  static async lockSuperadmins(c: PoolClient): Promise<string[]> {
    await c.query(`select pg_advisory_xact_lock(hashtextextended('superadmins', 0))`);
    return (await c.query(`select a.admin_id from admins a join admin_roles r using (admin_id) where r.role = 'superadmin' and a.status = 'active'`)).rows.map((r) => r.admin_id);
  }

  /** The account that a change is about, or null for a new one. */
  private async target(c: PoolClient, change: AdminChange): Promise<(Admin & { rank: number }) | null> {
    if (change.type === 'create') return null;
    const { rows: [r] } = await c.query(`${SELECT} where a.admin_id::text = $1 for update of a`, [change.adminId]);
    return r ? { ...toAdmin(r), rank: r.rank } : refuse(ErrorCode.NOT_FOUND, 'unknown operator');
  }

  /**
   * Whether `me` may do this at all, and whether it concerns a superadmin. Throws otherwise. `deciding`: somebody else has asked for it,
   * so that it may also be about `me`.
   */
  async examine(c: PoolClient, me: Pick<Me, 'adminId' | 'rank'>, change: AdminChange, deciding = false): Promise<{ concernsSuperadmin: boolean; before: object | null }> {
    const supers = await Admins.lockSuperadmins(c);
    const t = await this.target(c, change);
    const above = () => refuse(ErrorCode.FORBIDDEN, 'this ranks above your own role', { reason: 'rank' });
    const roles = change.type === 'create' || change.type === 'set_roles' ? change.roles : [];
    if ((change.type === 'create' || change.type === 'set_roles') && (await this.ranks(c, roles)) > me.rank) above();
    if (change.type === 'create' && !USERNAME_RE.test(change.username)) refuse(ErrorCode.VALIDATION, 'a user name has 3 to 30 letters, digits, dots, dashes or underscores', { reason: 'username' });
    if (t && t.rank > me.rank) above();
    if (t && t.adminId === me.adminId && !deciding) refuse(ErrorCode.FORBIDDEN, 'nobody changes their own account here', { reason: 'own_account' });
    if (t && supers.length === 1 && supers[0] === t.adminId && (change.type === 'disable' || (change.type === 'set_roles' && !roles.includes('superadmin')))) refuse(ErrorCode.INVALID_STATE, 'the last superadmin must stay one', { reason: 'last_superadmin' });
    return { concernsSuperadmin: roles.includes('superadmin') || (t?.roles.includes('superadmin') ?? false), before: t && { username: t.username, roles: t.roles, status: t.status } };
  }

  /** What `apply` needs and what takes too long for a transaction. */
  async prepare(change: AdminChange): Promise<{ password: string; hash: string } | null> {
    if (change.type !== 'create' && change.type !== 'reset_credentials') return null;
    const password = randomBytes(15).toString('base64url');
    return { password, hash: await this.o.hasher.hash(password) };
  }

  /** Makes the change. Call `examine` before, in the same transaction. */
  async apply(c: PoolClient, now: Date, actor: Actor, change: AdminChange, prepared: { password: string; hash: string } | null, before: object | null): Promise<Credentials | null> {
    const totp = this.o.twoFactor === 'required';
    if (change.type === 'create') {
      const created = await this.insert(c, now, { username: change.username, roles: change.roles, hash: prepared!.hash, totp, mustChange: true, by: actor.name });
      await audit(c, now, actor, { action: 'admin_created', target: { type: 'admin', id: created.adminId }, after: { username: change.username, roles: [...change.roles].sort(), twoFactor: totp } });
      return { ...created, password: prepared!.password };
    }
    const { adminId } = change;
    let credentials: Credentials | null = null;
    let after: object;
    if (change.type === 'set_roles') { await this.writeRoles(c, adminId, change.roles); after = { roles: [...change.roles].sort() }; }
    else if (change.type === 'reset_credentials') {
      const { rows: [a] } = await c.query('select username from admins where admin_id = $1', [adminId]);
      const secret = totp ? newTotpSecret() : null;
      await c.query('update admins set password_hash = $2, must_change_password = true, totp_sealed = $3, totp_last_step = null where admin_id = $1', [adminId, prepared!.hash, secret && seal(this.o.sealKey, secret, `admin:${adminId}`)]);
      credentials = { adminId, username: a.username, password: prepared!.password, otpauthUri: secret && otpauthUri(this.o.issuer ?? 'GP back office', a.username, secret) };
      after = { credentials: 'reset' };
    } else { await c.query('update admins set status = $2 where admin_id = $1', [adminId, change.type === 'disable' ? 'disabled' : 'active']); after = { status: change.type === 'disable' ? 'disabled' : 'active' }; }
    if (change.type === 'disable' || change.type === 'reset_credentials') await this.endSessions(c, adminId, change.type, now);
    await audit(c, now, actor, { action: `admin_${change.type}`, target: { type: 'admin', id: adminId }, before, after });
    return credentials;
  }

  async prune(): Promise<void> {
    const now = await this.clock.now(this.pool);
    await this.pool.query('delete from admin_sessions where expires_at < $1', [new Date(now.getTime() - 90 * 24 * 60 * MINUTE)]);
    await this.throttle.prune(2 * 24 * 60 * MINUTE);
  }
}

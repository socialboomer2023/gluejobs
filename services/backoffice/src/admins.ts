import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { DbClock, JwtIssuer, PasswordHasher, Throttle, checkPassword, base32, newTotpSecret, addressKey, open, otpauthUri, seal, unauthenticated, verifyTotp, type ThrottleKey } from '@gp/auth-kit';
import { ErrorCode, PlatformError } from '@gp/contracts';
import { withTx, type Pool, type PoolClient } from '@gp/db';
import { audit, type Actor, type AuditInput } from './audit';

export interface Admin { adminId: string; username: string; status: 'active' | 'disabled'; roles: string[]; mustChangePassword: boolean; twoFactor: boolean; /** They have a code and have not set up their login yet. */ awaitingActivation: boolean; createdAt: string; lastLoginAt: string | null }
export interface Me extends Admin { sessionId: string; permissions: ReadonlySet<string>; /** The highest of their roles. */ rank: number }
export interface Token { token: string; expiresAt: string }
/** The account that the command line has made. The second factor is shown once, to whoever sits there. */
export interface Bootstrapped { adminId: string; username: string; otpauthUri: string | null }
/**
 * What an operator needs to set up their login, shown once to whoever hands it over. It cannot log in. When two people decide, each of
 * them gets one half, so that neither can take the account; the operator needs both.
 */
export interface Activation { adminId: string | null; username: string; activationCode: string; part: 'whole' | 'first' | 'second'; expiresAt: string | null }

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
  /** For counters. */
  onLogin?: (outcome: 'ok' | 'failed' | 'throttled') => unknown;
}

const MINUTE = 60_000;
export const IDLE_MS = 15 * MINUTE;
export const SESSION_MS = 8 * 60 * MINUTE;
/** How long a token is accepted after it has been replaced. */
const ROTATION_GRACE_MS = 30_000;
/** Use is written down at most this often. */
const TOUCH_MS = 30_000;
/** Entries in the trail per hour for what anybody can cause without a login: for all unknown names together, and for one operator who has to wait. The rest is counted. */
export const UNKNOWN_ENTRIES = 20;
export const WAITING_ENTRIES = 3;
/** How long the code for the first login is good. */
export const ACTIVATION_MS = 72 * 60 * MINUTE;
export const USERNAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{2,29}$/;
const keyOf = (name: string): string => name.normalize('NFKC').trim().toLowerCase();
const UNKNOWN: Actor = { id: null, name: 'unknown' };
const wrong = () => new PlatformError(ErrorCode.UNAUTHENTICATED, 'the login is not correct');
export const refuse = (code: ErrorCode, message: string, detail: Record<string, unknown> = {}): never => { throw new PlatformError(code, message, detail); };

const sha = (s: string): string => createHash('sha256').update(s).digest('hex');
/** Half of a code: 80 random bits, in groups that can be read out. */
const newHalf = (): string => base32(randomBytes(10)).match(/.{4}/g)!.join('-');
const HALF = 16;
const plainCode = (code: string): string => code.toUpperCase().replace(/[\s-]/g, '');
export const halfHash = (half: string): string => sha(plainCode(half));
const activationHash = (first: string, second: string): string => sha(first + second);

/** Rights with which somebody moves money or decides about operators. Roles are data, so it is the rights that count. */
const SENSITIVE = `(p.permission like 'adjustment.%' or p.permission like 'refund.%' or p.permission in ('admin.manage', 'admin.approve'))`;

const SELECT = `
  select a.*, coalesce((select array_agg(r.role order by r.role) from admin_roles r where r.admin_id = a.admin_id), '{}') as roles,
         coalesce((select max(x.rank) from admin_roles r join roles x using (role) where r.admin_id = a.admin_id), 0) as rank
  from admins a`;
const toAdmin = (r: any): Admin => ({
  adminId: r.admin_id, username: r.username, status: r.status, roles: r.roles, mustChangePassword: r.must_change_password, twoFactor: r.totp_sealed !== null, awaitingActivation: r.activation_hash !== null, createdAt: r.created_at.toISOString(), lastLoginAt: r.last_login_at?.toISOString() ?? null,
});

/** What an operator may ask to be done with an account of the back office. */
export type AdminChange =
  | { type: 'create'; username: string; roles: string[] }
  | { type: 'set_roles'; adminId: string; roles: string[] }
  | { type: 'disable' | 'enable' | 'reset_credentials'; adminId: string };

/** What `examine` has found out about a change. */
export interface Examined {
  concernsSuperadmin: boolean;
  /** Somebody gets rights that move money or decide about operators, or a new way into an account that has them. */
  givesPower: boolean;
  /** The operator has to set up their login (again). */
  activates: boolean;
  /** Superadmins who could decide about it, besides the one who asks. */
  others: number;
  username: string;
  before: object | null;
}

/** Accounts, logins and sessions of operators: a realm of its own that shares nothing with that of the players. */
export class Admins {
  readonly clock: DbClock;
  readonly pool: Pool;
  private readonly throttle: Throttle;
  /** For what must be recognisable again, but not readable: made of the key that is not in the database. */
  private readonly pepper: string;
  constructor(private readonly o: AdminsOptions) {
    this.pool = o.pool;
    this.clock = o.clock ?? new DbClock();
    this.throttle = new Throttle(o.pool, this.clock);
    this.pepper = createHmac('sha256', o.sealKey).update('pseudonyms').digest('hex');
  }

  private async note(actor: Actor, input: AuditInput): Promise<void> { await withTx(this.pool, async (c) => audit(c, await this.clock.now(c), actor, input)); }

  /** What limits count for: one IPv6 customer usually has a whole /64. */
  networkOf(address: string): string { return addressKey(address, this.pepper); }
  /** The same text gives the same value, and only here. */
  pseudonym(text: string): string { return createHmac('sha256', this.pepper).update(`text:${text.normalize('NFKC').trim().toLowerCase()}`).digest('hex').slice(0, 16); }

  /** As `note`, but only `limit` times in an hour for one subject. `prune` writes down the sum. */
  private async noteSome(subject: string, limit: number, actor: Actor, input: AuditInput): Promise<void> {
    await withTx(this.pool, async (c) => {
      const now = await this.clock.now(c);
      const { rows: [f] } = await c.query(
        `insert into admin_login_failures as f (hour, subject, attempts, entries) values (date_trunc('hour', $1::timestamptz), $2, 1, 1)
         on conflict (hour, subject) do update set attempts = f.attempts + 1, entries = least(f.entries + 1, $3) returning attempts`, [now, subject, limit]);
      if (Number(f.attempts) <= limit) await audit(c, now, actor, input);
    });
  }

  private addressLimit(address: string): ThrottleKey { return { scope: 'admin_address', key: this.networkOf(address), free: 20, baseMs: MINUTE, maxMs: 60 * MINUTE, forgetMs: 60 * MINUTE }; }

  // ---- login and sessions ----

  async login(q: { username: string; password: string; code?: string | undefined }, from: { address: string; requestId?: string }): Promise<Token> {
    const { rows: [a] } = await this.pool.query('select * from admins where username_key = $1', [keyOf(q.username)]);
    // A name that nobody has is not written down: people type passwords into the wrong field, and the trail is for ever.
    const who: Actor = a ? { id: a.admin_id, name: a.username, ...from } : { ...UNKNOWN, ...from };
    const name: ThrottleKey = { scope: 'admin', key: keyOf(q.username), free: 5, baseMs: MINUTE, maxMs: 60 * MINUTE, forgetMs: 24 * 60 * MINUTE };
    const address = this.addressLimit(from.address);
    try { await this.throttle.attempt([address, name]); } catch (e) {
      this.o.onLogin?.('throttled');
      const input = { action: 'login_failed', ...(a ? { target: { type: 'admin', id: a.admin_id } } : {}), detail: { reason: 'too_many_attempts' } };
      await this.noteSome(a?.admin_id ?? 'unknown', a ? WAITING_ENTRIES : UNKNOWN_ENTRIES, who, input);
      throw e;
    }
    const failed = async (reason: string, answer: PlatformError): Promise<never> => {
      this.o.onLogin?.('failed');
      // For a name that exists, the wait after five attempts limits how many there can be.
      const write = a ? (i: AuditInput) => this.note(who, i) : (i: AuditInput) => this.noteSome('unknown', UNKNOWN_ENTRIES, who, i);
      await write({ action: 'login_failed', ...(a ? { target: { type: 'admin', id: a.admin_id } } : {}), detail: { reason } });
      throw answer;
    };
    const { ok } = await this.o.hasher.verify(q.password, a?.password_hash ?? null);
    if (!a || !ok) return failed(!a ? 'unknown' : a.activation_hash !== null ? 'not_activated' : 'password', wrong());
    if (a.status !== 'active') return failed('disabled', wrong());
    if (a.totp_sealed === null && this.o.twoFactor === 'required') return failed('no_second_factor', new PlatformError(ErrorCode.FORBIDDEN, 'this account has no second factor; it must be set up again', { reason: 'no_second_factor' }));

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
    if (result === 'code_required') return failed('code_missing', new PlatformError(ErrorCode.UNAUTHENTICATED, 'enter the code of your app', { reason: 'code_required' }));
    if (result !== 'ok') return failed(result === 'code' ? 'code' : 'changed', wrong());
    await this.throttle.succeeded([name], [address]);
    this.o.onLogin?.('ok');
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
  async bootstrap(q: { username: string; password: string; roles: string[]; totp: boolean; mustChangePassword: boolean }, actor: Actor): Promise<Bootstrapped> {
    await checkPassword(q.password, { username: q.username, breached: this.o.breached });
    if (this.o.twoFactor === 'required' && !q.totp) refuse(ErrorCode.VALIDATION, 'a second factor is required (ADMIN_2FA)', { reason: 'totp' });
    const hash = await this.o.hasher.hash(q.password);
    return withTx(this.pool, async (c) => {
      const now = await this.clock.now(c);
      const totp = q.totp ? newTotpSecret() : null;
      const adminId = await this.insert(c, now, { username: q.username, roles: q.roles, by: actor.name, mustChange: q.mustChangePassword, login: (id) => ({ hash, totp: totp && seal(this.o.sealKey, totp, `admin:${id}`) }) });
      await audit(c, now, actor, { action: 'admin_created', target: { type: 'admin', id: adminId }, after: { username: q.username, roles: [...q.roles].sort(), twoFactor: q.totp } });
      return { adminId, username: q.username, otpauthUri: totp && otpauthUri(this.o.issuer ?? 'GP back office', q.username, totp) };
    });
  }

  private async insert(c: PoolClient, now: Date, q: { username: string; roles: string[]; by: string; mustChange: boolean; login: (adminId: string) => { hash: string; totp: string | null } | { activation: string; expiresAt: Date } }): Promise<string> {
    if (!USERNAME_RE.test(q.username)) refuse(ErrorCode.VALIDATION, 'a user name has 3 to 30 letters, digits, dots, dashes or underscores', { reason: 'username' });
    const adminId = randomUUID();
    const l = q.login(adminId);
    const { rowCount } = await c.query(
      `insert into admins (admin_id, username, username_key, password_hash, status, must_change_password, totp_sealed, created_by, created_at, activation_hash, activation_expires_at) values ($1,$2,$3,$4,'active',$5,$6,$7,$8,$9,$10) on conflict (username_key) do nothing`,
      [adminId, q.username, keyOf(q.username), 'hash' in l ? l.hash : null, q.mustChange, 'hash' in l ? l.totp : null, q.by, now, 'hash' in l ? null : l.activation, 'hash' in l ? null : l.expiresAt],
    );
    if (!rowCount) refuse(ErrorCode.INVALID_STATE, 'this user name is in use', { reason: 'username_in_use' });
    await this.writeRoles(c, adminId, q.roles);
    return adminId;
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

  private async power(c: Pick<PoolClient, 'query'>, roles: string[]): Promise<Set<string>> {
    return new Set((await c.query(`select p.permission from role_permissions p where p.role = any($1) and ${SENSITIVE}`, [roles])).rows.map((r) => r.permission));
  }

  /** Serialises everything that adds or removes superadmins. Those who have not set up their login yet can do nothing, and do not count. */
  static async lockSuperadmins(c: PoolClient): Promise<string[]> {
    await c.query(`select pg_advisory_xact_lock(hashtextextended('superadmins', 0))`);
    return (await c.query(`select a.admin_id from admins a join admin_roles r using (admin_id) where r.role = 'superadmin' and a.status = 'active' and a.activation_hash is null`)).rows.map((r) => r.admin_id);
  }

  /** The account that a change is about, or null for a new one. */
  private async target(c: PoolClient, change: AdminChange): Promise<(Admin & { rank: number }) | null> {
    if (change.type === 'create') return null;
    const { rows: [r] } = await c.query(`${SELECT} where a.admin_id::text = $1 for update of a`, [change.adminId]);
    return r ? { ...toAdmin(r), rank: r.rank } : refuse(ErrorCode.NOT_FOUND, 'unknown operator');
  }

  /**
   * Whether `me` may do this at all, and what it means. Throws if they may not. `deciding`: somebody else has asked for it, so that it
   * may also be about `me`, but nobody agrees to rights of their own.
   */
  async examine(c: PoolClient, me: Pick<Me, 'adminId' | 'rank'>, change: AdminChange, deciding = false): Promise<Examined> {
    const supers = await Admins.lockSuperadmins(c);
    const t = await this.target(c, change);
    const above = () => refuse(ErrorCode.FORBIDDEN, 'this ranks above your own role', { reason: 'rank' });
    const roles = change.type === 'create' || change.type === 'set_roles' ? change.roles : [];
    if ((change.type === 'create' || change.type === 'set_roles') && (await this.ranks(c, roles)) > me.rank) above();
    if (change.type === 'create' && !USERNAME_RE.test(change.username)) refuse(ErrorCode.VALIDATION, 'a user name has 3 to 30 letters, digits, dots, dashes or underscores', { reason: 'username' });
    if (t && t.rank > me.rank) above();
    const x = await this.meaning(c, change, t);
    if (t && t.adminId === me.adminId && (!deciding || (change.type === 'set_roles' && x.givesPower))) refuse(ErrorCode.FORBIDDEN, 'nobody changes their own account here', { reason: 'own_account' });
    if (t && supers.length === 1 && supers[0] === t.adminId && (change.type === 'disable' || change.type === 'reset_credentials' || (change.type === 'set_roles' && !roles.includes('superadmin')))) refuse(ErrorCode.INVALID_STATE, 'the last superadmin must stay one', { reason: 'last_superadmin' });
    const { rows: [n] } = await c.query(
      `select count(*)::int as n from admins a where a.status = 'active' and a.activation_hash is null and a.admin_id::text <> $1 and ($2::text is null or a.admin_id::text <> $2)
         and exists (select 1 from admin_roles r join role_permissions p using (role) where r.admin_id = a.admin_id and p.permission = 'admin.approve')`, [me.adminId, change.type === 'set_roles' && x.givesPower ? change.adminId : null]);
    return { concernsSuperadmin: roles.includes('superadmin') || (t?.roles.includes('superadmin') ?? false), ...x, others: n.n };
  }

  private async meaning(c: PoolClient, change: AdminChange, t: Admin | null): Promise<Pick<Examined, 'givesPower' | 'activates' | 'username' | 'before'>> {
    const has = await this.power(c, t?.roles ?? []);
    const givesPower = change.type === 'create' || change.type === 'set_roles' ? [...(await this.power(c, change.roles))].some((p) => !has.has(p)) : change.type !== 'disable' && has.size > 0;
    // Whoever has made an account for somebody harmless may know its login: with new power it starts anew.
    const activates = change.type === 'create' || change.type === 'reset_credentials' || (change.type === 'set_roles' && givesPower);
    return { givesPower, activates, username: change.type === 'create' ? change.username : t!.username, before: t && { username: t.username, roles: t.roles, status: t.status } };
  }

  /** The half of the code for whoever asks for a change that somebody else decides. */
  firstHalf(username: string): { hash: string; activation: Activation } {
    const half = newHalf();
    return { hash: halfHash(half), activation: { adminId: null, username, activationCode: half, part: 'first', expiresAt: null } };
  }

  /** Makes the change. Call `examine` before, in the same transaction. `first`: the hash of the half that the maker has. `alone`: it would have taken two people. */
  async apply(c: PoolClient, now: Date, actor: Actor, change: AdminChange, x: Pick<Examined, 'activates' | 'username' | 'before'>, o: { first?: string | null; alone?: boolean } = {}): Promise<Activation | null> {
    const detail = o.alone ? { withoutSecondPerson: true } : {};
    let code: { hash: string; expiresAt: Date; activation: Activation } | null = null;
    if (x.activates) {
      const [one, two] = [newHalf(), newHalf()];
      const expiresAt = new Date(now.getTime() + ACTIVATION_MS);
      code = {
        hash: activationHash(o.first ?? halfHash(one), halfHash(two)), expiresAt,
        activation: { adminId: change.type === 'create' ? null : change.adminId, username: x.username, activationCode: o.first ? two : `${one}-${two}`, part: o.first ? 'second' : 'whole', expiresAt: expiresAt.toISOString() },
      };
    }
    if (change.type === 'create') {
      const adminId = await this.insert(c, now, { username: change.username, roles: change.roles, by: actor.name, mustChange: false, login: () => ({ activation: code!.hash, expiresAt: code!.expiresAt }) });
      await audit(c, now, actor, { action: 'admin_created', target: { type: 'admin', id: adminId }, after: { username: change.username, roles: [...change.roles].sort() }, detail });
      return { ...code!.activation, adminId };
    }
    const { adminId } = change;
    let after: object;
    if (change.type === 'set_roles') { await this.writeRoles(c, adminId, change.roles); after = { roles: [...change.roles].sort(), ...(code ? { credentials: 'reset' } : {}) }; }
    else if (change.type === 'reset_credentials') after = { credentials: 'reset' };
    else { await c.query('update admins set status = $2 where admin_id = $1', [adminId, change.type === 'disable' ? 'disabled' : 'active']); after = { status: change.type === 'disable' ? 'disabled' : 'active' }; }
    if (code) await c.query('update admins set password_hash = null, must_change_password = false, totp_sealed = null, totp_last_step = null, activation_hash = $2, activation_expires_at = $3, activation_totp_sealed = null where admin_id = $1', [adminId, code.hash, code.expiresAt]);
    if (code || change.type === 'disable') await this.endSessions(c, adminId, change.type, now);
    await audit(c, now, actor, { action: `admin_${change.type}`, target: { type: 'admin', id: adminId }, before: x.before, after, detail });
    return code?.activation ?? null;
  }

  /** From the command line, by somebody who has access to the machine: for when there is no second superadmin who could agree. */
  async byCommand(change: { type: 'set_roles'; username: string; roles: string[] } | { type: 'enable' | 'reset_credentials'; username: string }, actor: Actor): Promise<Activation | null> {
    return withTx(this.pool, async (c) => {
      await Admins.lockSuperadmins(c);
      const { rows: [r] } = await c.query('select admin_id from admins where username_key = $1', [keyOf(change.username)]);
      if (!r) refuse(ErrorCode.NOT_FOUND, 'unknown operator');
      const { username: _, ...rest } = change;
      const full = { ...rest, adminId: r.admin_id } as AdminChange;
      if (full.type === 'set_roles') await this.ranks(c, full.roles);
      return this.apply(c, await this.clock.now(c), actor, full, await this.meaning(c, full, await this.target(c, full)));
    });
  }

  // ---- the first login ----

  /** The account that this code is for. Whatever is wrong with it, the answer is the same. */
  private async withCode(q: { username: string; code: string }, from: { address: string; requestId?: string }): Promise<any> {
    const name: ThrottleKey = { scope: 'admin_activation', key: keyOf(q.username), free: 5, baseMs: MINUTE, maxMs: 60 * MINUTE, forgetMs: 24 * 60 * MINUTE };
    const address = this.addressLimit(from.address);
    await this.throttle.attempt([address, name]);
    const { rows: [a] } = await this.pool.query('select * from admins where username_key = $1', [keyOf(q.username)]);
    const now = await this.clock.now(this.pool);
    const code = plainCode(q.code);
    const right = a?.activation_hash != null && code.length === 2 * HALF && activationHash(halfHash(code.slice(0, HALF)), halfHash(code.slice(HALF))) === a.activation_hash;
    const reason = !a ? 'unknown' : !right ? 'code' : a.status !== 'active' ? 'disabled' : a.activation_expires_at <= now ? 'expired' : null;
    if (reason !== null) {
      if (a) await this.note({ id: a.admin_id, name: a.username, ...from }, { action: 'activation_failed', target: { type: 'admin', id: a.admin_id }, detail: { reason } });
      else await this.noteSome('unknown', UNKNOWN_ENTRIES, { ...UNKNOWN, ...from }, { action: 'activation_failed', detail: { reason } });
      throw new PlatformError(ErrorCode.UNAUTHENTICATED, 'this name and code are not good, or not any more: ask for a new code');
    }
    await this.throttle.succeeded([name], [address]);
    return a;
  }

  /** The secret for the app of the operator, who proves with `activate` that they have it. The same again if they ask again. */
  async startActivation(q: { username: string; code: string }, from: { address: string; requestId?: string }): Promise<{ username: string; expiresAt: string; otpauthUri: string | null }> {
    const a = await this.withCode(q, from);
    const known = { username: a.username as string, expiresAt: a.activation_expires_at.toISOString() as string };
    if (this.o.twoFactor !== 'required') return { ...known, otpauthUri: null };
    const fresh = seal(this.o.sealKey, newTotpSecret(), `admin:${a.admin_id}`);
    const { rows: [r] } = await this.pool.query('update admins set activation_totp_sealed = coalesce(activation_totp_sealed, $3) where admin_id = $1 and activation_hash = $2 returning activation_totp_sealed', [a.admin_id, a.activation_hash, fresh]);
    if (!r) refuse(ErrorCode.INVALID_STATE, 'this login has just been set up');
    return { ...known, otpauthUri: otpauthUri(this.o.issuer ?? 'GP back office', a.username, open(this.o.sealKey, r.activation_totp_sealed, `admin:${a.admin_id}`)) };
  }

  async activate(q: { username: string; code: string; password: string; totp?: string | undefined }, from: { address: string; requestId?: string }): Promise<void> {
    const a = await this.withCode(q, from);
    await checkPassword(q.password, { username: a.username, breached: this.o.breached });
    const hash = await this.o.hasher.hash(q.password);
    await withTx(this.pool, async (c) => {
      const { rows: [r] } = await c.query('select * from admins where admin_id = $1 for update', [a.admin_id]);
      const now = await this.clock.now(c);
      if (r.activation_hash !== a.activation_hash || r.status !== 'active') refuse(ErrorCode.INVALID_STATE, 'this login has just been set up');
      let step: number | null = null;
      if (this.o.twoFactor === 'required') {
        if (r.activation_totp_sealed === null) refuse(ErrorCode.INVALID_STATE, 'begin with the app for one-time codes', { reason: 'activation_not_started' });
        step = verifyTotp(open(this.o.sealKey, r.activation_totp_sealed, `admin:${a.admin_id}`), q.totp, now.getTime(), null);
        if (step === null) refuse(ErrorCode.VALIDATION, 'the code of the app is not right', { reason: 'totp' });
      }
      await c.query('update admins set password_hash = $2, must_change_password = false, totp_sealed = $3, totp_last_step = $4, activation_hash = null, activation_expires_at = null, activation_totp_sealed = null where admin_id = $1', [a.admin_id, hash, step === null ? null : r.activation_totp_sealed, step]);
      await audit(c, now, { id: a.admin_id, name: a.username, ...from }, { action: 'admin_activated', target: { type: 'admin', id: a.admin_id }, detail: { twoFactor: step !== null } });
    });
  }

  async prune(): Promise<void> {
    const now = await this.clock.now(this.pool);
    await this.pool.query('delete from admin_sessions where expires_at < $1', [new Date(now.getTime() - 90 * 24 * 60 * MINUTE)]);
    await this.throttle.prune(2 * 24 * 60 * MINUTE);
    await withTx(this.pool, async (c) => {
      const { rows } = await c.query(`delete from admin_login_failures where hour < date_trunc('hour', $1::timestamptz) returning hour, subject, attempts, entries`, [now]);
      for (const r of rows) {
        const attempts = Number(r.attempts);
        if (attempts > r.entries) await audit(c, now, UNKNOWN, { action: 'login_failed_sum', ...(r.subject === 'unknown' ? {} : { target: { type: 'admin', id: r.subject } }), detail: { attempts, entries: r.entries, hour: r.hour.toISOString() } });
      }
    });
  }
}

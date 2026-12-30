import { randomUUID } from 'node:crypto';
import { errorText, fullJitter, notify, withTimeout } from '@gp/broker';
import { ErrorCode, HOUSE_ADJUSTMENTS, PlatformError, httpStatusFor, playerAccount, type LedgerClient, type PlayerStatus } from '@gp/contracts';
import { assertQueryTimeout, transientDbCause, withTx, type PoolClient } from '@gp/db';
import { fingerprint } from '@gp/idempotency';
import { enqueueEvent } from '@gp/outbox';
import { audit, type Actor } from './audit';
import { Admins, refuse, type Activation, type AdminChange, type Me } from './admins';

export interface AdjustmentCurrency {
  /** Below this an operator needs no second person: for everything together that they do in one day (UTC). */
  autoApproveBelow: bigint;
  /** Most that one operator may ask for in one day (UTC), credits and debits together. */
  dailyCapPerAdmin: bigint;
}
export interface Reason { code: string; label: string }

export interface RequestTimings {
  /** Longest time for which a request to the ledger can take effect after it was sent. */
  quietMs: number;
  /** A request that nobody has decided after this long is void. */
  expireMs: number;
  leaseMs: number;
  retry: { baseMs: number; maxMs: number };
}
export const DEFAULT_REQUEST_TIMINGS: RequestTimings = { quietMs: 10 * 60_000, expireMs: 7 * 24 * 3_600_000, leaseMs: 60_000, retry: { baseMs: 500, maxMs: 60_000 } };

export interface RequestsOptions {
  admins: Admins;
  ledger: Pick<LedgerClient, 'post' | 'balance'>;
  playerStatus(playerId: string): Promise<PlayerStatus>;
  /** Asks the cashier. Can be repeated with the same request id. */
  refundDeposit(q: { playerId: string; depositId: string; requestId: string }): Promise<'pending' | 'done' | 'refused'>;
  deposit(playerId: string, depositId: string): Promise<{ currency: string; amount: string; state: string }>;
  currencies: ReadonlyMap<string, AdjustmentCurrency>;
  reasons: readonly Reason[];
  /** One person alone may decide their own requests. Only for development; the configuration refuses it elsewhere. */
  allowSelfApproval: boolean;
  /** Whether players who are blocked or excluded can be credited at all, with a reason of its own. */
  allowCreditOverride: boolean;
  timings?: Partial<RequestTimings>;
  inlineWaitMs?: number;
  onFailure?: (f: { operation: string; requestId: string; code: string; reason: string; attempts: number }) => unknown;
  /** For counters: a request has reached this state. */
  onState?: (kind: RequestKind, state: RequestState) => unknown;
}

export type RequestState = 'PENDING' | 'APPROVED' | 'EXECUTED' | 'FAILED' | 'REJECTED' | 'EXPIRED';
export type RequestKind = 'adjustment' | 'deposit_refund' | 'admin_change';
interface Row {
  request_id: string; kind: RequestKind; payload: any; state: RequestState; created_by: string; idempotency_key: string; request_hash: string; note: string; player_id: string | null; currency: string | null; amount: string | null;
  direction: 'credit' | 'debit' | null; reason_code: string | null; override_reason: string | null; auto_approved: boolean; self_approved: boolean; decided_by: string | null; decided_at: Date | null; decision_note: string | null; failure: string | null;
  attempts: number; last_attempt_at: Date | null; due_at: Date | null; expires_at: Date; created_at: Date; updated_at: Date; activation_first: string | null; maker?: string; checker?: string | null;
}
export interface RequestView {
  requestId: string; kind: RequestKind; state: RequestState; createdBy: { adminId: string; username: string }; createdAt: string; note: string;
  playerId: string | null; currency: string | null; amount: string | null; direction: 'credit' | 'debit' | null; reasonCode: string | null; overrideReason: string | null; depositId: string | null; adminChange: AdminChange | null;
  autoApproved: boolean; selfApproved: boolean; decidedBy: { adminId: string; username: string } | null; decidedAt: string | null; decisionNote: string | null; failure: string | null; expiresAt: string;
}
const SELECT = 'select r.*, m.username as maker, d.username as checker from requests r join admins m on m.admin_id = r.created_by left join admins d on d.admin_id = r.decided_by';
const toView = (r: Row): RequestView => ({
  requestId: r.request_id, kind: r.kind, state: r.state, createdBy: { adminId: r.created_by, username: r.maker! }, createdAt: r.created_at.toISOString(), note: r.note, playerId: r.player_id, currency: r.currency, amount: r.amount, direction: r.direction,
  reasonCode: r.reason_code, overrideReason: r.override_reason, depositId: r.kind === 'deposit_refund' ? r.payload.depositId : null, adminChange: r.kind === 'admin_change' ? r.payload : null, autoApproved: r.auto_approved, selfApproved: r.self_approved,
  decidedBy: r.decided_by === null ? null : { adminId: r.decided_by, username: r.checker! }, decidedAt: r.decided_at?.toISOString() ?? null, decisionNote: r.decision_note, failure: r.failure, expiresAt: r.expires_at.toISOString(),
});

/** Who may decide which kind. */
export const APPROVE_PERMISSION: Record<RequestKind, string> = { adjustment: 'adjustment.approve', deposit_refund: 'refund.approve', admin_change: 'admin.approve' };
/** Who may ask for which kind. */
export const CREATE_PERMISSION: Record<RequestKind, string> = { adjustment: 'adjustment.create', deposit_refund: 'refund.create', admin_change: 'admin.manage' };
export const MIN_NOTE = 10;
export const adjustmentKey = (requestId: string): string => `adjustment:${requestId}`;

const INACTIVE = (status: PlayerStatus): boolean => status !== 'active';
const isRefusal = (e: unknown): e is PlatformError => e instanceof PlatformError && httpStatusFor(e.code) < 500;

export interface NewAdjustment { playerId: string; currency: string; amount: bigint; direction: 'credit' | 'debit'; reasonCode: string; note: string; overrideReason?: string | undefined; idempotencyKey: string }

/**
 * Everything that takes two people: one asks, another one decides, and only then something happens. What happens is done once: the
 * ledger and the cashier know the request by its id, and whoever finds an approved request that is not finished goes on with it.
 */
export class Requests {
  private readonly t: RequestTimings;
  private readonly active = new Set<Promise<void>>();
  constructor(private readonly o: RequestsOptions) {
    assertQueryTimeout(o.admins.pool, 'backoffice');
    this.t = { ...DEFAULT_REQUEST_TIMINGS, ...o.timings };
  }
  private get pool() { return this.o.admins.pool; }
  private get clock() { return this.o.admins.clock; }

  // ---- asking ----

  async adjust(me: Me, actor: Actor, q: NewAdjustment): Promise<RequestView & { replayed: boolean }> {
    const bad = (reason: string, message: string) => refuse(ErrorCode.VALIDATION, message, { reason });
    if (!this.o.reasons.some((r) => r.code === q.reasonCode)) bad('reason_code', 'choose one of the reasons on the list');
    if (q.note.trim().length < MIN_NOTE) bad('note', `explain it in at least ${MIN_NOTE} characters`);
    if (q.overrideReason !== undefined && q.overrideReason.trim().length < MIN_NOTE) bad('override_reason', `explain the exception in at least ${MIN_NOTE} characters`);
    const limits = this.o.currencies.get(q.currency);
    if (!limits) return bad('currency', 'adjustments are not configured for this currency');
    const hash = fingerprint({ kind: 'adjustment', playerId: q.playerId, currency: q.currency, amount: q.amount, direction: q.direction, reasonCode: q.reasonCode, note: q.note, overrideReason: q.overrideReason ?? null });
    const known = await this.replay(me, q.idempotencyKey, hash);
    if (known) return known;
    this.checkStatus(await this.o.playerStatus(q.playerId), q.direction, q.overrideReason ?? null);

    return this.create(me, actor, { kind: 'adjustment', payload: {}, note: q.note.trim(), key: q.idempotencyKey, hash, player: q.playerId, currency: q.currency, amount: q.amount, direction: q.direction, reasonCode: q.reasonCode, overrideReason: q.overrideReason?.trim() ?? null }, async (c, now) => {
      const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
      const { rows: [used] } = await c.query(`select coalesce(sum(amount), 0)::text as total, coalesce(sum(amount) filter (where auto_approved or state = 'PENDING'), 0)::text as alone from requests where created_by = $1 and currency = $2 and kind = 'adjustment' and created_at >= $3 and state in ('PENDING', 'APPROVED', 'EXECUTED')`, [me.adminId, q.currency, day]);
      const left = limits.dailyCapPerAdmin - BigInt(used.total);
      if (q.amount > left) refuse(ErrorCode.RULE_VIOLATION, 'this exceeds what one operator may move in a day', { rule: 'daily_cap', max: (left > 0n ? left : 0n).toString() });
      // The total and not each amount: else a large one goes through in small parts.
      return BigInt(used.alone) + q.amount < limits.autoApproveBelow && me.permissions.has(APPROVE_PERMISSION.adjustment);
    });
  }

  /** Crediting somebody who is blocked or has excluded themselves needs a reason of its own. Taking money back does not. */
  private checkStatus(status: PlayerStatus, direction: 'credit' | 'debit', overrideReason: string | null): void {
    if (direction === 'debit' || !INACTIVE(status)) return;
    if (!this.o.allowCreditOverride) refuse(ErrorCode.RULE_VIOLATION, 'players who are not active cannot be credited', { rule: 'player_status', state: status });
    if (overrideReason === null) refuse(ErrorCode.RULE_VIOLATION, 'this player is not active: a credit needs an explicit reason for the exception', { rule: 'override_required', state: status });
  }

  async refund(me: Me, actor: Actor, q: { playerId: string; depositId: string; note: string; idempotencyKey: string }): Promise<RequestView & { replayed: boolean }> {
    if (q.note.trim().length < MIN_NOTE) refuse(ErrorCode.VALIDATION, `explain it in at least ${MIN_NOTE} characters`, { reason: 'note' });
    const hash = fingerprint({ kind: 'deposit_refund', playerId: q.playerId, depositId: q.depositId, note: q.note });
    const known = await this.replay(me, q.idempotencyKey, hash);
    if (known) return known;
    const d = await this.o.deposit(q.playerId, q.depositId);
    if (d.state !== 'CREDITED') refuse(ErrorCode.INVALID_STATE, 'only a credited deposit can be refunded', { state: d.state });
    return this.create(me, actor, { kind: 'deposit_refund', payload: { depositId: q.depositId }, note: q.note.trim(), key: q.idempotencyKey, hash, player: q.playerId, currency: d.currency, amount: BigInt(d.amount) }, async () => false);
  }

  /**
   * A change to an account of the back office. Another superadmin has to approve it if it concerns a superadmin, or if it gives somebody
   * rights that move money or decide about operators, or a new way into an account that has them. For the latter there must be another
   * one: alone, it takes the command line (or a development setup, and then it is marked). A change that is made at once is a request
   * too, so that its key counts. A code, or the half of one, is in the first answer only.
   */
  async changeAdmin(me: Me, actor: Actor, change: AdminChange, note: string, key: string): Promise<{ request: RequestView | null; credentials: Activation | null }> {
    if (note.trim().length < MIN_NOTE) refuse(ErrorCode.VALIDATION, `explain it in at least ${MIN_NOTE} characters`, { reason: 'note' });
    const hash = fingerprint({ kind: 'admin_change', change, note });
    const known = await this.replay(me, key, hash);
    if (known) return { request: known, credentials: null };
    const result = await withTx(this.pool, async (c) => {
      await Admins.lockSuperadmins(c);
      if ((await c.query('select 1 from requests where created_by = $1 and idempotency_key = $2', [me.adminId, key])).rowCount) return null; // the same request, a moment ago
      const x = await this.o.admins.examine(c, me, change);
      const now = await this.clock.now(c);
      const q = { kind: 'admin_change' as const, payload: change, note: note.trim(), key, hash };
      if ((x.givesPower || x.concernsSuperadmin) && x.others > 0) {
        const half = x.activates ? this.o.admins.firstHalf(x.username) : null;
        return { waiting: await this.insert(c, now, me, actor, { ...q, first: half?.hash ?? null }), credentials: half?.activation ?? null };
      }
      if (x.givesPower && !this.o.allowSelfApproval) refuse(ErrorCode.INVALID_STATE, 'this takes a second superadmin who approves it; without one, use the command line on the server', { reason: 'second_superadmin_required' });
      const id = await this.insert(c, now, me, actor, q);
      await c.query(`update requests set state = 'APPROVED', auto_approved = true, decided_by = $2, decided_at = $3, updated_at = $3 where request_id = $1`, [id, me.adminId, now]);
      await c.query(`update requests set state = 'EXECUTED', updated_at = $2 where request_id = $1`, [id, now]);
      return { waiting: null, credentials: await this.o.admins.apply(c, now, actor, change, x, { alone: x.givesPower }) };
    });
    if (result) for (const s of result.waiting === null ? ['PENDING', 'APPROVED', 'EXECUTED'] as const : ['PENDING'] as const) this.o.onState?.('admin_change', s);
    if (!result) return { request: await this.replay(me, key, hash), credentials: null };
    return { request: result.waiting === null ? null : await this.get(result.waiting), credentials: result.credentials };
  }

  private async replay(me: Me, key: string, hash: string): Promise<(RequestView & { replayed: boolean }) | null> {
    const { rows: [r] } = await this.pool.query(`${SELECT} where r.created_by = $1 and r.idempotency_key = $2`, [me.adminId, key]);
    if (!r) return null;
    if (r.request_hash !== hash) refuse(ErrorCode.IDEMPOTENCY_CONFLICT, 'the key was used for another request', { reason: 'idempotency_key' });
    return { ...toView(r), replayed: true };
  }

  private async insert(c: PoolClient, now: Date, me: Me, actor: Actor, q: { kind: RequestKind; payload: object; note: string; key: string; hash: string; player?: string; currency?: string; amount?: bigint; direction?: string; reasonCode?: string; overrideReason?: string | null; first?: string | null }): Promise<string> {
    const id = randomUUID();
    await c.query(
      `insert into requests (request_id, kind, payload, state, created_by, idempotency_key, request_hash, note, player_id, currency, amount, direction, reason_code, override_reason, expires_at, created_at, updated_at, activation_first)
       values ($1,$2,$3::jsonb,'PENDING',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$15,$16)`,
      [id, q.kind, JSON.stringify(q.payload), me.adminId, q.key, q.hash, q.note, q.player ?? null, q.currency ?? null, q.amount?.toString() ?? null, q.direction ?? null, q.reasonCode ?? null, q.overrideReason ?? null, new Date(now.getTime() + this.t.expireMs), now, q.first ?? null],
    );
    await audit(c, now, actor, { action: 'request_created', target: { type: 'request', id }, detail: { kind: q.kind, ...q.payload, playerId: q.player, currency: q.currency, amount: q.amount, direction: q.direction, reasonCode: q.reasonCode, note: q.note, overrideReason: q.overrideReason ?? undefined } });
    return id;
  }

  /** `check`: under the lock of the maker, so that requests at the same time cannot exceed the cap together. True: approved at once. */
  private async create(me: Me, actor: Actor, q: Parameters<Requests['insert']>[4], check: (c: PoolClient, now: Date) => Promise<boolean>): Promise<RequestView & { replayed: boolean }> {
    const outcome = await withTx(this.pool, async (c) => {
      await c.query('select 1 from admins where admin_id = $1 for update', [me.adminId]);
      if ((await c.query('select 1 from requests where created_by = $1 and idempotency_key = $2', [me.adminId, q.key])).rowCount) return null; // the same request, a moment ago
      const now = await this.clock.now(c);
      const atOnce = await check(c, now);
      const id = await this.insert(c, now, me, actor, q);
      if (atOnce) {
        await c.query(`update requests set state = 'APPROVED', auto_approved = true, decided_by = $2, decided_at = $3, updated_at = $3, due_at = $4 where request_id = $1`, [id, me.adminId, now, new Date(now.getTime() + this.t.leaseMs)]);
        await audit(c, now, actor, { action: 'request_approved', target: { type: 'request', id }, detail: { kind: q.kind, autoApproved: true } });
      }
      return { id, atOnce };
    });
    if (!outcome) return (await this.replay(me, q.key, q.hash))!;
    this.o.onState?.(q.kind, 'PENDING');
    if (outcome.atOnce) this.o.onState?.(q.kind, 'APPROVED');
    if (outcome.atOnce) await this.inline(outcome.id);
    return { ...(await this.get(outcome.id)), replayed: false };
  }

  // ---- deciding ----

  async approve(me: Me, actor: Actor, requestId: string, note: string | null): Promise<{ request: RequestView; credentials: Activation | null }> {
    const seen = await this.get(requestId);
    if (!me.permissions.has(APPROVE_PERMISSION[seen.kind])) refuse(ErrorCode.FORBIDDEN, 'your role may not decide this', { reason: 'permission' });
    // As it is now: the player may have been excluded since the request was made.
    if (seen.kind === 'adjustment' && seen.state === 'PENDING') this.checkStatus(await this.o.playerStatus(seen.playerId!), seen.direction!, seen.overrideReason);
    const credentials = await withTx(this.pool, async (c) => {
      if (seen.kind === 'admin_change') await Admins.lockSuperadmins(c);
      const r = await this.pending(c, requestId);
      const own = r.created_by === me.adminId;
      if (own && !this.o.allowSelfApproval) refuse(ErrorCode.FORBIDDEN, 'somebody else has to approve this', { reason: 'self_approval' });
      const change = r.kind === 'admin_change' ? await this.o.admins.examine(c, me, r.payload, true) : null;
      // Two people must stand behind it. A maker who has been locked out since, or whose role is gone, does not any more.
      const { rowCount: maker } = await c.query(
        `select 1 from admins a where a.admin_id = $1 and a.status = 'active' and a.activation_hash is null and exists (select 1 from admin_roles r join role_permissions p using (role) where r.admin_id = a.admin_id and p.permission = $2) for share of a`, [r.created_by, CREATE_PERMISSION[r.kind]]);
      if (!maker) refuse(ErrorCode.INVALID_STATE, 'whoever asked for this may not do so any more: reject it, and ask again if it is right', { reason: 'maker' });
      const now = await this.clock.now(c);
      await c.query(`update requests set state = 'APPROVED', self_approved = $2, decided_by = $3, decided_at = $4, decision_note = $5, updated_at = $4, due_at = $6 where request_id = $1`, [requestId, own, me.adminId, now, note, r.kind === 'admin_change' ? null : new Date(now.getTime() + this.t.leaseMs)]);
      let created: Activation | null = null;
      if (change) {
        // The maker would have been given a half of the code: what they asked for was something else.
        if (change.activates && r.activation_first === null) refuse(ErrorCode.INVALID_STATE, 'the account has changed since this was asked for: ask again', { reason: 'changed' });
        created = await this.o.admins.apply(c, now, actor, r.payload, change, { first: r.activation_first, alone: own && change.givesPower });
        await c.query(`update requests set state = 'EXECUTED', updated_at = $2 where request_id = $1`, [requestId, now]);
      }
      await audit(c, now, actor, { action: 'request_approved', target: { type: 'request', id: requestId }, before: { state: 'PENDING' }, after: { state: 'APPROVED' }, detail: { kind: r.kind, selfApproved: own, maker: r.created_by, note } });
      return created;
    });
    this.o.onState?.(seen.kind, 'APPROVED');
    if (seen.kind === 'admin_change') this.o.onState?.(seen.kind, 'EXECUTED');
    else await this.inline(requestId);
    return { request: await this.get(requestId), credentials };
  }

  /** By somebody who could approve it, or by the maker, who takes it back. */
  async reject(me: Me, actor: Actor, requestId: string, note: string): Promise<RequestView> {
    const seen = await this.get(requestId);
    if (seen.createdBy.adminId !== me.adminId && !me.permissions.has(APPROVE_PERMISSION[seen.kind])) refuse(ErrorCode.FORBIDDEN, 'your role may not decide this', { reason: 'permission' });
    await withTx(this.pool, async (c) => {
      const r = await this.pending(c, requestId);
      const now = await this.clock.now(c);
      await c.query(`update requests set state = 'REJECTED', decided_by = $2, decided_at = $3, decision_note = $4, updated_at = $3 where request_id = $1`, [requestId, me.adminId, now, note]);
      await audit(c, now, actor, { action: 'request_rejected', target: { type: 'request', id: requestId }, before: { state: 'PENDING' }, after: { state: 'REJECTED' }, detail: { kind: r.kind, note } });
    });
    this.o.onState?.(seen.kind, 'REJECTED');
    return this.get(requestId);
  }

  private async pending(c: PoolClient, requestId: string): Promise<Row> {
    const { rows: [r] } = (await c.query('select * from requests where request_id = $1 for update', [requestId])) as { rows: Row[] };
    if (r!.state !== 'PENDING') refuse(ErrorCode.INVALID_STATE, 'this request has been decided', { state: r!.state });
    if (r!.expires_at <= (await this.clock.now(c))) refuse(ErrorCode.INVALID_STATE, 'this request has expired', { state: 'EXPIRED' });
    return r!;
  }

  // ---- doing ----

  private async inline(requestId: string): Promise<void> {
    try { await withTimeout(this.run(requestId), this.o.inlineWaitMs ?? 8_000, () => new Error('slow')); } catch { /* the worker goes on */ }
  }
  private run(requestId: string): Promise<void> {
    const work = this.execute(requestId).catch((e) => this.failed(requestId, e)).catch(() => undefined).finally(() => this.active.delete(work));
    this.active.add(work);
    return work;
  }
  /** Resolves when nothing is being done any more. For a shutdown. */
  async idle(): Promise<void> { while (this.active.size > 0) await Promise.all(this.active); }

  /** Expires what nobody has decided and goes on with what is approved. Any number of instances may run it. */
  async runDue(limit = 20): Promise<number> {
    const now = await this.clock.now(this.pool);
    const { rows: old } = await this.pool.query(`select request_id, kind from requests where state = 'PENDING' and expires_at <= $1 limit $2`, [now, limit]);
    for (const { request_id: id, kind } of old) {
      const expired = await withTx(this.pool, async (c) => {
        const { rowCount } = await c.query(`update requests set state = 'EXPIRED', updated_at = $2 where request_id = $1 and state = 'PENDING'`, [id, now]);
        if (rowCount) await audit(c, now, SYSTEM, { action: 'request_expired', target: { type: 'request', id } });
        return !!rowCount;
      });
      if (expired) this.o.onState?.(kind, 'EXPIRED');
    }
    const { rows } = await this.pool.query('update requests set due_at = $2 where request_id in (select request_id from requests where due_at <= $1 order by due_at limit $3 for update skip locked) returning request_id', [now, new Date(now.getTime() + this.t.leaseMs), limit]);
    await Promise.all(rows.map((r) => this.run(r.request_id)));
    return rows.length + old.length;
  }

  private async failed(requestId: string, e: unknown): Promise<void> {
    const now = await this.clock.now(this.pool);
    const { rows: [r] } = await this.pool.query('select attempts from requests where request_id = $1', [requestId]);
    notify(this.o.onFailure, { operation: 'execute', requestId, code: e instanceof PlatformError ? e.code : transientDbCause(e) ?? 'INTERNAL', reason: errorText(e), attempts: r?.attempts ?? 0 });
    await this.later(requestId, now, fullJitter(r?.attempts ?? 0, this.t.retry));
  }
  private later(requestId: string, now: Date, ms: number) { return this.pool.query(`update requests set due_at = $2 where request_id = $1 and state = 'APPROVED'`, [requestId, new Date(now.getTime() + ms)]); }

  private async execute(requestId: string): Promise<void> {
    const { rows: [r] } = (await this.pool.query('select * from requests where request_id = $1', [requestId])) as { rows: Row[] };
    if (!r || r.state !== 'APPROVED') return;
    const now = await this.clock.now(this.pool);
    // Counted before the call, and only by one worker: an attempt whose answer nobody has seen must be known to whoever goes on.
    const { rowCount } = await this.pool.query(`update requests set attempts = attempts + 1, last_attempt_at = $2 where request_id = $1 and state = 'APPROVED' and attempts = $3`, [requestId, now, r.attempts]);
    if (!rowCount) return;
    if (r.kind === 'deposit_refund') {
      let state: 'pending' | 'done' | 'refused';
      try { state = await this.o.refundDeposit({ playerId: r.player_id!, depositId: r.payload.depositId, requestId }); } catch (e) {
        if (!isRefusal(e)) throw e;
        return this.finish(r, 'FAILED', { failure: e.code.toLowerCase() });
      }
      if (state === 'pending') { await this.later(requestId, now, 1_000); return; }
      return this.finish(r, state === 'done' ? 'EXECUTED' : 'FAILED', state === 'done' ? {} : { failure: 'refund_refused' });
    }
    const amount = BigInt(r.amount!) * (r.direction === 'credit' ? 1n : -1n);
    const cash = playerAccount(r.player_id!, 'cash');
    const before = await this.o.ledger.balance(r.currency!, cash);
    try {
      await this.o.ledger.post({ client: 'backoffice', idempotencyKey: adjustmentKey(requestId), kind: 'adjustment', ref: requestId, currency: r.currency!, postings: [{ accountId: HOUSE_ADJUSTMENTS, amount: -amount }, { accountId: cash, amount }] });
    } catch (e) {
      if (!isRefusal(e)) throw e;
      // The ledger knows no entry with this key now. An earlier attempt without an answer may still be on its way.
      const quietFor = r.attempts === 0 ? 0 : r.last_attempt_at!.getTime() + this.t.quietMs - now.getTime();
      if (quietFor > 0) {
        await this.pool.query('update requests set last_attempt_at = $2 where request_id = $1', [requestId, r.last_attempt_at]); // this one has had its answer
        await this.later(requestId, now, quietFor);
        return;
      }
      return this.finish(r, 'FAILED', { failure: e.code.toLowerCase() });
    }
    // Read next to the posting and not with it: other entries can lie in between. The ledger is what counts.
    const after = await this.o.ledger.balance(r.currency!, cash).catch(() => null);
    return this.finish(r, 'EXECUTED', { before: { cash: before }, after: after === null ? null : { cash: after } });
  }

  private async finish(r: Row, to: 'EXECUTED' | 'FAILED', x: { failure?: string; before?: object; after?: object | null }): Promise<void> {
    const done = await withTx(this.pool, async (c) => {
      const now = await this.clock.now(c);
      // A failure is only one if nobody has made another attempt since: that one could succeed.
      const { rowCount } = await c.query(`update requests set state = $2, failure = $3, due_at = null, updated_at = $4 where request_id = $1 and state = 'APPROVED' and ($2 = 'EXECUTED' or attempts = $5)`, [r.request_id, to, x.failure ?? null, now, r.attempts + 1]);
      if (!rowCount) return false;
      if (to === 'EXECUTED' && r.kind === 'adjustment') {
        await enqueueEvent(c, {
          type: 'backoffice.adjustment.executed', version: 1, key: r.request_id, producer: 'backoffice',
          payload: { requestId: r.request_id, playerId: r.player_id, currency: r.currency, amount: r.amount, direction: r.direction, reasonCode: r.reason_code, selfApproved: r.self_approved, autoApproved: r.auto_approved, executedAt: now.toISOString() },
        });
      }
      await audit(c, now, SYSTEM, { action: to === 'EXECUTED' ? 'request_executed' : 'request_failed', target: { type: 'request', id: r.request_id }, before: x.before ?? null, after: x.after ?? null, detail: { kind: r.kind, playerId: r.player_id, currency: r.currency, amount: r.amount, direction: r.direction, failure: x.failure } });
      return true;
    });
    if (done) this.o.onState?.(r.kind, to);
  }

  // ---- reading ----

  async get(requestId: string): Promise<RequestView> {
    const { rows: [r] } = await this.pool.query(`${SELECT} where r.request_id::text = $1`, [requestId]);
    return r ? toView(r) : refuse(ErrorCode.NOT_FOUND, 'unknown request');
  }
  /** Newest first. */
  async list(q: { state?: string | undefined; playerId?: string | undefined; limit: number }): Promise<RequestView[]> {
    const { rows } = await this.pool.query(`${SELECT} where ($1::text is null or r.state = $1) and ($2::text is null or r.player_id = $2) order by r.created_at desc, r.request_id limit $3`, [q.state ?? null, q.playerId ?? null, q.limit]);
    return rows.map(toView);
  }
}

/** What the service does by itself, after somebody has decided. */
export const SYSTEM: Actor = { id: null, name: 'system' };

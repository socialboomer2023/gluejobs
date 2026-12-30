import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { DbClock } from '@gp/auth-kit';
import { errorText, fullJitter, notify, withTimeout } from '@gp/broker';
import {
  AmountString, ErrorCode, EXTERNAL_DEPOSITS, PLAYER_ID_RE, PlatformError, WALLET_ID_RE, httpStatusFor, playerAccount,
  type CurrencyKind, type DepositState, type LedgerClient, type RulesClient,
} from '@gp/contracts';
import { assertQueryTimeout, transientDbCause, withTx, type Pool, type PoolClient } from '@gp/db';
import { fingerprint } from '@gp/idempotency';
import { isCurrencyCode } from '@gp/money';
import { enqueueEvent } from '@gp/outbox';
import type { CardSummary, ChargeStatus, PaymentProvider } from './provider';

export interface CashierCurrency { provider: string; min: bigint; max: bigint }
export interface WalletCurrency { code: string; kind: CurrencyKind; exponent: number; active: boolean }
/** What the cashier needs of the wallet. `deposit` asks the rules again and posts `deposit:<id>`. */
export interface DepositWallet {
  currencies(): Promise<WalletCurrency[]>;
  deposit(d: { playerId: string; currency: string; amount: bigint; idempotencyKey: string }): Promise<void>;
}

export interface Timings {
  /** A charge that is not decided after this long is given up. If it succeeds later, it is refunded. */
  expireMs: number;
  /** Longest time for which a request to the provider can take effect after it was sent. */
  chargeQuietMs: number;
  /** The same for a credit: network, wallet, and every statement of the ledger at its timeout. */
  creditQuietMs: number;
  /** When the ledger is asked once more after a refund. */
  lateCheckMs: number;
  /** How long a worker has a deposit for itself. It only avoids double work: nothing depends on it. */
  leaseMs: number;
  /** Between two questions about a charge that the provider has not decided. */
  pendingPollMs: number;
  retry: { baseMs: number; maxMs: number };
}
export const DEFAULT_TIMINGS: Timings = {
  expireMs: 30 * 60_000, chargeQuietMs: 2 * 60_000, creditQuietMs: 10 * 60_000, lateCheckMs: 24 * 3_600_000, leaseMs: 60_000, pendingPollMs: 1_000, retry: { baseMs: 500, maxMs: 60_000 },
};

export interface FailureInfo { operation: string; depositId?: string; code: string; reason: string; attempts?: number }
export interface CashierDeps {
  /** From `createTransportPool`. */
  pool: Pool;
  provider: PaymentProvider | null;
  rules: Pick<RulesClient, 'checkDeposit'>;
  wallet: DepositWallet;
  ledger: Pick<LedgerClient, 'find' | 'post'>;
  currencies: ReadonlyMap<string, CashierCurrency>;
  clock?: DbClock;
  timings?: Partial<Timings>;
  /** Longest time that a request waits for the outcome. The worker goes on after that. Default 8 000. */
  inlineWaitMs?: number;
  /** Most deposits of one player that are not decided. Default 3. */
  maxOpen?: number;
  /** For logs and alarms: ids and codes. */
  onFailure?: (f: FailureInfo) => unknown;
  /** For counters: a deposit has reached this state. */
  onState?: (state: DepositState) => unknown;
}

interface Row {
  deposit_id: string; player_id: string; deposit_key: string; request_hash: string; currency: string; currency_kind: CurrencyKind; amount: string; provider: string; card_token: string; card: CardSummary;
  state: DepositState; reason: string | null; charge_attempts: number; last_charge_at: Date | null; charge_open: boolean; charge_stopped: string | null;
  credit_attempts: number; last_credit_at: Date | null; credit_denied: string | null;
  refund_state: 'REQUESTED' | 'DEBITED' | 'REVERSING' | 'DONE' | 'REFUSED' | null; refund_cause: 'credit_denied' | 'late_charge' | 'operator' | null; refund_request: string | null;
  debit_attempts: number; last_debit_at: Date | null; late_check_at: Date | null; attempts: number; due_at: Date | null; created_at: Date; updated_at: Date;
}
/** A decision is valid only as long as these are what they were when it was made. */
const FENCE = ['state', 'refund_state', 'charge_attempts', 'charge_open', 'charge_stopped', 'credit_attempts', 'credit_denied', 'debit_attempts'] as const;
type Change = Partial<Omit<Row, 'deposit_id' | 'card'>>;

export interface DepositView {
  depositId: string; depositKey: string; playerId: string; currency: string; amount: string; state: DepositState; reason: string | null; card: CardSummary;
  refund: { state: 'pending' | 'done' | 'refused'; cause: string } | null;
  createdAt: string; updatedAt: string;
}
const toView = (r: Row): DepositView => ({
  depositId: r.deposit_id, depositKey: r.deposit_key, playerId: r.player_id, currency: r.currency, amount: r.amount, state: r.state, reason: r.reason, card: r.card,
  refund: r.refund_state === null ? null : { state: r.refund_state === 'DONE' ? 'done' : r.refund_state === 'REFUSED' ? 'refused' : 'pending', cause: r.refund_cause! },
  createdAt: r.created_at.toISOString(), updatedAt: r.updated_at.toISOString(),
});

export const chargeKey = (depositId: string): string => `charge:${depositId}`;
/** The key under which the wallet posts the credit. */
const creditKey = (depositId: string): string => `deposit:${depositId}`;
const LEDGER_CLIENT = 'cashier';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const amount = AmountString.refine((s) => /^[1-9]/.test(s), 'amount must be positive').transform((s) => BigInt(s));
export const CreateDepositBody = z.object({
  playerId: z.string().regex(PLAYER_ID_RE), depositKey: z.string().regex(WALLET_ID_RE), currency: z.string().refine(isCurrencyCode, 'invalid currency'), amount, cardToken: z.string().regex(/^[A-Za-z0-9_-]{10,200}$/),
}).strict();
export type CreateDeposit = z.output<typeof CreateDepositBody>;

const refuse = (code: ErrorCode, message: string, detail: Record<string, unknown> = {}): never => { throw new PlatformError(code, message, detail); };
/** A refusal that says something about the request, as opposed to an outage, which says nothing. */
const isRefusal = (e: unknown): e is PlatformError => e instanceof PlatformError && httpStatusFor(e.code) < 500;
const reasonOf = (e: PlatformError): string => {
  const rule = e.detail.rule;
  return e.code === ErrorCode.RULE_VIOLATION && typeof rule === 'string' && /^[a-z_]{1,60}$/.test(rule) ? `rules:${rule}` : e.code.toLowerCase();
};
const cardReason = (code: string): string => (/^[a-z_]{1,60}$/.test(code) ? code : 'card_declined');

/**
 * Deposits by card. All progress is made by `step`, which does the next thing that the stored state calls for: after a crash, a
 * request, a webhook and the worker all go on in the same way. What must be known is written down before each call that can move
 * money, and each such call has a key of its own that the other side recognises.
 */
export class Deposits {
  readonly clock: DbClock;
  private readonly t: Timings;
  constructor(private readonly o: CashierDeps) {
    assertQueryTimeout(o.pool, 'cashier');
    this.clock = o.clock ?? new DbClock();
    this.t = { ...DEFAULT_TIMINGS, ...o.timings };
  }

  // ---- requests ----

  private provider(): PaymentProvider {
    return this.o.provider ?? refuse(ErrorCode.PAYMENTS_UNAVAILABLE, 'deposits are not available', { retryable: false, reason: 'no_provider' });
  }

  /** Creates the deposit and takes it as far as it gets within a moment. The same key gives the same deposit. */
  async create(q: CreateDeposit): Promise<DepositView & { replayed: boolean }> {
    const provider = this.provider();
    const hash = fingerprint({ currency: q.currency, amount: q.amount, cardToken: q.cardToken });
    const known = await this.byKey(q.playerId, q.depositKey);
    if (known) return this.replay(known, hash);

    const offer = this.o.currencies.get(q.currency);
    if (!offer || offer.provider !== provider.name) return refuse(ErrorCode.VALIDATION, 'deposits are not offered in this currency', { reason: 'currency_not_offered' });
    if (q.amount < offer.min || q.amount > offer.max) refuse(ErrorCode.VALIDATION, 'the amount is outside what is accepted', { reason: 'amount', min: offer.min.toString(), max: offer.max.toString() });
    const currency = (await this.o.wallet.currencies()).find((c) => c.code === q.currency);
    if (!currency?.active) return refuse(ErrorCode.CURRENCY_INACTIVE, 'the currency is not active');
    const card = await provider.card(q.playerId, q.cardToken);
    if (!card) return refuse(ErrorCode.VALIDATION, 'enter the card again', { reason: 'unknown_card' });

    const depositId = randomUUID();
    const created = await withTx(this.o.pool, async (c) => {
      // Serialises the deposits of a player, so that the limit of open ones holds for requests at the same time.
      await c.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [`deposit:${q.playerId}`]);
      const now = await this.clock.now(c);
      const { rows: [open] } = await c.query(`select count(*)::int as n from deposits where player_id = $1 and state in ('CREATED', 'AUTHORIZING', 'AUTHORIZED') and deposit_key <> $2`, [q.playerId, q.depositKey]);
      if (open.n >= (this.o.maxOpen ?? 3)) refuse(ErrorCode.INVALID_STATE, 'wait for the open deposits first', { reason: 'too_many_open_deposits' });
      const { rowCount } = await c.query(
        `insert into deposits (deposit_id, player_id, deposit_key, request_hash, currency, currency_kind, amount, provider, card_token, card, state, due_at, created_at, updated_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,'CREATED',$11,$12,$12) on conflict (player_id, deposit_key) do nothing`,
        [depositId, q.playerId, q.depositKey, hash, q.currency, currency.kind, q.amount.toString(), provider.name, q.cardToken, JSON.stringify(card), new Date(now.getTime() + this.t.leaseMs), now],
      );
      if (rowCount) await this.emit(c, { deposit_id: depositId, player_id: q.playerId, currency: q.currency, amount: q.amount.toString() }, null, 'CREATED', null, now);
      return !!rowCount;
    });
    if (!created) return this.replay((await this.byKey(q.playerId, q.depositKey))!, hash);
    notify(this.o.onState, 'CREATED');
    // The deposit is stored. Whatever happens from here on, the worker finishes it.
    const work = this.run(depositId);
    try { await withTimeout(work, this.o.inlineWaitMs ?? 8_000, () => new Error('slow')); } catch { /* the view says how far it is */ }
    return { ...toView((await this.byKey(q.playerId, q.depositKey))!), replayed: false };
  }

  private replay(r: Row, hash: string): DepositView & { replayed: boolean } {
    if (r.request_hash !== hash) refuse(ErrorCode.IDEMPOTENCY_CONFLICT, 'depositKey reused with different parameters', { reason: 'deposit_key' });
    return { ...toView(r), replayed: true };
  }

  async get(playerId: string, depositId: string): Promise<DepositView> {
    const r = UUID_RE.test(depositId) ? (await this.o.pool.query('select * from deposits where deposit_id = $1 and player_id = $2', [depositId, playerId])).rows[0] : undefined;
    return r ? toView(r) : refuse(ErrorCode.NOT_FOUND, 'unknown deposit');
  }

  async list(playerId: string, limit = 50): Promise<DepositView[]> {
    return (await this.o.pool.query('select * from deposits where player_id = $1 order by created_at desc, deposit_id limit $2', [playerId, limit])).rows.map(toView);
  }

  /**
   * Gives a credited deposit back: takes the money from the player first, then returns it to the card. If the provider refuses, the
   * player gets it back. `requestId` belongs to the decision in the back office: the same one can be repeated, another one is refused.
   */
  async requestRefund(playerId: string, depositId: string, requestId: string): Promise<DepositView> {
    const provider = this.provider();
    await this.get(playerId, depositId);
    await withTx(this.o.pool, async (c) => {
      const { rows: [r] } = (await c.query('select * from deposits where deposit_id = $1 for update', [depositId])) as { rows: Row[] };
      if (r!.refund_request === requestId) return;
      if (r!.state !== 'CREDITED' || r!.refund_state !== null || r!.provider !== provider.name) refuse(ErrorCode.INVALID_STATE, 'this deposit cannot be refunded (again)', { state: r!.state });
      const now = await this.clock.now(c);
      await c.query(`update deposits set refund_state = 'REQUESTED', refund_cause = 'operator', refund_request = $2, attempts = 0, due_at = $3, updated_at = $4 where deposit_id = $1`, [depositId, requestId, new Date(now.getTime() + this.t.leaseMs), now]);
    });
    try { await withTimeout(this.run(depositId), this.o.inlineWaitMs ?? 8_000, () => new Error('slow')); } catch { /* goes on in the worker */ }
    return this.get(playerId, depositId);
  }

  /** A notification says that something has changed. What it says is not believed: the worker asks the provider. */
  async wake(c: Pick<PoolClient, 'query'>, depositId: string): Promise<boolean> {
    if (!UUID_RE.test(depositId)) return false;
    const now = await this.clock.now(c);
    return !!(await c.query(
      `update deposits set due_at = $2, charge_open = charge_open or (charge_attempts > 0 and state in ('DECLINED', 'EXPIRED') and refund_state is null)
       where deposit_id = $1 and (due_at is not null or (charge_attempts > 0 and state in ('DECLINED', 'EXPIRED') and refund_state is null))`, [depositId, now])).rowCount;
  }

  // ---- progress ----

  /** One pass of the worker: takes what is due and does what can be done. Returns how many deposits it took. Any number of instances may run it. */
  async runDue(limit = 20, signal?: AbortSignal): Promise<number> {
    if (!this.o.provider) return 0;
    const now = await this.clock.now(this.o.pool);
    const { rows } = await this.o.pool.query(
      `update deposits set due_at = $2 where deposit_id in (select deposit_id from deposits where due_at <= $1 order by due_at limit $3 for update skip locked) returning deposit_id`,
      [now, new Date(now.getTime() + this.t.leaseMs), limit],
    );
    await Promise.all(rows.map(async (r) => { if (!signal?.aborted) await this.run(r.deposit_id); }));
    return rows.length;
  }

  private readonly active = new Set<Promise<void>>();
  /** Resolves when no deposit is being worked on. For a shutdown, after the last request. */
  async idle(): Promise<void> { while (this.active.size > 0) await Promise.all(this.active); }

  /** Takes steps until the deposit has to wait or is finished. Never throws. */
  private run(depositId: string): Promise<void> {
    const work = this.advance(depositId).finally(() => this.active.delete(work));
    this.active.add(work);
    return work;
  }

  private async advance(depositId: string): Promise<void> {
    try {
      for (let i = 0; i < 20; i++) {
        const { rows: [r] } = (await this.o.pool.query('select * from deposits where deposit_id = $1', [depositId])) as { rows: Row[] };
        if (!r || r.due_at === null) return;
        const now = await this.clock.now(this.o.pool);
        const wait = await this.step(r, now);
        if (wait === 'done') { await this.save(r, { due_at: null }); return; }
        if (wait !== 'next') { await this.save(r, { due_at: new Date(now.getTime() + Math.max(0, wait)) }); return; }
      }
    } catch (e) {
      await this.failed(depositId, e).catch(() => undefined); // the lease runs out and somebody tries again
    }
  }

  private async failed(depositId: string, e: unknown): Promise<void> {
    const { rows: [r] } = await this.o.pool.query('update deposits set attempts = attempts + 1 where deposit_id = $1 returning attempts', [depositId]);
    notify(this.o.onFailure, { operation: 'advance', depositId, code: e instanceof PlatformError ? e.code : transientDbCause(e) ?? 'INTERNAL', reason: errorText(e), attempts: r?.attempts });
    const now = await this.clock.now(this.o.pool);
    await this.o.pool.query('update deposits set due_at = $2 where deposit_id = $1 and due_at is not null', [depositId, new Date(now.getTime() + fullJitter(r?.attempts ?? 0, this.t.retry))]);
  }

  /**
   * Changes the row if nobody else has made a decision about it since `r` was read, and brings `r` up to date. False: somebody has.
   * Attempts are part of that: a worker that does not know of another one's attempt must not draw conclusions from its own.
   */
  private async save(r: Row, change: Change, tx?: PoolClient): Promise<boolean> {
    const seen = FENCE.map((k) => r[k]);
    const keys = Object.keys(change) as (keyof Change)[];
    const { rowCount } = await (tx ?? this.o.pool).query(
      `update deposits set ${keys.map((k, i) => `${k} = $${i + 2 + FENCE.length}`).join(', ')} where deposit_id = $1 and ${FENCE.map((k, i) => `${k} is not distinct from $${i + 2}`).join(' and ')}`,
      [r.deposit_id, ...seen, ...keys.map((k) => change[k])],
    );
    if (!rowCount) return false;
    Object.assign(r, change);
    return true;
  }

  /** To another state, with its event. */
  private async move(r: Row, to: DepositState, now: Date, change: Change = {}): Promise<'next'> {
    const reason = change.reason ?? null;
    const from = r.state;
    const moved = await withTx(this.o.pool, async (c) => {
      if (!(await this.save(r, { ...change, reason, state: to, attempts: 0, updated_at: now }, c))) return false;
      await this.emit(c, r, from, to, reason, now);
      return true;
    });
    if (moved) notify(this.o.onState, to);
    return 'next';
  }

  private emit(c: PoolClient, r: Pick<Row, 'deposit_id' | 'player_id' | 'currency' | 'amount'>, from: DepositState | null, to: DepositState, reason: string | null, now: Date): Promise<void> {
    return enqueueEvent(c, { type: 'cashier.deposit.state_changed', version: 1, key: r.deposit_id, producer: 'cashier', payload: { depositId: r.deposit_id, playerId: r.player_id, currency: r.currency, amount: r.amount, from, to, reason, changedAt: now.toISOString() } });
  }

  /** `next`: look again at once. A number: wait so many ms. `done`: nothing left to do. */
  private async step(r: Row, now: Date): Promise<'next' | 'done' | number> {
    if (r.refund_state !== null && r.refund_state !== 'DONE' && r.refund_state !== 'REFUSED') return this.stepRefund(r, now);
    if (r.state === 'CREATED') return this.stepCreated(r, now);
    if (r.state === 'AUTHORIZING') return this.stepAuthorizing(r, now);
    if (r.state === 'AUTHORIZED') return this.stepAuthorized(r, now);
    if (r.charge_open) return this.stepLateCharge(r, now);
    if (r.late_check_at !== null) return this.stepLateCredit(r, now);
    return 'done';
  }

  private expired(r: Row, now: Date): boolean { return now.getTime() - r.created_at.getTime() >= this.t.expireMs; }

  /** Asks the rules. The amount is held against the player's limits from now on. Null: allowed. */
  private async denied(r: Row): Promise<string | null> {
    try {
      const v = await this.o.rules.checkDeposit({ depositId: r.deposit_id, playerId: r.player_id, currency: r.currency, currencyKind: r.currency_kind, amount: BigInt(r.amount) });
      if (v.allowed === true) return null;
      if (v.allowed === false) return /^[a-z_]{1,60}$/.test(v.rule) ? `rules:${v.rule}` : 'rules:refused';
    } catch (e) {
      if (isRefusal(e)) return reasonOf(e);
      throw e;
    }
    throw new PlatformError(ErrorCode.RULES_UNAVAILABLE, 'the rules check gave no verdict', { retryable: true });
  }

  private async stepCreated(r: Row, now: Date) {
    if (this.expired(r, now)) return this.move(r, 'EXPIRED', now, { reason: 'timeout' });
    const denial = await this.denied(r);
    return denial === null ? this.move(r, 'AUTHORIZING', now) : this.move(r, 'DECLINED', now, { reason: denial });
  }

  private async charge(r: Row, now: Date): Promise<ChargeStatus> {
    // Written down first: if we die now, whoever goes on knows that the card may have been charged.
    if (!(await this.save(r, { charge_attempts: r.charge_attempts + 1, last_charge_at: now, charge_open: true }))) return { status: 'pending' };
    return this.provider().charge({ key: chargeKey(r.deposit_id), playerId: r.player_id, token: r.card_token, amount: BigInt(r.amount), currency: r.currency });
  }

  private async stepAuthorizing(r: Row, now: Date) {
    let s: ChargeStatus | { status: 'unknown' } = r.charge_attempts === 0 ? { status: 'unknown' } : await this.provider().getStatus(chargeKey(r.deposit_id));
    if (s.status === 'unknown') {
      const quietFor = r.last_charge_at === null ? 0 : r.last_charge_at.getTime() + this.t.chargeQuietMs - now.getTime();
      const stop = r.charge_stopped ?? (this.expired(r, now) ? 'timeout' : null);
      if (stop !== null) {
        // Not charged yet is not the same as never charged, as long as a request can still be on its way.
        if (quietFor > 0) { if (r.charge_stopped === null) await this.save(r, { charge_stopped: stop }); return quietFor; }
        return this.move(r, stop === 'timeout' ? 'EXPIRED' : 'DECLINED', now, { reason: stop, charge_open: false });
      }
      // The permission from before may be old. That it is asked for again also keeps the amount held.
      if (r.charge_attempts > 0) {
        const denial = await this.denied(r);
        if (denial !== null) { await this.save(r, { charge_stopped: denial }); return 'next'; }
      }
      s = await this.charge(r, now);
    }
    if (s.status === 'succeeded') return this.move(r, 'AUTHORIZED', now, { charge_open: false });
    if (s.status === 'declined') return this.move(r, 'DECLINED', now, { reason: cardReason(s.code), charge_open: false });
    // The provider takes its time. When it takes too long, the player is told so; the charge is still watched, see stepLateCharge.
    if (this.expired(r, now)) return this.move(r, 'EXPIRED', now, { reason: 'timeout' });
    return this.t.pendingPollMs;
  }

  /** The deposit has been given up, but the provider may have charged the card all the same. */
  private async stepLateCharge(r: Row, now: Date) {
    const s = await this.provider().getStatus(chargeKey(r.deposit_id));
    if (s.status === 'succeeded') { await this.save(r, { charge_open: false, refund_state: 'REQUESTED', refund_cause: 'late_charge', attempts: 0 }); return 'next'; }
    if (s.status === 'declined' || (s.status === 'unknown' && now.getTime() - r.last_charge_at!.getTime() >= this.t.chargeQuietMs)) { await this.save(r, { charge_open: false }); return 'next'; }
    return Math.min(this.t.retry.maxMs, Math.max(this.t.pendingPollMs, this.t.chargeQuietMs / 4));
  }

  private creditEntry(r: Row) { return this.o.ledger.find('wallet', creditKey(r.deposit_id)); }

  private async stepAuthorized(r: Row, now: Date) {
    if (r.credit_denied !== null) {
      const quietFor = r.last_credit_at!.getTime() + this.t.creditQuietMs - now.getTime();
      if (r.credit_attempts > 1 && quietFor > 0) return quietFor;
      if (await this.creditEntry(r)) return this.move(r, 'CREDITED', now);
      return this.move(r, 'FAILED', now, { reason: r.credit_denied, refund_state: 'REQUESTED', refund_cause: 'credit_denied', late_check_at: r.credit_attempts > 1 ? new Date(now.getTime() + this.t.lateCheckMs) : null });
    }
    if (!(await this.save(r, { credit_attempts: r.credit_attempts + 1, last_credit_at: now }))) return 'next';
    try {
      await this.o.wallet.deposit({ playerId: r.player_id, currency: r.currency, amount: BigInt(r.amount), idempotencyKey: r.deposit_id });
    } catch (e) {
      if (!isRefusal(e)) throw e; // nobody knows: the same request again
      notify(this.o.onFailure, { operation: 'credit', depositId: r.deposit_id, code: e.code, reason: 'the card has been charged, but the credit was refused', attempts: r.credit_attempts });
      // If this was the only attempt ever, its refusal is the whole truth. Otherwise an earlier one may still land.
      await this.save(r, { credit_denied: reasonOf(e) });
      return 'next';
    }
    return this.move(r, 'CREDITED', now);
  }

  private async stepLateCredit(r: Row, now: Date) {
    const wait = r.late_check_at!.getTime() - now.getTime();
    if (wait > 0) return wait;
    if (await this.creditEntry(r)) notify(this.o.onFailure, { operation: 'late_credit', depositId: r.deposit_id, code: 'CREDITED_AND_REFUNDED', reason: 'a refunded deposit has been credited: correct it by hand' });
    await this.save(r, { late_check_at: null });
    return 'next';
  }

  // ---- giving money back ----

  /** Between the player and the outside: `deposit_refund` takes the money back, its reversal returns it. */
  private post(r: Row, kind: 'deposit_refund' | 'deposit_refund_reversal') {
    const n = kind === 'deposit_refund' ? BigInt(r.amount) : -BigInt(r.amount);
    return this.o.ledger.post({
      client: LEDGER_CLIENT, idempotencyKey: `${kind === 'deposit_refund' ? 'deposit-refund' : 'deposit-refund-reversal'}:${r.deposit_id}`, kind, ref: r.deposit_id, currency: r.currency,
      postings: [{ accountId: playerAccount(r.player_id, 'cash'), amount: -n }, { accountId: EXTERNAL_DEPOSITS, amount: n }],
    });
  }

  private async stepRefund(r: Row, now: Date): Promise<'next' | number> {
    if (r.refund_state === 'REVERSING') {
      await this.post(r, 'deposit_refund_reversal');
      await this.save(r, { refund_state: 'REFUSED', attempts: 0, updated_at: now });
      return 'next';
    }
    if (r.refund_cause === 'operator' && r.refund_state === 'REQUESTED') {
      const before = r.last_debit_at;
      if (!(await this.save(r, { debit_attempts: r.debit_attempts + 1, last_debit_at: now }))) return 'next';
      try { await this.post(r, 'deposit_refund'); } catch (e) {
        if (!isRefusal(e)) throw e;
        // The ledger answers a known key before it looks at the balance, so there is no entry now. An earlier request can still land.
        const quietFor = before === null ? 0 : before.getTime() + this.t.creditQuietMs - now.getTime();
        if (quietFor > 0) { await this.save(r, { last_debit_at: before }); return quietFor; }
        await this.save(r, { refund_state: 'REFUSED', attempts: 0, updated_at: now });
        return 'next';
      }
      await this.save(r, { refund_state: 'DEBITED', attempts: 0, updated_at: now });
      return 'next';
    }
    // The player has no money of this deposit (any more): the card gets it back.
    const charge = await this.provider().getStatus(chargeKey(r.deposit_id));
    if (charge.status !== 'succeeded') throw new PlatformError(ErrorCode.PAYMENTS_UNAVAILABLE, 'the provider does not know the charge that is to be refunded', { retryable: true });
    const { status } = await this.provider().refund({ key: `refund:${r.deposit_id}`, chargeRef: charge.ref, amount: BigInt(r.amount) });
    if (status === 'pending') return this.t.pendingPollMs;
    if (status === 'refused') {
      if (r.refund_cause === 'operator') { await this.save(r, { refund_state: 'REVERSING', attempts: 0 }); return 'next'; }
      throw new PlatformError(ErrorCode.PAYMENTS_UNAVAILABLE, 'the provider refuses to refund a charge that was not credited', { retryable: true });
    }
    if (r.refund_cause === 'operator') return this.move(r, 'REFUNDED', now, { refund_state: 'DONE' });
    await this.save(r, { refund_state: 'DONE', attempts: 0, updated_at: now });
    return 'next';
  }

  private async byKey(playerId: string, depositKey: string): Promise<Row | undefined> {
    return (await this.o.pool.query('select * from deposits where player_id = $1 and deposit_key = $2', [playerId, depositKey])).rows[0];
  }
}

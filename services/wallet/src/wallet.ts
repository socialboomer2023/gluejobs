import type { Pool, PoolClient } from '@gp/db';
import { withTx } from '@gp/db';
import { enqueue } from '@gp/outbox';
import {
  ErrorCode, EXTERNAL_DEPOSITS, HOUSE_PAYOUTS, HOUSE_WAGERS, PLAYER_ID_RE, PlatformError, playerAccount,
  type CurrencyKind, type LedgerClient, type PostingInput,
} from '@gp/contracts';
import type { RulesClient } from './rules';

export type ReservationState = 'PENDING' | 'RESERVED' | 'SETTLED' | 'REFUNDED' | 'EXPIRED' | 'REJECTED';

export interface Reservation {
  betId: string;
  roundId: string;
  playerId: string;
  currency: string;
  amount: bigint;
  state: ReservationState;
  payout: bigint | null;
  expiresAt: Date;
}

export interface ReserveRequest {
  betId: string;
  roundId: string;
  playerId: string;
  currency: string;
  amount: bigint;
  /**
   * How long an unsettled reservation lives before the reaper refunds it. The round engine must settle or refund the
   * bet before this elapses: an expired reservation is refunded to cash and can no longer be settled (INVALID_STATE
   * with `detail.state = 'EXPIRED'`). Set it above the maximum round duration and react to the
   * `wallet.reservation.expired` outbox event. Finite positive integer, at most 30 days.
   */
  ttlMs?: number;
}

export interface WalletDeps {
  pool: Pool;
  ledger: LedgerClient;
  rules: RulesClient;
  now?: () => Date;
  defaultTtlMs?: number;
  /** Called for each reservation the reaper failed to process; defaults to console.error (betId and message only). */
  onError?: (betId: string, err: unknown) => void;
}

const ID_RE = /^[A-Za-z0-9_.:-]{1,100}$/;
const INT64_MAX = 9_223_372_036_854_775_807n;
const MAX_TTL_MS = 30 * 24 * 60 * 60 * 1000;

type CloseOp = { kind: 'settle'; payout: bigint } | { kind: 'refund' } | { kind: 'expire' };
type CloseOutcome = { reservation: Reservation } | { adopted: Reservation; error: PlatformError };

const STATE_FOR_KIND = { settle: 'SETTLED', refund: 'REFUNDED', expire: 'EXPIRED' } as const;

const LEDGER_CLIENT = 'wallet';

const toReservation = (r: any): Reservation => ({
  betId: r.bet_id, roundId: r.round_id, playerId: r.player_id, currency: r.currency,
  amount: BigInt(r.amount), state: r.state, payout: r.payout === null ? null : BigInt(r.payout), expiresAt: r.expires_at,
});

const fail = (code: ErrorCode, message: string, detail: Record<string, unknown> = {}): never => {
  throw new PlatformError(code, message, detail);
};

export class Wallet {
  private readonly pool: Pool;
  private readonly ledger: LedgerClient;
  private readonly rules: RulesClient;
  private readonly now: () => Date;
  private readonly defaultTtlMs: number;
  private readonly onError: (betId: string, err: unknown) => void;

  constructor(deps: WalletDeps) {
    this.pool = deps.pool;
    this.ledger = deps.ledger;
    this.rules = deps.rules;
    this.now = deps.now ?? (() => new Date());
    this.defaultTtlMs = deps.defaultTtlMs ?? 6 * 60 * 60 * 1000;
    this.onError = deps.onError ?? ((betId, err) => console.error(`wallet reaper failed for bet ${betId}: ${err instanceof Error ? err.message : String(err)}`));
  }

  private checkId(value: string, what: string): void {
    if (typeof value !== 'string' || !ID_RE.test(value)) fail(ErrorCode.VALIDATION, `${what} must be 1-100 chars of [A-Za-z0-9_.:-]`);
  }

  private checkAmount(value: bigint, what: string, allowZero = false): void {
    if (typeof value !== 'bigint') fail(ErrorCode.VALIDATION, `${what} must be an integer`);
    if (value < 0n || (value === 0n && !allowZero)) fail(ErrorCode.VALIDATION, allowZero ? `${what} must not be negative` : `${what} must be positive`);
    if (value > INT64_MAX) fail(ErrorCode.VALIDATION, `${what} exceeds the supported range`);
  }

  private async currency(code: string): Promise<{ kind: CurrencyKind }> {
    const r = await this.pool.query('select kind, active from currencies where code = $1', [code]);
    if (!r.rowCount) return fail(ErrorCode.NOT_FOUND, `unknown currency ${code}`);
    if (!r.rows[0].active) return fail(ErrorCode.CURRENCY_INACTIVE, `currency ${code} is not active`);
    return { kind: r.rows[0].kind };
  }

  private checkPlayer(playerId: string): void {
    if (!PLAYER_ID_RE.test(playerId)) fail(ErrorCode.VALIDATION, 'invalid player id');
  }

  async deposit(req: { playerId: string; currency: string; amount: bigint; idempotencyKey: string }): Promise<{ replayed: boolean }> {
    this.checkPlayer(req.playerId);
    this.checkId(req.idempotencyKey, 'idempotencyKey');
    this.checkAmount(req.amount, 'amount');
    await this.currency(req.currency);
    const { replayed } = await this.ledger.post({
      client: LEDGER_CLIENT, idempotencyKey: `deposit:${req.idempotencyKey}`, kind: 'deposit', currency: req.currency,
      postings: [{ accountId: EXTERNAL_DEPOSITS, amount: -req.amount }, { accountId: playerAccount(req.playerId, 'cash'), amount: req.amount }],
    });
    return { replayed };
  }

  async balance(playerId: string, currency: string): Promise<{ cash: bigint; reserved: bigint }> {
    this.checkPlayer(playerId);
    const [cash, reserved] = await Promise.all([
      this.ledger.balance(currency, playerAccount(playerId, 'cash')),
      this.ledger.balance(currency, playerAccount(playerId, 'reserved')),
    ]);
    return { cash, reserved };
  }

  async getReservation(betId: string): Promise<Reservation | null> {
    const r = await this.pool.query('select * from reservations where bet_id = $1', [betId]);
    return r.rowCount ? toReservation(r.rows[0]) : null;
  }

  // ---- reserve ----

  async reserve(req: ReserveRequest): Promise<Reservation> {
    this.checkPlayer(req.playerId);
    this.checkId(req.betId, 'betId');
    this.checkId(req.roundId, 'roundId');
    this.checkAmount(req.amount, 'amount');
    if (req.ttlMs !== undefined && (!Number.isSafeInteger(req.ttlMs) || req.ttlMs <= 0 || req.ttlMs > MAX_TTL_MS)) {
      fail(ErrorCode.VALIDATION, 'ttlMs must be a positive integer of at most 30 days');
    }
    const currency = await this.currency(req.currency);

    let existing = await this.getReservation(req.betId);
    if (!existing) {
      const verdict = await this.rules.checkBet({ playerId: req.playerId, currency: req.currency, currencyKind: currency.kind, roundId: req.roundId, amount: req.amount });
      if (!verdict.allowed) return fail(ErrorCode.RULE_VIOLATION, verdict.reason, { rule: verdict.rule });
      const expiresAt = new Date(this.now().getTime() + (req.ttlMs ?? this.defaultTtlMs));
      await this.pool.query(
        `insert into reservations (bet_id, round_id, player_id, currency, amount, state, expires_at)
         values ($1,$2,$3,$4,$5,'PENDING',$6) on conflict (bet_id) do nothing`,
        [req.betId, req.roundId, req.playerId, req.currency, req.amount.toString(), expiresAt],
      );
      existing = await this.getReservation(req.betId);
    }
    const row = existing!;
    if (row.roundId !== req.roundId || row.playerId !== req.playerId || row.currency !== req.currency || row.amount !== req.amount) {
      fail(ErrorCode.IDEMPOTENCY_CONFLICT, 'betId reused with different parameters', { betId: req.betId });
    }

    const outcome = await this.locked(req.betId, async (c, r) => {
      if (r.state === 'REJECTED') return { rejected: new PlatformError(ErrorCode.INSUFFICIENT_FUNDS, 'bet was rejected for insufficient funds', { betId: r.betId }) };
      if (r.state === 'EXPIRED') return { rejected: new PlatformError(ErrorCode.INVALID_STATE, 'reservation expired', { betId: r.betId, state: r.state }) };
      if (r.state !== 'PENDING') return { reservation: r };
      try {
        await this.ledger.post({
          client: LEDGER_CLIENT, idempotencyKey: `reserve:${r.betId}`, kind: 'reserve', ref: r.roundId, currency: r.currency,
          postings: [{ accountId: playerAccount(r.playerId, 'cash'), amount: -r.amount }, { accountId: playerAccount(r.playerId, 'reserved'), amount: r.amount }],
        });
      } catch (e) {
        if (e instanceof PlatformError && e.code === ErrorCode.INSUFFICIENT_FUNDS) {
          await this.transition(c, r, 'REJECTED');
          return { rejected: e };
        }
        throw e; // ledger unreachable etc.: stays PENDING; the caller may retry and the reaper cleans up
      }
      return { reservation: await this.transition(c, r, 'RESERVED') };
    });
    if ('rejected' in outcome) throw outcome.rejected;
    return outcome.reservation;
  }

  // ---- settle ----

  async settleBet(betId: string, payout: bigint): Promise<Reservation> {
    this.checkAmount(payout, 'payout', true);
    const outcome = await this.locked<CloseOutcome>(betId, async (c, r) => {
      if (r.state === 'SETTLED') {
        if (r.payout !== payout) fail(ErrorCode.IDEMPOTENCY_CONFLICT, 'bet already settled with a different payout', { betId });
        return { reservation: r };
      }
      if (r.state !== 'RESERVED') return fail(ErrorCode.INVALID_STATE, `cannot settle a ${r.state} bet`, { betId, state: r.state });
      return this.close(c, r, { kind: 'settle', payout });
    });
    return this.resolve(outcome);
  }

  /** Settles every listed bet. Safe to re-run after a partial failure: settled bets replay. */
  async settleRound(roundId: string, results: { betId: string; payout: bigint }[]): Promise<Reservation[]> {
    const settled: Reservation[] = [];
    for (const r of results) {
      const res = await this.getReservation(r.betId);
      if (!res || res.roundId !== roundId) fail(ErrorCode.NOT_FOUND, `bet ${r.betId} is not part of round ${roundId}`);
      settled.push(await this.settleBet(r.betId, r.payout));
    }
    return settled;
  }

  // ---- refund / expire ----

  async refundBet(betId: string): Promise<Reservation> {
    const outcome = await this.locked<CloseOutcome>(betId, async (c, r) => {
      if (r.state === 'REFUNDED') return { reservation: r };
      if (r.state !== 'RESERVED') return fail(ErrorCode.INVALID_STATE, `cannot refund a ${r.state} bet`, { betId, state: r.state });
      return this.close(c, r, { kind: 'refund' });
    });
    return this.resolve(outcome);
  }

  async refundRound(roundId: string): Promise<Reservation[]> {
    const open = await this.pool.query("select bet_id from reservations where round_id = $1 and state = 'RESERVED' order by created_at", [roundId]);
    const out: Reservation[] = [];
    for (const row of open.rows) out.push(await this.refundBet(row.bet_id));
    return out;
  }

  /** Throws the post-commit error of an adopted outcome, or returns the reservation. */
  private resolve(o: CloseOutcome): Reservation {
    if ('error' in o) throw o.error;
    return o.reservation;
  }

  /**
   * The single closing path for settle, refund and expire. Every close posts under ONE ledger key (`close:<betId>`), so
   * the ledger itself guarantees at most one terminal money movement per bet. If the ledger already holds a different
   * close (a previous attempt whose wallet commit was lost), the wallet adopts the ledger's truth and the caller gets
   * the error after the adoption has committed. Must run inside `locked`.
   */
  private async close(c: PoolClient, r: Reservation, op: CloseOp): Promise<CloseOutcome> {
    const key = `close:${r.betId}`;
    const reserved = playerAccount(r.playerId, 'reserved');
    const cash = playerAccount(r.playerId, 'cash');
    let postings: PostingInput[];
    if (op.kind === 'settle') {
      postings = [{ accountId: reserved, amount: -r.amount }, { accountId: HOUSE_WAGERS, amount: r.amount }];
      if (op.payout > 0n) postings.push({ accountId: HOUSE_PAYOUTS, amount: -op.payout }, { accountId: cash, amount: op.payout });
    } else {
      postings = [{ accountId: reserved, amount: -r.amount }, { accountId: cash, amount: r.amount }];
    }
    try {
      await this.ledger.post({ client: LEDGER_CLIENT, idempotencyKey: key, kind: op.kind, ref: r.roundId, currency: r.currency, postings });
    } catch (e) {
      if (!(e instanceof PlatformError) || e.code !== ErrorCode.IDEMPOTENCY_CONFLICT) throw e;
      const entry = await this.ledger.find(LEDGER_CLIENT, key);
      if (!entry) return fail(ErrorCode.LEDGER_UNAVAILABLE, 'ledger reported a conflicting close that cannot be found', { betId: r.betId });
      const kind = entry.kind as keyof typeof STATE_FOR_KIND;
      const to = STATE_FOR_KIND[kind];
      if (!to) return fail(ErrorCode.LEDGER_UNAVAILABLE, `ledger holds an unexpected close kind ${entry.kind}`, { betId: r.betId });
      const paid = entry.postings.filter((p) => p.accountId === cash && p.amount > 0n).reduce((a, p) => a + p.amount, 0n);
      const adopted = await this.transition(c, r, to, kind === 'settle' ? { payout: paid } : {});
      const error = op.kind === 'settle' && kind === 'settle'
        ? new PlatformError(ErrorCode.IDEMPOTENCY_CONFLICT, 'bet already settled with a different payout', { betId: r.betId })
        : new PlatformError(ErrorCode.INVALID_STATE, `bet was already closed as ${to}`, { betId: r.betId, state: to });
      return { adopted, error };
    }
    const to = STATE_FOR_KIND[op.kind];
    return { reservation: await this.transition(c, r, to, op.kind === 'settle' ? { payout: op.payout } : {}) };
  }

  /**
   * The reaper: refunds reservations whose rounds never settled, and clears reservations that never finished posting.
   * A reservation must be settled or refunded by the round engine before its TTL; once expired it is refunded to cash and
   * can no longer be settled (INVALID_STATE, `detail.state = 'EXPIRED'`), so engines must set ttlMs above the maximum round
   * duration and react to the `wallet.reservation.expired` outbox event. One bad row never aborts the pass: failures are
   * reported through `onError` and the rest continue. Returns the reservations this pass expired.
   */
  async expireStale(limit = 100): Promise<Reservation[]> {
    const due = await this.pool.query(
      "select bet_id from reservations where state in ('PENDING','RESERVED') and expires_at < $1 order by expires_at, bet_id limit $2",
      [this.now(), limit],
    );
    const expired: Reservation[] = [];
    for (const row of due.rows) {
      try {
        const result = await this.locked<Reservation | null>(row.bet_id, async (c, r) => {
          if (r.state !== 'PENDING' && r.state !== 'RESERVED') return null;
          if (r.expiresAt >= this.now()) return null;
          const posted = r.state === 'RESERVED' || (await this.ledger.find(LEDGER_CLIENT, `reserve:${r.betId}`)) !== null;
          if (!posted) return this.transition(c, r, 'EXPIRED');
          const o = await this.close(c, r, { kind: 'expire' });
          return 'reservation' in o ? o.reservation : null; // adopted another close: committed, nothing expired
        });
        if (result) expired.push(result);
      } catch (e) {
        this.onError(row.bet_id, e);
      }
    }
    return expired;
  }

  // ---- internals ----

  /** Row-locks one reservation for the duration of fn, so settle, refund, expire and reserve cannot interleave. */
  private async locked<T>(betId: string, fn: (c: PoolClient, r: Reservation) => Promise<T>): Promise<T> {
    return withTx(this.pool, async (c) => {
      const row = await c.query('select * from reservations where bet_id = $1 for update', [betId]);
      if (!row.rowCount) return fail(ErrorCode.NOT_FOUND, `unknown bet ${betId}`);
      return fn(c, toReservation(row.rows[0]));
    });
  }

  private async transition(c: PoolClient, r: Reservation, to: ReservationState, extra: { payout?: bigint } = {}): Promise<Reservation> {
    const updated = await c.query(
      'update reservations set state = $2, payout = coalesce($3, payout), updated_at = now() where bet_id = $1 returning *',
      [r.betId, to, extra.payout === undefined ? null : extra.payout.toString()],
    );
    const next = toReservation(updated.rows[0]);
    await enqueue(c, `wallet.reservation.${to.toLowerCase()}`, r.betId, {
      betId: r.betId, roundId: r.roundId, playerId: r.playerId, currency: r.currency, amount: r.amount, payout: next.payout, state: to,
    });
    return next;
  }
}

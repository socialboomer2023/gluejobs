import type { Pool, PoolClient } from '@gp/db';
import { withTx } from '@gp/db';
import { enqueueEvent } from '@gp/outbox';
import {
  ErrorCode, EXTERNAL_DEPOSITS, GAME_ID_RE, HOUSE_PAYOUTS, HOUSE_WAGERS, PLAYER_ID_RE, PlatformError, RULES_CLIENT, playerAccount,
  type CurrencyKind, type LedgerClient, type PostEntryRequest, type PostingInput,
} from '@gp/contracts';
import { listCurrencies, type Currency } from './currencies';
import type { RulesClient, RulesVerdict } from './rules';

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
  /**
   * Only on the result of the `reserve` that asked the rules service: the player must be shown a reality check. Not stored; a client
   * that lost the answer finds it in the player's session at the rules service.
   */
  realityCheckDue?: true;
}

export interface ReserveRequest {
  betId: string;
  roundId: string;
  playerId: string;
  currency: string;
  amount: bigint;
  /** The game, for limits that are configured per game. Used for the rules check only, and not stored. */
  game?: string;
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
  /** Asked before every stake and deposit is posted. Whatever it does except return a verdict refuses the operation. */
  rules: RulesClient;
  /**
   * TEST ONLY. Accepts a stand-in for the rules service, and only while NODE_ENV is exactly 'test' or 'development'. Without it, and
   * in every other environment, `rules` must be the client of the real service (HttpRulesClient).
   */
  allowTestRules?: boolean;
  now?: () => Date;
  defaultTtlMs?: number;
  /**
   * How long past its TTL a PENDING reservation is left alone, so that a ledger post still in flight normally lands before
   * the reaper looks for it. Must exceed the ledger's statement timeout (`statementTimeoutMs` in @gp/db, default 10s).
   * Default 60s.
   */
  pendingGraceMs?: number;
  /**
   * How long the reaper keeps looking for the ledger entry of a reserve the wallet gave up on (EXPIRED or REJECTED without
   * ledger confirmation). Must be at least the longest a ledger post can stay in flight (network plus connection wait plus
   * every statement of the post at its timeout), and at least `pendingGraceMs`. Default 24h.
   */
  recheckWindowMs?: number;
  /** Called for each reservation the reaper failed to process; defaults to console.error (betId and message only). */
  onError?: (betId: string, err: unknown) => void;
}

const ID_RE = /^[A-Za-z0-9_.:-]{1,100}$/;
const INT64_MAX = 9_223_372_036_854_775_807n;
const MAX_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const DEFAULT_PENDING_GRACE_MS = 60_000;
const DEFAULT_RECHECK_WINDOW_MS = 24 * 60 * 60 * 1000;

/** `unconfirmedUntil` is the row's `reserve_unconfirmed_until`: reaper bookkeeping, kept out of the public Reservation. */
type LockedFn<T> = (c: PoolClient, r: Reservation, unconfirmedUntil: Date | null, rejection: Rejection | null) => Promise<T>;
/** The denial of the rules service that a REJECTED row keeps for later retries. */
interface Rejection { message: string; rule: unknown; configVersion?: unknown }
type CloseOp = { kind: 'settle'; payout: bigint } | { kind: 'refund' } | { kind: 'expire' };
type CloseOutcome = { reservation: Reservation } | { adopted: Reservation; error: PlatformError };

const STATE_FOR_KIND = { settle: 'SETTLED', refund: 'REFUNDED', expire: 'EXPIRED' } as const;

const LEDGER_CLIENT = 'wallet';

const toReservation = (r: any): Reservation => ({
  betId: r.bet_id, roundId: r.round_id, playerId: r.player_id, currency: r.currency,
  amount: BigInt(r.amount), state: r.state, payout: r.payout === null ? null : BigInt(r.payout), expiresAt: r.expires_at,
});

/** What the caller has to deal with itself: the question was wrong, or its id was used for another. */
const RULES_PASS_THROUGH: ReadonlySet<ErrorCode> = new Set([ErrorCode.RULES_UNAVAILABLE, ErrorCode.IDEMPOTENCY_CONFLICT, ErrorCode.VALIDATION]);

/** Returns only for an explicit permission. A denial is RULE_VIOLATION; anything that is not a verdict is RULES_UNAVAILABLE. */
async function permitted(ask: () => Promise<RulesVerdict>): Promise<{ realityCheckDue: boolean }> {
  let verdict: Partial<Record<'allowed' | 'rule' | 'reason' | 'configVersion' | 'realityCheckDue', unknown>> | null | undefined;
  try {
    verdict = await ask();
  } catch (e) {
    if (e instanceof PlatformError && RULES_PASS_THROUGH.has(e.code)) throw e;
    throw Object.assign(new PlatformError(ErrorCode.RULES_UNAVAILABLE, 'the rules check failed', { retryable: true }), { cause: e });
  }
  if (verdict?.allowed === true) return { realityCheckDue: verdict.realityCheckDue === true };
  if (verdict?.allowed === false && typeof verdict.rule === 'string') {
    throw new PlatformError(ErrorCode.RULE_VIOLATION, typeof verdict.reason === 'string' ? verdict.reason : 'refused by the rules', {
      rule: verdict.rule, ...(typeof verdict.configVersion === 'string' ? { configVersion: verdict.configVersion } : {}),
    });
  }
  throw new PlatformError(ErrorCode.RULES_UNAVAILABLE, 'the rules check gave no verdict', { retryable: false });
}

const refusalOf = ({ message, rule, configVersion }: Rejection) => new PlatformError(ErrorCode.RULE_VIOLATION, message, { rule, ...(configVersion === undefined ? {} : { configVersion }) });

const fail = (code: ErrorCode, message: string, detail: Record<string, unknown> = {}): never => {
  throw new PlatformError(code, message, detail);
};

/**
 * Postgres lock_timeout (55P03), statement_timeout (57014) and pg-pool connection-acquire timeouts mean the wallet's own
 * database was busy. They surface as a retryable LEDGER_UNAVAILABLE: "retry the same request with the same ids". That is
 * safe because the wait normally ends before any ledger call, and every ledger post is idempotent under its own key.
 */
const busyCause = (e: unknown): string | null => {
  if (e instanceof PlatformError || typeof e !== 'object' || e === null) return null;
  const { code, message } = e as { code?: unknown; message?: unknown };
  if (code === '55P03' || code === '57014' || code === 'ETIMEDOUT') return code;
  if (typeof message === 'string' && message.includes('timeout exceeded when trying to connect')) return 'POOL_TIMEOUT';
  return null;
};

const mapBusy = (e: unknown): unknown => {
  const cause = busyCause(e);
  return cause === null ? e : new PlatformError(ErrorCode.LEDGER_UNAVAILABLE, 'wallet busy, retry the same request', { retryable: true, cause });
};

/** Same accounts with the same amounts, in any order. An entry never lists an account twice. */
const samePostings = (a: PostingInput[], b: PostingInput[]): boolean =>
  a.length === b.length && a.every((p) => b.some((q) => q.accountId === p.accountId && q.amount === p.amount));

/** An unknown or misspelt environment counts as production: money must not move without the rules service because of a typo. */
function assertRulesClient(rules: RulesClient | null | undefined, allowTestRules: boolean): void {
  if (typeof rules?.checkBet !== 'function' || typeof rules.checkDeposit !== 'function') throw new Error('the wallet needs a rules client');
  if (rules[RULES_CLIENT] === true && !(rules as { testOnly?: unknown }).testOnly) return;
  if (process.env.NODE_ENV !== 'test' && process.env.NODE_ENV !== 'development') throw new Error('outside tests the wallet accepts only the rules client of the real service (HttpRulesClient)');
  if (!allowTestRules) throw new Error('a stand-in for the rules service needs allowTestRules: true');
}

export class Wallet {
  private readonly pool: Pool;
  private readonly ledger: LedgerClient;
  private readonly rules: RulesClient;
  private readonly now: () => Date;
  private readonly defaultTtlMs: number;
  private readonly pendingGraceMs: number;
  private readonly recheckWindowMs: number;
  private readonly onError: (betId: string, err: unknown) => void;

  constructor(deps: WalletDeps) {
    assertRulesClient(deps.rules, deps.allowTestRules === true);
    this.pool = deps.pool;
    this.ledger = deps.ledger;
    this.rules = deps.rules;
    this.now = deps.now ?? (() => new Date());
    this.defaultTtlMs = deps.defaultTtlMs ?? 6 * 60 * 60 * 1000;
    this.pendingGraceMs = deps.pendingGraceMs ?? DEFAULT_PENDING_GRACE_MS;
    this.recheckWindowMs = deps.recheckWindowMs ?? DEFAULT_RECHECK_WINDOW_MS;
    if (!Number.isSafeInteger(this.pendingGraceMs) || this.pendingGraceMs < 0) throw new Error('pendingGraceMs must be a non-negative integer');
    if (!Number.isSafeInteger(this.recheckWindowMs) || this.recheckWindowMs <= 0 || this.recheckWindowMs < this.pendingGraceMs) {
      throw new Error('recheckWindowMs must be a positive integer of at least pendingGraceMs');
    }
    this.onError = deps.onError ?? ((betId, err) => console.error(`wallet reaper failed for bet ${betId}: ${err instanceof Error ? err.message : String(err)}`));
  }

  /** The wallet database's entry point for plain queries; timeouts become retryable LEDGER_UNAVAILABLE. */
  private async query(sql: string, params: unknown[]): Promise<{ rows: any[]; rowCount: number | null }> {
    try {
      return await this.pool.query(sql, params);
    } catch (e) {
      throw mapBusy(e);
    }
  }

  private checkId(value: string, what: string): void {
    if (typeof value !== 'string' || !ID_RE.test(value)) fail(ErrorCode.VALIDATION, `${what} must be 1-100 chars of [A-Za-z0-9_.:-]`);
  }

  private checkAmount(value: bigint, what: string, allowZero = false): void {
    if (typeof value !== 'bigint') fail(ErrorCode.VALIDATION, `${what} must be an integer`);
    if (value < 0n || (value === 0n && !allowZero)) fail(ErrorCode.VALIDATION, allowZero ? `${what} must not be negative` : `${what} must be positive`);
    if (value > INT64_MAX) fail(ErrorCode.VALIDATION, `${what} exceeds the supported range`);
  }

  private async activeCurrency(code: string): Promise<{ kind: CurrencyKind }> {
    const r = await this.query('select kind, active from currencies where code = $1', [code]);
    if (!r.rowCount) return fail(ErrorCode.NOT_FOUND, `unknown currency ${code}`);
    if (!r.rows[0].active) return fail(ErrorCode.CURRENCY_INACTIVE, `currency ${code} is not active`);
    return { kind: r.rows[0].kind };
  }

  private checkPlayer(playerId: string): void {
    if (!PLAYER_ID_RE.test(playerId)) fail(ErrorCode.VALIDATION, 'invalid player id');
  }

  /**
   * Credits a player. A replay returns the original result whatever has changed since; only a new deposit needs an active
   * currency and the permission of the rules service, which is asked before every attempt that is not in the ledger yet. A denial
   * (RULE_VIOLATION) is final for this key; RULES_UNAVAILABLE is not, retry with the same key. After LEDGER_UNAVAILABLE (also
   * raised for a busy wallet database, with `detail.retryable`), retry with the same idempotencyKey. A denial of such a retry says
   * nothing about the first attempt, which may still land: the ledger entry (`deposit:<idempotencyKey>`) decides.
   *
   * A CURRENCY_INACTIVE answer to a RETRY after an earlier ambiguous result (LEDGER_UNAVAILABLE) is NOT final: the first
   * attempt may still land. Callers must resolve by retrying with the same key once the currency is active, or by
   * querying the ledger entry (`deposit:<idempotencyKey>`).
   */
  async deposit(req: { playerId: string; currency: string; amount: bigint; idempotencyKey: string }): Promise<{ replayed: boolean }> {
    this.checkPlayer(req.playerId);
    this.checkId(req.idempotencyKey, 'idempotencyKey');
    this.checkAmount(req.amount, 'amount');
    const entry: PostEntryRequest = {
      client: LEDGER_CLIENT, idempotencyKey: `deposit:${req.idempotencyKey}`, kind: 'deposit', currency: req.currency,
      postings: [{ accountId: EXTERNAL_DEPOSITS, amount: -req.amount }, { accountId: playerAccount(req.playerId, 'cash'), amount: req.amount }],
    };
    const original = await this.ledger.find(LEDGER_CLIENT, entry.idempotencyKey);
    if (original) {
      if (original.kind !== entry.kind || original.currency !== entry.currency || !samePostings(original.postings, entry.postings)) {
        return fail(ErrorCode.IDEMPOTENCY_CONFLICT, 'idempotencyKey reused with different parameters', { idempotencyKey: req.idempotencyKey });
      }
      return { replayed: true };
    }
    const { kind } = await this.activeCurrency(req.currency);
    await permitted(() => this.rules.checkDeposit({ depositId: req.idempotencyKey, playerId: req.playerId, currency: req.currency, currencyKind: kind, amount: req.amount }));
    const { replayed } = await this.ledger.post(entry);
    return { replayed };
  }

  currencies(): Promise<Currency[]> { return listCurrencies(this.pool); }

  async balance(playerId: string, currency: string): Promise<{ cash: bigint; reserved: bigint }> {
    this.checkPlayer(playerId);
    const [cash, reserved] = await Promise.all([
      this.ledger.balance(currency, playerAccount(playerId, 'cash')),
      this.ledger.balance(currency, playerAccount(playerId, 'reserved')),
    ]);
    return { cash, reserved };
  }

  async getReservation(betId: string): Promise<Reservation | null> {
    const r = await this.query('select * from reservations where bet_id = $1', [betId]);
    return r.rowCount ? toReservation(r.rows[0]) : null;
  }

  // ---- reserve ----

  /**
   * Reserves a stake. LEDGER_UNAVAILABLE from any wallet operation means "retry with the same ids"; it may carry
   * `detail.retryable = true` when the wallet's database was busy and nothing was attempted.
   *
   * A CURRENCY_INACTIVE answer to a RETRY after an earlier ambiguous result (LEDGER_UNAVAILABLE) is NOT final: the first
   * attempt may still land. Callers must resolve by retrying with the same betId once the currency is active, or by
   * querying the ledger entry (`reserve:<betId>`).
   *
   * The rules service is asked whenever the stake is about to be posted: for a new bet, and again for a retry of a PENDING one
   * that is not in the ledger, because the first permission may have expired or the player may have been excluded since. A denial
   * (RULE_VIOLATION) is final for the betId; a PENDING bet becomes REJECTED by it, and the reaper returns the stake if an earlier
   * post lands after all. RULES_UNAVAILABLE means that the bet was not accepted: retry with the same ids.
   */
  async reserve(req: ReserveRequest): Promise<Reservation> {
    this.checkPlayer(req.playerId);
    this.checkId(req.betId, 'betId');
    this.checkId(req.roundId, 'roundId');
    this.checkAmount(req.amount, 'amount');
    if (req.ttlMs !== undefined && (!Number.isSafeInteger(req.ttlMs) || req.ttlMs <= 0 || req.ttlMs > MAX_TTL_MS)) {
      fail(ErrorCode.VALIDATION, 'ttlMs must be a positive integer of at most 30 days');
    }

    if (req.game !== undefined && !(typeof req.game === 'string' && GAME_ID_RE.test(req.game))) fail(ErrorCode.VALIDATION, 'invalid game');

    let realityCheckDue = false;
    let refusal: PlatformError | null = null;
    // Only a stake that is about to be posted needs an active currency: a replay must return the original outcome whatever changed since.
    const ask = async () => {
      const { kind } = await this.activeCurrency(req.currency);
      ({ realityCheckDue } = await permitted(() => this.rules.checkBet({
        betId: req.betId, playerId: req.playerId, currency: req.currency, currencyKind: kind, roundId: req.roundId, amount: req.amount, ...(req.game === undefined ? {} : { game: req.game }),
      })));
    };
    const recorded = await this.getReservation(req.betId);
    let existing = recorded;
    if (!existing) {
      await ask();
      const expiresAt = new Date(this.now().getTime() + (req.ttlMs ?? this.defaultTtlMs));
      await this.query(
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
    // If the entry is in the ledger, the post below only adopts it. Otherwise the earlier permission proves nothing any more.
    if (recorded?.state === 'PENDING' && recorded.expiresAt > this.now() && (await this.ledger.find(LEDGER_CLIENT, `reserve:${req.betId}`)) === null) {
      try {
        await ask();
      } catch (e) {
        if (!(e instanceof PlatformError) || e.code !== ErrorCode.RULE_VIOLATION) throw e; // no verdict: stays PENDING
        refusal = e;
      }
    }

    const outcome = await this.locked(req.betId, async (c, r, _until, rejection) => {
      if (r.state === 'REJECTED' && rejection) return { rejected: refusalOf(rejection) };
      if (r.state === 'REJECTED') return { rejected: new PlatformError(ErrorCode.INSUFFICIENT_FUNDS, 'bet was rejected for insufficient funds', { betId: r.betId }) };
      if (r.state === 'EXPIRED') return { rejected: new PlatformError(ErrorCode.INVALID_STATE, 'reservation expired', { betId: r.betId, state: r.state }) };
      if (r.state !== 'PENDING') return { reservation: r };
      if (r.expiresAt <= this.now()) {
        return fail(ErrorCode.INVALID_STATE, 'reservation expired before the ledger confirmed it; the reaper will return any reserved funds', { betId: r.betId, state: r.state });
      }
      if (refusal) {
        // An earlier post for this bet may still be in flight and apply later, so the rejection is re-checked.
        const { rule, configVersion } = refusal.detail;
        await this.transition(c, r, 'REJECTED', { unconfirmed: true, rejection: { message: refusal.message, rule, configVersion } });
        return { rejected: refusal };
      }
      try {
        await this.ledger.post({
          client: LEDGER_CLIENT, idempotencyKey: `reserve:${r.betId}`, kind: 'reserve', ref: r.roundId, currency: r.currency,
          postings: [{ accountId: playerAccount(r.playerId, 'cash'), amount: -r.amount }, { accountId: playerAccount(r.playerId, 'reserved'), amount: r.amount }],
        });
      } catch (e) {
        if (e instanceof PlatformError && e.code === ErrorCode.INSUFFICIENT_FUNDS) {
          // An earlier attempt for this bet may still be in flight and apply later, so the rejection is re-checked.
          await this.transition(c, r, 'REJECTED', { unconfirmed: true });
          return { rejected: e };
        }
        throw e; // ledger unreachable etc.: stays PENDING; the caller may retry and the reaper cleans up
      }
      return { reservation: await this.transition(c, r, 'RESERVED') };
    });
    if ('rejected' in outcome) throw outcome.rejected;
    return realityCheckDue ? { ...outcome.reservation, realityCheckDue } : outcome.reservation;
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
    const open = await this.query("select bet_id from reservations where round_id = $1 and state = 'RESERVED' order by created_at", [roundId]);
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
   * reported through `onError` and the rest continue.
   *
   * PENDING reservations get `pendingGraceMs` on top of their TTL. If the ledger has no entry even then, the row becomes
   * EXPIRED but "no entry seen" is not final: each pass first runs `recheckUnconfirmed`. Returns the reservations this
   * pass moved to EXPIRED or whose late stake it returned. `limit` applies to each of the two steps.
   *
   * Events: every move to EXPIRED emits `wallet.reservation.expired` with `stakeReturned` (false: the wallet only gave up,
   * no ledger movement; true: a close entry returned the stake). A bet that is given up and later recovered emits two, so
   * consumers must be idempotent per betId.
   */
  async expireStale(limit = 100): Promise<Reservation[]> {
    const recovered = await this.recheckUnconfirmed(limit);
    const now = this.now().getTime();
    const due = await this.query(
      `select bet_id from reservations
       where (state = 'RESERVED' and expires_at < $1) or (state = 'PENDING' and expires_at < $2)
       order by expires_at, bet_id limit $3`,
      [new Date(now), new Date(now - this.pendingGraceMs), limit],
    );
    const expired = await this.forEachIsolated(due.rows, async (c, r) => {
      if (r.state !== 'PENDING' && r.state !== 'RESERVED') return null;
      if (r.expiresAt.getTime() + (r.state === 'PENDING' ? this.pendingGraceMs : 0) >= this.now().getTime()) return null;
      const posted = r.state === 'RESERVED' || (await this.ledger.find(LEDGER_CLIENT, `reserve:${r.betId}`)) !== null;
      if (!posted) return this.transition(c, r, 'EXPIRED', { unconfirmed: true });
      return this.expire(c, r);
    });
    return [...recovered, ...expired];
  }

  /**
   * Looks again for the ledger entry of reserves the wallet gave up on (EXPIRED or REJECTED while the ledger post could
   * still be in flight). If the post has landed since, the stake is returned to cash under the bet's closing key, the row
   * ends EXPIRED and `wallet.reservation.expired` is emitted (a second time if the row was already EXPIRED). Otherwise the
   * row is checked again on later passes, until a check made after `reserve_unconfirmed_until` finds nothing. That final
   * check always happens, so a reaper outage longer than the window loses nothing. Failures are isolated as in
   * `expireStale`, which calls this on every pass. Returns the reservations whose stake was returned.
   *
   * Fairness: rows are claimed oldest-check first, and a row newly marked unconfirmed is stamped with the current time, so
   * every unconfirmed row is re-checked within ceil(queue / limit) passes. The recovery emits `expired` with
   * `stakeReturned: true`, a second `expired` event for a bet already EXPIRED: consumers must be idempotent per betId.
   */
  async recheckUnconfirmed(limit = 100): Promise<Reservation[]> {
    // Stamping on claim (not on success) rotates failing and unresolved rows to the back of the queue.
    const claimed = await this.query(
      `update reservations set reserve_checked_at = $1 where bet_id in (
         select bet_id from reservations where reserve_unconfirmed_until is not null
         order by reserve_checked_at nulls first, bet_id limit $2 for update skip locked
       ) returning bet_id`,
      [this.now(), limit],
    );
    return this.forEachIsolated(claimed.rows, async (c, r, until) => {
      if (until === null) return null; // another pass resolved it
      const windowPassed = until <= this.now(); // decided before looking, so the last look is after the window
      if ((await this.ledger.find(LEDGER_CLIENT, `reserve:${r.betId}`)) !== null) return this.expire(c, r);
      if (windowPassed) await c.query('update reservations set reserve_unconfirmed_until = null where bet_id = $1', [r.betId]);
      return null;
    });
  }

  /** Returns the stake to cash. Null when the ledger already held another close: that one is adopted, nothing expired. */
  private async expire(c: PoolClient, r: Reservation): Promise<Reservation | null> {
    const o = await this.close(c, r, { kind: 'expire' });
    return 'reservation' in o ? o.reservation : null;
  }

  /** Runs fn on each locked row in its own transaction; a failure goes to `onError` and the rest continue. */
  private async forEachIsolated(rows: { bet_id: string }[], fn: LockedFn<Reservation | null>): Promise<Reservation[]> {
    const out: Reservation[] = [];
    for (const row of rows) {
      try {
        const result = await this.locked(row.bet_id, fn);
        if (result) out.push(result);
      } catch (e) {
        this.onError(row.bet_id, e);
      }
    }
    return out;
  }

  // ---- internals ----

  /** Row-locks one reservation for the duration of fn, so settle, refund, expire and reserve cannot interleave. */
  private async locked<T>(betId: string, fn: LockedFn<T>): Promise<T> {
    try {
      return await withTx(this.pool, async (c) => {
        const row = await c.query('select * from reservations where bet_id = $1 for update', [betId]);
        if (!row.rowCount) return fail(ErrorCode.NOT_FOUND, `unknown bet ${betId}`);
        return fn(c, toReservation(row.rows[0]), row.rows[0].reserve_unconfirmed_until, row.rows[0].rejection);
      });
    } catch (e) {
      throw mapBusy(e);
    }
  }

  /**
   * `unconfirmed` marks a row given up on without ledger confirmation; every other transition clears the mark, because it
   * rests on a ledger entry. A newly marked row is stamped `reserve_checked_at = now()` (the injected clock) so it joins the
   * BACK of the recheck queue instead of jumping ahead of rows that are already waiting.
   */
  private async transition(c: PoolClient, r: Reservation, to: ReservationState, extra: { payout?: bigint; unconfirmed?: boolean; rejection?: Rejection } = {}): Promise<Reservation> {
    const now = this.now();
    const updated = await c.query(
      `update reservations set state = $2, payout = coalesce($3, payout), reserve_unconfirmed_until = $4, reserve_checked_at = $5, rejection = coalesce($6::jsonb, rejection),
         updated_at = now()
       where bet_id = $1 returning *`,
      [r.betId, to, extra.payout === undefined ? null : extra.payout.toString(), extra.unconfirmed ? new Date(now.getTime() + this.recheckWindowMs) : null, extra.unconfirmed ? now : null, extra.rejection ? JSON.stringify(extra.rejection) : null],
    );
    const next = toReservation(updated.rows[0]);
    const payload = {
      betId: r.betId, roundId: r.roundId, playerId: r.playerId, currency: r.currency, amount: r.amount, payout: next.payout, state: to,
      // Only on `expired`: true when a close entry returned the stake, false when the wallet merely gave up.
      ...(to === 'EXPIRED' ? { stakeReturned: !extra.unconfirmed } : {}),
    };
    await enqueueEvent(c, { type: `wallet.reservation.${to.toLowerCase()}`, version: 1, key: r.betId, payload, producer: 'wallet' });
    return next;
  }
}

import { DbClock } from '@gp/auth-kit';
import { ErrorCode, PlatformError, type DepositCheck, type LedgerEntry, type PostEntryRequest, type PostResult, type RulesVerdict } from '@gp/contracts';
import { createTestDatabase, type Pool, type TestDatabase } from '@gp/db';
import { outboxMigrations } from '@gp/outbox';
import { Deposits, SandboxProvider, cashierMigrations, type CashierDeps, type DepositWallet, type FailureInfo, type PaymentProvider, type WalletCurrency } from '../src/index';

export const down = (code: ErrorCode = ErrorCode.UPSTREAM_UNAVAILABLE) => new PlatformError(code, 'away', { retryable: true });

/** Calls that fail: `before` they have any effect, or `after`, so that only the answer is lost. `late`: they take effect when `land` is called. */
export type Fault = 'before' | 'after' | 'late';
export class Faults {
  readonly queued: { op: string; at: Fault }[] = [];
  readonly calls: string[] = [];
  private readonly late: (() => unknown)[] = [];
  next(op: string, ...at: Fault[]): void { for (const a of at) this.queued.push({ op, at: a }); }
  async around<T>(op: string, run: () => Promise<T> | T): Promise<T> {
    this.calls.push(op);
    const i = this.queued.findIndex((f) => f.op === op);
    const at = i < 0 ? undefined : this.queued.splice(i, 1)[0]!.at;
    if (at === 'before') throw down();
    if (at === 'late') { this.late.push(run); throw down(); }
    const r = await run();
    if (at === 'after') throw down();
    return r;
  }
  /** What was under way arrives now. */
  async land(): Promise<void> { for (const run of this.late.splice(0)) await (async () => run())().catch(() => undefined); }
  count(op: string): number { return this.calls.filter((c) => c === op).length; }
}

/** Ledger, wallet and rules as the cashier sees them. */
export class Books {
  readonly faults = new Faults();
  readonly entries = new Map<string, { kind: string; postings: { accountId: string; amount: bigint }[] }>();
  /** The rule that refuses, or null. */
  rule: string | null = null;
  currencyList: WalletCurrency[] = [{ code: 'DEMO', kind: 'real', exponent: 2, active: true }, { code: 'OFF', kind: 'real', exponent: 2, active: false }];
  readonly checks: DepositCheck[] = [];

  balance(playerId: string): bigint { return this.sum(`player:${playerId}:cash`); }
  sum(account: string): bigint { return [...this.entries.values()].flatMap((e) => e.postings).filter((p) => p.accountId === account).reduce((a, p) => a + p.amount, 0n); }
  total(): bigint { return [...this.entries.values()].flatMap((e) => e.postings).reduce((a, p) => a + p.amount, 0n); }

  readonly rules = {
    checkDeposit: (q: DepositCheck): Promise<RulesVerdict> => this.faults.around('rules', () => { this.checks.push(q); return this.rule ? { allowed: false, rule: this.rule, reason: 'no' } : { allowed: true }; }),
  };
  readonly wallet: DepositWallet = {
    currencies: () => this.faults.around('currencies', () => this.currencyList),
    deposit: (d) => this.faults.around('credit', () => {
      const key = `wallet:deposit:${d.idempotencyKey}`;
      if (this.entries.has(key)) return;
      if (this.rule) throw new PlatformError(ErrorCode.RULE_VIOLATION, 'no', { rule: this.rule });
      this.entries.set(key, { kind: 'deposit', postings: [{ accountId: 'external:deposits', amount: -d.amount }, { accountId: `player:${d.playerId}:cash`, amount: d.amount }] });
    }),
  };
  readonly ledger = {
    find: (client: string, key: string): Promise<LedgerEntry | null> => this.faults.around('find', () => (this.entries.has(`${client}:${key}`) ? ({ idempotencyKey: key } as LedgerEntry) : null)),
    post: (q: PostEntryRequest): Promise<PostResult> => this.faults.around(q.kind === 'deposit_refund' ? 'debit' : 'reverse', () => {
      const key = `${q.client}:${q.idempotencyKey}`;
      if (this.entries.has(key)) return { replayed: true } as PostResult;
      for (const p of q.postings) if (p.accountId.startsWith('player:') && this.sum(p.accountId) + p.amount < 0n) throw new PlatformError(ErrorCode.INSUFFICIENT_FUNDS, 'no money', { accountId: p.accountId });
      this.entries.set(key, { kind: q.kind, postings: q.postings });
      return { replayed: false } as PostResult;
    }),
  };
}

export const CARD = { approve: '4242 4242 4242 4242', declined: '4000 0000 0000 0002', funds: '4000 0000 0000 9995', expired: '4000 0000 0000 0069', processing: '4000 0000 0000 0077' };
export const details = (number: string) => ({ number, expMonth: 12, expYear: 2090, cvv: '731' });
const TIMINGS = { retry: { baseMs: 1, maxMs: 2 }, pendingPollMs: 1 };

export class Kit {
  skewMs = 0;
  readonly clock = new DbClock(() => this.skewMs);
  readonly books = new Books();
  readonly failures: FailureInfo[] = [];
  readonly sandbox: SandboxProvider;
  /** The sandbox with faults in front of it. */
  readonly provider: PaymentProvider;
  readonly deposits: Deposits;
  private n = 0;
  private constructor(readonly db: TestDatabase) {
    this.sandbox = new SandboxProvider({ pool: db.pool, paymentsMode: 'sandbox', nodeEnv: 'test', clock: this.clock });
    const f = this.books.faults;
    this.provider = {
      name: 'sandbox', card: (p, t) => this.sandbox.card(p, t), charge: (q) => f.around('charge', () => this.sandbox.charge(q)),
      getStatus: (k) => f.around('status', () => this.sandbox.getStatus(k)), refund: (q) => f.around('refund', () => this.sandbox.refund(q)),
    };
    this.deposits = this.cashier();
  }
  static async create(label: string): Promise<Kit> { return new Kit(await createTestDatabase(label, [outboxMigrations, cashierMigrations])); }
  /** Another instance on the same database and the same world. */
  cashier(o: Partial<CashierDeps> = {}): Deposits {
    return new Deposits({
      pool: this.db.pool, provider: this.provider, rules: this.books.rules, wallet: this.books.wallet, ledger: this.books.ledger, clock: this.clock, timings: TIMINGS,
      currencies: new Map([['DEMO', { provider: 'sandbox', min: 100n, max: 100_000n }], ['OFF', { provider: 'sandbox', min: 1n, max: 9n }], ['XXX', { provider: 'other', min: 1n, max: 9n }]]), onFailure: (f) => this.failures.push(f), ...o,
    });
  }
  cashierWith(timings: NonNullable<CashierDeps['timings']>, o: Partial<CashierDeps> = {}): Deposits { return this.cashier({ timings: { ...TIMINGS, ...timings }, ...o }); }
  id(prefix = 'p'): string { return `${prefix}-${++this.n}`; }
  async token(playerId: string, number = CARD.approve): Promise<string> { return (await this.sandbox.tokenize(playerId, details(number))).token; }
  async request(number = CARD.approve, amount = 500n, playerId = this.id()) { return { playerId, depositKey: this.id('key'), currency: 'DEMO', amount, cardToken: await this.token(playerId, number) }; }
  async query(sql: string, params: unknown[] = []): Promise<any[]> { return (await this.db.pool.query(sql, params)).rows; }
  async states(depositId: string): Promise<string[]> { return (await this.query('select to_state from deposit_transitions where deposit_id = $1 order by id', [depositId])).map((r) => r.to_state); }

  /** The world goes on, days if need be, until nothing is left to do. */
  async settle(deposits = this.deposits, pool: Pool = this.db.pool): Promise<void> {
    for (let i = 0; i < 300; i++) {
      await this.books.faults.land();
      const { rows: [r] } = await pool.query('select min(due_at) as at, count(*)::int as n from deposits where due_at is not null');
      if (r.n === 0) return;
      this.skewMs = Math.max(this.skewMs, r.at.getTime() - Date.now() + 100);
      await deposits.runDue(100);
    }
    throw new Error('the deposits never come to rest');
  }

  /** What the cards have paid is what the players have got. */
  async conservation(): Promise<{ charged: bigint; credited: bigint; unexplained: any[] }> {
    const [{ charged }] = await this.query(`select (coalesce((select sum(amount) from sandbox_charges where decline_code is null), 0) - coalesce((select sum(amount) from sandbox_refunds), 0))::text as charged`);
    const unexplained = [];
    for (const d of await this.query(`select d.*, c.decline_code, c.charge_ref, r.refund_key from deposits d left join sandbox_charges c on c.charge_key = 'charge:' || d.deposit_id left join sandbox_refunds r on r.charge_ref = c.charge_ref`)) {
      const paid = d.charge_ref !== null && d.decline_code === null && d.refund_key === null;
      const got = this.books.entries.has(`wallet:deposit:${d.deposit_id}`) && !this.books.entries.has(`cashier:deposit-refund:${d.deposit_id}`) || this.books.entries.has(`cashier:deposit-refund-reversal:${d.deposit_id}`);
      if (paid !== got || got !== (d.state === 'CREDITED')) unexplained.push({ id: d.deposit_id, state: d.state, paid, got });
    }
    return { charged: BigInt(charged), credited: -this.books.sum('external:deposits'), unexplained };
  }
}

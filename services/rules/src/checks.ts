import { notify } from '@gp/broker';
import { assertQueryTimeout, type Pool, type PoolClient } from '@gp/db';
import { fingerprint } from '@gp/idempotency';
import {
  ErrorCode, LIMIT_KINDS, PERIOD_KINDS, PlatformError,
  type BetCheck, type CheckAnswer, type DepositCheck, type LedgerClient, type LimitKind, type PeriodKind,
} from '@gp/contracts';
import { scopeKeysFor, type ConfigStore, type EffectiveRules } from './config';
import { unavailable, type Guard } from './errors';
import { evaluateBet, evaluateDeposit, limitInForce, type LimitTable, type Outcome } from './evaluate';
import { periodStart } from './periods';
import { playSession } from './sessions';
import { databaseTime, lockPlayer, readEligibility, readTime, transaction, type Clock } from './store';

export type CheckKind = 'bet' | 'deposit';
export type BetQuestion = BetCheck;
export type DepositQuestion = DepositCheck;

/** Consumer groups. Two, so that the counters can be rebuilt while player data stays in force. The names must never change. */
export const COUNTERS_GROUP = 'rules-counters';
export const ELIGIBILITY_GROUP = 'rules-eligibility';

/** The client under which the wallet posts to the ledger. */
const WALLET = 'wallet';

/** Bets and deposits differ in where their authorizations are and which ledger entry fulfils them. */
export const AUTHORIZATIONS = {
  bet: { table: 'authorizations', id: 'bet_id', prefix: 'reserve:' },
  deposit: { table: 'deposit_authorizations', id: 'deposit_id', prefix: 'deposit:' },
} as const;

interface Question { id: string; playerId: string; currency: string; currencyKind: BetCheck['currencyKind']; amount: bigint; game?: string | undefined }

export interface DecisionInfo { kind: CheckKind; verdict: 'allow' | 'deny'; rule: string | null; replayed: boolean }

export interface ChecksOptions {
  /** From `createTransportPool`: a frozen connection must end in a refusal, not in silence. */
  pool: Pool;
  configs: ConfigStore;
  /** Asked before an authorization expires. */
  ledger: Pick<LedgerClient, 'find'>;
  guard: Guard;
  /** Only for tests. Default: the time of the database. */
  now?: Clock;
  /** Why this instance must not answer at the moment, or null. */
  blocked?: () => string | null;
  /** For metrics. Called after the commit. */
  onDecision?: (info: DecisionInfo) => unknown;
}

export interface SweepResult {
  /** Released: the ledger has no entry. */
  expired: number;
  /** Released: the entry had been counted already. */
  posted: number;
  /** The ledger has the entry, but its event has not been counted: relay or consumer are behind. */
  waiting: number;
  failed: number;
}

const FAILED_RETRY_MS = 10_000;
const MAX_FAILURES_IN_A_ROW = 3;

/**
 * The gate for bets and deposits. One transaction evaluates and stores a verdict, serialised per player and currency, so that
 * concurrent checks see each other's authorizations and cannot together exceed a limit.
 *
 * An allowed amount is an open authorization, and counts against the limits, until its ledger entry has been counted or the
 * ledger has confirmed after the time-out that there is none.
 *
 * A denial is final. An allowance is valid only while its authorization is open: whoever asks again, before the ledger entry has
 * been counted, gets it only if all rules still allow it. While the authorization is open its amount counts already, and once;
 * when it has expired, others may have used the room. After `maxAuthorizationAgeMs` the answer is a new decision in any case.
 */
export class Checks {
  private readonly now: Clock;
  constructor(private readonly o: ChecksOptions) {
    this.now = o.now ?? databaseTime;
    assertQueryTimeout(o.pool, 'rules checks');
  }

  checkBet({ betId, roundId, ...q }: BetQuestion): Promise<CheckAnswer> {
    return this.check('bet', { id: betId, ...q }, { betId, roundId, ...q });
  }

  checkDeposit({ depositId, ...q }: DepositQuestion): Promise<CheckAnswer> {
    return this.check('deposit', { id: depositId, ...q }, { depositId, ...q });
  }

  private check(kind: CheckKind, q: Question, whole: Record<string, unknown>): Promise<CheckAnswer> {
    return this.o.guard.run(kind === 'bet' ? 'checkBet' : 'checkDeposit', async () => {
      const blocked = this.o.blocked?.() ?? null;
      if (blocked !== null) throw unavailable('rules service is not ready', blocked);
      const answer = await transaction(this.o.pool, (c) => this.decide(c, kind, q, fingerprint(whole)));
      notify(this.o.onDecision, { kind, verdict: answer.verdict, rule: answer.rule, replayed: answer.replayed });
      return answer;
    });
  }

  private async decide(c: PoolClient, kind: CheckKind, q: Question, hash: string): Promise<CheckAnswer> {
    await lockPlayer(c, q.playerId, q.currency);
    const { rows: [state] } = await c.query('select serving, clock_timestamp() as now from service_state'); // after the wait for the lock
    if (!state?.serving) throw notServing();
    const now = this.now(state.now);
    const t = AUTHORIZATIONS[kind];
    const earlier = await this.earlier(c, kind, q.id, hash);
    if (earlier?.final) return earlier.final;
    // An event of this player that could not be applied may be a self-exclusion.
    const lost = await c.query('select 1 from dead_letters where consumer = $1 and key = $2 and resolved_at is null limit 1', [ELIGIBILITY_GROUP, q.playerId]);
    if (lost.rowCount) throw unavailable('an event of the player could not be processed', 'player_data_incomplete');

    // For a bet, the lock also covers the session, which is one for all currencies.
    const player = await readEligibility(c, q.playerId, kind === 'bet' ? 'for update' : '');
    const { rules, version } = await this.o.configs.resolve(c, scopeKeysFor({ jurisdiction: player.jurisdiction, currency: q.currency, game: q.game, playerId: q.playerId }), now);
    const who = {
      status: player.status, selfExcludedUntil: player.selfExcludedUntil?.toISOString() ?? null, jurisdiction: player.jurisdiction, kycLevel: player.kycLevel, currencyKind: q.currencyKind,
      ...(q.game === undefined ? {} : { game: q.game }),
    };
    const audit = (attempt: number, outcome: Outcome, inputs: object) => c.query(
      'insert into decisions (kind, subject_id, attempt, player_id, currency, amount, verdict, rule, reason, config_version, inputs, created_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)',
      [kind, q.id, attempt, q.playerId, q.currency, q.amount.toString(), ...verdictOf(outcome), version, JSON.stringify(inputs), now],
    );

    const playerLimits = await readLimits(c, q.playerId, q.currency);
    const usage = await readUsage(c, kind, q, rules, now);
    const { used } = usage;
    const open = earlier?.held ? usage.open - q.amount : usage.open; // its own amount is in there, and must count once
    const facts = { now, amount: q.amount, currencyKind: q.currencyKind, rules, player, playerLimits, used, open };
    const session = kind === 'bet' ? await playSession(c, q.playerId, now, rules.session) : null;
    const outcome = decided(session ? evaluateBet({ ...facts, playedMs: session.playedMs }) : evaluateDeposit(facts), player);
    const realityCheckDue = outcome.allowed && session !== null && session.realityCheckDue;
    const expiresAt = new Date(now.getTime() + rules.authorizationTtlMs);
    const extended = earlier?.held && now.getTime() - earlier.openedAt.getTime() < rules.maxAuthorizationAgeMs ? earlier.held : null;
    if (earlier) {
      // After a denial the amount of an open authorization goes on counting until its time is up: an earlier post may be on its way.
      if (outcome.allowed) {
        await c.query(
          `update ${t.table} set released_at = null, release_reason = null, expires_at = greatest(expires_at, $2), opened_at = $3 where ${t.id} = $1`,
          [q.id, extended ? new Date(now.getTime() + earlier.ttlMs) : expiresAt, extended ? earlier.openedAt : now],
        );
      }
    } else {
      // The entry may have been counted already, if someone posts without asking first. Its authorization has nothing left to bridge.
      const inserted = await c.query(
        `insert into ${t.table} (${t.id}, request_hash, player_id, currency, amount, verdict, rule, reason, config_version, reality_check_due, ttl_ms, created_at, opened_at, expires_at, released_at, release_reason)
         select $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::timestamptz,$12::timestamptz,$13::timestamptz, case when counted then $12::timestamptz end, case when counted then 'posted' end
         from (select exists (select 1 from applied_entries where client = '${WALLET}' and idempotency_key = $14) as counted) x
         on conflict do nothing`,
        [q.id, hash, q.playerId, q.currency, q.amount.toString(), ...verdictOf(outcome), version, realityCheckDue, rules.authorizationTtlMs, now, expiresAt, t.prefix + q.id],
      );
      if (!inserted.rowCount) {
        // The same id for another player or currency, who has another lock: a conflict.
        await this.earlier(c, kind, q.id, hash);
        throw new Error('an authorization appeared under the lock of its player');
      }
    }
    if (outcome.allowed) await session?.touch();
    await audit((earlier?.attempts ?? 0) + 1, outcome, {
      ...who, ...(session ? { playedMs: session.playedMs } : {}),
      open: open.toString(), used: textTable((k, p) => used[k][p]), limits: textTable((k, p) => limitInForce(facts, k, p)),
    });
    return outcome.allowed && extended ? extended : this.answer(kind, q, outcome, version, realityCheckDue);
  }

  private answer(kind: CheckKind, q: Question, outcome: Outcome, configVersion: string, realityCheckDue: boolean): CheckAnswer {
    const [verdict, rule, reason] = verdictOf(outcome);
    return { id: q.id, kind, playerId: q.playerId, currency: q.currency, amount: q.amount.toString(), verdict, rule, reason, configVersion, realityCheckDue, replayed: false };
  }

  /**
   * What was decided about this id before; null if nothing. `final` ends the matter: a denial, or an allowance whose entry has
   * been counted, so that no money depends on the answer any more. `held` is an allowance whose authorization is open. Neither:
   * an allowance that has expired.
   */
  private async earlier(c: PoolClient, kind: CheckKind, id: string, hash: string): Promise<{ attempts: number; ttlMs: number; openedAt: Date; final: CheckAnswer | null; held: CheckAnswer | null } | null> {
    const t = AUTHORIZATIONS[kind];
    const { rows: [r] } = await c.query(`select * from ${t.table} where ${t.id} = $1 for update`, [id]);
    if (!r) return null;
    if (r.request_hash !== hash) throw new PlatformError(ErrorCode.IDEMPOTENCY_CONFLICT, `${kind} id reused with different parameters`, { id });
    const { rows: [last] } = await c.query('select attempt, verdict, rule, reason, config_version from decisions where kind = $1 and subject_id = $2 order by attempt desc limit 1', [kind, id]);
    const attempts: number = last?.attempt ?? 1;
    const stored: CheckAnswer = { id, kind, playerId: r.player_id, currency: r.currency, amount: r.amount, verdict: r.verdict, rule: r.rule, reason: r.reason, configVersion: r.config_version, realityCheckDue: r.reality_check_due, replayed: true };
    const denied = r.verdict === 'allow' && last?.verdict === 'deny' ? { ...stored, verdict: 'deny' as const, rule: last.rule, reason: last.reason, configVersion: last.config_version, realityCheckDue: false } : null;
    const final = denied ?? (r.verdict === 'deny' || r.release_reason === 'posted' ? stored : null);
    return { attempts, ttlMs: Number(r.ttl_ms), openedAt: r.opened_at ?? r.created_at, final, held: final === null && r.released_at === null ? stored : null };
  }

  /**
   * Looks after open authorizations whose time is up. The ledger decides: no entry, released; an entry, it goes on counting
   * until the event arrives. An authorization that cannot be decided goes on counting too. Safe to run in several instances.
   */
  async sweepExpired(limit = 200, signal?: AbortSignal): Promise<SweepResult> {
    const result: SweepResult = { expired: 0, posted: 0, waiting: 0, failed: 0 };
    for (const kind of ['bet', 'deposit'] as const) {
      const { table, id, prefix } = AUTHORIZATIONS[kind];
      const now = await readTime(this.o.pool, this.now);
      const { rows } = await this.o.pool.query(`select ${id} as id, ttl_ms from ${table} where verdict = 'allow' and released_at is null and expires_at <= $1 order by expires_at limit $2`, [now, limit]);
      let failures = 0;
      for (const r of rows) {
        if (signal?.aborted || failures >= MAX_FAILURES_IN_A_ROW) break;
        /** Changes the row unless it was released or extended since it was read. Rows that stay open go to the end of the queue. */
        const update = (set: string, values: unknown[], where = 'true') =>
          this.o.pool.query(`update ${table} a set ${set} where ${id} = $1 and released_at is null and expires_at <= $2 and ${where}`, [r.id, now, ...values]).then((u) => u.rowCount ?? 0);
        const postpone = (ms: number) => update('expires_at = $3', [new Date(now.getTime() + ms)]);
        try {
          const entry = await this.o.ledger.find(WALLET, prefix + r.id);
          failures = 0;
          if (entry === null) {
            result.expired += await update(`released_at = $2, release_reason = 'expired'`, []);
          } else if (await update(`released_at = $2, release_reason = 'posted'`, [prefix + r.id], `exists (select 1 from applied_entries where client = '${WALLET}' and idempotency_key = $3)`)) {
            result.posted++;
          } else {
            await postpone(Number(r.ttl_ms));
            result.waiting++;
          }
        } catch (e) {
          failures++;
          result.failed++;
          this.o.guard.report('sweepExpired', e);
          await postpone(FAILED_RETRY_MS);
        }
      }
    }
    return result;
  }
}

const verdictOf = (o: Outcome): ['allow' | 'deny', string | null, string | null] => (o.allowed ? ['allow', null, null] : ['deny', o.rule, o.reason]);

/** A denial would be final, and the level may arrive any moment. Everything that is evaluated before it does not depend on it. */
function decided(outcome: Outcome, player: { kycLevel: number | null }): Outcome {
  if (!outcome.allowed && outcome.rule === 'kyc_level' && player.kycLevel === null) throw unavailable('the verification level of the player is not known yet', 'kyc_unknown');
  return outcome;
}

const notServing = () => unavailable('counters are being rebuilt or have not been checked against the ledger yet', 'not_serving');

const textTable = (value: (kind: LimitKind, period: PeriodKind) => bigint | null) =>
  Object.fromEntries(LIMIT_KINDS.map((k) => [k, Object.fromEntries(PERIOD_KINDS.map((p) => [p, value(k, p)?.toString() ?? null]))]));

export async function readLimits(c: Pick<PoolClient, 'query'>, playerId: string, currency: string): Promise<LimitTable> {
  const { rows } = await c.query('select limit_kind, period_kind, amount from player_limits where player_id = $1 and currency = $2', [playerId, currency]);
  const table: LimitTable = {};
  for (const r of rows) (table[r.limit_kind as LimitKind] ??= {})[r.period_kind as PeriodKind] = BigInt(r.amount);
  return table;
}

/** Column of player_counters that each limit counts. */
const COLUMN: Record<LimitKind, string> = { deposit: 'deposited', wager: 'wagered', loss: 'net_loss' };
const SUMS = LIMIT_KINDS.flatMap((k) => PERIOD_KINDS.map((p, i) => `coalesce(sum(c.${COLUMN[k]}) filter (where c.bucket_start >= $${i + 3}), 0)::text as ${k}_${p}`)).join(', ');

/**
 * What counts against the limits: counted entries of the running periods, and open authorizations. One statement, and so one
 * snapshot, also for the serving flag: a rebuild that clears the counters has cleared the flag before.
 */
async function readUsage(c: PoolClient, kind: CheckKind, q: Question, rules: EffectiveRules, now: Date) {
  const starts = PERIOD_KINDS.map((p) => periodStart(p, now, rules.utcOffsetMinutes));
  const { rows: [r] } = await c.query(
    `select s.serving, (select coalesce(sum(a.amount), 0)::text from ${AUTHORIZATIONS[kind].table} a where a.player_id = $1 and a.currency = $2 and a.verdict = 'allow' and a.released_at is null) as open, ${SUMS}
     from service_state s left join player_counters c on c.player_id = $1 and c.currency = $2 and c.bucket_start >= least($3::timestamptz, $4::timestamptz, $5::timestamptz)
     group by s.serving`,
    [q.playerId, q.currency, ...starts],
  );
  if (!r?.serving) throw notServing();
  const used = Object.fromEntries(LIMIT_KINDS.map((k) => [k, Object.fromEntries(PERIOD_KINDS.map((p) => [p, BigInt(r[`${k}_${p}`])]))])) as Record<LimitKind, Record<PeriodKind, bigint>>;
  return { used, open: BigInt(r.open) };
}

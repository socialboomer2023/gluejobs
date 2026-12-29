import type { Pool, PoolClient } from '@gp/db';
import { isCurrencyCode } from '@gp/money';
import { enqueueEvent } from '@gp/outbox';
import { ErrorCode, LIMIT_KINDS, PERIOD_KINDS, PLAYER_ID_RE, PlatformError, type LimitChange, type LimitKind, type PeriodKind } from '@gp/contracts';
import { AUDIT_TEXT_RE, scopeKeysFor, type ConfigStore } from './config';
import type { Guard } from './errors';
import { databaseTime, lockPlayer, readEligibility, readTime, transaction, type Clock } from './store';

export interface LimitRef { playerId: string; currency: string; kind: LimitKind; period: PeriodKind }
export interface LimitRequest extends LimitRef {
  /** Who asks, for the audit trail: an id or a role, not a name. */
  actor: string;
  /** Kept in the audit trail. Must not contain personal data. */
  reason: string;
}
export interface LimitInput extends LimitRequest {
  /** Minor units; null removes the limit. */
  amount: bigint | null;
}

export interface LimitView {
  currency: string;
  kind: LimitKind;
  period: PeriodKind;
  /** The player's own limit in force; null: none. */
  amount: string | null;
  /** A raise (`amount` null: a removal) that takes effect after `applyAfter`. */
  pending: { amount: string | null; applyAfter: string } | null;
}
export type LimitResult = LimitView & { outcome: 'applied' | 'pending' | 'cancelled' | 'unchanged' };

interface Pending { amount: bigint | null; applyAfter: Date; actor: string; reason: string; configVersion: string }
interface Current { amount: bigint | null; pending: Pending | null }

const INT64_MAX = 9_223_372_036_854_775_807n;
const REF = 'player_id = $1 and currency = $2 and limit_kind = $3 and period_kind = $4';
const refOf = (r: LimitRef) => [r.playerId, r.currency, r.kind, r.period];
const text = (n: bigint | null): string | null => n?.toString() ?? null;
const big = (v: string | null): bigint | null => (v === null ? null : BigInt(v));
/** Whether `to` protects at least as much as `from`. */
const isLowering = (from: bigint | null, to: bigint | null): boolean => (to === null ? from === null : from === null || to <= from);

export interface LimitsOptions { pool: Pool; configs: ConfigStore; guard: Guard; /** Only for tests. Default: the time of the database. */ now?: Clock }

/**
 * Limits that players set for themselves. Lowering applies at once. Raising and removing wait for the cooling-off period that is
 * configured when the request is made, whoever asks; a lower limit meanwhile withdraws the request. Every step adds a row to
 * `limit_changes` and an event, in the transaction of the change. Requests can be repeated without effect.
 */
export class Limits {
  private readonly now: Clock;
  constructor(private readonly o: LimitsOptions) { this.now = o.now ?? databaseTime; }

  private check(r: LimitRequest): void {
    const bad = (m: string): never => { throw new PlatformError(ErrorCode.VALIDATION, m); };
    if (typeof r.playerId !== 'string' || !PLAYER_ID_RE.test(r.playerId)) bad('invalid player id');
    if (typeof r.currency !== 'string' || !isCurrencyCode(r.currency)) bad('invalid currency');
    if (!LIMIT_KINDS.includes(r.kind)) bad('unknown kind of limit');
    if (!PERIOD_KINDS.includes(r.period)) bad('unknown period');
    for (const [name, value, max] of [['actor', r.actor, 100], ['reason', r.reason, 300]] as const) {
      if (typeof value !== 'string' || value.length > max || !AUDIT_TEXT_RE.test(value)) bad(`${name} must be 1-${max} characters on one line`);
    }
  }

  set(input: LimitInput): Promise<LimitResult> {
    return this.o.guard.run('setLimit', async () => {
      this.check(input);
      const { amount } = input;
      if (amount !== null && (typeof amount !== 'bigint' || amount < 0n || amount > INT64_MAX)) throw new PlatformError(ErrorCode.VALIDATION, 'amount must be a non-negative 64-bit integer or null');
      return transaction(this.o.pool, async (c) => {
        await lockPlayer(c, input.playerId, input.currency);
        const now = await readTime(c, this.now);
        const { jurisdiction } = await readEligibility(c, input.playerId);
        const { rules, version } = await this.o.configs.resolve(c, scopeKeysFor({ jurisdiction, currency: input.currency, playerId: input.playerId }), now);
        const cur = await this.read(c, input);
        const maximum = big(rules.limits[input.kind]?.[input.period] ?? null);
        // Lowering an existing limit is never refused, also when the operator has become stricter than both values.
        if (amount !== null && maximum !== null && amount > maximum && (cur.amount === null || amount > cur.amount)) {
          throw new PlatformError(ErrorCode.RULE_VIOLATION, 'the limit exceeds what the operator allows', { rule: 'operator_maximum', maximum: maximum.toString() });
        }
        const log = (change: LimitChange, to: bigint | null, effectiveAt: Date) => this.record(c, input, { change, from: cur.amount, to, effectiveAt, configVersion: version, now });

        if (isLowering(cur.amount, amount)) {
          if (cur.pending) await this.withdraw(c, input, cur, version, now);
          if (cur.amount === amount) return this.result(input, cur.pending ? 'applied' : 'unchanged', { amount, pending: null });
          await this.write(c, input, amount, now);
          await log('lowered', amount, now);
          return this.result(input, 'applied', { amount, pending: null });
        }

        if (cur.pending?.amount === amount) return this.result(input, 'pending', cur); // asked before: the time goes on
        if (cur.pending) await this.withdraw(c, input, cur, version, now);
        const pending: Pending = { amount, applyAfter: new Date(now.getTime() + rules.limitRaiseCoolingOffMs), actor: input.actor, reason: input.reason, configVersion: version };
        await c.query(
          'insert into pending_limit_changes (player_id, currency, limit_kind, period_kind, amount, actor, reason, config_version, requested_at, apply_after) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
          [...refOf(input), text(amount), input.actor, input.reason, version, now, pending.applyAfter],
        );
        await log('raise_requested', amount, pending.applyAfter);
        return this.result(input, 'pending', { ...cur, pending });
      });
    });
  }

  cancelPending(input: LimitRequest): Promise<LimitResult> {
    return this.o.guard.run('cancelLimitChange', async () => {
      this.check(input);
      return transaction(this.o.pool, async (c) => {
        await lockPlayer(c, input.playerId, input.currency);
        const cur = await this.read(c, input);
        if (!cur.pending) return this.result(input, 'unchanged', cur);
        await this.withdraw(c, input, cur, cur.pending.configVersion, await readTime(c, this.now));
        return this.result(input, 'cancelled', { ...cur, pending: null });
      });
    });
  }

  get(playerId: string): Promise<{ playerId: string; limits: LimitView[] }> {
    return this.o.guard.run('getLimits', async () => {
      if (!PLAYER_ID_RE.test(playerId)) throw new PlatformError(ErrorCode.VALIDATION, 'invalid player id');
      const { rows } = await this.o.pool.query(
        `select currency, limit_kind, period_kind, l.amount, p.amount as pending_amount, p.apply_after
         from (select * from player_limits where player_id = $1) l
         full join (select * from pending_limit_changes where player_id = $1) p using (currency, limit_kind, period_kind)
         order by currency, limit_kind, array_position('{day,week,month}', period_kind)`,
        [playerId],
      );
      return {
        playerId,
        limits: rows.map((r) => ({
          currency: r.currency, kind: r.limit_kind, period: r.period_kind, amount: r.amount,
          pending: r.apply_after === null ? null : { amount: r.pending_amount, applyAfter: r.apply_after.toISOString() },
        })),
      };
    });
  }

  /**
   * Applies raises whose cooling-off period is over, each in a transaction of its own, and returns how many. Until this has
   * run, the old limit stays in force: a stopped applier is an inconvenience, not a risk. Safe to run in several instances.
   */
  async applyDueLimitChanges(limit = 200, signal?: AbortSignal): Promise<number> {
    const now = await readTime(this.o.pool, this.now);
    const { rows } = await this.o.pool.query('select player_id, currency, limit_kind, period_kind from pending_limit_changes where apply_after <= $1 order by apply_after limit $2', [now, limit]);
    let applied = 0;
    for (const r of rows) {
      if (signal?.aborted) break;
      const ref: LimitRef = { playerId: r.player_id, currency: r.currency, kind: r.limit_kind, period: r.period_kind };
      try {
        if (await transaction(this.o.pool, (c) => this.applyOne(c, ref, now))) applied++;
      } catch (e) {
        this.o.guard.report('applyLimitChange', e); // the others must not wait for this one
      }
    }
    return applied;
  }

  private async applyOne(c: PoolClient, ref: LimitRef, now: Date): Promise<boolean> {
    await lockPlayer(c, ref.playerId, ref.currency);
    const cur = await this.read(c, ref); // may have been withdrawn, replaced or applied since
    if (!cur.pending || cur.pending.applyAfter > now) return false;
    const { amount, actor, reason, configVersion } = cur.pending;
    await this.write(c, ref, amount, now);
    await c.query(`delete from pending_limit_changes where ${REF}`, refOf(ref));
    await this.record(c, { ...ref, actor, reason }, { change: 'raise_applied', from: cur.amount, to: amount, effectiveAt: now, configVersion, now });
    return true;
  }

  // ---- all below: the caller holds the lock ----

  private async read(c: PoolClient, ref: LimitRef): Promise<Current> {
    const l = (await c.query(`select amount from player_limits where ${REF}`, refOf(ref))).rows[0];
    const p = (await c.query(`select * from pending_limit_changes where ${REF}`, refOf(ref))).rows[0];
    return { amount: l ? BigInt(l.amount) : null, pending: p ? { amount: big(p.amount), applyAfter: p.apply_after, actor: p.actor, reason: p.reason, configVersion: p.config_version } : null };
  }

  private async write(c: PoolClient, ref: LimitRef, amount: bigint | null, now: Date): Promise<void> {
    if (amount === null) await c.query(`delete from player_limits where ${REF}`, refOf(ref));
    else {
      await c.query(
        `insert into player_limits (player_id, currency, limit_kind, period_kind, amount, updated_at) values ($1,$2,$3,$4,$5,$6)
         on conflict (player_id, currency, limit_kind, period_kind) do update set amount = excluded.amount, updated_at = excluded.updated_at`,
        [...refOf(ref), amount.toString(), now],
      );
    }
  }

  private async withdraw(c: PoolClient, by: LimitRequest, cur: Current, configVersion: string, now: Date): Promise<void> {
    await c.query(`delete from pending_limit_changes where ${REF}`, refOf(by));
    await this.record(c, by, { change: 'raise_cancelled', from: cur.amount, to: cur.pending!.amount, effectiveAt: cur.pending!.applyAfter, configVersion, now });
  }

  private async record(c: PoolClient, by: LimitRequest, e: { change: LimitChange; from: bigint | null; to: bigint | null; effectiveAt: Date; configVersion: string; now: Date }): Promise<void> {
    await c.query(
      `insert into limit_changes (player_id, currency, limit_kind, period_kind, change, from_amount, to_amount, effective_at, actor, reason, config_version, created_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [...refOf(by), e.change, text(e.from), text(e.to), e.effectiveAt, by.actor, by.reason, e.configVersion, e.now],
    );
    // Without actor and reason: whoever needs them reads the audit trail.
    await enqueueEvent(c, {
      type: 'rules.limit_changed', version: 1, key: by.playerId, producer: 'rules',
      payload: { playerId: by.playerId, currency: by.currency, limit: by.kind, period: by.period, change: e.change, from: e.from, to: e.to, effectiveAt: e.effectiveAt.toISOString(), configVersion: e.configVersion },
    });
  }

  private result(ref: LimitRef, outcome: LimitResult['outcome'], cur: { amount: bigint | null; pending: Pick<Pending, 'amount' | 'applyAfter'> | null }): LimitResult {
    return {
      outcome, currency: ref.currency, kind: ref.kind, period: ref.period, amount: text(cur.amount),
      pending: cur.pending && { amount: text(cur.pending.amount), applyAfter: cur.pending.applyAfter.toISOString() },
    };
  }
}

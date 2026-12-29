import { randomUUID } from 'node:crypto';
import type { Pool } from '@gp/db';
import { withTx } from '@gp/db';
import { enqueue } from '@gp/outbox';
import { ErrorCode, PLAYER_STATUSES, PlatformError, type PlayerStatus } from '@gp/contracts';

export interface Player {
  id: string;
  externalRef: string | null;
  jurisdiction: string;
  kycLevel: number;
  status: PlayerStatus;
  /** ISO timestamp until which the player is self-excluded, or null. Outlives the status (blocked/suspended keep it). */
  selfExcludedUntil: string | null;
}

const toPlayer = (r: any): Player => ({ id: r.id, externalRef: r.external_ref, jurisdiction: r.jurisdiction, kycLevel: r.kyc_level, status: r.status, selfExcludedUntil: r.self_excluded_until ? new Date(r.self_excluded_until).toISOString() : null });

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const notFound = () => new PlatformError(ErrorCode.NOT_FOUND, 'player not found');
const bad = (m: string) => new PlatformError(ErrorCode.VALIDATION, m);
const text = (v: unknown, name: string, max: number): string => {
  if (typeof v !== 'string' || !v.trim() || v.trim().length > max) throw bad(`${name} must be a non-empty string of at most ${max} characters`);
  return v.trim();
};

export interface PlayerServiceOptions {
  /** Minimum self-exclusion period in ms. Placeholder default 24h: set per licence/jurisdiction. */
  minSelfExclusionMs?: number;
  now?: () => Date;
}

/**
 * Players who are not active must not be allowed to bet; the rules service reads this status.
 *
 * Self-exclusion is a player protection: it has a minimum period and cannot be lifted early or
 * laundered through another status (the `selfExcludedUntil` marker, not the status, is what counts).
 * This service enforces those invariants regardless of actor; authenticating and authorising
 * actors is the responsibility of the gateway/rules plan.
 *
 * `reason` is operator-entered free text that is published in events: it must not contain personal data.
 */
export class PlayerService {
  private readonly minSelfExclusionMs: number;
  private readonly now: () => Date;
  constructor(private readonly pool: Pool, opts: PlayerServiceOptions = {}) {
    this.minSelfExclusionMs = opts.minSelfExclusionMs ?? 24 * 3600_000;
    this.now = opts.now ?? (() => new Date());
  }

  async create(input: { jurisdiction: string; externalRef?: string; kycLevel?: number }): Promise<Player> {
    if (!/^[A-Z]{2}(-[A-Z0-9]{1,3})?$/.test(input.jurisdiction)) throw new PlatformError(ErrorCode.VALIDATION, 'jurisdiction must be an ISO 3166 code such as MT or US-NJ');
    if (input.kycLevel !== undefined && (!Number.isInteger(input.kycLevel) || input.kycLevel < 0 || input.kycLevel > 5)) throw bad('kycLevel must be an integer 0-5');
    const externalRef = input.externalRef === undefined ? null : text(input.externalRef, 'externalRef', 100);
    const id = randomUUID();
    try {
      return await withTx(this.pool, async (c) => {
        const r = await c.query('insert into players (id, external_ref, jurisdiction, kyc_level) values ($1,$2,$3,$4) returning *', [id, externalRef, input.jurisdiction, input.kycLevel ?? 0]);
        await enqueue(c, 'player.created', id, { playerId: id, jurisdiction: input.jurisdiction }, { version: 1, partitionKey: id });
        return toPlayer(r.rows[0]);
      });
    } catch (e: any) {
      if (e?.code === '23505') throw new PlatformError(ErrorCode.IDEMPOTENCY_CONFLICT, 'externalRef already registered', { externalRef });
      throw e;
    }
  }

  async get(id: string): Promise<Player> {
    if (!UUID_RE.test(id)) throw notFound();
    const r = await this.pool.query('select * from players where id = $1::uuid', [id]);
    if (!r.rowCount) throw notFound();
    return toPlayer(r.rows[0]);
  }

  /**
   * Change a player's status. Same-status calls are no-ops (no history row, no event, no marker change), except that
   * `self_excluded` with an `opts.until` later than the current marker extends the exclusion, with a history row and event.
   * Self-exclusion rules (RULE_VIOLATION, nothing written):
   * - into `self_excluded`: `opts.until` is required unless a marker exists; the effective until
   *   (the later of marker and `until`) must be >= now + minSelfExclusionMs. The marker only ever extends.
   *   Extending an exclusion that is still running skips the minimum, since any extension only adds protection;
   *   once it has ended, a later `until` starts a new exclusion and the minimum applies again.
   * - to `active`: rejected while `self_excluded_until` is in the future, whatever the current status;
   *   once passed, the marker is cleared. Moves to blocked/suspended are always allowed and keep the marker.
   */
  async setStatus(id: string, to: PlayerStatus, reason: string, actor: string, opts: { until?: Date } = {}): Promise<Player> {
    if (!PLAYER_STATUSES.includes(to)) throw bad(`invalid status ${to}`);
    const why = text(reason, 'reason', 300);
    const who = text(actor, 'actor', 100);
    if (opts.until !== undefined && !(opts.until instanceof Date && !Number.isNaN(opts.until.getTime()))) throw bad('until must be a valid date');
    if (!UUID_RE.test(id)) throw notFound();
    return withTx(this.pool, async (c) => {
      const cur = await c.query('select * from players where id = $1::uuid for update', [id]);
      if (!cur.rowCount) throw notFound();
      const from = cur.rows[0].status as PlayerStatus;
      const now = this.now();
      const marker: Date | null = cur.rows[0].self_excluded_until ? new Date(cur.rows[0].self_excluded_until) : null;
      const extendsMarker = to === 'self_excluded' && !!opts.until && (!marker || opts.until > marker);
      if (from === to && !extendsMarker) return toPlayer(cur.rows[0]);
      const running = from === 'self_excluded' && !!marker && marker > now;
      let next: Date | null = marker;
      if (to === 'self_excluded') {
        const candidates = [marker, opts.until].filter((d): d is Date => !!d);
        const effective = candidates.length ? new Date(Math.max(...candidates.map((d) => d.getTime()))) : null;
        const earliest = new Date(now.getTime() + this.minSelfExclusionMs);
        if (!effective || (effective < earliest && !running)) {
          throw new PlatformError(ErrorCode.RULE_VIOLATION, 'self-exclusion must last at least the minimum period', { rule: 'self_exclusion_minimum_period', minMs: this.minSelfExclusionMs, until: effective?.toISOString() ?? null });
        }
        next = effective;
      } else if (to === 'active') {
        if (marker && marker > now) {
          throw new PlatformError(ErrorCode.RULE_VIOLATION, 'player is self-excluded until the cool-off ends', { rule: 'self_exclusion_active', until: marker.toISOString() });
        }
        next = null;
      }
      const updated = await c.query('update players set status = $2, self_excluded_until = $3, updated_at = now() where id = $1::uuid returning *', [id, to, next]);
      await c.query('insert into player_status_history (player_id, from_status, to_status, reason, actor) values ($1::uuid,$2,$3,$4,$5)', [id, from, to, why, who]);
      const player = toPlayer(updated.rows[0]);
      // `player.id` is the id as stored: the caller may have written the UUID in capitals, which would be another partition key.
      await enqueue(c, 'player.status_changed', player.id, { playerId: player.id, from, to, reason: why, actor: who, selfExcludedUntil: player.selfExcludedUntil }, { version: 1, partitionKey: player.id });
      return player;
    });
  }

  async history(id: string): Promise<{ from: PlayerStatus; to: PlayerStatus; reason: string; actor: string }[]> {
    if (!UUID_RE.test(id)) throw notFound();
    const r = await this.pool.query('select from_status, to_status, reason, actor from player_status_history where player_id = $1::uuid order by id', [id]);
    return r.rows.map((x) => ({ from: x.from_status, to: x.to_status, reason: x.reason, actor: x.actor }));
  }
}

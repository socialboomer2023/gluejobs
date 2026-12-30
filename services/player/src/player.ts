import { randomUUID } from 'node:crypto';
import type { Pool } from '@gp/db';
import { withTx } from '@gp/db';
import { enqueueEvent } from '@gp/outbox';
import { ErrorCode, MAX_ISO_INSTANT, PLAYER_STATUSES, PlatformError, type PlayerStatus } from '@gp/contracts';

export interface Player {
  id: string;
  externalRef: string | null;
  jurisdiction: string;
  kycLevel: number;
  status: PlayerStatus;
  /** ISO timestamp until which the player is self-excluded, or null. Outlives the status (blocked/suspended keep it). */
  selfExcludedUntil: string | null;
}

/** The stored marker. One beyond the last instant an event can carry (`infinity` included) counts as that instant: no player is let back in before it. */
const markerOf = (r: any): Date | null => (r.self_excluded_until === null ? null : new Date(Math.min(Number(r.self_excluded_until), MAX_ISO_INSTANT.getTime())));

const toPlayer = (r: any): Player => ({ id: r.id, externalRef: r.external_ref, jurisdiction: r.jurisdiction, kycLevel: r.kyc_level, status: r.status, selfExcludedUntil: markerOf(r)?.toISOString() ?? null });

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const notFound = () => new PlatformError(ErrorCode.NOT_FOUND, 'player not found');
const bad = (m: string) => new PlatformError(ErrorCode.VALIDATION, m);
/** False for a surrogate without its partner: a string that no UTF-8 text corresponds to. */
const isWellFormed = (s: string): boolean => !/\p{Surrogate}/u.test(s);
const text = (v: unknown, name: string, max: number): string => {
  if (typeof v !== 'string' || !v.trim() || v.trim().length > max) throw bad(`${name} must be a non-empty string of at most ${max} characters`);
  // Postgres can store neither, and would fail the statement.
  if (!isWellFormed(v) || v.includes('\0')) throw bad(`${name} contains characters that are not valid text`);
  return v.trim();
};

export interface PlayerServiceOptions {
  /** Minimum self-exclusion period in ms. Placeholder default 24h: set per licence/jurisdiction. */
  minSelfExclusionMs?: number;
  /** Longest self-exclusion that can be asked for, from now, in ms. Default 100 years, which stands for "for life". */
  maxSelfExclusionMs?: number;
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
  private readonly maxSelfExclusionMs: number;
  private readonly now: () => Date;
  constructor(private readonly pool: Pool, opts: PlayerServiceOptions = {}) {
    this.minSelfExclusionMs = opts.minSelfExclusionMs ?? 24 * 3600_000;
    this.maxSelfExclusionMs = opts.maxSelfExclusionMs ?? 100 * 365.25 * 24 * 3600_000;
    if (!Number.isSafeInteger(this.maxSelfExclusionMs) || this.maxSelfExclusionMs <= 0 || this.maxSelfExclusionMs < this.minSelfExclusionMs) {
      throw new Error('maxSelfExclusionMs must be a positive integer of at least minSelfExclusionMs');
    }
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
        await enqueueEvent(c, { type: 'player.created', version: 1, key: id, payload: { playerId: id, jurisdiction: input.jurisdiction }, producer: 'player' });
        // An event of its own, because the payload of `player.created` version 1 is fixed. Also for level 0: without it the level is
        // unknown to the rules service, which then cannot decide wherever one is required.
        await enqueueEvent(c, { type: 'player.kyc_level_set', version: 1, key: id, payload: { playerId: id, level: input.kycLevel ?? 0 }, producer: 'player' });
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

  /** By the reference that was given at registration, so that whoever lost the answer to `create` finds the player again. */
  async findByExternalRef(externalRef: string): Promise<Player | null> {
    const r = await this.pool.query('select * from players where external_ref = $1', [text(externalRef, 'externalRef', 100)]);
    return r.rowCount ? toPlayer(r.rows[0]) : null;
  }

  /**
   * At the player's own request. Unlike `setStatus` it cannot do anything else: it starts or extends an exclusion, and it does not
   * touch a player whom an operator has blocked or suspended, who could otherwise come back when the exclusion ends.
   */
  async selfExclude(id: string, until: Date): Promise<Player> {
    return this.setStatus(id, 'self_excluded', 'player request', `player:${id.toLowerCase()}`, { until, onlyFrom: ['active', 'self_excluded'] });
  }

  /**
   * Change a player's status. Same-status calls are no-ops (no history row, no event, no marker change), except that
   * `self_excluded` with an `opts.until` later than the current marker extends the exclusion, with a history row and event.
   * An `opts.until` more than maxSelfExclusionMs ahead, or after the year 9999, is a VALIDATION error.
   * Self-exclusion rules (RULE_VIOLATION, nothing written):
   * - into `self_excluded`: `opts.until` is required unless a marker exists; the effective until
   *   (the later of marker and `until`) must be >= now + minSelfExclusionMs. The marker only ever extends.
   *   Extending an exclusion that is still running skips the minimum, since any extension only adds protection;
   *   once it has ended, a later `until` starts a new exclusion and the minimum applies again.
   * - to `active`: rejected while `self_excluded_until` is in the future, whatever the current status;
   *   once passed, the marker is cleared. Moves to blocked/suspended are always allowed and keep the marker.
   */
  async setStatus(id: string, to: PlayerStatus, reason: string, actor: string, opts: { until?: Date | undefined; /** Refused with INVALID_STATE from any other status. */ onlyFrom?: PlayerStatus[] } = {}): Promise<Player> {
    if (!PLAYER_STATUSES.includes(to)) throw bad(`invalid status ${to}`);
    const why = text(reason, 'reason', 300);
    const who = text(actor, 'actor', 100);
    if (opts.until !== undefined && !(opts.until instanceof Date && !Number.isNaN(opts.until.getTime()))) throw bad('until must be a valid date');
    if (opts.until !== undefined && (opts.until > MAX_ISO_INSTANT || opts.until.getTime() - this.now().getTime() > this.maxSelfExclusionMs)) throw bad('until is too far in the future');
    if (!UUID_RE.test(id)) throw notFound();
    return withTx(this.pool, async (c) => {
      const cur = await c.query('select * from players where id = $1::uuid for update', [id]);
      if (!cur.rowCount) throw notFound();
      const from = cur.rows[0].status as PlayerStatus;
      if (opts.onlyFrom && !opts.onlyFrom.includes(from)) throw new PlatformError(ErrorCode.INVALID_STATE, 'the account is not active', { state: from });
      const now = this.now();
      const marker: Date | null = markerOf(cur.rows[0]);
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
      await enqueueEvent(c, {
        type: 'player.status_changed', version: 1, key: player.id, producer: 'player',
        payload: { playerId: player.id, from, to, reason: why, actor: who, selfExcludedUntil: player.selfExcludedUntil },
      });
      return player;
    });
  }

  async history(id: string): Promise<{ from: PlayerStatus; to: PlayerStatus; reason: string; actor: string }[]> {
    if (!UUID_RE.test(id)) throw notFound();
    const r = await this.pool.query('select from_status, to_status, reason, actor from player_status_history where player_id = $1::uuid order by id', [id]);
    return r.rows.map((x) => ({ from: x.from_status, to: x.to_status, reason: x.reason, actor: x.actor }));
  }
}

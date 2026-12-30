import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Pool, PoolClient } from '@gp/db';
import { ErrorCode, PLAYER_ID_RE, TABLE_ID_RE, WALLET_ID_RE, type DrawValue, type RoundVoidReason } from '@gp/contracts';
import { planOf, type JsonObject, type PlannedDraw } from '@gp/game-sdk';
import { enqueueEvent, type Queryable } from '@gp/outbox';
import type { HttpRngClient } from '@gp/rng-client';
import { CLIENT_SEED_RE } from '@gp/rng/src/fair';
import { appendRoundEvent } from './chain';
import type { Configs, LoadedConfig } from './configs';
import { parseInput, refuse, unavailable, type Guard } from './errors';
import { lockName, readTime, recordAction, transaction, type Clock } from './store';
import { toTable, type Table } from './tables';

/** What the engine needs of the RNG service. */
export type RngPort = Pick<HttpRngClient, 'hold' | 'release' | 'draw' | 'commit' | 'setClientSeed' | 'close' | 'reveal' | 'listDraws'>;

export type RoundState = 'OPEN' | 'LOCKED' | 'DRAWING' | 'RESOLVED' | 'SETTLING' | 'SETTLED' | 'VOIDED';
export const ROUND_STATES: readonly RoundState[] = ['OPEN', 'LOCKED', 'DRAWING', 'RESOLVED', 'SETTLING', 'SETTLED', 'VOIDED'];

/** A row of `rounds`, as far as the engine uses it. */
export interface RoundRow {
  round_id: string;
  table_id: string;
  sequence: string;
  mode: 'live' | 'instant';
  draw_mode: 'standard' | 'fair';
  game_id: string;
  game_version: string;
  rules_version: string;
  config_key: string;
  config_version: number;
  draw_plan: PlannedDraw[];
  rtp_bounds_version: number | null;
  player_id: string | null;
  round_key: string | null;
  commitment: string | null;
  client_seed: string | null;
  server_seed: string | null;
  state: RoundState;
  opened_at: Date;
  closes_at: Date;
  draw_deadline_ms: number;
  locked_at: Date | null;
  draw_deadline_at: Date | null;
  draw_requested_at: Date | null;
  resolved_at: Date | null;
  finished_at: Date | null;
  void_reason: RoundVoidReason | null;
  outcome: { results: JsonObject; display: JsonObject } | null;
  outcome_hash: string | null;
  attempts: number;
  bets_count: number;
  events_count: number;
  events_hash: string;
}

/** What anybody may know about a round. Holds no player and no bets. */
export interface RoundView {
  roundId: string;
  tableId: string;
  sequence: number;
  mode: 'live' | 'instant';
  gameId: string;
  gameVersion: string;
  rulesVersion: string;
  configKey: string;
  configVersion: number;
  state: RoundState;
  openedAt: string;
  closesAt: string;
  /** The time on which `bettingMsLeft` rests. Clients count down from it, not from their own clock. */
  serverTime: string;
  bettingMsLeft: number;
  drawMode: 'standard' | 'fair';
  /** The draws that decide the round, fixed when it was opened. */
  drawPlan: PlannedDraw[];
  /** Fair rounds: SHA-256 of the server seed. Show it, and the plan, before asking for the client seed. */
  commitment: string | null;
  clientSeed: string | null;
  /** After the draw. */
  serverSeed: string | null;
  draws: { purpose: string; drawSeq: number; value: DrawValue; drawId: string }[];
  results: JsonObject | null;
  display: JsonObject | null;
  outcomeHash: string | null;
  voidReason: RoundVoidReason | null;
  /** All bets are closed. */
  finishedAt: string | null;
}

export const bettingClosed = (round: Pick<RoundRow, 'round_id' | 'state'>) => ({ reason: 'betting_closed', roundId: round.round_id, state: round.state });
export const isOpen = (round: Pick<RoundRow, 'state' | 'closes_at'>, now: Date): boolean => round.state === 'OPEN' && now < round.closes_at;
export const lockRow = async (c: PoolClient, roundId: string): Promise<RoundRow | undefined> => (await c.query('select * from rounds where round_id = $1 for update', [roundId])).rows[0];
export const roundRef = (r: Pick<RoundRow, 'round_id' | 'table_id' | 'game_id'>) => ({ roundId: r.round_id, tableId: r.table_id, gameId: r.game_id });
export const pinned = (r: Pick<RoundRow, 'game_version' | 'config_key' | 'config_version'>) => ({ gameVersion: r.game_version, configKey: r.config_key, configVersion: r.config_version });
export const emitRound = (c: PoolClient, type: string, roundId: string, payload: object) => enqueueEvent(c, { type: `rgs.round.${type}`, version: 1, key: roundId, payload, producer: 'rgs' });

/** Bets that were not accepted yet are not accepted any more. */
async function cancelPending(c: PoolClient, round: RoundRow, now: Date): Promise<number> {
  const refusal = { code: ErrorCode.INVALID_STATE, message: 'betting is closed', detail: { reason: 'betting_closed', roundId: round.round_id } };
  return (await c.query(`update bets set state = 'CANCELLING', refusal = $2::jsonb, due_at = $3 where round_id = $1 and state = 'PENDING'`, [round.round_id, JSON.stringify(refusal), now])).rowCount ?? 0;
}

/** Ends the betting. In the caller's transaction, which holds the lock of an OPEN round. */
export async function lockRound(c: PoolClient, round: RoundRow, now: Date, clientSeed: string | null = null): Promise<void> {
  await c.query(`update rounds set state = 'LOCKED', locked_at = $2::timestamptz, draw_deadline_at = $2::timestamptz + draw_deadline_ms * interval '1 ms', client_seed = $3, due_at = $2::timestamptz, attempts = 0 where round_id = $1`, [round.round_id, now, clientSeed]);
  const cancelled = await cancelPending(c, round, now);
  await appendRoundEvent(c, round.round_id, 'locked', { cancelledBets: cancelled, clientSeed }, now);
  await emitRound(c, 'locked', round.round_id, { ...roundRef(round), lockedAt: now.toISOString() });
}

/** Ends a round without a result. In the caller's transaction, which holds the lock. The database refuses it for a drawn round. */
export async function voidRound(c: PoolClient, round: RoundRow, now: Date, reason: RoundVoidReason): Promise<void> {
  await c.query(`update rounds set state = 'VOIDED', void_reason = $2, due_at = $3, attempts = 0 where round_id = $1`, [round.round_id, reason, now]);
  const cancelled = await cancelPending(c, round, now);
  await appendRoundEvent(c, round.round_id, 'voided', { reason, cancelledBets: cancelled }, now);
  await emitRound(c, 'voided', round.round_id, { ...roundRef(round), reason, voidedAt: now.toISOString() });
}

const id = z.string().regex(WALLET_ID_RE);
const playerId = z.string().regex(PLAYER_ID_RE);
const InstantSchema = z.object({ playerId, roundKey: id, tableId: z.string().regex(TABLE_ID_RE) }).strict();
const PlaySchema = z.object({ roundId: id, playerId, clientSeed: z.string().regex(CLIENT_SEED_RE) }).strict();
const VoidSchema = z.object({ roundId: id, actor: z.string().min(1).max(100), reason: z.string().min(1).max(300) }).strict();

/** The finished states of a table's last round after which the next one may open: it has a result, or never will. */
const NEXT_DUE = `
  select t.* from tables t left join lateral (select state, opened_at from rounds r where r.table_id = t.table_id order by sequence desc limit 1) last on true
  where t.status = 'open' and t.paused_at is null and t.mode = 'live' and (last.state is null or (last.state in ('RESOLVED', 'SETTLING', 'SETTLED', 'VOIDED') and last.opened_at + t.cadence_ms * interval '1 ms' <= $1))`;

export interface RoundsDeps {
  pool: Pool;
  configs: Configs;
  rng: RngPort;
  guard: Guard;
  now: Clock;
  /** Most rounds of one player that are open and not played. */
  maxOpenInstantRounds: number;
}

/** Tables whose rounds are opened at the same time: opening one means a call to the RNG service. */
const TABLES_AT_ONCE = 8;

/** Opening, playing, voiding and reading rounds. What happens after the lock is the business of Advancer. */
export class Rounds {
  /** Per table the id of a round that the RNG service holds already and that nobody has seen: another scheduler was faster. */
  private readonly prepared = new Map<string, string>();
  constructor(private readonly o: RoundsDeps) {}

  /** A new round id. From now on the RNG service refuses its draws, until the engine releases them after the end of betting. */
  private async heldId(): Promise<string> {
    const roundId = randomUUID();
    await this.o.rng.hold(roundId);
    return roundId;
  }

  // ---- opening ----

  private async insert(c: PoolClient, table: Table, conf: LoadedConfig, now: Date, r: { roundId: string; plan: PlannedDraw[]; playerId?: string; roundKey?: string; commitment?: string }): Promise<void> {
    const { game } = conf;
    const { rows: [{ last_sequence: sequence }] } = await c.query('update tables set last_sequence = last_sequence + 1 where table_id = $1 returning last_sequence', [table.tableId]);
    const rtpBounds = await this.o.configs.platformFor(c, conf);
    const closesAt = new Date(now.getTime() + table.bettingWindowMs);
    const { rows: [round] } = await c.query(
      `insert into rounds (round_id, table_id, sequence, mode, draw_mode, game_id, game_version, rules_version, config_key, config_version, draw_plan, player_id, round_key, commitment, state, opened_at, closes_at, draw_deadline_ms, due_at, rtp_bounds_version)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13,$14,'OPEN',$15,$16,$17,$16,$18) returning *`,
      [r.roundId, table.tableId, sequence, table.mode, table.drawMode, game.id, game.version, game.rulesVersion, conf.configKey, conf.version, JSON.stringify(r.plan), r.playerId ?? null, r.roundKey ?? null, r.commitment ?? null, now, closesAt, table.drawDeadlineMs, rtpBounds.version],
    );
    const facts = { sequence: Number(sequence), mode: table.mode, drawMode: table.drawMode, closesAt: closesAt.toISOString() };
    await appendRoundEvent(c, r.roundId, 'opened', {
      ...roundRef(round), ...pinned(round), ...facts, rulesVersion: game.rulesVersion, configHash: conf.configHash, drawPlan: r.plan as unknown as JsonObject[], commitment: r.commitment ?? null, rtpBounds: { ...rtpBounds },
    }, now);
    await emitRound(c, 'opened', r.roundId, { ...roundRef(round), ...pinned(round), ...facts, openedAt: now.toISOString() });
  }

  /** Opens the next round of every live table whose time has come. Returns how many. A table that fails does not stop the others. */
  async openDue(signal?: AbortSignal): Promise<number> {
    const due = await this.o.pool.query(NEXT_DUE, [await readTime(this.o.pool, this.o.now)]);
    let opened = 0;
    const queue = due.rows.map((r) => r.table_id as string);
    const work = async () => {
      for (let id = queue.shift(); id !== undefined && !signal?.aborted; id = queue.shift()) opened += await this.openNext(id);
    };
    await Promise.all(Array.from({ length: TABLES_AT_ONCE }, work));
    return opened;
  }

  /** 1: this call has opened a round at the table. */
  private async openNext(tableId: string): Promise<0 | 1> {
    try {
      const id = this.prepared.get(tableId) ?? (await this.heldId());
      this.prepared.delete(tableId); // after a failure it is unknown whether the round exists
      const opened = await transaction(this.o.pool, async (c) => {
        // Another scheduler at the same table opens the round; the statement after the lock sees it if it has already.
        if (!(await c.query('select 1 from tables where table_id = $1 for update skip locked', [tableId])).rowCount) return 0;
        const now = await readTime(c, this.o.now);
        const { rows: [row] } = await c.query(`${NEXT_DUE} and t.table_id = $2`, [now, tableId]);
        if (!row) return 0;
        const table = toTable(row);
        const conf = await this.o.configs.resolve(c, table.configKey, now);
        await this.insert(c, table, conf, now, { roundId: id, plan: planOf(conf.game, id, conf.config) });
        return 1;
      });
      if (opened === 0) this.prepared.set(tableId, id);
      return opened;
    } catch (e) {
      this.o.guard.report('openRound', e);
      return 0;
    }
  }

  /**
   * Opens a provably-fair round for one player. The RNG service commits to a server seed first, and only then the round exists. Show
   * `commitment` and `drawPlan` to the player before asking for the client seed that `play` takes. Idempotent per player and key.
   */
  async openInstant(input: { playerId: string; roundKey: string; tableId: string }): Promise<RoundView> {
    const q = parseInput(InstantSchema, input);
    const existing = async (db: Queryable): Promise<RoundRow | undefined> => {
      const r = (await db.query('select * from rounds where player_id = $1 and round_key = $2', [q.playerId, q.roundKey])).rows[0];
      if (r && r.table_id !== q.tableId) refuse(ErrorCode.IDEMPOTENCY_CONFLICT, 'roundKey reused for another table', { roundKey: q.roundKey });
      return r;
    };
    const table = async (db: Queryable): Promise<Table> => {
      const { rows: [row] } = await db.query('select * from tables where table_id = $1', [q.tableId]);
      if (!row) return refuse(ErrorCode.NOT_FOUND, 'unknown table', { tableId: q.tableId });
      if (row.mode !== 'instant' || row.status !== 'open') refuse(ErrorCode.INVALID_STATE, 'this table opens no rounds on demand', { tableId: q.tableId, mode: row.mode, status: row.status });
      if (row.paused_at !== null) throw unavailable('the rounds of this table cannot be drawn at the moment', 'table_paused');
      if (Number((await db.query(`select count(*) as n from rounds where player_id = $1 and state = 'OPEN' and mode = 'instant'`, [q.playerId])).rows[0].n) >= this.o.maxOpenInstantRounds) {
        refuse(ErrorCode.INVALID_STATE, 'play or wait for the open rounds first', { reason: 'too_many_open_rounds', max: this.o.maxOpenInstantRounds });
      }
      return toTable(row);
    };
    const before = await existing(this.o.pool);
    if (before) return this.view(this.o.pool, before);
    await table(this.o.pool); // so that refused requests cost the RNG service nothing
    const roundId = await this.heldId();
    const { commitment } = await this.o.rng.commit(roundId);
    return transaction(this.o.pool, async (c) => {
      await lockName(c, `player:${q.playerId}`);
      const meanwhile = await existing(c);
      if (meanwhile) return this.view(c, meanwhile); // the commitment made above is never used
      const now = await readTime(c, this.o.now);
      const t = await table(c);
      const conf = await this.o.configs.resolve(c, t.configKey, now);
      await this.insert(c, t, conf, now, { roundId, plan: planOf(conf.game, roundId, conf.config), playerId: q.playerId, roundKey: q.roundKey, commitment });
      return this.view(c, (await existing(c))!);
    });
  }

  // ---- playing and voiding ----

  /** Ends the betting of a player's own round and stores the client seed, which is final. A retry with the same seed is safe. */
  async play(input: { roundId: string; playerId: string; clientSeed: string }): Promise<RoundView> {
    const q = parseInput(PlaySchema, input);
    return transaction(this.o.pool, async (c) => {
      const round = await lockRow(c, q.roundId);
      if (!round || round.player_id !== q.playerId) return refuse(ErrorCode.NOT_FOUND, 'unknown round', { roundId: q.roundId });
      if (round.client_seed !== null) {
        if (round.client_seed !== q.clientSeed) refuse(ErrorCode.IDEMPOTENCY_CONFLICT, 'the round has another client seed', { roundId: q.roundId });
        return this.view(c, round);
      }
      const now = await readTime(c, this.o.now);
      if (!isOpen(round, now)) refuse(ErrorCode.INVALID_STATE, 'betting is closed', bettingClosed(round));
      if (!(await c.query(`select 1 from bets where round_id = $1 and state = 'ACCEPTED' limit 1`, [q.roundId])).rowCount) refuse(ErrorCode.INVALID_STATE, 'the round has no accepted bet', { reason: 'no_accepted_bet', roundId: q.roundId });
      await lockRound(c, round, now, q.clientSeed);
      return this.view(c, (await lockRow(c, q.roundId))!);
    });
  }

  /**
   * By an operator, before drawing begins. Refused once a player has supplied a client seed: from then on the result is determined, and
   * whoever could void could choose which results count.
   */
  async void(input: { roundId: string; actor: string; reason: string }): Promise<RoundView> {
    const q = parseInput(VoidSchema, input);
    return transaction(this.o.pool, async (c) => {
      const round = await lockRow(c, q.roundId);
      if (!round) return refuse(ErrorCode.NOT_FOUND, 'unknown round', { roundId: q.roundId });
      if (round.state !== 'VOIDED') {
        if ((round.state !== 'OPEN' && round.state !== 'LOCKED') || round.client_seed !== null) refuse(ErrorCode.INVALID_STATE, 'the round can no longer be voided', { roundId: q.roundId, state: round.state });
        const now = await readTime(c, this.o.now);
        await voidRound(c, round, now, 'operator');
        await recordAction(c, now, q.actor, 'round_voided', q.roundId, { reason: q.reason });
      }
      return this.view(c, (await lockRow(c, q.roundId))!);
    });
  }

  // ---- reading ----

  private async view(db: Queryable, r: RoundRow): Promise<RoundView> {
    const now = await readTime(db, this.o.now);
    const { rows: draws } = await db.query('select purpose, draw_seq, value, draw_id from round_draws where round_id = $1 order by idx', [r.round_id]);
    // Until the round is resolved, a stored draw is known to nobody.
    const shown = r.outcome !== null;
    return {
      roundId: r.round_id, tableId: r.table_id, sequence: Number(r.sequence), mode: r.mode, gameId: r.game_id, rulesVersion: r.rules_version, ...pinned(r),
      state: r.state, openedAt: r.opened_at.toISOString(), closesAt: r.closes_at.toISOString(), serverTime: now.toISOString(), bettingMsLeft: isOpen(r, now) ? r.closes_at.getTime() - now.getTime() : 0,
      drawMode: r.draw_mode, drawPlan: r.draw_plan, commitment: r.commitment, clientSeed: r.client_seed, serverSeed: r.server_seed,
      draws: shown ? draws.map((d) => ({ purpose: d.purpose, drawSeq: d.draw_seq, value: d.value, drawId: d.draw_id })) : [],
      results: r.outcome?.results ?? null, display: r.outcome?.display ?? null, outcomeHash: r.outcome_hash, voidReason: r.void_reason, finishedAt: r.finished_at?.toISOString() ?? null,
    };
  }

  async get(roundId: string): Promise<RoundView> {
    const { rows: [r] } = await this.o.pool.query('select * from rounds where round_id = $1', [parseInput(id, roundId)]);
    return r ? this.view(this.o.pool, r) : refuse(ErrorCode.NOT_FOUND, 'unknown round', { roundId });
  }

  /** The newest round of a table, or null when it never had one. */
  async current(tableId: string): Promise<RoundView | null> {
    if (!(await this.o.pool.query(`select 1 from tables where table_id = $1 and mode = 'live'`, [parseInput(z.string().regex(TABLE_ID_RE), tableId)])).rowCount) refuse(ErrorCode.NOT_FOUND, 'unknown live table', { tableId });
    const { rows: [r] } = await this.o.pool.query('select * from rounds where table_id = $1 order by sequence desc limit 1', [tableId]);
    return r ? this.view(this.o.pool, r) : null;
  }
}

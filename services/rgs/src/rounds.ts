import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Pool, PoolClient } from '@gp/db';
import { ErrorCode, PLAYER_ID_RE, TABLE_ID_RE, WALLET_ID_RE, type DrawValue, type HandView, type RoundVoidReason } from '@gp/contracts';
import { planOf, type JsonObject, type PlannedDraw } from '@gp/game-sdk';
import { enqueueEvent, type Queryable } from '@gp/outbox';
import type { HttpRngClient } from '@gp/rng-client';
import { CLIENT_SEED_RE } from '@gp/fair';
import { appendRoundEvent } from './chain';
import type { Configs, LoadedConfig } from './configs';
import { parseInput, refuse, unavailable, type Guard } from './errors';
import { STAKE_WAIT_MS, handViewOf, loadPlay, storedDraws } from './play';
import { lockName, readTime, recordAction, transaction, type Clock } from './store';
import { maxDecisionMs, sharesShoe, shoeProblem, stageProblem, toTable, type Table } from './tables';

/** What the engine needs of the RNG service. */
export type RngPort = Pick<HttpRngClient, 'hold' | 'release' | 'draw' | 'commit' | 'setClientSeed' | 'close' | 'reveal' | 'listDraws'>;

export const ROUND_STATES = ['OPEN', 'LOCKED', 'DRAWING', 'BONUS', 'DEALING', 'PLAYING', 'DEALER', 'RESOLVED', 'SETTLING', 'SETTLED', 'VOIDED'] as const;
/** `DRAWING` and `BONUS`, in which a round waits for its further draws, are for games without decisions; the three after them are for the others. */
export type RoundState = (typeof ROUND_STATES)[number];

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
  /** Null in games without decisions, like the next one. */
  decision_ms: number | null;
  stake_wait_ms: number | null;
  /** Null unless the cards are those of a shoe. The round that drew it: this one, or an earlier one of the table. */
  shoe_round_id: string | null;
  shoe_start: number | null;
  shoe_commitment: string | null;
  shoe_end: number | null;
  shoe_finished_at: Date | null;
  dealt_at: Date | null;
  played_at: Date | null;
  actions_count: number;
  actions_hash: string;
  /** What the first draws have led to, if that is further draws: all three or none. */
  stage: { results: JsonObject; display: JsonObject } | null;
  stage_plan: PlannedDraw[] | null;
  stage_due_at: Date | null;
  show_ms: number;
}
/** The cards of the round exist before its bets: it goes on with a shoe. Nobody may choose any more whether it counts. */
export const goesOnWithShoe = (r: Pick<RoundRow, 'round_id' | 'shoe_round_id'>): boolean => r.shoe_round_id !== null && r.shoe_round_id !== r.round_id;

/** The round shuffles a shoe for the ones after it, in a game without decisions. It takes no bets. */
export const preparesShoe = (r: Pick<RoundRow, 'round_id' | 'shoe_round_id' | 'decision_ms'>): boolean => r.decision_ms === null && r.shoe_round_id === r.round_id;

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
  /**
   * In games without decisions whose rounds share a shoe. `start`: cards used before this round. `commitment` binds to the order and is null
   * only while the shoe is `preparing`, in a round that takes no bets. `finished`: the order is in `draws`, everybody can check it.
   */
  shoe?: { roundId: string; start: number; commitment: string | null; finished: boolean; preparing: boolean };
  /**
   * From the first draws on, if they have led to further ones: what was known then, which draws decide the rest, and from when on they can be
   * made. They follow those of `drawPlan` in `draws`, which is empty until there is a result.
   */
  bonus?: { results: JsonObject; display: JsonObject; plan: PlannedDraw[]; drawsFrom: string };
  /** In games with decisions. `drawPlan` is empty and `draws` are those of the shoe when the round goes on with one. */
  play?: {
    /** How long a player may think. */
    decisionMs: number;
    /** `commitment` binds to the order of the shoe: null while that does not exist. `finished`: the order is in `draws`, everybody can check it. */
    shoe: { roundId: string; start: number; commitment: string | null; finished: boolean };
    /** How many seats there are, and which are taken, by anybody. */
    seats: number;
    taken: number[];
    /** From the deal on. */
    hand: HandView | null;
  };
}

export const bettingClosed = (round: Pick<RoundRow, 'round_id' | 'state'>) => ({ reason: 'betting_closed', roundId: round.round_id, state: round.state });
/** Whether bets are taken. */
export const isOpen = (round: Pick<RoundRow, 'state' | 'closes_at' | 'round_id' | 'shoe_round_id' | 'decision_ms'>, now: Date): boolean => round.state === 'OPEN' && now < round.closes_at && !preparesShoe(round);
export const lockRow = async (c: PoolClient, roundId: string): Promise<RoundRow | undefined> => (await c.query('select * from rounds where round_id = $1 for update', [roundId])).rows[0];
export const roundRef = (r: Pick<RoundRow, 'round_id' | 'table_id' | 'game_id'>) => ({ roundId: r.round_id, tableId: r.table_id, gameId: r.game_id });
export const pinned = (r: Pick<RoundRow, 'game_version' | 'config_key' | 'config_version'>) => ({ gameVersion: r.game_version, configKey: r.config_key, configVersion: r.config_version });
/** Says whose round it is, so that the round of one player is told to nobody else. */
export const emitRound = (c: PoolClient, type: string, round: Pick<RoundRow, 'round_id' | 'table_id' | 'game_id' | 'player_id'>, payload: object, version = 2) =>
  enqueueEvent(c, { type: `rgs.round.${type}`, version, key: round.round_id, payload: { ...roundRef(round), playerId: round.player_id, ...payload }, producer: 'rgs' });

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
  await emitRound(c, 'locked', round, { lockedAt: now.toISOString() });
}

/** Ends a round without a result. In the caller's transaction, which holds the lock. The database refuses it for a drawn round. */
export async function voidRound(c: PoolClient, round: RoundRow, now: Date, reason: RoundVoidReason): Promise<void> {
  await c.query(`update rounds set state = 'VOIDED', void_reason = $2, due_at = $3, attempts = 0 where round_id = $1`, [round.round_id, reason, now]);
  const cancelled = await cancelPending(c, round, now);
  await appendRoundEvent(c, round.round_id, 'voided', { reason, cancelledBets: cancelled }, now);
  await emitRound(c, 'voided', round, { reason, voidedAt: now.toISOString() });
}

/** No further round uses the shoe: from now on its order may be told. In a transaction that keeps others from opening a round with it. */
export async function finishShoe(c: PoolClient, shoeRoundId: string, now: Date): Promise<void> {
  await c.query('update rounds set shoe_finished_at = $2 where round_id = $1', [shoeRoundId, now]);
  await appendRoundEvent(c, shoeRoundId, 'shoe_finished', {}, now);
}

/** A result at a live table, as everybody has seen it. */
export interface PublicResult { roundId: string; sequence: number; results: JsonObject; display: JsonObject; resolvedAt: string }
/** More than the rounds of the longest shoe: eight decks have 416 cards, and a round uses at least four. */
const MOST_RESULTS = 120;

const id = z.string().regex(WALLET_ID_RE);
const playerId = z.string().regex(PLAYER_ID_RE);
const InstantSchema = z.object({ playerId, roundKey: id, tableId: z.string().regex(TABLE_ID_RE) }).strict();
const PlaySchema = z.object({ roundId: id, playerId, clientSeed: z.string().regex(CLIENT_SEED_RE) }).strict();
const VoidSchema = z.object({ roundId: id, actor: z.string().min(1).max(100), reason: z.string().min(1).max(300) }).strict();

/**
 * The finished states of a table's last round after which the next one may open: it has a result, or never will. A round that has prepared
 * a shoe does not last a whole cadence, for there was no betting: after it, and after every result, comes only the pause. Before the pause comes
 * the time that the result takes to be shown.
 */
const NEXT_DUE = `
  select t.* from tables t left join lateral (select state, opened_at, resolved_at, show_ms, decision_ms is null and shoe_round_id is not distinct from round_id as prepared from rounds r where r.table_id = t.table_id order by sequence desc limit 1) last on true
  where t.status = 'open' and t.paused_at is null and t.mode = 'live' and (last.state is null or (last.state in ('RESOLVED', 'SETTLING', 'SETTLED', 'VOIDED') and (last.prepared or last.opened_at + t.cadence_ms * interval '1 ms' <= $1)
    and (last.resolved_at is null or last.resolved_at + (t.result_pause_ms + last.show_ms) * interval '1 ms' <= $1)))`;

export interface RoundsDeps {
  pool: Pool;
  configs: Configs;
  rng: RngPort;
  guard: Guard;
  now: Clock;
  reservationTtlMs: number;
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

  /**
   * The shoe that the next round of a table goes on with, or null: it needs a new one. A shoe is used until its cut card, and by one version
   * of the configuration. Nobody else ends it: whoever could, could choose between shoes.
   */
  private async shoeFor(c: PoolClient, table: Table, conf: LoadedConfig, now: Date): Promise<{ roundId: string; start: number; commitment: string } | null> {
    if (table.mode !== 'live') return null;
    const { rows: [last] } = await c.query(`select shoe_round_id, shoe_end from rounds where table_id = $1 and shoe_round_id is not null and state <> 'VOIDED' order by sequence desc limit 1`, [table.tableId]);
    if (!last) return null;
    const { rows: [shoe] } = (await c.query('select * from rounds where round_id = $1 for update', [last.shoe_round_id])) as { rows: RoundRow[] };
    if (shoe!.shoe_finished_at !== null) return null;
    if (shoe!.config_key === conf.configKey && shoe!.config_version === conf.version) return { roundId: shoe!.round_id, start: last.shoe_end, commitment: shoe!.shoe_commitment! };
    await finishShoe(c, shoe!.round_id, now);
    return null;
  }

  private async insert(c: PoolClient, table: Table, conf: LoadedConfig, now: Date, r: { roundId: string; playerId?: string; roundKey?: string; commitment?: string }): Promise<void> {
    const { game } = conf;
    const interactive = game.kind === 'interactive';
    if (interactive && table.decisionMs === null) throw unavailable('the table has no time for decisions', 'table_settings', false);
    // The table was checked when it was changed, perhaps by an engine whose stakes live longer.
    if (interactive && table.decisionMs! > maxDecisionMs(game, table, this.o.reservationTtlMs)) throw unavailable('the time for each decision is too long for the life of a stake', 'table_settings', false);
    const problem = shoeProblem(conf, table.mode) ?? stageProblem(conf, table, this.o.reservationTtlMs)?.message ?? null;
    if (problem !== null) throw unavailable(problem, 'table_settings', false);
    const shares = interactive || sharesShoe(conf);
    const shoe = shares ? await this.shoeFor(c, table, conf, now) : null;
    const plan = shoe ? [] : planOf(game, r.roundId, conf.config);
    // Without decisions, a new shoe has a round of its own, closed from the beginning.
    const preparing = shares && !interactive && shoe === null;
    const shared = shares && !interactive ? { shoe: shoe ?? { roundId: r.roundId, start: 0, commitment: null } } : null;
    const play = interactive ? { decisionMs: table.decisionMs!, stakeWaitMs: STAKE_WAIT_MS, shoe: shoe ?? { roundId: r.roundId, start: 0, commitment: null } } : null;
    const used = (play ?? shared)?.shoe;
    const { rows: [{ last_sequence: sequence }] } = await c.query('update tables set last_sequence = last_sequence + 1 where table_id = $1 returning last_sequence', [table.tableId]);
    const rtpBounds = await this.o.configs.platformFor(c, conf);
    const closesAt = new Date(now.getTime() + (preparing ? 1 : table.bettingWindowMs));
    const { rows: [round] } = await c.query(
      `insert into rounds (round_id, table_id, sequence, mode, draw_mode, game_id, game_version, rules_version, config_key, config_version, draw_plan, player_id, round_key, commitment, state, opened_at, closes_at, draw_deadline_ms, due_at, rtp_bounds_version, decision_ms, stake_wait_ms, shoe_round_id, shoe_start, shoe_commitment)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13,$14,'OPEN',$15,$16,$17,$16,$18,$19,$20,$21,$22,$23) returning *`,
      [r.roundId, table.tableId, sequence, table.mode, table.drawMode, game.id, game.version, game.rulesVersion, conf.configKey, conf.version, JSON.stringify(plan), r.playerId ?? null, r.roundKey ?? null, r.commitment ?? null, now, closesAt, table.drawDeadlineMs, rtpBounds.version,
        play?.decisionMs ?? null, play?.stakeWaitMs ?? null, used?.roundId ?? null, used?.start ?? null, used?.commitment ?? null],
    );
    const facts = { sequence: Number(sequence), mode: table.mode, drawMode: table.drawMode, closesAt: closesAt.toISOString() };
    await appendRoundEvent(c, r.roundId, 'opened', {
      ...roundRef(round), ...pinned(round), ...facts, rulesVersion: game.rulesVersion, configHash: conf.configHash, drawPlan: plan as unknown as JsonObject[], commitment: r.commitment ?? null, rtpBounds: { ...rtpBounds }, ...(play ? { play } : {}), ...shared,
    }, now);
    await emitRound(c, 'opened', round, { ...pinned(round), ...facts, openedAt: now.toISOString(), ...(shared ? { shoe: { ...shared.shoe, preparing } } : {}) }, shared ? 3 : 2);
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
        // Another scheduler at the same table opens the round; the statement after the lock sees it if it has already. `no key`: a round of
        // this table that is worked on keeps its reference to the table with a weaker lock, which must not wait for this one, for this
        // transaction can wait for that round: it may have drawn the shoe.
        if (!(await c.query('select 1 from tables where table_id = $1 for no key update skip locked', [tableId])).rowCount) return 0;
        const now = await readTime(c, this.o.now);
        const { rows: [row] } = await c.query(`${NEXT_DUE} and t.table_id = $2`, [now, tableId]);
        if (!row) return 0;
        const table = toTable(row);
        const conf = await this.o.configs.resolve(c, table.configKey, now);
        await this.insert(c, table, conf, now, { roundId: id });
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
      const problem = conf.game.kind === 'interactive' ? conf.game.singlePlayer(conf.config.game) : null; // the table was checked with an earlier version
      if (problem !== null) throw unavailable(problem, 'table_settings', false);
      await this.insert(c, t, conf, now, { roundId, playerId: q.playerId, roundKey: q.roundKey, commitment });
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
   * By an operator, before drawing begins. Refused once a player has supplied a client seed, and for a round that goes on with a shoe: its
   * result, or its cards, are determined, and whoever could void could choose which of them count.
   */
  async void(input: { roundId: string; actor: string; reason: string }): Promise<RoundView> {
    const q = parseInput(VoidSchema, input);
    return transaction(this.o.pool, async (c) => {
      const round = await lockRow(c, q.roundId);
      if (!round) return refuse(ErrorCode.NOT_FOUND, 'unknown round', { roundId: q.roundId });
      if (round.state !== 'VOIDED') {
        if ((round.state !== 'OPEN' && round.state !== 'LOCKED') || round.client_seed !== null || goesOnWithShoe(round)) refuse(ErrorCode.INVALID_STATE, 'the round can no longer be voided', { roundId: q.roundId, state: round.state });
        const now = await readTime(c, this.o.now);
        await voidRound(c, round, now, 'operator');
        await recordAction(c, now, q.actor, 'round_voided', q.roundId, { reason: q.reason });
      }
      return this.view(c, (await lockRow(c, q.roundId))!);
    });
  }

  // ---- reading ----

  /** `damaged`: also of a round whose records do not fit together, then without its hand. For auditors. */
  async view(db: Queryable, r: RoundRow, damaged = false): Promise<RoundView> {
    const now = await readTime(db, this.o.now);
    const shoeOver = r.shoe_round_id === null ? null : (await db.query('select shoe_finished_at from rounds where round_id = $1', [r.shoe_round_id])).rows[0].shoe_finished_at !== null;
    const play = r.decision_ms === null ? undefined : await this.playView(db, r, shoeOver!, damaged);
    // Until the round is resolved, a stored draw is known to nobody. And the order of a shoe not before no other round uses it.
    const draws = r.outcome !== null && shoeOver !== false ? await storedDraws(db, r.shoe_round_id ?? r.round_id) : [];
    return {
      roundId: r.round_id, tableId: r.table_id, sequence: Number(r.sequence), mode: r.mode, gameId: r.game_id, rulesVersion: r.rules_version, ...pinned(r),
      state: r.state, openedAt: r.opened_at.toISOString(), closesAt: r.closes_at.toISOString(), serverTime: now.toISOString(), bettingMsLeft: isOpen(r, now) ? r.closes_at.getTime() - now.getTime() : 0,
      drawMode: r.draw_mode, drawPlan: r.draw_plan, commitment: r.commitment, clientSeed: r.client_seed, serverSeed: r.server_seed,
      draws,
      results: r.outcome?.results ?? null, display: r.outcome?.display ?? null, outcomeHash: r.outcome_hash, voidReason: r.void_reason, finishedAt: r.finished_at?.toISOString() ?? null,
      ...(play ? { play } : shoeOver === null ? {} : { shoe: { roundId: r.shoe_round_id!, start: r.shoe_start!, commitment: r.shoe_commitment, finished: shoeOver, preparing: preparesShoe(r) } }),
      ...(r.stage === null ? {} : { bonus: { ...r.stage, plan: r.stage_plan!, drawsFrom: r.stage_due_at!.toISOString() } }),
    };
  }

  private async playView(db: Queryable, r: RoundRow, finished: boolean, damaged: boolean): Promise<NonNullable<RoundView['play']>> {
    const { rows: taken } = await db.query(`select seat from bets where round_id = $1 and parent_bet_id is null and state in ('PENDING', 'ACCEPTED', 'SETTLED', 'VOIDED') order by seat`, [r.round_id]);
    const { game, config } = await this.o.configs.load(db, r.config_key, r.config_version);
    return {
      decisionMs: r.decision_ms!, seats: game.kind === 'interactive' ? game.seats(config.game) : 0, shoe: { roundId: r.shoe_round_id!, start: r.shoe_start!, commitment: r.shoe_commitment, finished }, taken: taken.map((t) => t.seat),
      hand: r.dealt_at === null ? null : await loadPlay(db, this.o.configs, r).then((p) => handViewOf(r, p), (e) => { if (damaged) return null; throw e; }),
    };
  }

  /** `forPlayer`: a round of somebody else is as unknown as one that does not exist. Only the back office and the engine leave it out. */
  async get(roundId: string, forPlayer?: string): Promise<RoundView> {
    if (forPlayer !== undefined) parseInput(playerId, forPlayer);
    const { rows: [r] } = await this.o.pool.query('select * from rounds where round_id = $1', [parseInput(id, roundId)]);
    return r && (forPlayer === undefined || r.player_id === null || r.player_id === forPlayer) ? this.view(this.o.pool, r) : refuse(ErrorCode.NOT_FOUND, 'unknown round', { roundId });
  }

  /** Of a table that everybody watches. A table for single players has no newest round: each of its rounds is somebody's own. */
  private async assertLive(tableId: string): Promise<void> {
    if (!(await this.o.pool.query(`select 1 from tables where table_id = $1 and mode = 'live'`, [parseInput(z.string().regex(TABLE_ID_RE), tableId)])).rowCount) refuse(ErrorCode.NOT_FOUND, 'unknown live table', { tableId });
  }

  /**
   * What has come out at a live table, oldest first, for its scoreboard: the last rounds, and in a game without decisions whose rounds share
   * a shoe those of the newest shoe. Only what every round has told with its result.
   */
  async results(tableId: string): Promise<PublicResult[]> {
    await this.assertLive(tableId);
    const { rows } = (await this.o.pool.query(
      'select round_id, sequence, outcome, resolved_at, decision_ms, shoe_round_id from rounds where table_id = $1 and outcome is not null order by sequence desc limit $2', [tableId, MOST_RESULTS],
    )) as { rows: RoundRow[] };
    const shared = rows[0] && rows[0].decision_ms === null ? rows[0].shoe_round_id : null;
    return rows.filter((r) => shared === null || r.shoe_round_id === shared).reverse()
      .map((r) => ({ roundId: r.round_id, sequence: Number(r.sequence), results: r.outcome!.results, display: r.outcome!.display, resolvedAt: r.resolved_at!.toISOString() }));
  }

  /** The newest round of a table, or null when it never had one. */
  async current(tableId: string): Promise<RoundView | null> {
    await this.assertLive(tableId);
    const { rows: [r] } = await this.o.pool.query('select * from rounds where table_id = $1 order by sequence desc limit 1', [tableId]);
    return r ? this.view(this.o.pool, r) : null;
  }
}

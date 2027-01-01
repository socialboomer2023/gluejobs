import { z } from 'zod';
import type { Pool } from '@gp/db';
import { CONFIG_KEY_RE, ErrorCode, PLAYER_ID_RE, ROUND_MODES, TABLE_ID_RE, WALLET_ID_RE, type RoundMode } from '@gp/contracts';
import type { AnyInteractive, JsonObject } from '@gp/game-sdk';
import { RESUME } from './breaker';
import type { Configs, LoadedConfig } from './configs';
import { parseInput, refuse } from './errors';
import { STAKE_WAIT_MS } from './play';
import { lockName, readTime, recordAction, transaction, type Clock } from './store';

const DAY_MS = 86_400_000;
const duration = z.number().int().positive().max(DAY_MS);
const actor = z.string().min(1).max(100);
const pause = z.number().int().min(0).max(DAY_MS);
const timings = { bettingWindowMs: duration, cadenceMs: duration.optional(), drawDeadlineMs: duration, decisionMs: duration.optional(), resultPauseMs: pause.optional() };
/** What must be left of the life of a stake when the longest hand has ended, for paying: an outage of the wallet can last that long. */
export const PAYING_MARGIN_MS = DAY_MS;
/**
 * The longest time to decide at a table, so that no hand can outlive its stakes: after `reservationTtlMs` the wallet returns them, and a win
 * could not be paid. Every decision of a seat may take its whole time, and the wait for the wallet on top.
 */
export const maxDecisionMs = (game: AnyInteractive, t: Pick<Table, 'bettingWindowMs' | 'drawDeadlineMs'>, reservationTtlMs: number): number =>
  Math.floor((reservationTtlMs - PAYING_MARGIN_MS - t.bettingWindowMs - t.drawDeadlineMs) / game.maxDecisions) - STAKE_WAIT_MS;
/** Several rounds of this configuration use one shoe, in a game without decisions. */
export const sharesShoe = ({ game, config }: Pick<LoadedConfig, 'game' | 'config'>): boolean => game.kind === 'shared-round' && game.shoe !== undefined && game.shoe.serves(config.game);
/**
 * Why such a table cannot have this configuration of a game with a shoe, or null. At a live table the cards have to be bound before the
 * bets, and that needs a shoe that is there before. A single player has the seeds for it, which are good for one round.
 */
export function shoeProblem(conf: Pick<LoadedConfig, 'game' | 'config'>, mode: RoundMode): string | null {
  if (conf.game.kind !== 'shared-round' || conf.game.shoe === undefined || sharesShoe(conf) === (mode === 'live')) return null;
  return mode === 'live' ? 'a live table of this game needs a shoe that serves several rounds' : 'a table for one player needs a shoe for every round';
}
/**
 * Why such a table cannot have this configuration of a game with a second stage, or null. Only a live table can: a round for one player follows
 * from its seeds at once, so that there is nothing to wait for. And no stake may outlive its round: before a result there can be the time for
 * bets, that for the first draws, the wait, and the same time again for the further ones.
 */
export function stageProblem({ game, config }: Pick<LoadedConfig, 'game' | 'config'>, t: Pick<Table, 'mode' | 'bettingWindowMs' | 'drawDeadlineMs'>, reservationTtlMs: number): { reason: string; message: string } | null {
  if (game.kind !== 'shared-round' || !game.bonus) return null;
  if (t.mode !== 'live') return { reason: 'live_only', message: 'this game is only for live tables' };
  const longest = t.bettingWindowMs + 2 * t.drawDeadlineMs + game.bonus.maxWaitMs(config.game);
  return longest <= reservationTtlMs - PAYING_MARGIN_MS ? null : { reason: 'round_outlives_stakes', message: 'with these times a round could last longer than its stakes are reserved' };
}
const consistent = (t: { mode: RoundMode; bettingWindowMs: number; cadenceMs?: number | null | undefined }) => (t.mode === 'live' ? t.cadenceMs != null && t.cadenceMs >= t.bettingWindowMs : t.cadenceMs == null);
const CADENCE_RULE = 'a live table needs a cadence of at least its betting window, an instant table has none';

const NewTableSchema = z.object({ tableId: z.string().regex(TABLE_ID_RE), configKey: z.string().regex(CONFIG_KEY_RE), mode: z.enum(ROUND_MODES), ...timings, actor }).strict().refine(consistent, CADENCE_RULE);
const UpdateSchema = z
  .object({ tableId: z.string().regex(TABLE_ID_RE), actor, status: z.enum(['open', 'closed']).optional(), configKey: z.string().regex(CONFIG_KEY_RE).optional(), bettingWindowMs: duration.optional(), cadenceMs: duration.optional(), drawDeadlineMs: duration.optional(), decisionMs: duration.optional(), resultPauseMs: pause.optional() })
  .strict();
const RulesOfSchema = z.object({ roundId: z.string().regex(WALLET_ID_RE).optional(), playerId: z.string().regex(PLAYER_ID_RE).optional() }).strict();
/** `cadenceMs`: from the opening of one round to that of the next. `drawDeadlineMs`: from the lock until a round without result is voided. */
export type NewTable = z.input<typeof NewTableSchema>;
export type TableUpdate = z.input<typeof UpdateSchema>;

export interface Table {
  tableId: string;
  gameId: string;
  configKey: string;
  /** live: rounds for everybody, one after the other. instant: a round for one player, on demand, provably fair. */
  mode: RoundMode;
  drawMode: 'standard' | 'fair';
  /** A closed table finishes its round and opens no other. */
  status: 'open' | 'closed';
  bettingWindowMs: number;
  cadenceMs: number | null;
  drawDeadlineMs: number;
  /** How long a player may think, in games with decisions. Null in all others. */
  decisionMs: number | null;
  /** The next round of a live table opens at the earliest so long after a result. */
  resultPauseMs: number;
}

export interface TableRules {
  tableId: string;
  gameId: string;
  gameVersion: string;
  rulesVersion: string;
  configKey: string;
  configVersion: number;
  /** As the game defines them. */
  rules: JsonObject;
  /** By currency and bet type. What is missing is not offered. */
  limits: Record<string, Record<string, { min: string; max: string }>>;
  /** Of every `staked` units, `returned` come back on average, stakes included. */
  rtp: { betType: string; returned: string; staked: string }[];
  /** By currency: the most that one player gets from a round, stakes included. Not there if there is no such limit. */
  maxWin?: Record<string, string>;
  /** Where `maxWin` lowers the return of the highest stake: to what. */
  lowest?: { currency: string; betType: string; stake: string; returned: string; staked: string }[];
}

export const toTable = (r: any): Table => ({
  tableId: r.table_id, gameId: r.game_id, configKey: r.config_key, mode: r.mode, drawMode: r.draw_mode, status: r.status, bettingWindowMs: r.betting_window_ms, cadenceMs: r.cadence_ms, drawDeadlineMs: r.draw_deadline_ms, decisionMs: r.decision_ms, resultPauseMs: r.result_pause_ms,
});

/** Tables are data. A change applies to the rounds that are opened after it. */
export class Tables {
  constructor(private readonly o: { pool: Pool; configs: Configs; now: Clock; reservationTtlMs: number }) {}

  private async configOf(configKey: string): Promise<LoadedConfig> { return (await this.o.configs.newest(configKey)) ?? refuse(ErrorCode.NOT_FOUND, 'unknown configuration', { configKey }); }
  /** Whether the game can be played at such a table. */
  private checkGame({ game, config }: LoadedConfig, t: Pick<Table, 'mode' | 'bettingWindowMs' | 'drawDeadlineMs' | 'decisionMs' | 'resultPauseMs'>): void {
    if ((game.kind === 'interactive') !== (t.decisionMs !== null)) refuse(ErrorCode.VALIDATION, 'a table needs decisionMs if its players decide, and only then');
    if (t.mode === 'instant' && t.resultPauseMs > 0) refuse(ErrorCode.VALIDATION, 'only live tables pause after a result');
    if (game.kind === 'interactive') {
      const most = maxDecisionMs(game, t, this.o.reservationTtlMs);
      if (t.decisionMs! > most) refuse(ErrorCode.VALIDATION, 'with so much time for each decision a hand could last longer than its stakes are reserved', { reason: 'hand_outlives_stakes', maxDecisionMs: Math.max(0, most) });
    }
    const problem = game.kind === 'interactive' && t.mode === 'instant' ? game.singlePlayer(config.game) : null;
    if (problem !== null) refuse(ErrorCode.VALIDATION, problem, { reason: 'not_for_one_player' });
    const shoe = shoeProblem({ game, config }, t.mode);
    if (shoe !== null) refuse(ErrorCode.VALIDATION, shoe, { reason: 'wrong_kind_of_shoe' });
    const stage = stageProblem({ game, config }, t, this.o.reservationTtlMs);
    if (stage !== null) refuse(ErrorCode.VALIDATION, stage.message, { reason: stage.reason });
  }

  async create(input: NewTable): Promise<Table> {
    const q = parseInput(NewTableSchema, input);
    const conf = await this.configOf(q.configKey);
    const gameId = conf.game.id;
    this.checkGame(conf, { mode: q.mode, bettingWindowMs: q.bettingWindowMs, drawDeadlineMs: q.drawDeadlineMs, decisionMs: q.decisionMs ?? null, resultPauseMs: q.resultPauseMs ?? 0 });
    return transaction(this.o.pool, async (c) => {
      await lockName(c, `table:${q.tableId}`);
      const now = await readTime(c, this.o.now);
      const wanted: Table = { tableId: q.tableId, gameId, configKey: q.configKey, mode: q.mode, drawMode: q.mode === 'live' ? 'standard' : 'fair', status: 'open', bettingWindowMs: q.bettingWindowMs, cadenceMs: q.cadenceMs ?? null, drawDeadlineMs: q.drawDeadlineMs, decisionMs: q.decisionMs ?? null, resultPauseMs: q.resultPauseMs ?? 0 };
      const { rows: [existing] } = await c.query('select * from tables where table_id = $1', [q.tableId]);
      if (existing) {
        const t = toTable(existing);
        if (JSON.stringify({ ...t, status: 'open' }) !== JSON.stringify(wanted)) refuse(ErrorCode.IDEMPOTENCY_CONFLICT, 'the table exists with other settings', { tableId: q.tableId });
        return t;
      }
      await c.query(
        `insert into tables (table_id, game_id, config_key, mode, draw_mode, status, betting_window_ms, cadence_ms, draw_deadline_ms, created_at, decision_ms, result_pause_ms) values ($1,$2,$3,$4,$5,'open',$6,$7,$8,$9,$10,$11)`,
        [wanted.tableId, gameId, wanted.configKey, wanted.mode, wanted.drawMode, wanted.bettingWindowMs, wanted.cadenceMs, wanted.drawDeadlineMs, now, wanted.decisionMs, wanted.resultPauseMs],
      );
      await recordAction(c, now, q.actor, 'table_created', q.tableId, wanted);
      return wanted;
    });
  }

  async update(input: TableUpdate): Promise<Table> {
    const { tableId, actor: who, ...changes } = parseInput(UpdateSchema, input);
    const { rows: [before] } = await this.o.pool.query('select config_key from tables where table_id = $1', [tableId]);
    if (!before) return refuse(ErrorCode.NOT_FOUND, 'unknown table', { tableId });
    // Closing must always be possible, also when the settings would be refused today.
    const checked = [changes.configKey, changes.decisionMs, changes.resultPauseMs, changes.bettingWindowMs, changes.drawDeadlineMs].some((v) => v !== undefined);
    const conf = !checked ? undefined : await this.configOf(changes.configKey ?? before.config_key);
    return transaction(this.o.pool, async (c) => {
      const { rows: [row] } = await c.query('select * from tables where table_id = $1 for update', [tableId]);
      if (!row) return refuse(ErrorCode.NOT_FOUND, 'unknown table', { tableId });
      const t: Table = { ...toTable(row), ...changes };
      if (conf && conf.game.id !== t.gameId) refuse(ErrorCode.INVALID_STATE, 'the configuration is for another game', { gameId: conf.game.id });
      if (conf) this.checkGame(conf, t);
      if (!consistent(t)) refuse(ErrorCode.VALIDATION, CADENCE_RULE);
      await c.query('update tables set status = $2, config_key = $3, betting_window_ms = $4, cadence_ms = $5, draw_deadline_ms = $6, decision_ms = $7, result_pause_ms = $8 where table_id = $1', [tableId, t.status, t.configKey, t.bettingWindowMs, t.cadenceMs, t.drawDeadlineMs, t.decisionMs, t.resultPauseMs]);
      // Who says that the table is open means it, also when it has stopped by itself.
      if (changes.status === 'open') await c.query(`update tables set ${RESUME} where table_id = $1`, [tableId]);
      await recordAction(c, await readTime(c, this.o.now), who, 'table_updated', tableId, changes);
      return t;
    });
  }

  /**
   * What is played at a table and for how much, for everybody who looks at it: the rules, the limits of each bet, and its exact theoretical
   * return. Not the exposure caps: how much a round may cost is nobody's business but the operator's.
   *
   * A round is played and paid by the version that it was opened with. So the answer is for the round `of`, if one is named, which has to be
   * at this table and of everybody or of that player; else for the one that is going on at a live table; else for a round opened now.
   */
  async rules(tableId: string, of: { roundId?: string; playerId?: string } = {}): Promise<TableRules> {
    const { roundId, playerId } = parseInput(RulesOfSchema, of);
    const { rows: [t] } = await this.o.pool.query('select config_key from tables where table_id = $1', [parseInput(z.string().regex(TABLE_ID_RE), tableId)]);
    if (!t) return refuse(ErrorCode.NOT_FOUND, 'unknown table', { tableId });
    const { rows: [round] } = roundId !== undefined
      ? await this.o.pool.query('select config_key, config_version, false as over from rounds where round_id = $1 and table_id = $2 and (player_id is null or player_id = $3)', [roundId, tableId, playerId ?? null])
      : await this.o.pool.query(`select config_key, config_version, state in ('RESOLVED', 'SETTLING', 'SETTLED', 'VOIDED') as over from rounds where table_id = $1 and mode = 'live' order by sequence desc limit 1`, [tableId]);
    if (roundId !== undefined && !round) return refuse(ErrorCode.NOT_FOUND, 'unknown round', { roundId });
    const { game, config, configKey, version } = round && !round.over
      ? await this.o.configs.load(this.o.pool, round.config_key, round.config_version) : await this.o.configs.resolve(this.o.pool, t.config_key, await readTime(this.o.pool, this.o.now));
    const rtp = game.rtpModel(config.game);
    const currencies = Object.keys(config.json.currencies as JsonObject);
    const maxWin = Object.fromEntries(currencies.flatMap((c) => { const m = config.maxWin(c); return m === null ? [] : [[c, m.toString()]]; }));
    const lowest = Object.keys(maxWin).flatMap((currency) => rtp.flatMap(({ betType, returned, staked }) => {
      const most = config.limits(currency, betType)?.max;
      if (most === undefined) return [];
      const r = game.cappedReturn!(betType, most, config.maxWin(currency)!, config.game);
      return r.returned * staked === returned * r.staked ? [] : [{ currency, betType, stake: most.toString(), returned: r.returned.toString(), staked: r.staked.toString() }];
    }));
    const limits = currencies.map((currency) => [currency, Object.fromEntries(rtp.flatMap(({ betType }) => { const l = config.limits(currency, betType); return l ? [[betType, { min: l.min.toString(), max: l.max.toString() }]] : []; }))]);
    return { tableId, gameId: game.id, gameVersion: game.version, rulesVersion: game.rulesVersion, configKey, configVersion: version, rules: config.json.game as JsonObject, limits: Object.fromEntries(limits), rtp: rtp.map((e) => ({ betType: e.betType, returned: e.returned.toString(), staked: e.staked.toString() })), ...(Object.keys(maxWin).length === 0 ? {} : { maxWin, lowest }) };
  }

  /** `pausedAt`: the table has stopped by itself, because its rounds could not be drawn. */
  async list(): Promise<(Table & { pausedAt: string | null })[]> { return (await this.o.pool.query('select * from tables order by table_id')).rows.map((r) => ({ ...toTable(r), pausedAt: r.paused_at?.toISOString() ?? null })); }
}

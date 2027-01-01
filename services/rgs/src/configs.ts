import { z } from 'zod';
import type { Pool } from '@gp/db';
import { CONFIG_KEY_RE, ErrorCode, GAME_ID_RE, GAME_VERSION_RE } from '@gp/contracts';
import { checkRtp, parseGameConfig, type AnyGame, type GameConfig, type GameRegistry, type RtpReport } from '@gp/game-sdk';
import { fingerprint } from '@gp/idempotency';
import type { Queryable } from '@gp/outbox';
import { parseInput, refuse, toRgsError, unavailable } from './errors';
import { PlatformRtpBounds, pinnedRtp, platformReport, type NewPlatformRtp, type PlatformRtp, type StoredPlatformRtp } from './platform';
import { lockName, readTime, recordAction, transaction, type Clock } from './store';

const NewConfigSchema = z
  .object({
    configKey: z.string().regex(CONFIG_KEY_RE),
    version: z.number().int().positive().max(1_000_000_000),
    gameId: z.string().regex(GAME_ID_RE),
    gameVersion: z.string().regex(GAME_VERSION_RE),
    config: z.unknown(),
    effectiveFrom: z.date().optional(),
    createdBy: z.string().min(1).max(100),
  })
  .strict();

export interface NewGameConfig {
  configKey: string;
  /** The version that this creates: one more than the last. So a retry is recognised, and two writers cannot both succeed. */
  version: number;
  gameId: string;
  gameVersion: string;
  config: unknown;
  /** Not in the past, and not before the previous version. Default: now. */
  effectiveFrom?: Date;
  createdBy: string;
}

export interface StoredConfig {
  configKey: string;
  version: number;
  gameId: string;
  gameVersion: string;
  configHash: string;
  effectiveFrom: Date;
  createdBy: string;
  rtpReport: RtpReport;
}

/** A version ready for use. */
export interface LoadedConfig {
  configKey: string;
  version: number;
  configHash: string;
  game: AnyGame;
  config: GameConfig<any>;
}

const toStored = (r: any): StoredConfig => ({
  configKey: r.config_key, version: r.version, gameId: r.game_id, gameVersion: r.game_version, configHash: r.config_hash, effectiveFrom: r.effective_from, createdBy: r.created_by, rtpReport: r.rtp_report,
});

/** Versioned game configurations. A stored version never changes; a new one takes effect at its time, for rounds opened from then on. */
export class Configs {
  private readonly cache = new Map<string, LoadedConfig>();
  readonly platform: PlatformRtpBounds;
  constructor(private readonly o: { pool: Pool; games: GameRegistry; now: Clock }) { this.platform = new PlatformRtpBounds(o); }

  /**
   * Refuses a paytable whose theoretical RTP is outside its bounds, VALIDATION with `detail.rtpReport`, and bounds or a paytable outside
   * those of the platform, with `detail.platform` too.
   */
  async create(input: NewGameConfig): Promise<StoredConfig & { replayed: boolean }> {
    const q = parseInput(NewConfigSchema, input);
    const game = this.o.games.get(q.gameId, q.gameVersion);
    const config = parseGameConfig(game, q.config);
    const rtpReport = checkRtp(game, config);
    if (!rtpReport.ok) refuse(ErrorCode.VALIDATION, 'the theoretical RTP is outside the bounds', { rtpReport });
    const configHash = fingerprint(config.json);
    return transaction(this.o.pool, async (c) => {
      await lockName(c, `config:${q.configKey}`);
      const now = await readTime(c, this.o.now);
      const { rows: [last] } = await c.query('select * from game_configs where config_key = $1 order by version desc limit 1', [q.configKey]);
      const { rows: [same] } = await c.query('select * from game_configs where config_key = $1 and version = $2', [q.configKey, q.version]);
      if (same) {
        const equal = same.config_hash === configHash && same.game_id === q.gameId && same.game_version === q.gameVersion && (q.effectiveFrom === undefined || same.effective_from.getTime() === q.effectiveFrom.getTime());
        if (!equal) refuse(ErrorCode.IDEMPOTENCY_CONFLICT, 'this version exists with other content', { configKey: q.configKey, version: q.version });
        return { ...toStored(same), replayed: true };
      }
      const expected = (last?.version ?? 0) + 1;
      if (q.version !== expected) refuse(ErrorCode.INVALID_STATE, 'not the next version', { configKey: q.configKey, expected });
      if (last && last.game_id !== q.gameId) refuse(ErrorCode.INVALID_STATE, 'a configuration key belongs to one game', { configKey: q.configKey, gameId: last.game_id });
      if (q.effectiveFrom && q.effectiveFrom < now) refuse(ErrorCode.VALIDATION, 'effectiveFrom must not be in the past');
      const effectiveFrom = q.effectiveFrom ?? now;
      const platform = await this.platform.current(c);
      const report = platformReport(game, config, platform);
      // The RTP is within the bounds of the configuration, as checked above, and so within these when those are.
      if (config.rtpBounds.minBps < platform.rtpFloorBps || config.rtpBounds.maxBps > platform.rtpCeilingBps) {
        refuse(ErrorCode.VALIDATION, 'the RTP or its bounds are outside those of the platform', { reason: 'platform_rtp_bounds', platform: pinnedRtp(platform), rtpBounds: config.rtpBounds, rtpReport: report });
      }
      if (last && effectiveFrom < last.effective_from) refuse(ErrorCode.VALIDATION, 'effectiveFrom must not be before that of the previous version');
      const { rows: [row] } = await c.query(
        `insert into game_configs (config_key, version, game_id, game_version, config, config_hash, rtp_report, effective_from, created_by, created_at)
         values ($1,$2,$3,$4,$5::jsonb,$6,$7::jsonb,$8,$9,$10) returning *`,
        [q.configKey, q.version, q.gameId, q.gameVersion, JSON.stringify(config.json), configHash, JSON.stringify(rtpReport), effectiveFrom, q.createdBy, now],
      );
      await recordAction(c, now, q.createdBy, 'config_created', `${q.configKey}@${q.version}`, { configHash, gameVersion: q.gameVersion, platformRtpVersion: platform.version, effectiveFrom: effectiveFrom.toISOString() });
      return { ...toStored(row), replayed: false };
    });
  }

  /** The bounds that a round opened now is played under. Refuses a configuration that pays more or less than they allow. */
  async platformFor(db: Queryable, conf: LoadedConfig): Promise<PlatformRtp> {
    const platform = await this.platform.current(db);
    if (!platformReport(conf.game, conf.config, platform).ok) throw unavailable(`the RTP of ${conf.configKey}@${conf.version} is outside the bounds of the platform`, 'platform_rtp_bounds', false);
    return pinnedRtp(platform);
  }

  /** Changes the bounds of the platform. `outside`: configurations of open tables that they stop, because their RTP does not fit. */
  async setPlatformRtp(input: NewPlatformRtp): Promise<StoredPlatformRtp & { replayed: boolean; outside: string[] }> {
    const stored = await this.platform.set(input);
    const { rows } = await this.o.pool.query(`select distinct config_key from tables where status = 'open' order by config_key`);
    const now = await readTime(this.o.pool, this.o.now);
    const outside: string[] = [];
    for (const { config_key: key } of rows) {
      try { await this.platformFor(this.o.pool, await this.resolve(this.o.pool, key, now)); } catch (e) { if (toRgsError(e).detail.cause === 'platform_rtp_bounds') outside.push(key); }
    }
    return { ...stored, outside };
  }

  /** The version in force at a time. */
  async resolve(db: Queryable, configKey: string, now: Date): Promise<LoadedConfig> {
    const { rows: [r] } = await db.query('select version from game_configs where config_key = $1 and effective_from <= $2 order by version desc limit 1', [configKey, now]);
    if (!r) throw unavailable('no configuration is in force', 'no_configuration', false);
    return this.load(db, configKey, r.version);
  }

  /** Versions are immutable, so a loaded one is kept. `fresh` reads it again, for auditors. */
  async load(db: Queryable, configKey: string, version: number, fresh = false): Promise<LoadedConfig> {
    const key = `${configKey}@${version}`;
    const known = fresh ? undefined : this.cache.get(key);
    if (known) return known;
    const { rows: [r] } = await db.query('select * from game_configs where config_key = $1 and version = $2', [configKey, version]);
    if (!r) throw unavailable('unknown configuration', 'no_configuration', false);
    if (!this.o.games.has(r.game_id, r.game_version)) throw unavailable('this build does not have the game of the configuration', 'game_not_available', false);
    const game = this.o.games.get(r.game_id, r.game_version);
    let config: GameConfig<any> | undefined;
    try { config = parseGameConfig(game, r.config); } catch { /* reported below */ }
    if (!config || fingerprint(r.config) !== r.config_hash || fingerprint(config.json) !== r.config_hash) throw unavailable('a stored configuration is damaged', 'invalid_configuration', false);
    const loaded = { configKey, version, configHash: r.config_hash, game, config };
    if (!fresh) this.cache.set(key, loaded);
    return loaded;
  }

  /** Whether the game of a round can have further draws. A build that lacks the game does not know, and says so. */
  hasSecondStage(r: { game_id: string; game_version: string }): boolean {
    if (!this.o.games.has(r.game_id, r.game_version)) throw unavailable('this build does not have the game of the round', 'game_not_available', false);
    const game = this.o.games.get(r.game_id, r.game_version);
    return game.kind === 'shared-round' && game.bonus !== undefined;
  }

  /** The newest version, also one that is not in force yet, or null: what somebody has in mind who sets up a table now. */
  async newest(configKey: string): Promise<LoadedConfig | null> {
    const last = (await this.list(configKey)).at(-1);
    return last ? this.load(this.o.pool, configKey, last.version) : null;
  }

  async list(configKey: string): Promise<StoredConfig[]> {
    return (await this.o.pool.query('select * from game_configs where config_key = $1 order by version', [parseInput(z.string(), configKey)])).rows.map(toStored);
  }
}

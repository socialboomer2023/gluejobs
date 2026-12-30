import { z } from 'zod';
import type { Pool } from '@gp/db';
import { ErrorCode } from '@gp/contracts';
import { checkRtp, type AnyGame, type GameConfig, type RtpReport } from '@gp/game-sdk';
import type { Queryable } from '@gp/outbox';
import { parseInput, refuse } from './errors';
import { lockName, readTime, recordAction, transaction, type Clock } from './store';

const bps = z.number().int().min(0).max(10_000);
const NewBoundsSchema = z
  .object({ version: z.number().int().positive().max(1_000_000_000), rtpFloorBps: bps, rtpCeilingBps: bps, loosen: z.boolean().optional(), createdBy: z.string().min(1).max(100), reason: z.string().min(1).max(300) })
  .strict()
  .refine((b) => b.rtpFloorBps < b.rtpCeilingBps, 'rtpFloorBps must be below rtpCeilingBps');
export type NewPlatformRtp = z.input<typeof NewBoundsSchema>;

/** Both included, in hundredths of a percent. */
export interface PlatformRtp { version: number; rtpFloorBps: number; rtpCeilingBps: number }
export interface StoredPlatformRtp extends PlatformRtp { loosened: boolean; createdBy: string; reason: string; createdAt: Date }

const toStored = (r: any): StoredPlatformRtp => ({ version: r.version, rtpFloorBps: r.rtp_floor_bps, rtpCeilingBps: r.rtp_ceiling_bps, loosened: r.loosened, createdBy: r.created_by, reason: r.reason, createdAt: r.created_at });
export const pinnedRtp = ({ version, rtpFloorBps, rtpCeilingBps }: PlatformRtp): PlatformRtp => ({ version, rtpFloorBps, rtpCeilingBps });

/** The exact theoretical RTP of every bet type against the bounds of the platform. */
export const platformReport = (game: AnyGame, config: GameConfig, p: PlatformRtp): RtpReport => checkRtp(game, { ...config, rtpBounds: { minBps: p.rtpFloorBps, maxBps: p.rtpCeilingBps } });

/**
 * The RTP that a licence allows, for the whole platform. Game configurations have bounds of their own, but only within these. Which
 * values a licence asks for is data, never code.
 */
export class PlatformRtpBounds {
  constructor(private readonly o: { pool: Pool; now: Clock }) {}

  async current(db: Queryable): Promise<StoredPlatformRtp> { return toStored((await db.query('select * from platform_rtp_bounds order by version desc limit 1')).rows[0]); }
  async list(): Promise<StoredPlatformRtp[]> { return (await this.o.pool.query('select * from platform_rtp_bounds order by version')).rows.map(toStored); }

  /** Creates the next version, in force at once for new configurations and new rounds. Less strict bounds need `loosen: true`. */
  async set(input: NewPlatformRtp): Promise<StoredPlatformRtp & { replayed: boolean }> {
    const q = parseInput(NewBoundsSchema, input);
    return transaction(this.o.pool, async (c) => {
      await lockName(c, 'platform_rtp_bounds');
      const { rows: [same] } = await c.query('select * from platform_rtp_bounds where version = $1', [q.version]);
      if (same) {
        if (same.rtp_floor_bps !== q.rtpFloorBps || same.rtp_ceiling_bps !== q.rtpCeilingBps || same.reason !== q.reason) refuse(ErrorCode.IDEMPOTENCY_CONFLICT, 'this version exists with other content', { version: q.version });
        return { ...toStored(same), replayed: true };
      }
      const before = await this.current(c);
      if (q.version !== before.version + 1) refuse(ErrorCode.INVALID_STATE, 'not the next version', { expected: before.version + 1 });
      const loosened = q.rtpFloorBps < before.rtpFloorBps || q.rtpCeilingBps > before.rtpCeilingBps;
      if (loosened && q.loosen !== true) refuse(ErrorCode.VALIDATION, 'these bounds are less strict than those in force; ask for that with loosen', { reason: 'loosening' });
      const now = await readTime(c, this.o.now);
      const { rows: [row] } = await c.query(
        'insert into platform_rtp_bounds (version, rtp_floor_bps, rtp_ceiling_bps, loosened, created_by, reason, created_at) values ($1,$2,$3,$4,$5,$6,$7) returning *',
        [q.version, q.rtpFloorBps, q.rtpCeilingBps, loosened, q.createdBy, q.reason, now],
      );
      const values = ({ rtpFloorBps, rtpCeilingBps }: Omit<PlatformRtp, 'version'>) => ({ rtpFloorBps, rtpCeilingBps });
      await recordAction(c, now, q.createdBy, 'rtp_bounds_changed', `platform@${q.version}`, { reason: q.reason, loosened, from: values(before), to: values(q) });
      return { ...toStored(row), replayed: false };
    });
  }
}

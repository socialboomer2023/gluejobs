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
}

const toPlayer = (r: any): Player => ({ id: r.id, externalRef: r.external_ref, jurisdiction: r.jurisdiction, kycLevel: r.kyc_level, status: r.status });

/** Players who are not active must not be allowed to bet; the rules service reads this status. */
export class PlayerService {
  constructor(private readonly pool: Pool) {}

  async create(input: { jurisdiction: string; externalRef?: string; kycLevel?: number }): Promise<Player> {
    if (!/^[A-Z]{2}(-[A-Z0-9]{1,3})?$/.test(input.jurisdiction)) throw new PlatformError(ErrorCode.VALIDATION, 'jurisdiction must be an ISO 3166 code such as MT or US-NJ');
    const id = randomUUID();
    try {
      return await withTx(this.pool, async (c) => {
        const r = await c.query('insert into players (id, external_ref, jurisdiction, kyc_level) values ($1,$2,$3,$4) returning *', [id, input.externalRef ?? null, input.jurisdiction, input.kycLevel ?? 0]);
        await enqueue(c, 'player.created', id, { playerId: id, jurisdiction: input.jurisdiction });
        return toPlayer(r.rows[0]);
      });
    } catch (e: any) {
      if (e?.code === '23505') throw new PlatformError(ErrorCode.IDEMPOTENCY_CONFLICT, 'externalRef already registered', { externalRef: input.externalRef });
      throw e;
    }
  }

  async get(id: string): Promise<Player> {
    const r = await this.pool.query('select * from players where id::text = $1', [id]);
    if (!r.rowCount) throw new PlatformError(ErrorCode.NOT_FOUND, 'player not found');
    return toPlayer(r.rows[0]);
  }

  async setStatus(id: string, to: PlayerStatus, reason: string, actor: string): Promise<Player> {
    if (!PLAYER_STATUSES.includes(to)) throw new PlatformError(ErrorCode.VALIDATION, `invalid status ${to}`);
    if (!reason || !actor) throw new PlatformError(ErrorCode.VALIDATION, 'reason and actor are required');
    return withTx(this.pool, async (c) => {
      const cur = await c.query('select * from players where id::text = $1 for update', [id]);
      if (!cur.rowCount) throw new PlatformError(ErrorCode.NOT_FOUND, 'player not found');
      const from = cur.rows[0].status as PlayerStatus;
      if (from === to) return toPlayer(cur.rows[0]);
      const updated = await c.query('update players set status = $2, updated_at = now() where id::text = $1 returning *', [id, to]);
      await c.query('insert into player_status_history (player_id, from_status, to_status, reason, actor) values ($1,$2,$3,$4,$5)', [id, from, to, reason, actor]);
      await enqueue(c, 'player.status_changed', id, { playerId: id, from, to, reason, actor });
      return toPlayer(updated.rows[0]);
    });
  }

  async history(id: string): Promise<{ from: PlayerStatus; to: PlayerStatus; reason: string; actor: string }[]> {
    const r = await this.pool.query('select from_status, to_status, reason, actor from player_status_history where player_id::text = $1 order by id', [id]);
    return r.rows.map((x) => ({ from: x.from_status, to: x.to_status, reason: x.reason, actor: x.actor }));
  }
}

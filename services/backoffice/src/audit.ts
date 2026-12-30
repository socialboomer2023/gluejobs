import { createHash } from 'node:crypto';
import { canonicalJson } from '@gp/idempotency';
import { withClient, type Pool, type PoolClient } from '@gp/db';

/** Who does something, and from where. `id` null: nobody who is known. */
export interface Actor { id: string | null; name: string; address?: string | undefined; requestId?: string | undefined }
export interface AuditInput {
  action: string;
  target?: { type: string; id: string };
  before?: object | null;
  after?: object | null;
  /** Never passwords, codes, tokens or secrets. */
  detail?: object;
}
export interface AuditEntry {
  seq: number; at: string; actorId: string | null; actorName: string; action: string; targetType: string | null; targetId: string | null; address: string | null; requestId: string | null;
  before: unknown; after: unknown; detail: unknown; prevHash: string; hash: string;
}

export const AUDIT_GENESIS = '0'.repeat(64);
const plain = (v: unknown): unknown => (v === undefined || v === null ? null : JSON.parse(JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? x.toString() : x))));
const hashOf = (e: Omit<AuditEntry, 'hash'>): string => createHash('sha256').update(canonicalJson(e)).digest('hex');

const toEntry = (r: any): AuditEntry => ({
  seq: Number(r.seq), at: r.at.toISOString(), actorId: r.actor_id, actorName: r.actor_name, action: r.action, targetType: r.target_type, targetId: r.target_id, address: r.address, requestId: r.request_id,
  before: r.before, after: r.after, detail: r.detail, prevHash: r.prev_hash, hash: r.hash,
});

/**
 * Writes one entry in the transaction of the change that it describes. Do it last: it takes the lock of the chain, for which all others
 * wait until the transaction ends.
 */
export async function audit(c: Pick<PoolClient, 'query'>, now: Date, actor: Actor, input: AuditInput): Promise<void> {
  const { rows: [head] } = await c.query('select last_seq, last_hash from admin_audit_head for update');
  const e: Omit<AuditEntry, 'hash'> = {
    seq: Number(head.last_seq) + 1, at: now.toISOString(), actorId: actor.id, actorName: actor.name.slice(0, 100), action: input.action, targetType: input.target?.type ?? null, targetId: input.target?.id ?? null,
    address: actor.address ?? null, requestId: actor.requestId ?? null, before: plain(input.before), after: plain(input.after), detail: plain(input.detail ?? {}), prevHash: head.last_hash,
  };
  const hash = hashOf(e);
  const json = (v: unknown) => (v === null ? null : JSON.stringify(v));
  await c.query(
    `insert into admin_audit (seq, at, actor_id, actor_name, action, target_type, target_id, address, request_id, before, after, detail, prev_hash, hash) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11::jsonb,$12::jsonb,$13,$14)`,
    [e.seq, e.at, e.actorId, e.actorName, e.action, e.targetType, e.targetId, e.address, e.requestId, json(e.before), json(e.after), json(e.detail), e.prevHash, hash],
  );
  await c.query('update admin_audit_head set last_seq = $1, last_hash = $2', [e.seq, hash]);
}

export interface AuditQuery { limit: number; before?: number | undefined; actorId?: string | undefined; targetId?: string | undefined }
/** Newest first. */
export async function readAudit(pool: Pool, q: AuditQuery): Promise<{ entries: AuditEntry[]; next: number | null }> {
  const { rows } = await pool.query(
    'select * from admin_audit where ($1::bigint is null or seq < $1) and ($2::text is null or actor_id = $2) and ($3::text is null or target_id = $3) order by seq desc limit $4',
    [q.before ?? null, q.actorId ?? null, q.targetId ?? null, q.limit + 1],
  );
  const entries = rows.slice(0, q.limit).map(toEntry);
  return { entries, next: rows.length > q.limit ? entries.at(-1)!.seq : null };
}

export interface AuditCheck { ok: boolean; entries: number; brokenAt: number | null; headMatches: boolean }
/** Works the chain out again. Finds changed, removed and inserted entries, but not a chain that its owner has rewritten as a whole. */
export async function verifyAudit(pool: Pool): Promise<AuditCheck> {
  return withClient(pool, async (c, discard) => {
    try {
      await c.query('begin isolation level repeatable read read only');
      let prev = AUDIT_GENESIS;
      let seq = 0;
      let brokenAt: number | null = null;
      while (brokenAt === null) {
        const { rows } = await c.query('select * from admin_audit where seq > $1 order by seq limit 500', [seq]);
        for (const r of rows) {
          const { hash, ...e } = toEntry(r);
          if (e.seq !== seq + 1 || e.prevHash !== prev || hashOf(e) !== hash) { brokenAt = e.seq; break; }
          prev = hash;
          seq = e.seq;
        }
        if (rows.length < 500) break;
      }
      const { rows: [head] } = await c.query('select last_seq, last_hash from admin_audit_head');
      await c.query('commit');
      const headMatches = brokenAt === null && !!head && Number(head.last_seq) === seq && head.last_hash === prev;
      return { ok: headMatches, entries: seq, brokenAt, headMatches };
    } catch (e) {
      await c.query('rollback').catch(discard);
      throw e;
    }
  });
}

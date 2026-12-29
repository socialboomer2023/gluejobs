import type { Db, Rules } from './config';

/** TEST ONLY. A complete global configuration that allows everything a test does not forbid. The values mean nothing. */
export const GLOBAL_RULES = {
  jurisdictionAllowed: true,
  kycMinLevel: { bet: 0, deposit: 0 },
  currencyKinds: {
    real: { betAllowed: true, depositAllowed: true },
    sweeps: { betAllowed: true, depositAllowed: true },
    virtual: { betAllowed: true, depositAllowed: true },
  },
  session: { maxDurationMs: null, realityCheckIntervalMs: null, idleTimeoutMs: 1_800_000, minBreakMs: 1_800_000 },
} satisfies Rules;

/** TEST ONLY. A player as the consumer would have stored it. */
export async function seedPlayer(db: Db, playerId: string, o: { jurisdiction?: string | null; kycLevel?: number | null; status?: string; until?: Date | null } = {}): Promise<void> {
  await db.query(
    `insert into player_eligibility (player_id, jurisdiction, kyc_level, status, self_excluded_until) values ($1,$2,$3,$4,$5)
     on conflict (player_id) do update set jurisdiction = excluded.jurisdiction, kyc_level = excluded.kyc_level, status = excluded.status, self_excluded_until = excluded.self_excluded_until`,
    [playerId, o.jurisdiction === undefined ? 'MT' : o.jurisdiction, o.kycLevel === undefined ? 0 : o.kycLevel, o.status ?? 'active', o.until ?? null],
  );
}

/** TEST ONLY. Lets the service answer checks without the comparison that `openForService` makes. */
export const forceServing = (db: Db, serving = true): Promise<unknown> => db.query(`update service_state set serving = $1, reason = 'test'`, [serving]);

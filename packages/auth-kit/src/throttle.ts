import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { MigrationSource, Pool } from '@gp/db';
import { ErrorCode, PlatformError } from '@gp/contracts';
import type { DbClock } from './clock';

export const authMigrations: MigrationSource = { name: 'auth', dir: fileURLToPath(new URL('../migrations', import.meta.url)) };

export interface ThrottleKey {
  /** Such as `account` or `address`. */
  scope: string;
  key: string;
  /** Attempts before the first wait. */
  free: number;
  /** The first wait. It doubles with every further attempt, up to `maxMs`. */
  baseMs: number;
  maxMs: number;
  /** Without an attempt for this long, counting starts again. */
  forgetMs: number;
}

const hashOf = (k: Pick<ThrottleKey, 'scope' | 'key'>): string => createHash('sha256').update(`${k.scope}\0${k.key}`).digest('hex');

/**
 * Slows down guessing. An attempt is counted before anything is compared, in one statement under the lock of its row, so that
 * attempts at the same time are counted like attempts one after the other. Counts names that do not exist as well.
 */
export class Throttle {
  constructor(private readonly pool: Pool, private readonly clock: DbClock) {}

  /** Counts one attempt for every key. Throws RATE_LIMITED if one of them has to wait. */
  async attempt(keys: ThrottleKey[]): Promise<void> {
    const now = await this.clock.now(this.pool);
    for (const k of keys) {
      const { rowCount } = await this.pool.query(
        `insert into auth_throttle as t (scope, key_hash, failures, last_at, blocked_until) values ($1, $2, 1, $3, case when $4 <= 1 then $3::timestamptz + $5 * interval '1 ms' end)
         on conflict (scope, key_hash) do update set
           failures = case when t.last_at < $3::timestamptz - $7 * interval '1 ms' then 1 else t.failures + 1 end, last_at = $3,
           blocked_until = case when t.last_at >= $3::timestamptz - $7 * interval '1 ms' and t.failures + 1 >= $4 then $3::timestamptz + least($5 * power(2, least(t.failures + 1 - $4, 30)), $6) * interval '1 ms' end
         where t.blocked_until is null or t.blocked_until <= $3
         returning 1`,
        [k.scope, hashOf(k), now, k.free, k.baseMs, k.maxMs, k.forgetMs],
      );
      if (!rowCount) {
        const { rows: [r] } = await this.pool.query('select blocked_until from auth_throttle where scope = $1 and key_hash = $2', [k.scope, hashOf(k)]);
        const wait = r?.blocked_until ? r.blocked_until.getTime() - now.getTime() : 1_000;
        throw new PlatformError(ErrorCode.RATE_LIMITED, 'too many attempts, try again later', { retryAfterMs: Math.max(1_000, wait) });
      }
    }
  }

  /**
   * After a success. `clear`: forgotten. `giveBack`: this one attempt did not fail, but those before it did. Else whoever has an
   * account of their own could use it to guess others from the same address without end.
   */
  async succeeded(clear: ThrottleKey[], giveBack: ThrottleKey[] = []): Promise<void> {
    for (const k of clear) await this.pool.query('delete from auth_throttle where scope = $1 and key_hash = $2', [k.scope, hashOf(k)]);
    for (const k of giveBack) {
      await this.pool.query('update auth_throttle set failures = greatest(failures - 1, 0), blocked_until = case when failures - 1 >= $3 then blocked_until end where scope = $1 and key_hash = $2', [k.scope, hashOf(k), k.free]);
    }
  }

  /** Removes what is older than `ageMs`. */
  async prune(ageMs: number): Promise<number> {
    const now = await this.clock.now(this.pool);
    return (await this.pool.query('delete from auth_throttle where last_at < $1', [new Date(now.getTime() - ageMs)])).rowCount ?? 0;
  }
}

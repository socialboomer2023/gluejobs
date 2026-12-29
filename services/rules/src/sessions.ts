import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from '@gp/db';
import { ErrorCode, PlatformError } from '@gp/contracts';
import { scopeKeysFor, type ConfigStore, type Db, type EffectiveRules } from './config';
import type { Guard } from './errors';
import { databaseTime, readEligibility, readTime, transaction, type Clock } from './store';

interface Session {
  id: string;
  startedAt: Date;
  /** Start of the play time that counts: that of an earlier session if the break since then was too short. */
  countedFrom: Date;
  lastSeenAt: Date;
  ackedAt: Date | null;
  endedAt: Date | null;
}

export interface SessionView {
  id: string;
  playerId: string;
  startedAt: string;
  countedFrom: string;
  endedAt: string | null;
  playedMs: number;
  realityCheckDue: boolean;
}

type SessionRules = EffectiveRules['session'];
const toSession = (r: any): Session => ({ id: r.id, startedAt: r.started_at, countedFrom: r.counted_from, lastSeenAt: r.last_seen_at, ackedAt: r.reality_check_acked_at, endedAt: r.ended_at });

const isIdle = (s: Session, now: Date, rules: SessionRules): boolean => now.getTime() - s.lastSeenAt.getTime() >= rules.idleTimeoutMs;

/** The session a bet at `now` belongs to: the running one, or a new one that goes on with the play time if the break was too short. */
function sessionAt(last: Session | null, now: Date, rules: SessionRules): Session {
  if (last && !last.endedAt && !isIdle(last, now, rules)) return last;
  const continues = last !== null && now.getTime() - last.lastSeenAt.getTime() < rules.minBreakMs;
  return { id: randomUUID(), startedAt: now, countedFrom: continues ? last.countedFrom : now, lastSeenAt: now, ackedAt: continues ? last.ackedAt : null, endedAt: null };
}

const playedMs = (s: Session, now: Date): number => now.getTime() - s.countedFrom.getTime();
const checkDue = (s: Session, now: Date, rules: SessionRules): boolean =>
  rules.realityCheckIntervalMs !== null && now.getTime() - Math.max(s.countedFrom.getTime(), s.ackedAt?.getTime() ?? 0) >= rules.realityCheckIntervalMs;

const readLast = async (c: Db, playerId: string): Promise<Session | null> => {
  const { rows } = await c.query('select * from sessions where player_id = $1 order by (ended_at is null) desc, last_seen_at desc, started_at desc limit 1', [playerId]);
  return rows[0] ? toSession(rows[0]) : null;
};

export interface PlaySession {
  playedMs: number;
  realityCheckDue: boolean;
  /** Records the bet as activity. Not called for a refused bet: only then can a player at the time limit take the break. */
  touch(): Promise<void>;
}

/** The session for a bet. The caller holds the lock on the player's eligibility row, so nobody else changes the sessions meanwhile. */
export async function playSession(c: PoolClient, playerId: string, now: Date, rules: SessionRules): Promise<PlaySession> {
  const last = await readLast(c, playerId);
  const session = sessionAt(last, now, rules);
  return {
    playedMs: playedMs(session, now),
    realityCheckDue: checkDue(session, now, rules),
    touch: () => save(c, playerId, last, session, now),
  };
}

async function save(c: PoolClient, playerId: string, last: Session | null, session: Session, now: Date): Promise<void> {
  if (session === last) {
    await c.query('update sessions set last_seen_at = greatest(last_seen_at, $2) where id = $1', [session.id, now]);
    return;
  }
  if (last && !last.endedAt) await c.query(`update sessions set ended_at = $2, end_reason = 'idle' where id = $1`, [last.id, now]);
  await c.query('insert into sessions (id, player_id, started_at, counted_from, last_seen_at, reality_check_acked_at) values ($1,$2,$3,$4,$5,$6)', [session.id, playerId, session.startedAt, session.countedFrom, now, session.ackedAt]);
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const notFound = () => new PlatformError(ErrorCode.NOT_FOUND, 'unknown session', { resource: 'session' });

export interface SessionsOptions { pool: Pool; configs: ConfigStore; guard: Guard; /** Only for tests. Default: the time of the database. */ now?: Clock }

/** Sessions as the client sees them. A player has at most one, over all devices and currencies. */
export class Sessions {
  private readonly now: Clock;
  constructor(private readonly o: SessionsOptions) { this.now = o.now ?? databaseTime; }

  private async rulesFor(c: Db, playerId: string, now: Date, lock: '' | 'for update'): Promise<SessionRules> {
    const { jurisdiction } = await readEligibility(c, playerId, lock);
    const keys = scopeKeysFor({ jurisdiction, currency: '', playerId }).filter((k) => k.scope !== 'currency'); // sessions do not depend on it
    return (await this.o.configs.resolve(c, keys, now)).rules.session;
  }

  private view(playerId: string, s: Session, now: Date, rules: SessionRules): SessionView {
    return {
      id: s.id, playerId, startedAt: s.startedAt.toISOString(), countedFrom: s.countedFrom.toISOString(), endedAt: s.endedAt?.toISOString() ?? null,
      playedMs: playedMs(s, s.endedAt ?? now), realityCheckDue: !s.endedAt && checkDue(s, now, rules),
    };
  }

  /** Starts a session or returns the running one. Neither starting again nor ending first resets the play time without a real break. */
  start(playerId: string): Promise<SessionView & { resumed: boolean }> {
    return this.o.guard.run('startSession', () => transaction(this.o.pool, async (c) => {
      const lockedRules = await this.rulesFor(c, playerId, await readTime(c, this.now), 'for update');
      const now = await readTime(c, this.now); // after the wait for the lock
      const last = await readLast(c, playerId);
      const session = sessionAt(last, now, lockedRules);
      if (session !== last) await save(c, playerId, last, session, now);
      return { ...this.view(playerId, session, now, lockedRules), resumed: session === last };
    }));
  }

  /** The running session, or null. */
  current(playerId: string): Promise<SessionView | null> {
    return this.o.guard.run('currentSession', async () => {
      const now = await readTime(this.o.pool, this.now);
      const rules = await this.rulesFor(this.o.pool, playerId, now, '');
      const last = await readLast(this.o.pool, playerId);
      return last && !last.endedAt && !isIdle(last, now, rules) ? this.view(playerId, last, now, rules) : null;
    });
  }

  /** The player has seen the reality check. The next one is due an interval from now. */
  acknowledge(id: string): Promise<SessionView> {
    return this.change('acknowledgeRealityCheck', id, async (c, s, now) => {
      if (s.endedAt) throw new PlatformError(ErrorCode.INVALID_STATE, 'the session has ended', { state: 'ENDED' });
      await c.query('update sessions set reality_check_acked_at = greatest(reality_check_acked_at, $2) where id = $1', [id, now]);
    });
  }

  /** Repeating it changes nothing. */
  end(id: string): Promise<SessionView> {
    return this.change('endSession', id, async (c, s, now) => {
      if (!s.endedAt) await c.query(`update sessions set ended_at = $2, end_reason = 'player' where id = $1`, [id, now]);
    });
  }

  private change(operation: string, id: string, fn: (c: PoolClient, s: Session, now: Date) => Promise<void>): Promise<SessionView> {
    return this.o.guard.run(operation, async () => {
      if (!UUID_RE.test(id)) throw notFound();
      return transaction(this.o.pool, async (c) => {
        const { rows: [owner] } = await c.query('select player_id from sessions where id = $1', [id]);
        if (!owner) throw notFound();
        const rules = await this.rulesFor(c, owner.player_id, await readTime(c, this.now), 'for update');
        const now = await readTime(c, this.now);
        const read = async () => toSession((await c.query('select * from sessions where id = $1', [id])).rows[0]);
        await fn(c, await read(), now);
        return this.view(owner.player_id, await read(), now, rules);
      });
    });
  }
}

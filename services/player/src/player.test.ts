import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '@gp/db';
import { drain, outboxMigrations } from '@gp/outbox';
import { ErrorCode, envelopeOf, parseEvent } from '@gp/contracts';
import { buildPlayerApp } from './app';
import { playerMigrations } from './migrations';
import { PlayerService } from './player';

let db: TestDatabase;
let players: PlayerService;
let clock = new Date('2030-01-01T00:00:00Z');
const H = 3600_000;
const at = (h: number) => new Date(clock.getTime() + h * H);
beforeAll(async () => { db = await createTestDatabase('player', [outboxMigrations, playerMigrations]); players = new PlayerService(db.pool, { now: () => clock }); });
beforeEach(() => { clock = new Date('2030-01-01T00:00:00Z'); });
afterAll(async () => { await db.drop(); });

describe('PlayerService', () => {
  it('creates active players and rejects bad jurisdictions and duplicate external refs', async () => {
    const p = await players.create({ jurisdiction: 'MT', externalRef: 'ext-1' });
    expect(p).toMatchObject({ status: 'active', kycLevel: 0, jurisdiction: 'MT' });
    await expect(players.create({ jurisdiction: 'malta' })).rejects.toMatchObject({ code: ErrorCode.VALIDATION });
    await expect(players.create({ jurisdiction: 'MT', externalRef: 'ext-1' })).rejects.toMatchObject({ code: ErrorCode.IDEMPOTENCY_CONFLICT });
  });

  it('records every status change with reason and actor, and emits an event', async () => {
    const p = await players.create({ jurisdiction: 'US-NJ' });
    await players.setStatus(p.id, 'self_excluded', 'player request', 'player', { until: new Date('2030-01-03T00:00:00Z') });
    clock = at(49);
    await players.setStatus(p.id, 'active', 'cool-off ended, verified by support', 'agent-7');
    expect((await players.get(p.id)).status).toBe('active');
    expect(await players.history(p.id)).toEqual([
      { from: 'active', to: 'self_excluded', reason: 'player request', actor: 'player' },
      { from: 'self_excluded', to: 'active', reason: 'cool-off ended, verified by support', actor: 'agent-7' },
    ]);
    const events = await db.pool.query("select topic from outbox where msg_key = $1 order by id", [p.id]);
    expect(events.rows.map((r) => r.topic)).toEqual(['player.created', 'player.status_changed', 'player.status_changed']);
    const payloads = await db.pool.query("select payload from outbox where msg_key = $1 and topic = 'player.status_changed' order by id", [p.id]);
    expect(payloads.rows[0].payload).toMatchObject({ from: 'active', to: 'self_excluded', reason: 'player request', actor: 'player', selfExcludedUntil: '2030-01-03T00:00:00.000Z' });
  });

  it('requires a reason and actor, and reports unknown players', async () => {
    const p = await players.create({ jurisdiction: 'MT' });
    await expect(players.setStatus(p.id, 'blocked', '', 'x')).rejects.toMatchObject({ code: ErrorCode.VALIDATION });
    await expect(players.get('00000000-0000-0000-0000-000000000000')).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
  });

  it('serves the API', async () => {
    const app = buildPlayerApp(players);
    const created = await app.inject({ method: 'POST', url: '/v1/players', payload: { jurisdiction: 'GB' } });
    expect(created.statusCode).toBe(201);
    const id = created.json().id;
    const changed = await app.inject({ method: 'PUT', url: `/v1/players/${id}/status`, payload: { status: 'suspended', reason: 'review', actor: 'ops' } });
    expect(changed.json().status).toBe('suspended');
    expect((await app.inject({ method: 'PUT', url: `/v1/players/${id}/status`, payload: { status: 'bogus', reason: 'r', actor: 'a' } })).statusCode).toBe(400);
    await app.close();
  });

  it('reports NOT_FOUND for unknown and malformed ids on setStatus', async () => {
    await expect(players.setStatus('00000000-0000-0000-0000-000000000000', 'blocked', 'r', 'a')).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
    await expect(players.setStatus('not-a-uuid', 'blocked', 'r', 'a')).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
  });

  it('serialises concurrent status changes without losing history', async () => {
    const p = await players.create({ jurisdiction: 'MT' });
    await Promise.all([
      players.setStatus(p.id, 'suspended', 'r1', 'a1'),
      players.setStatus(p.id, 'blocked', 'r2', 'a2'),
    ]);
    const h = await players.history(p.id);
    expect(h).toHaveLength(2);
    expect(h[0].from).toBe('active');
    expect(h[1].from).toBe(h[0].to);
    expect((await players.get(p.id)).status).toBe(h[1].to);
    const ev = await db.pool.query("select payload from outbox where msg_key = $1 and topic = 'player.status_changed' order by id", [p.id]);
    expect(ev.rows).toHaveLength(2);
    expect(ev.rows[0].payload).toMatchObject({ from: 'active', to: h[0].to });
    expect(ev.rows[1].payload).toMatchObject({ from: h[0].to, to: h[1].to });
  });

  it('returns typed errors over HTTP', async () => {
    const app = buildPlayerApp(players);
    const bad = await app.inject({ method: 'POST', url: '/v1/players', headers: { 'content-type': 'application/json' }, payload: '{not json' });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.code).toBe('VALIDATION');
    const nf = await app.inject({ method: 'GET', url: '/v1/players/00000000-0000-0000-0000-000000000000' });
    expect(nf.statusCode).toBe(404);
    expect(nf.json().error.code).toBe('NOT_FOUND');
    await app.close();
  });

  it('forwards app options, so unexpected errors reach an injected logger', async () => {
    const lines: string[] = [];
    const broken = buildPlayerApp({ get: async () => { throw new Error('db is down'); } } as unknown as PlayerService, { logger: { level: 'error', stream: { write: (l: string) => { lines.push(l); } } } });
    try {
      const res = await broken.inject({ method: 'GET', url: '/v1/players/x' });
      expect(res.statusCode).toBe(500);
      expect(res.body).not.toContain('db is down');
      expect(lines.join('')).toContain('db is down');
    } finally { await broken.close(); }
  });

  const count = async (id: string) => ({
    h: (await db.pool.query('select count(*)::int n from player_status_history where player_id = $1', [id])).rows[0].n,
    e: (await db.pool.query("select count(*)::int n from outbox where msg_key = $1 and topic = 'player.status_changed'", [id])).rows[0].n,
  });

  it('treats same-status changes as no-ops', async () => {
    const p = await players.create({ jurisdiction: 'MT' });
    await players.setStatus(p.id, 'active', 'r', 'a');
    expect(await count(p.id)).toEqual({ h: 0, e: 0 });
  });

  it('allows several players with null externalRef', async () => {
    await players.create({ jurisdiction: 'MT' });
    await expect(players.create({ jurisdiction: 'MT' })).resolves.toMatchObject({ externalRef: null });
  });

  it('validates reason, actor, kycLevel and externalRef', async () => {
    const p = await players.create({ jurisdiction: 'MT' });
    const v = { code: ErrorCode.VALIDATION };
    await expect(players.setStatus(p.id, 'blocked', '   ', 'a')).rejects.toMatchObject(v);
    await expect(players.setStatus(p.id, 'blocked', 'x'.repeat(301), 'a')).rejects.toMatchObject(v);
    await expect(players.setStatus(p.id, 'blocked', 'r', '  ')).rejects.toMatchObject(v);
    await expect(players.setStatus(p.id, 'blocked', 'r', 'a'.repeat(101))).rejects.toMatchObject(v);
    await expect(players.create({ jurisdiction: 'MT', kycLevel: 6 })).rejects.toMatchObject(v);
    await expect(players.create({ jurisdiction: 'MT', kycLevel: -1 })).rejects.toMatchObject(v);
    await expect(players.create({ jurisdiction: 'MT', kycLevel: 1.5 })).rejects.toMatchObject(v);
    await expect(players.create({ jurisdiction: 'MT', externalRef: '  ' })).rejects.toMatchObject(v);
    await expect(players.create({ jurisdiction: 'MT', externalRef: 'x'.repeat(101) })).rejects.toMatchObject(v);
    await expect(players.create({ jurisdiction: 'MT', kycLevel: 5 })).resolves.toMatchObject({ kycLevel: 5 });
  });

  describe('self-exclusion', () => {
    const rule = (rule: string) => ({ code: ErrorCode.RULE_VIOLATION, detail: expect.objectContaining({ rule }) });

    it('rejects an exclusion shorter than the minimum period, or without until', async () => {
      const p = await players.create({ jurisdiction: 'MT' });
      await expect(players.setStatus(p.id, 'self_excluded', 'r', 'a', { until: at(1) })).rejects.toMatchObject(rule('self_exclusion_minimum_period'));
      await expect(players.setStatus(p.id, 'self_excluded', 'r', 'a')).rejects.toMatchObject(rule('self_exclusion_minimum_period'));
      expect(await count(p.id)).toEqual({ h: 0, e: 0 });
      expect((await players.get(p.id)).status).toBe('active');
    });

    it('honours a configured minimum period', async () => {
      const strict = new PlayerService(db.pool, { now: () => clock, minSelfExclusionMs: 1000 * H });
      const p = await strict.create({ jurisdiction: 'MT' });
      await expect(strict.setStatus(p.id, 'self_excluded', 'r', 'a', { until: at(48) })).rejects.toMatchObject(rule('self_exclusion_minimum_period'));
    });

    it('cannot be lifted early, nor laundered through blocked/suspended', async () => {
      const p = await players.create({ jurisdiction: 'MT' });
      const until = at(48);
      const ex = await players.setStatus(p.id, 'self_excluded', 'r', 'player', { until });
      expect(ex.selfExcludedUntil).toBe(until.toISOString());
      await expect(players.setStatus(p.id, 'active', 'r', 'a')).rejects.toMatchObject(rule('self_exclusion_active'));
      await expect(players.setStatus(p.id, 'active', 'r', 'a', { until: at(100) })).rejects.toMatchObject(rule('self_exclusion_active'));
      expect(await count(p.id)).toEqual({ h: 1, e: 1 });
      const blocked = await players.setStatus(p.id, 'blocked', 'fraud', 'ops');
      expect(blocked.status).toBe('blocked');
      expect(blocked.selfExcludedUntil).toBe(until.toISOString());
      await expect(players.setStatus(p.id, 'active', 'r', 'a')).rejects.toMatchObject(rule('self_exclusion_active'));
      const susp = await players.setStatus(p.id, 'suspended', 'r', 'ops');
      expect(susp.selfExcludedUntil).toBe(until.toISOString());
      await expect(players.setStatus(p.id, 'active', 'r', 'a')).rejects.toMatchObject(rule('self_exclusion_active'));
      clock = at(49);
      const back = await players.setStatus(p.id, 'active', 'cool-off over', 'a');
      expect(back).toMatchObject({ status: 'active', selfExcludedUntil: null });
      expect((await players.get(p.id)).selfExcludedUntil).toBeNull();
    });

    it('only ever extends an exclusion, and allows excluding a blocked player', async () => {
      const p = await players.create({ jurisdiction: 'MT' });
      await players.setStatus(p.id, 'blocked', 'r', 'ops');
      const long = at(100);
      await players.setStatus(p.id, 'self_excluded', 'r', 'player', { until: long });
      await players.setStatus(p.id, 'blocked', 'r', 'ops');
      const again = await players.setStatus(p.id, 'self_excluded', 'r', 'player', { until: at(30) });
      expect(again.selfExcludedUntil).toBe(long.toISOString());
      const ext = await players.setStatus(p.id, 'blocked', 'r', 'ops');
      expect(ext.selfExcludedUntil).toBe(long.toISOString());
      const later = at(200);
      expect((await players.setStatus(p.id, 'self_excluded', 'r', 'player', { until: later })).selfExcludedUntil).toBe(later.toISOString());
    });

    it('extends a running exclusion on a same-status call with a later until, whatever the remaining time', async () => {
      const p = await players.create({ jurisdiction: 'MT' });
      await players.setStatus(p.id, 'self_excluded', 'first', 'player', { until: at(48) });
      const extended = await players.setStatus(p.id, 'self_excluded', 'longer please', 'agent-7', { until: at(100) });
      expect(extended).toMatchObject({ status: 'self_excluded', selfExcludedUntil: at(100).toISOString() });
      expect((await players.history(p.id))[1]).toEqual({ from: 'self_excluded', to: 'self_excluded', reason: 'longer please', actor: 'agent-7' });
      const ev = await db.pool.query("select payload from outbox where msg_key = $1 and topic = 'player.status_changed' order by id desc limit 1", [p.id]);
      expect(ev.rows[0].payload).toEqual({ playerId: p.id, from: 'self_excluded', to: 'self_excluded', reason: 'longer please', actor: 'agent-7', selfExcludedUntil: at(100).toISOString() });

      for (const until of [at(100), at(50), undefined]) { // equal, earlier, absent: no-op
        expect((await players.setStatus(p.id, 'self_excluded', 'r', 'a', { until })).selfExcludedUntil).toBe(at(100).toISOString());
      }
      expect(await count(p.id)).toEqual({ h: 2, e: 2 });

      const slightlyLater = at(101);
      clock = at(99); // 1h left: adding 1h is shorter than the minimum period from now, but still protects the player for longer
      expect((await players.setStatus(p.id, 'self_excluded', 'r', 'player', { until: slightlyLater })).selfExcludedUntil).toBe(slightlyLater.toISOString());
      await expect(players.setStatus(p.id, 'active', 'r', 'a')).rejects.toMatchObject(rule('self_exclusion_active'));
    });

    it('treats a later until after the exclusion ended as a new exclusion with the minimum period', async () => {
      const p = await players.create({ jurisdiction: 'MT' });
      await players.setStatus(p.id, 'self_excluded', 'r', 'player', { until: at(48) });
      clock = at(49);
      await expect(players.setStatus(p.id, 'self_excluded', 'r', 'player', { until: at(1) })).rejects.toMatchObject(rule('self_exclusion_minimum_period'));
      const until = at(30);
      expect((await players.setStatus(p.id, 'self_excluded', 'r', 'player', { until })).selfExcludedUntil).toBe(until.toISOString());
    });

    it('re-excluding with an existing marker needs no until', async () => {
      const p = await players.create({ jurisdiction: 'MT' });
      await players.setStatus(p.id, 'self_excluded', 'r', 'player', { until: at(48) });
      await players.setStatus(p.id, 'blocked', 'r', 'ops');
      clock = at(47);
      // marker still in future but less than the minimum remaining: marker alone does not satisfy the minimum
      await expect(players.setStatus(p.id, 'self_excluded', 'r', 'player')).rejects.toMatchObject(rule('self_exclusion_minimum_period'));
    });

    it('is enforced over HTTP', async () => {
      const app = buildPlayerApp(players);
      const id = (await app.inject({ method: 'POST', url: '/v1/players', payload: { jurisdiction: 'GB' } })).json().id;
      const put = (payload: object) => app.inject({ method: 'PUT', url: `/v1/players/${id}/status`, payload });
      const short = await put({ status: 'self_excluded', reason: 'r', actor: 'a', until: at(1).toISOString() });
      expect(short.statusCode).toBe(403);
      expect(short.json().error.code).toBe('RULE_VIOLATION');
      expect(short.json().error.detail.rule).toBe('self_exclusion_minimum_period');
      expect((await put({ status: 'self_excluded', reason: 'r', actor: 'a', until: 'garbage' })).statusCode).toBe(400);
      const ok = await put({ status: 'self_excluded', reason: 'r', actor: 'a', until: at(48).toISOString() });
      expect(ok.statusCode).toBe(200);
      expect(ok.json().selfExcludedUntil).toBe(at(48).toISOString());
      const early = await put({ status: 'active', reason: 'r', actor: 'a' });
      expect(early.statusCode).toBe(403);
      expect(early.json().error.detail.rule).toBe('self_exclusion_active');
      await app.close();
    });

    it('keeps status history append-only and constrained at the database', async () => {
      const p = await players.create({ jurisdiction: 'MT' });
      await players.setStatus(p.id, 'blocked', 'r', 'a');
      await expect(db.pool.query('update player_status_history set reason = $2 where player_id = $1', [p.id, 'x'])).rejects.toMatchObject({ code: '55000' });
      await expect(db.pool.query('delete from player_status_history where player_id = $1', [p.id])).rejects.toMatchObject({ code: '55000' });
      await expect(db.pool.query("insert into player_status_history (player_id, from_status, to_status, reason, actor) values ($1,'active','bogus','r','a')", [p.id])).rejects.toMatchObject({ code: '23514' });
      await expect(db.pool.query('update players set kyc_level = 9 where id = $1', [p.id])).rejects.toMatchObject({ code: '23514' });
    });
  });
});

describe('player events', () => {
  it('keeps one key per player, however the caller writes the id', async () => {
    const p = await players.create({ jurisdiction: 'MT' });
    await players.setStatus(p.id.toUpperCase(), 'blocked', 'fraud review', 'agent-1');
    const { rows } = await db.pool.query("select msg_key, partition_key, payload->>'playerId' as player from outbox where payload->>'playerId' ilike $1 order by id", [p.id]);
    expect(rows).toEqual([{ msg_key: p.id, partition_key: p.id, player: p.id }, { msg_key: p.id, partition_key: p.id, player: p.id }]);
  });

  it('every event this file has caused satisfies its contract', async () => {
    const names = new Set<string>();
    while (await drain(db.pool, {
      publish: async (m) => {
        const r = parseEvent(JSON.stringify(envelopeOf('player', m)));
        expect(r).toMatchObject({ ok: true });
        if (r.ok) names.add(r.name);
      },
    }));
    expect([...names].sort()).toEqual(['player.created@1', 'player.status_changed@1']);
  });
});

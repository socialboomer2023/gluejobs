import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '@gp/db';
import { outboxMigrations } from '@gp/outbox';
import { ErrorCode } from '@gp/contracts';
import { buildPlayerApp } from './app';
import { playerMigrations } from './migrations';
import { PlayerService } from './player';

let db: TestDatabase;
let players: PlayerService;
beforeAll(async () => { db = await createTestDatabase('player', [outboxMigrations, playerMigrations]); players = new PlayerService(db.pool); });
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
    await players.setStatus(p.id, 'self_excluded', 'player request', 'player');
    await players.setStatus(p.id, 'active', 'cool-off ended, verified by support', 'agent-7');
    expect((await players.get(p.id)).status).toBe('active');
    expect(await players.history(p.id)).toEqual([
      { from: 'active', to: 'self_excluded', reason: 'player request', actor: 'player' },
      { from: 'self_excluded', to: 'active', reason: 'cool-off ended, verified by support', actor: 'agent-7' },
    ]);
    const events = await db.pool.query("select topic from outbox where msg_key = $1 order by id", [p.id]);
    expect(events.rows.map((r) => r.topic)).toEqual(['player.created', 'player.status_changed', 'player.status_changed']);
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
});

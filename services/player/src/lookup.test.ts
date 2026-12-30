import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '@gp/db';
import type { FastifyInstance } from '@gp/http-kit';
import { outboxMigrations } from '@gp/outbox';
import { buildPlayerApp } from './app';
import { playerMigrations } from './migrations';
import { PlayerService } from './player';

let db: TestDatabase;
let app: FastifyInstance;
let players: PlayerService;
const DAY = 86_400_000;
beforeAll(async () => { db = await createTestDatabase('player_lookup', [outboxMigrations, playerMigrations]); players = new PlayerService(db.pool); app = buildPlayerApp(players); });
afterAll(async () => { await app.close(); await db.drop(); });

describe('finding a player by the external reference', () => {
  it('finds exactly that one', async () => {
    const p = await players.create({ jurisdiction: 'MT', externalRef: 'account-1' });
    expect((await app.inject('/v1/players?externalRef=account-1')).json()).toEqual({ player: p });
    expect((await app.inject('/v1/players?externalRef=account-2')).json()).toEqual({ player: null });
  });
  it.each(['', '?externalRef=', '?externalRef=a&externalRef=b', '?externalRef=a&other=1'])('refuses "%s"', async (q) => { expect((await app.inject(`/v1/players${q}`)).statusCode).toBe(400); });
});

describe('self-exclusion by the player', () => {
  const exclude = async (id: string, payload: object) => { const r = await app.inject({ method: 'POST', url: `/v1/players/${id}/self-exclusion`, payload }); return { status: r.statusCode, body: r.json() }; };
  it('excludes, in the name of the player, and only ever extends', async () => {
    const { id } = await players.create({ jurisdiction: 'MT' });
    const until = new Date(Date.now() + 30 * DAY).toISOString();
    expect(await exclude(id, { until })).toMatchObject({ status: 200, body: { status: 'self_excluded', selfExcludedUntil: until } });
    expect((await exclude(id, { until: new Date(Date.now() + 2 * DAY).toISOString() })).body.selfExcludedUntil).toBe(until);
    expect(await players.history(id)).toEqual([{ from: 'active', to: 'self_excluded', reason: 'player request', actor: `player:${id}` }]);
  });
  it('is not a way out of a block, and takes nothing else', async () => {
    const { id } = await players.create({ jurisdiction: 'MT' });
    await players.setStatus(id, 'blocked', 'fraud', 'ops');
    const until = new Date(Date.now() + 30 * DAY).toISOString();
    expect(await exclude(id, { until })).toMatchObject({ status: 409, body: { error: { code: 'INVALID_STATE' } } });
    expect((await players.get(id)).status).toBe('blocked');
    for (const extra of [{ status: 'active' }, { actor: 'x' }, { reason: 'x' }]) expect((await exclude(id, { until, ...extra })).status).toBe(400);
    expect((await exclude(id, {})).status).toBe(400);
  });
});

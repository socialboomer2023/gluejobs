import { z } from 'zod';
import { AmountString, isIsoInstant } from '@gp/contracts';
import { createApp, type CreateAppOptions, type FastifyInstance } from '@gp/http-kit';
import type { NewGameConfig } from './configs';
import type { NewPlatformRtp } from './platform';
import type { RgsService } from './service';
import type { NewTable, TableUpdate } from './tables';

// The operations check values; what is checked here is the shape: nothing missing, nothing unknown, amounts as decimal strings.
const text = z.string().max(1000);
const amount = AmountString.refine((s) => /^[1-9]/.test(s), 'amount must be positive').transform((s) => BigInt(s));
const instant = z.string().refine(isIsoInstant, 'must be a UTC instant such as 2026-01-31T00:00:00.000Z').transform((v) => new Date(v));
const digits = z.string().regex(/^\d{1,9}$/).transform(Number);

const BetBody = z.object({ playerId: text, betKey: text, currency: text, amount, selection: z.unknown().refine((v) => v !== undefined, 'required') }).strict();
const PlayBody = z.object({ playerId: text, clientSeed: text }).strict();
const ActionBody = z.object({ playerId: text, seat: z.number(), turn: z.number(), action: text, actionId: text }).strict();
const InstantBody = z.object({ playerId: text, roundKey: text, tableId: text }).strict();
const VoidBody = z.object({ actor: text, reason: text }).strict();
const ConfigBody = z.object({ configKey: text, version: z.number(), gameId: text, gameVersion: text, config: z.record(z.unknown()), effectiveFrom: instant.optional(), createdBy: text }).strict();
const BoundsBody = z.object({ version: z.number(), rtpFloorBps: z.number(), rtpCeilingBps: z.number(), loosen: z.boolean().optional(), createdBy: text, reason: text }).strict();
const TableBody = z.record(z.unknown());
const HistoryQuery = z.object({ limit: digits.optional(), cursor: text.optional() }).strict();
/** The round that the rules are asked for, and who asks. */
const RulesQuery = z.object({ roundId: text.optional(), playerId: text.optional() }).strict();
const RtpQuery = z.object({ gameId: text.optional(), tableId: text.optional() }).strict();
const NoBody = z.union([z.undefined(), z.null(), z.object({}).strict()]);

/** Default limit of a request body, in bytes. */
export const RGS_BODY_LIMIT = 64 * 1024;

/** Amounts leave as decimal strings, like everywhere on the platform. */
const wire = (v: unknown): unknown => JSON.parse(JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? x.toString() : x)));
const param = (req: { params: unknown }, name: string): string => (req.params as Record<string, string>)[name]!;

/**
 * Internal API for the gateway, operators and auditors.
 *
 * - Pass `opts.auth`: it says which service may use which route. The caller vouches for `playerId` and for operators' names, and
 *   must keep players away from everything under /v1/audit, /v1/game-configs, /v1/platform, /v1/rtp, and from creating, changing and voiding.
 * - `/health` says that the process runs, `/ready` whether rounds are moving. Do not restart an instance because it is not ready.
 * - Pass `opts.logger`: causes of failures are only in the log, never in a response. Paths are logged, and hold player ids where
 *   the route has one; bodies are not.
 * - The caller owns the service: close the app, then stop the runtime.
 */
export function buildRgsApp(service: RgsService, opts: CreateAppOptions = {}): FastifyInstance {
  const app = createApp({ allowEmptyJsonBody: true, ...opts, bodyLimit: opts.bodyLimit ?? RGS_BODY_LIMIT });
  const { guard, tables, rounds, bets, configs, verifier } = service;

  // ---- play ----
  app.get('/v1/tables', async () => ({ tables: await guard.run('listTables', () => tables.list()) }));
  app.get('/v1/tables/:tableId/round', async (req) => ({ round: await guard.run('currentRound', () => rounds.current(param(req, 'tableId'))) }));
  app.get('/v1/tables/:tableId/rules', async (req) => { const q = RulesQuery.parse(req.query); return guard.run('tableRules', () => tables.rules(param(req, 'tableId'), q as Parameters<typeof tables.rules>[1])); });
  app.get('/v1/tables/:tableId/results', async (req) => ({ results: await guard.run('results', () => rounds.results(param(req, 'tableId'))) }));
  /** For the back office: the round of any player. */
  app.get('/v1/rounds/:roundId', async (req) => guard.run('getRound', () => rounds.get(param(req, 'roundId'))));
  app.post('/v1/rounds/:roundId/bets', async (req, reply) => {
    const placed = await service.placeBet({ roundId: param(req, 'roundId'), ...BetBody.parse(req.body) } as Parameters<RgsService['placeBet']>[0]);
    return reply.status(placed.replayed ? 200 : 201).send(wire(placed));
  });
  app.post('/v1/instant-rounds', async (req) => service.openInstant(InstantBody.parse(req.body)));
  app.post('/v1/rounds/:roundId/play', async (req) => service.play({ roundId: param(req, 'roundId'), ...PlayBody.parse(req.body) }));
  app.post('/v1/rounds/:roundId/actions', async (req) => wire(await service.act({ roundId: param(req, 'roundId'), ...ActionBody.parse(req.body) })));
  /** For the gateway: a round at a table that everybody watches, or the player's own. */
  app.get('/v1/players/:playerId/rounds/:roundId', async (req) => guard.run('getRound', () => rounds.get(param(req, 'roundId'), param(req, 'playerId'))));
  app.get('/v1/players/:playerId/rounds/:roundId/hand', async (req) => wire(await service.ownHand(param(req, 'roundId'), param(req, 'playerId'))));
  app.get('/v1/players/:playerId/bets/:betId', async (req) => wire(await guard.run('getBet', () => bets.get(param(req, 'betId'), param(req, 'playerId')))));
  app.get('/v1/players/:playerId/history', async (req) => {
    const { limit, cursor } = HistoryQuery.parse(req.query);
    return wire(await guard.run('history', () => bets.history({ playerId: param(req, 'playerId'), ...(limit === undefined ? {} : { limit }), ...(cursor === undefined ? {} : { cursor }) })));
  });

  // ---- operators ----
  app.post('/v1/rounds/:roundId/void', async (req) => { const b = VoidBody.parse(req.body); return guard.run('voidRound', () => rounds.void({ roundId: param(req, 'roundId'), ...b })); });
  /** Two people, one after the other: the first closes the table, the second has the stakes returned. */
  app.post('/v1/rounds/:roundId/damaged-shoe', async (req) => { const b = VoidBody.parse(req.body); return guard.run('reportDamage', () => service.damage.report({ roundId: param(req, 'roundId'), ...b })); });
  app.post('/v1/rounds/:roundId/damaged-shoe/confirm', async (req) => service.confirmDamage({ roundId: param(req, 'roundId'), ...VoidBody.parse(req.body) }));
  /** Two people too: a round that was drawn and that the engine cannot finish. */
  app.post('/v1/rounds/:roundId/stuck', async (req) => service.reportStuck({ roundId: param(req, 'roundId'), ...VoidBody.parse(req.body) }));
  app.post('/v1/rounds/:roundId/stuck/confirm', async (req) => service.confirmStuck({ roundId: param(req, 'roundId'), ...VoidBody.parse(req.body) }));
  app.post('/v1/tables', async (req) => { const b = TableBody.parse(req.body); return guard.run('createTable', () => tables.create(b as NewTable)); });
  app.patch('/v1/tables/:tableId', async (req) => { const b = TableBody.parse(req.body); return guard.run('updateTable', () => tables.update({ ...b, tableId: param(req, 'tableId') } as TableUpdate)); });
  app.post('/v1/game-configs', async (req, reply) => {
    const { effectiveFrom, ...b } = ConfigBody.parse(req.body);
    const stored = await guard.run('createConfig', () => configs.create({ ...b, ...(effectiveFrom ? { effectiveFrom } : {}) } as NewGameConfig));
    return reply.status(stored.replayed ? 200 : 201).send(stored);
  });
  app.get('/v1/game-configs/:configKey', async (req) => ({ versions: await guard.run('listConfigs', () => configs.list(param(req, 'configKey'))) }));
  app.get('/v1/platform/rtp-bounds', async () => ({ versions: await guard.run('listRtpBounds', () => configs.platform.list()) }));
  app.post('/v1/platform/rtp-bounds', async (req, reply) => {
    const b = BoundsBody.parse(req.body);
    const stored = await guard.run('setRtpBounds', () => configs.setPlatformRtp(b as NewPlatformRtp));
    return reply.status(stored.replayed ? 200 : 201).send(stored);
  });
  app.get('/v1/rtp', async (req) => { const q = RtpQuery.parse(req.query); return wire({ totals: await service.rtp({ ...(q.gameId === undefined ? {} : { gameId: q.gameId }), ...(q.tableId === undefined ? {} : { tableId: q.tableId }) }) }); });

  // ---- auditors ----
  app.get('/v1/audit/rounds/:roundId', async (req) => wire(await guard.run('auditRound', () => verifier.bundle(param(req, 'roundId')))));
  app.post('/v1/audit/rounds/:roundId/verify', async (req) => { NoBody.parse(req.body); return guard.run('verifyRound', () => verifier.verifyRound(param(req, 'roundId'))); });

  app.get('/health', async () => ({ status: 'ok' }));
  app.get('/ready', async (_req, reply) => { const r = await service.ready(); return reply.status(r.ready ? 200 : 503).send(r); });
  return app;
}

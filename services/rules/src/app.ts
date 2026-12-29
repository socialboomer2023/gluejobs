import { z } from 'zod';
import { createApp, type CreateAppOptions, type FastifyInstance } from '@gp/http-kit';
import { AmountString, CheckBetBody, CheckDepositBody, GAME_ID_RE, LIMIT_KINDS, PERIOD_KINDS, PLAYER_ID_RE, isIsoInstant } from '@gp/contracts';
import { isCurrencyCode } from '@gp/money';
import { SCOPES, scopeKeysFor, type NewConfig } from './config';
import type { RulesService } from './service';

const instant = z.string().refine(isIsoInstant, 'must be a UTC instant such as 2026-01-31T00:00:00.000Z').transform((v) => new Date(v));
const playerId = z.string().regex(PLAYER_ID_RE);
const currency = z.string().refine(isCurrencyCode, 'invalid currency');
const text = z.string().min(1).max(300);

const PlayerParams = z.object({ playerId });
const limitRef = { currency, kind: z.enum(LIMIT_KINDS), period: z.enum(PERIOD_KINDS), actor: text, reason: text };
const LimitBody = z.object({ ...limitRef, amount: AmountString.refine((s) => !s.startsWith('-'), 'must not be negative').transform((s) => BigInt(s)).nullable() }).strict();
const PendingQuery = z.object(limitRef).strict();
const SessionBody = z.object({ playerId }).strict();
const NoBody = z.union([z.undefined(), z.null(), z.object({}).strict()]);
const ConfigBody = z
  .object({ scope: z.enum(SCOPES), scopeKey: z.string().max(100), version: z.number(), rules: z.record(z.unknown()), effectiveFrom: instant.optional(), createdBy: text })
  .strict();
const EffectiveQuery = z.object({ playerId, jurisdiction: z.string().regex(/^[A-Z]{2}(-[A-Z0-9]{1,3})?$/), currency, game: z.string().regex(GAME_ID_RE).optional() }).strict();
const ReconcileBody = z.object({ playerId, currency, from: instant, to: instant }).strict();

/** `app.close()` cuts connections that are still open after this long. Above the longest check, which the query timeout bounds. */
export const RULES_CLOSE_GRACE_MS = 20_000;
/** Default limit of a request body, in bytes. */
export const RULES_BODY_LIMIT = 64 * 1024;

/**
 * Internal API for the wallet, the gateway and operators. A check that was evaluated is a 200, whatever the verdict. Everything
 * else is an error, and an error never means "allowed".
 *
 * - Unauthenticated: internal networks only until the gateway plan. It will also decide who may raise limits or write
 *   configurations; the cooling-off period and the operator's maximum hold for everybody.
 * - `/health` says that the process runs, `/ready` whether checks are answered. Do not restart an instance because it is not
 *   ready: it refuses on purpose.
 * - Pass `opts.logger`: causes of failures are only in the log, never in a response.
 * - The caller owns the service: close the app, then stop the runtime.
 */
export function buildRulesApp(service: RulesService, opts: CreateAppOptions = {}): FastifyInstance {
  const app = createApp({ allowEmptyJsonBody: true, closeGraceMs: RULES_CLOSE_GRACE_MS, ...opts, bodyLimit: opts.bodyLimit ?? RULES_BODY_LIMIT });
  const player = (req: { params: unknown }) => PlayerParams.parse(req.params).playerId;
  const sessionId = (req: { params: unknown; body: unknown }) => { NoBody.parse(req.body); return (req.params as { id: string }).id; };

  app.post('/v1/checks/bet', async (req) => service.checkBet(CheckBetBody.parse(req.body)));
  app.post('/v1/checks/deposit', async (req) => service.checkDeposit(CheckDepositBody.parse(req.body)));

  app.get('/v1/players/:playerId/limits', async (req) => service.limits.get(player(req)));
  app.put('/v1/players/:playerId/limits', async (req, reply) => {
    const result = await service.limits.set({ playerId: player(req), ...LimitBody.parse(req.body) });
    return reply.status(result.outcome === 'pending' ? 202 : 200).send(result);
  });
  app.delete('/v1/players/:playerId/limits/pending', async (req) => service.limits.cancelPending({ playerId: player(req), ...PendingQuery.parse(req.query) }));

  app.post('/v1/sessions', async (req, reply) => {
    const session = await service.sessions.start(SessionBody.parse(req.body).playerId);
    return reply.status(session.resumed ? 200 : 201).send(session);
  });
  app.get('/v1/players/:playerId/session', async (req) => ({ session: await service.sessions.current(player(req)) }));
  app.post('/v1/sessions/:id/reality-check', async (req) => service.sessions.acknowledge(sessionId(req)));
  app.post('/v1/sessions/:id/end', async (req) => service.sessions.end(sessionId(req)));

  app.post('/v1/configs', async (req, reply) => {
    const { effectiveFrom, ...body } = ConfigBody.parse(req.body);
    const stored = await service.createConfig({ ...body, ...(effectiveFrom ? { effectiveFrom } : {}) } as NewConfig);
    return reply.status(stored.replayed ? 200 : 201).send(stored);
  });
  app.get('/v1/configs/effective', async (req) => service.effectiveRules(scopeKeysFor(EffectiveQuery.parse(req.query))));

  app.post('/v1/reconciliations', async (req) => {
    const { playerId: id, currency: c, from, to } = ReconcileBody.parse(req.body);
    return service.reconciler.reconcilePlayer(id, c, { from, to });
  });

  app.get('/health', async () => ({ status: 'ok' }));
  app.get('/ready', async (_req, reply) => {
    const r = await service.ready();
    return reply.status(r.ready ? 200 : 503).send(r);
  });

  return app;
}

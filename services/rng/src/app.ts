import { z } from 'zod';
import { createApp, type CreateAppOptions, type FastifyInstance } from '@gp/http-kit';
import { DrawRequestSchema, RNG_ID_RE, type DrawRequest } from '@gp/contracts';
import { CLIENT_SEED_RE } from './fair';
import type { DrawService } from './draws';

const RoundParams = z.object({ roundId: z.string().regex(RNG_ID_RE) });
const ClientSeedBody = z.object({ clientSeed: z.string().regex(CLIENT_SEED_RE) }).strict();
/**
 * commit, close, reveal, hold and release take no body: absent, empty, or exactly `{}`. Anything else (arrays, null, strings, extra keys) is
 * rejected. For commit that includes a `clientSeed`: the server seed must be committed before the client seed is known.
 */
const NoBody = z.union([z.undefined(), z.object({}).strict()]);

/**
 * Default limit of a request body, in bytes. The largest legitimate request, a draw with 1000 weights, is below 20 kB. It bounds
 * the work and the size of the answer that one bad request can cause.
 */
export const RNG_BODY_LIMIT = 64 * 1024;

/**
 * Internal API for the game engine. It receives only round ids, purposes and ranges, never bets or players: every body schema
 * is strict, so unknown keys are a 400 VALIDATION and nothing else reaches the generator.
 *
 * - The caller owns the service lifecycle: `app.close()` does NOT shut down the DrawService; call `service.shutdown()`.
 * - A provably-fair round: commit, show the commitment to the player, client-seed, fair draws, close, reveal.
 * - A round that is put on hold (before anybody knows it) is not drawn before it is released (when betting has ended).
 * - The API is unauthenticated and meant for internal networks only until the gateway/auth plan lands.
 * - `GET /v1/audit` is a full scan of the draw log: the gateway must rate-limit and authenticate it.
 * - Bodies over RNG_BODY_LIMIT (64 KiB) are a typed 413; `opts.bodyLimit` overrides the limit.
 * - Pass `opts.logger`: the cause of a 5xx (why the generator or a round failed) is only in the log, never in the response.
 * - The app is built with `allowEmptyJsonBody: true` (override via `opts`), so clients that send a JSON content-type with no
 *   body (commit/close/reveal) work; rng-client may send either no body or `{}`.
 */
export function buildRngApp(service: DrawService, opts: CreateAppOptions = {}): FastifyInstance {
  const app = createApp({ allowEmptyJsonBody: true, ...opts, bodyLimit: opts.bodyLimit ?? RNG_BODY_LIMIT });

  app.post('/v1/draws', async (req, reply) => {
    const body = DrawRequestSchema.parse(req.body) as DrawRequest;
    return reply.status(200).send(await service.draw(body));
  });

  app.post('/v1/rounds/:roundId/commit', async (req) => {
    NoBody.parse(req.body);
    return service.commit(RoundParams.parse(req.params).roundId);
  });
  app.post('/v1/rounds/:roundId/client-seed', async (req) => {
    const { roundId } = RoundParams.parse(req.params);
    return service.setClientSeed(roundId, ClientSeedBody.parse(req.body).clientSeed);
  });

  app.post('/v1/rounds/:roundId/close', async (req) => {
    NoBody.parse(req.body);
    return service.close(RoundParams.parse(req.params).roundId);
  });
  app.post('/v1/rounds/:roundId/reveal', async (req) => {
    NoBody.parse(req.body);
    return service.reveal(RoundParams.parse(req.params).roundId);
  });
  app.post('/v1/rounds/:roundId/hold', async (req) => {
    NoBody.parse(req.body);
    return service.hold(RoundParams.parse(req.params).roundId);
  });
  app.post('/v1/rounds/:roundId/release', async (req) => {
    NoBody.parse(req.body);
    return service.release(RoundParams.parse(req.params).roundId);
  });
  app.get('/v1/rounds/:roundId/draws', async (req) => ({ draws: await service.listDraws(RoundParams.parse(req.params).roundId) }));
  app.get('/v1/audit', async () => service.audit());

  return app;
}

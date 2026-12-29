import { z } from 'zod';
import { createApp, type CreateAppOptions, type FastifyInstance } from '@gp/http-kit';
import { DrawRequestSchema, RNG_ID_RE, type DrawRequest } from '@gp/contracts';
import { CLIENT_SEED_RE } from './fair';
import type { DrawService } from './draws';

const RoundParams = z.object({ roundId: z.string().regex(RNG_ID_RE) });
const CommitBody = z.object({ clientSeed: z.string().regex(CLIENT_SEED_RE) }).strict();
/** close and reveal take no body: absent, empty, or exactly `{}`. Anything else (arrays, null, strings, extra keys) is rejected. */
const NoBody = z.union([z.undefined(), z.object({}).strict()]);

/**
 * Internal API for the game engine. It receives only round ids, purposes and ranges, never bets or players: every body schema
 * is strict, so unknown keys are a 400 VALIDATION and nothing else reaches the generator.
 *
 * - The caller owns the service lifecycle: `app.close()` does NOT shut down the DrawService; call `service.shutdown()`.
 * - The API is unauthenticated and meant for internal networks only until the gateway/auth plan lands.
 * - `GET /v1/audit` is a full scan of the draw log: the gateway must rate-limit and authenticate it.
 * - The app is built with `allowEmptyJsonBody: true` (override via `opts`), so clients that send a JSON content-type with no
 *   body (close/reveal) work; rng-client may send either no body or `{}`.
 */
export function buildRngApp(service: DrawService, opts: CreateAppOptions = {}): FastifyInstance {
  const app = createApp({ allowEmptyJsonBody: true, ...opts });

  app.post('/v1/draws', async (req, reply) => {
    const body = DrawRequestSchema.parse(req.body) as DrawRequest;
    return reply.status(200).send(await service.draw(body));
  });

  app.post('/v1/rounds/:roundId/commit', async (req) => {
    const { roundId } = RoundParams.parse(req.params);
    return service.commit(roundId, CommitBody.parse(req.body).clientSeed);
  });

  app.post('/v1/rounds/:roundId/close', async (req) => {
    NoBody.parse(req.body);
    return service.close(RoundParams.parse(req.params).roundId);
  });
  app.post('/v1/rounds/:roundId/reveal', async (req) => {
    NoBody.parse(req.body);
    return service.reveal(RoundParams.parse(req.params).roundId);
  });
  app.get('/v1/audit', async () => service.audit());

  return app;
}

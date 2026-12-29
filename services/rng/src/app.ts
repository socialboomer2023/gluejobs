import { z } from 'zod';
import { createApp, type CreateAppOptions, type FastifyInstance } from '@gp/http-kit';
import { DrawRequestSchema, RNG_ID_RE, type DrawRequest } from '@gp/contracts';
import { CLIENT_SEED_RE } from './fair';
import type { DrawService } from './draws';

const RoundParams = z.object({ roundId: z.string().regex(RNG_ID_RE) });
const CommitBody = z.object({ clientSeed: z.string().regex(CLIENT_SEED_RE) });

/** Internal API for the game engine. It receives only round ids, purposes and ranges, never bets or players. */
export function buildRngApp(service: DrawService, opts: CreateAppOptions = {}): FastifyInstance {
  const app = createApp(opts);

  app.post('/v1/draws', async (req, reply) => {
    const body = DrawRequestSchema.parse(req.body) as DrawRequest;
    return reply.status(200).send(await service.draw(body));
  });

  app.post('/v1/rounds/:roundId/commit', async (req) => {
    const { roundId } = RoundParams.parse(req.params);
    return service.commit(roundId, CommitBody.parse(req.body).clientSeed);
  });

  app.post('/v1/rounds/:roundId/close', async (req) => service.close(RoundParams.parse(req.params).roundId));
  app.post('/v1/rounds/:roundId/reveal', async (req) => service.reveal(RoundParams.parse(req.params).roundId));
  app.get('/v1/audit', async () => service.audit());

  return app;
}

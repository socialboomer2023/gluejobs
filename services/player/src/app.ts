import { z } from 'zod';
import { createApp, type CreateAppOptions, type FastifyInstance } from '@gp/http-kit';
import { PLAYER_STATUSES } from '@gp/contracts';
import type { PlayerService } from './player';

const CreateBody = z.object({ jurisdiction: z.string(), externalRef: z.string().max(100).optional(), kycLevel: z.number().int().min(0).max(5).optional() });
const StatusBody = z.object({ status: z.enum(PLAYER_STATUSES), reason: z.string().min(1).max(300), actor: z.string().min(1).max(100), until: z.string().datetime().transform((s) => new Date(s)).optional() });

export function buildPlayerApp(players: PlayerService, opts: CreateAppOptions = {}): FastifyInstance {
  const app = createApp(opts);
  app.post('/v1/players', async (req, reply) => reply.status(201).send(await players.create(CreateBody.parse(req.body))));
  app.get('/v1/players/:id', async (req) => players.get((req.params as { id: string }).id));
  app.put('/v1/players/:id/status', async (req) => {
    const b = StatusBody.parse(req.body);
    return players.setStatus((req.params as { id: string }).id, b.status, b.reason, b.actor, { until: b.until });
  });
  return app;
}

import Fastify, { type FastifyInstance } from 'fastify';
import { ZodError } from 'zod';
import { ErrorCode, PlatformError, httpStatusFor } from '@gp/contracts';

/** A Fastify app whose errors always come back as { error: { code, message, detail } }. */
export function createApp(): FastifyInstance {
  const app = Fastify({ logger: false });
  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof PlatformError) {
      return reply.status(httpStatusFor(err.code)).send({ error: { code: err.code, message: err.message, detail: err.detail } });
    }
    if (err instanceof ZodError) {
      return reply.status(400).send({ error: { code: ErrorCode.VALIDATION, message: 'invalid request', detail: { issues: err.issues } } });
    }
    app.log.error(err);
    return reply.status(500).send({ error: { code: ErrorCode.INTERNAL, message: 'internal error', detail: {} } });
  });
  app.setNotFoundHandler((_req, reply) => reply.status(404).send({ error: { code: ErrorCode.NOT_FOUND, message: 'route not found', detail: {} } }));
  return app;
}

export type { FastifyInstance };

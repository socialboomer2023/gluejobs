import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import { ZodError } from 'zod';
import { ErrorCode, PlatformError, httpStatusFor } from '@gp/contracts';

export interface CreateAppOptions {
  /** Max request body in bytes (Fastify default 1 MiB). */
  bodyLimit?: number;
  /**
   * Fastify logging: `true`, or logger options such as `{ level, stream }` to send logs to your own sink. Unexpected 500s
   * are recorded only when this is set. Default false.
   */
  logger?: FastifyServerOptions['logger'];
}

const clientStatus = (err: unknown): number | null => {
  const s = (err as { statusCode?: unknown } | null)?.statusCode;
  return typeof s === 'number' && Number.isInteger(s) && s >= 400 && s < 500 ? s : null;
};

/** A Fastify app whose errors always come back as { error: { code, message, detail } }. */
export function createApp(opts: CreateAppOptions = {}): FastifyInstance {
  const app = Fastify({ logger: opts.logger ?? false, ...(opts.bodyLimit !== undefined ? { bodyLimit: opts.bodyLimit } : {}) });
  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof PlatformError) {
      return reply.status(httpStatusFor(err.code)).send({ error: { code: err.code, message: err.message, detail: err.detail } });
    }
    if (err instanceof ZodError) {
      return reply.status(400).send({ error: { code: ErrorCode.VALIDATION, message: 'invalid request', detail: { issues: err.issues } } });
    }
    const status = clientStatus(err);
    if (status !== null) {
      // Fastify's own client errors (bad JSON, wrong media type, body too large, ...): keep the real status.
      const code = status === 404 ? ErrorCode.NOT_FOUND : ErrorCode.VALIDATION;
      const fcode = (err as { code?: unknown }).code;
      return reply.status(status).send({ error: { code, message: (err as Error).message || 'bad request', detail: typeof fcode === 'string' ? { reason: fcode } : {} } });
    }
    app.log.error(err);
    return reply.status(500).send({ error: { code: ErrorCode.INTERNAL, message: 'internal error', detail: {} } });
  });
  app.setNotFoundHandler((_req, reply) => reply.status(404).send({ error: { code: ErrorCode.NOT_FOUND, message: 'route not found', detail: {} } }));
  return app;
}

export type { FastifyInstance };

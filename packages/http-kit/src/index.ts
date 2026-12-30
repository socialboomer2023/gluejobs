import { randomUUID } from 'node:crypto';
import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import { ZodError } from 'zod';
import { ErrorCode, PlatformError, UNSTORABLE_TEXT, holdsOnlyStorableText, httpStatusFor, validationDetail } from '@gp/contracts';
import { checkAuthMode, type AuthMode } from './internal-auth';
import type { Metrics } from './metrics';

export * from './internal-auth';
export * from './metrics';

export interface CreateAppOptions {
  /** How callers are recognised: `internalAuth(...)` for a service that only other services call. Required outside tests. */
  auth?: AuthMode;
  /** How many proxies stand in front, whose `X-Forwarded-For` is believed. Default 0: the address of a client is that of the connection. */
  trustedProxies?: number;
  /** Applied to every error before it is answered, for example to give errors of a database driver a type. */
  mapError?: (e: unknown) => unknown;
  /**
   * Request ids for the logs, also sent back as `x-request-id`. `own`: always a new one, for APIs that strangers reach. `accept`: that
   * of the calling service, if it is well formed. Default: Fastify's counter, and no header.
   */
  requestIds?: 'own' | 'accept';
  /** Max request body in bytes (Fastify default 1 MiB). */
  bodyLimit?: number;
  /**
   * Fastify logging: `true`, or logger options such as `{ level, stream }` to send logs to your own sink. Unexpected 500s,
   * and PlatformErrors with a 5xx status together with the message of their cause, are recorded only when this is set.
   * Default false.
   */
  logger?: FastifyServerOptions['logger'];
  /**
   * When true, a request with `content-type: application/json` and an EMPTY body is parsed as `undefined` instead of failing
   * with FST_ERR_CTP_EMPTY_JSON_BODY. Malformed JSON stays a typed 400 and `__proto__`/`constructor` poisoning stays rejected.
   * Default false (unchanged behaviour).
   */
  allowEmptyJsonBody?: boolean;
  /**
   * After this long, `app.close()` cuts the connections that are still open. A connection whose request has been answered is closed
   * at once, whatever this says. But one on which a client has never sent anything (it gave up while connecting) does not count as
   * idle: without a limit it holds up the shutdown for a minute or more. Set it above the usual length of a request. Default
   * DEFAULT_CLOSE_GRACE_MS; 0: no limit.
   */
  closeGraceMs?: number;
  /** Counts requests, their duration, those in flight and unexpected errors, by route pattern. */
  metrics?: Metrics;
}

/**
 * Far above the usual length of a request, and no upper bound: the query timeout of the database holds for each statement, so that
 * a post to the ledger with its many statements can in theory take minutes. Cutting such a request is safe: its client does not
 * learn the outcome and repeats it, and requests that change something are idempotent.
 */
export const DEFAULT_CLOSE_GRACE_MS = 20_000;

const REQUEST_ID_RE = /^[A-Za-z0-9-]{8,64}$/;

/** While closing: how often connections are closed whose answer began before that, so that it could not say `Connection: close`. */
const CLOSE_IDLE_INTERVAL_MS = 100;

/** Longest accepted path parameter (Fastify's default is 100; ids here are short, 200 leaves headroom). Longer -> typed 414. */
export const MAX_PARAM_LENGTH = 200;

const clientStatus = (err: unknown): number | null => {
  try {
    const s = (err as { statusCode?: unknown } | null)?.statusCode;
    return typeof s === 'number' && Number.isInteger(s) && s >= 400 && s < 500 ? s : null;
  } catch {
    return null; // a hostile object: not a client error
  }
};

const MAX_LOGGED_TEXT = 2000;
const clip = (v: unknown): string => String(v).slice(0, MAX_LOGGED_TEXT);
/** Text for the log from any value; never throws. */
const text = (v: unknown, fallback: string): string => {
  try {
    return clip(typeof v === 'string' ? v : String(v));
  } catch {
    return fallback;
  }
};

/**
 * The only parts of an unexpected error that are logged. Never the object itself: database errors carry `detail` (with "Failing row
 * contains (...)"), `where`, `parameters`, `cause` and similar fields that can hold sealed or revealed seeds. The stack holds the
 * message at most, which is clipped too. Never throws: whatever cannot be read becomes a constant.
 */
function sanitizeError(err: unknown): { name: string; code?: string; message: string; stack?: string } {
  try {
    if (!(err instanceof Error)) return { name: 'NonError', message: '(a value that is not an Error was thrown)' };
    const code = (err as { code?: unknown }).code;
    const stack = err.stack;
    return {
      name: text(err.name, 'Error'),
      ...(typeof code === 'string' ? { code: clip(code) } : {}),
      message: text(err.message, 'unexpected error'),
      ...(typeof stack === 'string' ? { stack: clip(stack) } : {}),
    };
  } catch {
    return { name: 'Error', message: 'unexpected error' };
  }
}

/** The message of the cause of an error, clipped; undefined when there is none or it cannot be read. */
const causeMessageOf = (err: Error): string | undefined => {
  try {
    const cause = err.cause;
    return cause instanceof Error ? text(cause.message, 'unreadable cause message') : undefined;
  } catch {
    return undefined;
  }
};

/** Labels are the pattern of a route and the class of a status: nothing that a caller can make up. */
function measure(app: FastifyInstance, metrics: Metrics): () => void {
  const requests = metrics.counter('gp_http_requests_total', 'Requests by route and class of status; aborted: the client went away first', ['route', 'status']);
  const duration = metrics.histogram('gp_http_request_duration_seconds', 'Duration of requests', ['route']);
  const inFlight = metrics.gauge('gp_http_requests_in_flight', 'Requests that are being answered');
  const unhandled = metrics.counter('gp_http_unhandled_errors_total', 'Requests that ended in an unexpected error');
  inFlight.add({}, 0);
  unhandled.inc({}, 0);
  app.addHook('onRequest', async (req, reply) => {
    const began = performance.now();
    let open = true;
    inFlight.add({}, 1);
    const end = (status: string) => {
      if (!open) return;
      open = false;
      inFlight.add({}, -1);
      const { url } = req.routeOptions;
      const route = url === undefined ? 'unmatched' : `${req.method} ${url}`;
      requests.inc({ route, status });
      duration.observe({ route }, (performance.now() - began) / 1000);
    };
    // `finish`: the answer is handed over. `close` without it: nobody was there any more.
    reply.raw.once('finish', () => end(`${Math.floor(reply.raw.statusCode / 100)}xx`));
    reply.raw.once('close', () => end('aborted'));
  });
  return () => unhandled.inc();
}

/** A Fastify app whose errors always come back as { error: { code, message, detail } }. */
export function createApp(opts: CreateAppOptions = {}): FastifyInstance {
  const { closeGraceMs = DEFAULT_CLOSE_GRACE_MS } = opts;
  const auth = checkAuthMode(opts.auth);
  if (!Number.isSafeInteger(closeGraceMs) || closeGraceMs < 0) throw new Error('closeGraceMs must be a non-negative integer');
  const app = Fastify({
    logger: opts.logger ?? false,
    routerOptions: { maxParamLength: MAX_PARAM_LENGTH },
    // HEAD of a GET route must not run the handler (e.g. a full audit scan): it is a typed 404.
    exposeHeadRoutes: false,
    ...(opts.trustedProxies ? { trustProxy: (_address: string, hop: number) => hop < opts.trustedProxies! } : {}),
    ...(opts.requestIds ? { requestIdHeader: false as const, genReqId: (req: { headers: Record<string, string | string[] | undefined> }) => {
      const given = req.headers['x-request-id'];
      return opts.requestIds === 'accept' && typeof given === 'string' && REQUEST_ID_RE.test(given) ? given : randomUUID();
    } } : {}),
    ...(opts.bodyLimit !== undefined ? { bodyLimit: opts.bodyLimit } : {}),
    // Router-level failures (bad percent-encoding, over-long param) never reach setErrorHandler; type them here.
    frameworkErrors: (err, _req, reply) => {
      const status = clientStatus(err) ?? 400;
      const fcode = (err as { code?: unknown }).code;
      const payload: unknown = { error: { code: ErrorCode.VALIDATION, message: err.message || 'bad request', detail: typeof fcode === 'string' ? { reason: fcode } : {} } };
      return (reply as unknown as { status(n: number): { send(p: unknown): unknown } }).status(status).send(payload);
    },
  });
  const countUnhandled = opts.metrics ? measure(app, opts.metrics) : () => undefined;
  if (opts.requestIds) app.addHook('onRequest', async (req, reply) => { reply.header('x-request-id', req.id); });
  // Before the body is read.
  if (auth) app.addHook('onRequest', async (req) => auth.check(req));
  let closing = false;
  app.addHook('preClose', async () => {
    closing = true;
    const { server } = app;
    if (!server.listening) return;
    const idle = setInterval(() => server.closeIdleConnections(), CLOSE_IDLE_INTERVAL_MS);
    const grace = closeGraceMs > 0 ? setTimeout(() => server.closeAllConnections(), closeGraceMs) : undefined;
    grace?.unref();
    server.once('close', () => { clearInterval(idle); clearTimeout(grace); });
  });
  // A client that keeps its connection would otherwise hold up close after its last answer.
  app.addHook('onSend', async (_req, reply) => { if (closing) reply.header('Connection', 'close'); });
  // Every service stores in Postgres, which refuses such text in the middle of a transaction. Found here it is the fault of the caller,
  // found there it looks like an outage.
  app.addHook('preValidation', async (req) => {
    if (!holdsOnlyStorableText([req.params, req.query, req.body])) throw new PlatformError(ErrorCode.VALIDATION, UNSTORABLE_TEXT.message, { ...UNSTORABLE_TEXT.detail });
  });
  if (opts.allowEmptyJsonBody === true) {
    const secureParse = app.getDefaultJsonParser('error', 'error');
    app.removeContentTypeParser('application/json');
    app.addContentTypeParser('application/json', { parseAs: 'string' }, (req, body, done) => {
      if (body === '') return done(null, undefined);
      return secureParse(req, body as string, done);
    });
  }
  app.setErrorHandler((raw, _req, reply) => {
    const err = opts.mapError ? opts.mapError(raw) : raw;
    if (err instanceof PlatformError) {
      const status = httpStatusFor(err.code);
      if (status >= 500) {
        // The response hides the cause; the log must not. Only its message: the object itself could carry secrets or buffers.
        app.log.error({ code: err.code, detail: err.detail, causeMessage: causeMessageOf(err) }, err.message);
      }
      // A retryable outage tells well-behaved clients when to come back.
      const wait = (err.detail as { retryAfterMs?: unknown } | undefined)?.retryAfterMs;
      if (status === 429 && typeof wait === 'number') reply.header('Retry-After', String(Math.max(1, Math.ceil(wait / 1000))));
      if (status === 503 && (err.detail as { retryable?: unknown } | undefined)?.retryable === true) reply.header('Retry-After', '1');
      return reply.status(status).send({ error: { code: err.code, message: err.message, detail: err.detail } });
    }
    if (err instanceof ZodError) {
      return reply.status(400).send({ error: { code: ErrorCode.VALIDATION, message: 'invalid request', detail: validationDetail(err) } });
    }
    const status = clientStatus(err);
    if (status !== null) {
      // Fastify's own client errors (bad JSON, wrong media type, body too large, ...): keep the real status.
      const code = status === 404 ? ErrorCode.NOT_FOUND : ErrorCode.VALIDATION;
      const fcode = (err as { code?: unknown }).code;
      return reply.status(status).send({ error: { code, message: (err as Error).message || 'bad request', detail: typeof fcode === 'string' ? { reason: fcode } : {} } });
    }
    countUnhandled();
    app.log.error({ err: sanitizeError(err) }, 'unexpected error');
    return reply.status(500).send({ error: { code: ErrorCode.INTERNAL, message: 'internal error', detail: {} } });
  });
  app.setNotFoundHandler((_req, reply) => reply.status(404).send({ error: { code: ErrorCode.NOT_FOUND, message: 'route not found', detail: {} } }));
  return app;
}

export type { FastifyInstance };

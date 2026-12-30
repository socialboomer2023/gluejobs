import { pino, type DestinationStream, type Logger } from 'pino';

export type { Logger } from 'pino';

/** Fields that are never written, wherever a careless line puts them. The second line of defence: the first is not to log them. */
const SECRET_FIELDS = ['password', 'newPassword', 'currentPassword', 'token', 'accessToken', 'refreshToken', 'ticket', 'pan', 'number', 'cvv', 'cvc', 'secret', 'totp', 'authorization', 'cookie', 'privateKey', 'email', 'body', 'payload'];

interface LoggedRequest { method?: string; url?: string; id?: unknown }

/** Options for pino, and so for Fastify. A request is logged without query (tickets), address (personal data), headers and body. */
export const loggerOptions = (service: string, level: string, stream?: DestinationStream) => ({
  level,
  base: { service },
  timestamp: pino.stdTimeFunctions.isoTime,
  redact: { paths: SECRET_FIELDS.flatMap((f) => [f, `*.${f}`]), censor: '[removed]' },
  serializers: {
    req: (r: LoggedRequest) => ({ method: r.method, path: r.url?.split('?')[0]?.slice(0, 200) }),
    res: (r: { statusCode?: number }) => ({ statusCode: r.statusCode }),
    // Database errors carry whole rows in their fields.
    err: (e: unknown) => {
      const { name, code, message, stack } = (typeof e === 'object' && e !== null ? e : {}) as Record<string, unknown>;
      const text = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : undefined);
      return { name: text(name, 100), code: text(code, 100), message: text(message, 300) ?? 'not an error', stack: text(stack, 2000) };
    },
  },
  ...(stream ? { stream } : {}),
});

export function createLogger(service: string, level: string, stream?: DestinationStream): Logger {
  const { stream: to, ...options } = loggerOptions(service, level, stream);
  return to ? pino(options, to) : pino(options);
}

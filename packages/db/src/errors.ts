/**
 * Which errors mean "the database is busy or cannot be reached right now", so that the same work can succeed later without
 * any change. Must never include an error that a retry cannot cure: callers wait on these without limit.
 */
const TRANSIENT_CODES = new Set([
  '25006', // read-only transaction: connected to a standby after a failover
  '25P03', // idle-in-transaction timeout: the server closed the connection
  '40001', '40P01', // serialization failure, deadlock
  '55P03', '57014', // lock timeout, statement timeout
  '57P01', '57P02', '57P03', '57P05', // shutdown, crash, starting up, idle session timeout
  'ECONNRESET', 'ETIMEDOUT', 'ECONNREFUSED', 'EPIPE', 'ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EHOSTUNREACH', 'ECONNABORTED',
  'EADDRNOTAVAIL', 'EMFILE', 'ENFILE', 'ENETDOWN', 'EHOSTDOWN', 'ENETRESET', // no local port or file handle, network down
]);

/** SQLSTATE class 08 (connection exceptions) and 53 (insufficient resources), every code. */
const TRANSIENT_CLASSES = /^(08|53)[0-9A-Z]{3}$/;

/** pg reports pool exhaustion, its own `query_timeout` and connections that died between two statements as plain errors without a code. */
const TRANSIENT_MESSAGES: [RegExp, string][] = [
  [/timeout exceeded when trying to connect|^timeout expired$|terminated due to connection timeout/, 'CONNECT_TIMEOUT'],
  [/^Connection terminated|^Client (has encountered a connection error|was closed) and is not queryable/, 'CONNECTION_LOST'],
  [/^Query read timeout$/, 'QUERY_TIMEOUT'],
];

/** A code that is safe to show to callers when `e` is a transient infrastructure error, otherwise undefined. */
export function transientDbCause(e: unknown): string | undefined {
  if (!(e instanceof Error)) return undefined;
  const code = (e as { code?: unknown }).code;
  if (typeof code === 'string') return TRANSIENT_CODES.has(code) || TRANSIENT_CLASSES.test(code) ? code : undefined;
  return TRANSIENT_MESSAGES.find(([re]) => re.test(e.message))?.[1];
}

import { ErrorCode, PlatformError, httpStatusFor } from '@gp/contracts';
import { transientDbCause } from '@gp/db';

export const MAX_RESPONSE_BYTES = 1024 * 1024;
const MAX_MESSAGE_LENGTH = 200;
/** What an error of a service may tell its caller. Everything else, such as account ids and causes, stays inside. */
const PUBLIC_DETAIL = ['reason', 'rule', 'min', 'max', 'maximum', 'minMs', 'until', 'state', 'limit', 'rounds'];
/** Refusals that say something about the request. */
const PASS: ReadonlySet<unknown> = new Set<ErrorCode>([
  ErrorCode.VALIDATION, ErrorCode.NOT_FOUND, ErrorCode.INSUFFICIENT_FUNDS, ErrorCode.IDEMPOTENCY_CONFLICT, ErrorCode.INVALID_STATE, ErrorCode.RULE_VIOLATION, ErrorCode.CURRENCY_INACTIVE,
]);
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** A path with its parameters encoded: path`/v1/players/${id}`. An id cannot add segments or a query, nor be `..`. */
export function path(parts: TemplateStringsArray, ...ids: string[]): string {
  return parts.reduce((out, part, i) => {
    const id = ids[i - 1]!;
    if (typeof id !== 'string' || id === '' || id === '.' || id === '..') throw new PlatformError(ErrorCode.VALIDATION, 'invalid id');
    return out + encodeURIComponent(id) + part;
  });
}

export interface CallOptions { body?: object; query?: Record<string, string | undefined>; requestId?: string }

/**
 * Calls another service of the platform. Refusals about the request come back as they are, without internals. Everything else, a
 * refusal of this caller included, is UPSTREAM_UNAVAILABLE, or the 503 that the service gave; both say nothing about whether a
 * change has been made: repeat it with the same ids.
 */
export class Upstream {
  constructor(private readonly o: { name: string; url: string; headers: () => Record<string, string>; timeoutMs?: number; onFailure?: (f: { upstream: string; status: number | null; code: string }) => unknown }) {}

  private unavailable(status: number | null, code: string, retryable = true): PlatformError {
    this.o.onFailure?.({ upstream: this.o.name, status, code });
    return new PlatformError(ErrorCode.UPSTREAM_UNAVAILABLE, 'the service is not available at the moment', { retryable });
  }

  async call<T = any>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', to: string, { body, query, requestId }: CallOptions = {}): Promise<T> {
    const search = new URLSearchParams(Object.entries(query ?? {}).filter((e): e is [string, string] => e[1] !== undefined)).toString();
    let status: number;
    let raw: string;
    try {
      const res = await fetch(`${this.o.url}${to}${search ? `?${search}` : ''}`, {
        method, redirect: 'manual', signal: AbortSignal.timeout(this.o.timeoutMs ?? 10_000),
        headers: { ...this.o.headers(), ...(requestId ? { 'x-request-id': requestId } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body, (_, v) => (typeof v === 'bigint' ? v.toString() : v)) } : {}),
      });
      status = res.status;
      raw = await this.read(res);
    } catch (e) {
      throw e instanceof PlatformError ? e : this.unavailable(null, 'unreachable');
    }
    let answer: unknown;
    try { answer = JSON.parse(raw); } catch { throw this.unavailable(status, 'not_json', status >= 500); }
    if (status >= 200 && status < 300) return answer as T;
    const error = isObject(answer) && isObject(answer.error) ? answer.error : {};
    const code = error.code as ErrorCode;
    const detail = isObject(error.detail) ? error.detail : {};
    const message = typeof error.message === 'string' ? error.message.slice(0, MAX_MESSAGE_LENGTH) : 'refused';
    if (PASS.has(code) && httpStatusFor(code) === status) throw new PlatformError(code, message, Object.fromEntries(PUBLIC_DETAIL.filter((k) => detail[k] !== undefined).map((k) => [k, detail[k]])));
    if (status === 503 && Object.hasOwn(ErrorCode, code)) {
      this.o.onFailure?.({ upstream: this.o.name, status, code });
      throw new PlatformError(code, 'the service is not available at the moment', { retryable: detail.retryable !== false });
    }
    throw this.unavailable(status, typeof code === 'string' ? code.slice(0, 40) : 'untyped', status >= 500);
  }

  private async read(res: Response): Promise<string> {
    const reader = res.body?.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (reader) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_RESPONSE_BYTES) { await reader.cancel().catch(() => undefined); throw this.unavailable(res.status, 'oversized', false); }
      chunks.push(value);
    }
    return Buffer.concat(chunks).toString('utf8');
  }
}

/** A busy or unreachable database is a 503 that can be repeated, not an internal error. For `createApp({ mapError })`. */
export const mapDbErrors = (e: unknown): unknown => {
  const cause = transientDbCause(e);
  return cause === undefined ? e : Object.assign(new PlatformError(ErrorCode.UPSTREAM_UNAVAILABLE, 'busy, repeat the same request', { retryable: true }), { cause: new Error(cause) });
};

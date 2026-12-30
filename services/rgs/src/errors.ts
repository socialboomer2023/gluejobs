import { ZodError, type ZodType, type ZodTypeDef } from 'zod';
import { errorText, notify } from '@gp/broker';
import { ErrorCode, PlatformError, UNSTORABLE_TEXT, holdsOnlyStorableText, httpStatusFor, validationDetail } from '@gp/contracts';
import { TransactionAbortedError, transientDbCause } from '@gp/db';

/** Nothing was decided, or nobody can tell. `cause` is a code that callers may see; what exactly happened is only in the logs. */
export const unavailable = (message: string, cause: string, retryable = true, original?: unknown): PlatformError =>
  Object.assign(new PlatformError(ErrorCode.RGS_UNAVAILABLE, message, { cause, retryable }), original === undefined ? {} : { cause: original });

export const refuse = (code: ErrorCode, message: string, detail: Record<string, unknown> = {}): never => { throw new PlatformError(code, message, detail); };

/** Checks arguments. What does not fit is VALIDATION, whoever calls. */
export function parseInput<T>(schema: ZodType<T, ZodTypeDef, unknown>, input: unknown): T {
  if (!holdsOnlyStorableText(input)) throw new PlatformError(ErrorCode.VALIDATION, UNSTORABLE_TEXT.message, { ...UNSTORABLE_TEXT.detail });
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new PlatformError(ErrorCode.VALIDATION, 'invalid request', validationDetail(parsed.error));
  return parsed.data;
}

/**
 * The one place where failures of this service get their public type. A busy or unreachable database is retryable, always with the
 * same ids: if a commit was in doubt, the retry finds what was stored. Anything unknown is a defect, and not retryable.
 */
export function toRgsError(e: unknown): PlatformError {
  if (e instanceof PlatformError) return e;
  if (e instanceof ZodError) return new PlatformError(ErrorCode.VALIDATION, 'invalid request', validationDetail(e));
  if (e instanceof TransactionAbortedError) return unavailable('game engine busy or unavailable', 'TRANSACTION_ABORTED', true, e);
  const cause = transientDbCause(e);
  return cause !== undefined ? unavailable('game engine busy or unavailable', cause, true, e) : unavailable('game engine failed', 'internal', false, e);
}

/** What the failure hook is told: ids, codes and clipped text, never error objects, which can carry rows and parameters. */
export interface FailureInfo {
  operation: string;
  code: string;
  retryable: boolean;
  roundId?: string;
  betId?: string;
  tableId?: string;
  /** For the operator's logs, not for callers. */
  causeMessage?: string;
}

/** Runs operations, gives their errors the public type, and reports those that an operator should know about. */
export class Guard {
  constructor(private readonly onFailure?: (info: FailureInfo) => unknown) {}

  async run<T>(operation: string, op: () => Promise<T>): Promise<T> {
    try {
      return await op();
    } catch (raw) {
      const e = toRgsError(raw);
      if (httpStatusFor(e.code) >= 500) this.report(operation, e);
      throw e;
    }
  }

  /** Also for refusals of other services, when they contradict what this one knows. */
  report(operation: string, raw: unknown, at: { roundId?: string; betId?: string; tableId?: string } = {}): void {
    const e = toRgsError(raw);
    const text = e.cause instanceof Error ? errorText(e.cause) : e.message;
    notify(this.onFailure, { operation, code: e.code, retryable: e.detail.retryable === true, ...at, causeMessage: text.slice(0, 500) });
  }
}

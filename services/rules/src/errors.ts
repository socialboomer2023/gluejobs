import { ZodError } from 'zod';
import { errorText, notify } from '@gp/broker';
import { TransactionAbortedError, transientDbCause } from '@gp/db';
import { ErrorCode, PlatformError, validationDetail } from '@gp/contracts';

/** No decision was made. `cause` is a code that callers may see; what happened exactly is only in the logs of this service. */
export const unavailable = (message: string, cause: string, retryable = true, original?: unknown): PlatformError =>
  Object.assign(new PlatformError(ErrorCode.RULES_UNAVAILABLE, message, { cause, retryable }), original === undefined ? {} : { cause: original });

/**
 * The one place where failures of this service get their public type. A busy or unreachable database is retryable, always with the
 * same id: if the commit was in doubt, the retry finds the stored verdict. Anything unknown is a defect. It is RULES_UNAVAILABLE
 * all the same, because the only safe reading of "something went wrong" is "not allowed".
 */
export function toRulesError(e: unknown): PlatformError {
  if (e instanceof PlatformError) return e;
  if (e instanceof ZodError) return new PlatformError(ErrorCode.VALIDATION, 'invalid request', validationDetail(e));
  if (e instanceof TransactionAbortedError) return unavailable('rules service busy or unavailable', 'TRANSACTION_ABORTED', true, e);
  const cause = transientDbCause(e);
  if (cause !== undefined) return unavailable('rules service busy or unavailable', cause, true, e);
  return unavailable('rules service failed', 'internal', false, e);
}

/** What the failure hook is told: codes and clipped text, never error objects, which can carry rows and parameters. */
export interface FailureInfo {
  operation: string;
  code: string;
  retryable: boolean;
  /** For the operator's logs, not for callers. */
  causeMessage?: string;
}

/** Runs the operations of the service, gives their errors the public type, and reports those that an operator should know about. */
export class Guard {
  constructor(private readonly onFailure?: (info: FailureInfo) => unknown) {}
  async run<T>(operation: string, op: () => Promise<T>): Promise<T> {
    try {
      return await op();
    } catch (raw) {
      const e = toRulesError(raw);
      this.report(operation, e);
      throw e;
    }
  }
  /** For background work, whose errors nobody receives. */
  report(operation: string, raw: unknown): void {
    const e = toRulesError(raw);
    if (e.code !== ErrorCode.RULES_UNAVAILABLE && e.code !== ErrorCode.INTERNAL && e.code !== ErrorCode.LEDGER_UNAVAILABLE) return;
    notify(this.onFailure, { operation, code: e.code, retryable: e.detail.retryable === true, ...(e.cause instanceof Error ? { causeMessage: errorText(e.cause) } : {}) });
  }
}

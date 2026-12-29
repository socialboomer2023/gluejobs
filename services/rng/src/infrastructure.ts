import { transientDbCause } from '@gp/db';

/**
 * Used both for the public error type and to decide whether the generator may wait for the database to come back. A code that
 * is safe to show to callers when `e` is a transient infrastructure error, otherwise undefined.
 */
export const retryableCause = transientDbCause;

export const isRetryableInfrastructureError = (e: unknown): boolean => retryableCause(e) !== undefined;

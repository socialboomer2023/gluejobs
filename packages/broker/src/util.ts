import { randomInt } from 'node:crypto';

export interface BackoffOptions {
  /** Upper limit of the first wait. It doubles with every attempt. */
  baseMs: number;
  /** Upper limit of every wait. */
  maxMs: number;
}

/**
 * Exponential backoff with full jitter: a random wait between 0 and `min(maxMs, baseMs * 2^attempt)`, so that many instances
 * which failed together do not return together. `attempt` counts from 0.
 */
export function fullJitter(attempt: number, { baseMs, maxMs }: BackoffOptions): number {
  const ceiling = Math.min(maxMs, baseMs * 2 ** Math.min(Math.max(attempt, 0), 40));
  return randomInt(0, Math.floor(ceiling) + 1);
}

/** Resolves after `ms`, or at once when the signal is aborted. Never rejects. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve(); };
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });
}

/** Calls a hook. Whatever it throws, or rejects with, is dropped: observers must not be able to break the loop they observe. */
export function notify<T>(hook: ((event: T) => unknown) | undefined, event: T): void {
  if (!hook) return;
  try {
    void Promise.resolve(hook(event)).catch(() => undefined);
  } catch {
    // dropped, see above
  }
}

const MAX_MESSAGE = 300;

/** The message of anything thrown, clipped. Never throws. */
export function errorText(e: unknown): string {
  try {
    return (e instanceof Error ? e.message || e.name : String(e)).slice(0, MAX_MESSAGE);
  } catch {
    return 'unreadable error';
  }
}

/** Rejects with `onTimeout()` after `ms`. The late outcome of `work` is ignored, a late rejection included. */
export async function withTimeout<T>(work: Promise<T>, ms: number, onTimeout: () => Error): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  work.catch(() => undefined);
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(onTimeout()), ms); })]);
  } finally {
    clearTimeout(timer);
  }
}

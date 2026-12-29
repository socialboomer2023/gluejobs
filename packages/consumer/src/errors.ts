/** Throw this from a handler when trying again cannot help: the event is dead-lettered at once. */
export class NonRetryableError extends Error {
  override name = 'NonRetryableError';
}

/** Throw this from a handler when something it needs is away for now: the event is tried again until it succeeds, and never dead-lettered. */
export class TransientError extends Error {
  override name = 'TransientError';
}

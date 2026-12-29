export const ErrorCode = {
  VALIDATION: 'VALIDATION',
  NOT_FOUND: 'NOT_FOUND',
  INSUFFICIENT_FUNDS: 'INSUFFICIENT_FUNDS',
  IDEMPOTENCY_CONFLICT: 'IDEMPOTENCY_CONFLICT',
  INVALID_STATE: 'INVALID_STATE',
  RULE_VIOLATION: 'RULE_VIOLATION',
  CURRENCY_INACTIVE: 'CURRENCY_INACTIVE',
  LEDGER_UNAVAILABLE: 'LEDGER_UNAVAILABLE',
  RNG_UNAVAILABLE: 'RNG_UNAVAILABLE',
  INTERNAL: 'INTERNAL',
} as const;

export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

export class PlatformError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly detail: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'PlatformError';
  }
}

const STATUS: Record<ErrorCode, number> = {
  VALIDATION: 400,
  NOT_FOUND: 404,
  INSUFFICIENT_FUNDS: 409,
  IDEMPOTENCY_CONFLICT: 409,
  INVALID_STATE: 409,
  RULE_VIOLATION: 403,
  CURRENCY_INACTIVE: 422,
  LEDGER_UNAVAILABLE: 503,
  RNG_UNAVAILABLE: 503,
  INTERNAL: 500,
};

export const httpStatusFor = (code: ErrorCode): number => STATUS[code];

/** Most validation issues that an error reports. */
export const MAX_REPORTED_ISSUES = 20;

/**
 * The `detail` of a VALIDATION error made from a ZodError. One request can cause as many issues as it has elements, so only the
 * first MAX_REPORTED_ISSUES are kept; `truncated` and `issueCount` (the full number) are present only when some were dropped.
 */
export function validationDetail(error: { issues: readonly unknown[] }): Record<string, unknown> {
  const { issues } = error;
  if (issues.length <= MAX_REPORTED_ISSUES) return { issues };
  return { issues: issues.slice(0, MAX_REPORTED_ISSUES), truncated: true, issueCount: issues.length };
}

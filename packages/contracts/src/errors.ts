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

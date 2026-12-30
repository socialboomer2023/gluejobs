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
  RULES_UNAVAILABLE: 'RULES_UNAVAILABLE',
  WALLET_UNAVAILABLE: 'WALLET_UNAVAILABLE',
  RGS_UNAVAILABLE: 'RGS_UNAVAILABLE',
  /** A service behind the one that answers. */
  UPSTREAM_UNAVAILABLE: 'UPSTREAM_UNAVAILABLE',
  /** No payment provider, or no answer from it. */
  PAYMENTS_UNAVAILABLE: 'PAYMENTS_UNAVAILABLE',
  UNAUTHENTICATED: 'UNAUTHENTICATED',
  FORBIDDEN: 'FORBIDDEN',
  RATE_LIMITED: 'RATE_LIMITED',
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
  RULES_UNAVAILABLE: 503,
  WALLET_UNAVAILABLE: 503,
  RGS_UNAVAILABLE: 503,
  UPSTREAM_UNAVAILABLE: 503,
  PAYMENTS_UNAVAILABLE: 503,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  RATE_LIMITED: 429,
  INTERNAL: 500,
};

export const httpStatusFor = (code: ErrorCode): number => STATUS[code];

/** Most validation issues that an error reports. */
export const MAX_REPORTED_ISSUES = 20;

const MAX_ISSUE_MESSAGE = 200;
const MAX_PATH_TEXT = 100;
const MAX_REPORTED_KEYS = 20;

/** One issue with its attacker-controlled parts bounded: message, path entries and the key list of an unrecognized-keys issue. */
function boundedIssue(issue: unknown): unknown {
  if (typeof issue !== 'object' || issue === null) return issue;
  const out: Record<string, unknown> = { ...(issue as Record<string, unknown>) };
  if (typeof out.message === 'string') out.message = out.message.slice(0, MAX_ISSUE_MESSAGE);
  if (Array.isArray(out.path)) out.path = out.path.map((p) => (typeof p === 'string' ? p.slice(0, MAX_PATH_TEXT) : p));
  if (Array.isArray(out.keys)) out.keys = out.keys.slice(0, MAX_REPORTED_KEYS).map((k) => (typeof k === 'string' ? k.slice(0, MAX_PATH_TEXT) : k));
  return out;
}

/**
 * The `detail` of a VALIDATION error made from a ZodError. One request can cause as many issues as it has elements, so only the
 * first MAX_REPORTED_ISSUES are kept; `truncated` and `issueCount` (the full number) are present only when some were dropped.
 * Each issue is bounded too: its message to 200 characters, its path entries to 100, and the keys of an unrecognized-keys issue to 20.
 */
export function validationDetail(error: { issues: readonly unknown[] }): Record<string, unknown> {
  const { issues } = error;
  if (issues.length <= MAX_REPORTED_ISSUES) return { issues: issues.map(boundedIssue) };
  return { issues: issues.slice(0, MAX_REPORTED_ISSUES).map(boundedIssue), truncated: true, issueCount: issues.length };
}

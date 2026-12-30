import {
  CheckAnswerSchema, ErrorCode, PlatformError, RULES_CLIENT,
  type BetCheck, type DepositCheck, type RulesClient, type RulesVerdict,
} from '@gp/contracts';

/** Largest answer that is read. A real one is below 2 kB. */
export const MAX_RESPONSE_BYTES = 64 * 1024;
const MAX_MESSAGE_LENGTH = 200;

/** `retryable`: whether asking again with the same id may help. */
const unavailable = (message: string, retryable: boolean, detail: Record<string, unknown> = {}) => new PlatformError(ErrorCode.RULES_UNAVAILABLE, message, { ...detail, retryable });
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Reads a body of at most MAX_RESPONSE_BYTES and hangs up when it proves larger. */
async function readCapped(res: Response): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return new TextDecoder().decode(Buffer.concat(chunks));
    size += value.byteLength;
    if (size > MAX_RESPONSE_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw unavailable('rules returned an oversized response', false, { status: res.status });
    }
    chunks.push(value);
  }
}

/** The refusals that say something about the question. Everything else says something about the service. */
const PASS_THROUGH: Record<number, ErrorCode> = { 400: ErrorCode.VALIDATION, 409: ErrorCode.IDEMPOTENCY_CONFLICT };

/**
 * Client of the rules service. It fails closed: only a complete, consistent answer to exactly this question is a verdict. No
 * connection, a timeout, any 5xx, an unexpected status, or an answer that is malformed, contradictory or about something else is
 * RULES_UNAVAILABLE, and the bet or deposit must be refused.
 *
 * After RULES_UNAVAILABLE a verdict may exist all the same. Asking again with the same id is safe: a denial is returned, an
 * allowance is checked again.
 */
export class HttpRulesClient implements RulesClient {
  readonly [RULES_CLIENT] = true as const;
  /** `timeoutMs` covers one check from connecting to the end of the answer. `headers`: added to every request, for the authentication of the caller. */
  constructor(private readonly baseUrl: string, private readonly timeoutMs = 5000, private readonly headers: () => Record<string, string> = () => ({})) {
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1) throw new Error('timeoutMs must be a positive integer');
  }

  checkBet({ amount, ...q }: BetCheck): Promise<RulesVerdict> {
    return this.ask('bet', q.betId, { ...q, amount: amount.toString() });
  }

  checkDeposit({ amount, ...q }: DepositCheck): Promise<RulesVerdict> {
    return this.ask('deposit', q.depositId, { ...q, amount: amount.toString() });
  }

  private async ask(kind: 'bet' | 'deposit', id: string, question: { playerId: string; currency: string; amount: string }): Promise<RulesVerdict> {
    let status: number;
    let text: string;
    try {
      const res = await fetch(`${this.baseUrl}/v1/checks/${kind}`, {
        method: 'POST', headers: { ...this.headers(), 'content-type': 'application/json' }, body: JSON.stringify(question), redirect: 'manual', signal: AbortSignal.timeout(this.timeoutMs),
      });
      status = res.status;
      text = await readCapped(res);
    } catch (e) {
      if (e instanceof PlatformError) throw e;
      throw unavailable('rules unreachable', true, { cause: String(e).slice(0, MAX_MESSAGE_LENGTH) });
    }
    let json: unknown;
    try { json = JSON.parse(text); } catch { json = undefined; }
    if (status !== 200) throw this.failure(status, json);
    const parsed = CheckAnswerSchema.safeParse(json);
    if (!parsed.success) throw unavailable('rules returned a malformed answer', false);
    const a = parsed.data;
    if (a.id !== id || a.kind !== kind || a.playerId !== question.playerId || a.currency !== question.currency || a.amount !== question.amount) throw unavailable('rules answered a different question', false);
    if (a.verdict === 'allow') return { allowed: true, configVersion: a.configVersion, realityCheckDue: a.realityCheckDue };
    return { allowed: false, rule: a.rule!, reason: a.reason!, configVersion: a.configVersion };
  }

  private failure(status: number, json: unknown): PlatformError {
    const error = isObject(json) && isObject(json.error) ? json.error : {};
    const detail = isObject(error.detail) ? error.detail : {};
    if (PASS_THROUGH[status] !== undefined && error.code === PASS_THROUGH[status]) {
      return new PlatformError(PASS_THROUGH[status], typeof error.message === 'string' ? error.message.slice(0, MAX_MESSAGE_LENGTH) : 'refused by rules', detail);
    }
    const own = error.code === ErrorCode.RULES_UNAVAILABLE;
    return unavailable(`rules returned ${status}`, own && typeof detail.retryable === 'boolean' ? detail.retryable : status >= 500, {
      status, ...(own && typeof detail.cause === 'string' ? { cause: detail.cause.slice(0, 100) } : {}),
    });
  }
}

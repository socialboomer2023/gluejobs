import { z } from 'zod';
import { AmountString, ErrorCode, PlatformError } from '@gp/contracts';

export interface WalletBet {
  betId: string;
  roundId: string;
  playerId: string;
  currency: string;
  amount: bigint;
  state: 'RESERVED' | 'SETTLED' | 'REFUNDED';
  payout: bigint | null;
  /** Only for a stake reserved just now: the player must be shown a reality check. */
  realityCheckDue: boolean;
}

export interface ReserveBet {
  betId: string;
  roundId: string;
  playerId: string;
  currency: string;
  amount: bigint;
  /** For limits that are configured per game. */
  game: string;
  /** After this long the wallet returns the stake by itself, and the bet can no longer be paid. */
  ttlMs: number;
}

/** What the game engine needs of a wallet. Every call may be repeated with the same arguments. */
export interface BetWallet {
  /** Asks the rules and reserves the stake. A repetition is answered with what has become of the bet since. */
  reserve(bet: ReserveBet): Promise<WalletBet>;
  settle(betId: string, payout: bigint): Promise<WalletBet>;
  refund(betId: string): Promise<WalletBet>;
}

/** Largest answer that is read. A real one is below 1 kB. */
export const MAX_RESPONSE_BYTES = 64 * 1024;
const MAX_MESSAGE_LENGTH = 200;

const Answer = z.object({
  betId: z.string(), roundId: z.string(), playerId: z.string(), currency: z.string(), amount: AmountString, state: z.enum(['RESERVED', 'SETTLED', 'REFUNDED']),
  payout: AmountString.nullable(), realityCheckDue: z.boolean().optional(),
});

/** Always retryable: whatever has happened, the same request with the same ids finds out and does nothing twice. */
const unavailable = (message: string, detail: Record<string, unknown> = {}) => new PlatformError(ErrorCode.WALLET_UNAVAILABLE, message, { ...detail, retryable: true });
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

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
      throw unavailable('wallet returned an oversized response', { status: res.status });
    }
    chunks.push(value);
  }
}

/** The refusals that say something about the bet, each only with its own status. */
const REFUSALS: Record<string, number> = {
  [ErrorCode.VALIDATION]: 400, [ErrorCode.RULE_VIOLATION]: 403, [ErrorCode.INSUFFICIENT_FUNDS]: 409, [ErrorCode.IDEMPOTENCY_CONFLICT]: 409, [ErrorCode.INVALID_STATE]: 409,
  [ErrorCode.CURRENCY_INACTIVE]: 422, [ErrorCode.NOT_FOUND]: 404,
};
/** Services behind the wallet that did not answer. */
const BEHIND: ReadonlySet<unknown> = new Set([ErrorCode.LEDGER_UNAVAILABLE, ErrorCode.RULES_UNAVAILABLE]);

/**
 * HTTP client of the wallet. It fails closed: only a complete answer about exactly this bet, in the state that was asked for, is a
 * success, and only the wallet's own refusals are refusals. Everything else, every 5xx included, is one of the 503 codes and says
 * NOTHING about whether the money has moved: repeat the call with the same ids.
 */
export class HttpWalletClient implements BetWallet {
  /** `timeoutMs` covers one call from connecting to the end of the answer. `headers`: added to every request, for the authentication of the caller. */
  constructor(private readonly baseUrl: string, private readonly timeoutMs = 10_000, private readonly headers: () => Record<string, string> = () => ({})) {
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1) throw new Error('timeoutMs must be a positive integer');
  }

  async reserve(bet: ReserveBet): Promise<WalletBet> {
    const a = await this.call(bet.betId, '/v1/reservations', { ...bet, amount: bet.amount.toString() }, /^unknown currency /);
    if (a.roundId !== bet.roundId || a.playerId !== bet.playerId || a.currency !== bet.currency || a.amount !== bet.amount) throw unavailable('wallet answered about a different bet');
    return a;
  }

  async settle(betId: string, payout: bigint): Promise<WalletBet> {
    const a = await this.call(betId, `/v1/reservations/${encodeURIComponent(betId)}/settle`, { payout: payout.toString() });
    if (a.state !== 'SETTLED' || a.payout !== payout) throw unavailable('wallet did not confirm the settlement');
    return a;
  }

  async refund(betId: string): Promise<WalletBet> {
    const a = await this.call(betId, `/v1/reservations/${encodeURIComponent(betId)}/refund`, {});
    if (a.state !== 'REFUNDED') throw unavailable('wallet did not confirm the refund');
    return a;
  }

  /** `notFound`: what a 404 of the wallet itself says. One with other words comes from a wrong URL or version and proves nothing. */
  private async call(betId: string, path: string, body: unknown, notFound?: RegExp): Promise<WalletBet> {
    let status: number;
    let text: string;
    try {
      const res = await fetch(`${this.baseUrl}${path}`, {
        method: 'POST', headers: { ...this.headers(), 'content-type': 'application/json' }, body: JSON.stringify(body), redirect: 'manual', signal: AbortSignal.timeout(this.timeoutMs),
      });
      status = res.status;
      text = await readCapped(res);
    } catch (e) {
      if (e instanceof PlatformError) throw e;
      throw unavailable('wallet unreachable', { cause: String(e).slice(0, MAX_MESSAGE_LENGTH) });
    }
    let json: unknown;
    try { json = JSON.parse(text); } catch { json = undefined; }
    if (status !== 200 && status !== 201) throw this.failure(betId, status, json, notFound);
    const parsed = Answer.safeParse(json);
    if (!parsed.success) throw unavailable('wallet returned a malformed answer', { status });
    const { amount, payout, realityCheckDue, ...rest } = parsed.data;
    if (rest.betId !== betId) throw unavailable('wallet answered about a different bet');
    return { ...rest, amount: BigInt(amount), payout: payout === null ? null : BigInt(payout), realityCheckDue: realityCheckDue === true };
  }

  private failure(betId: string, status: number, json: unknown, notFound: RegExp | undefined): PlatformError {
    const error = isObject(json) && isObject(json.error) ? json.error : {};
    const detail = isObject(error.detail) ? error.detail : {};
    const message = typeof error.message === 'string' ? error.message : '';
    const code = error.code as ErrorCode;
    const isOurs = code !== ErrorCode.NOT_FOUND || (notFound ? notFound.test(message) : message === `unknown bet ${betId}`);
    if (typeof error.code === 'string' && Object.hasOwn(REFUSALS, code) && REFUSALS[code] === status && isOurs) return new PlatformError(code, message.slice(0, MAX_MESSAGE_LENGTH), detail);
    if (status === 503 && BEHIND.has(code)) return new PlatformError(code, message.slice(0, MAX_MESSAGE_LENGTH), { retryable: detail.retryable !== false });
    return unavailable(`wallet returned ${status}`, { status });
  }
}

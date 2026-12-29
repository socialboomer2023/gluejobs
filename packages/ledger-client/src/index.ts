import {
  ErrorCode, PlatformError, entryFromJson, requestToJson,
  type AccountBalance, type LedgerClient, type LedgerEntry, type LedgerEntryJson, type PostEntryRequest, type PostResult,
} from '@gp/contracts';

const unavailable = (msg: string, detail: Record<string, unknown> = {}) => new PlatformError(ErrorCode.LEDGER_UNAVAILABLE, msg, detail);
const INT_RE = /^-?\d+$/;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const KNOWN_CODES: readonly string[] = Object.values(ErrorCode);
const isKnownCode = (c: unknown): c is ErrorCode =>
  typeof c === 'string' && Object.hasOwn(ErrorCode, c) && KNOWN_CODES.includes(c);

/**
 * HTTP client for the ledger service. Failures fail closed with typed errors; a malformed
 * or truncated response is LEDGER_UNAVAILABLE, never a raw TypeError/SyntaxError.
 *
 * Retry contract: LEDGER_UNAVAILABLE on `post` is AMBIGUOUS — the entry may have been applied
 * before the response was lost. Callers must retry with the SAME idempotency key (safe: the
 * ledger replays the original entry) or call `find` before treating the operation as not done.
 * Never mint a new key for the same intent.
 */
export class HttpLedgerClient implements LedgerClient {
  constructor(private readonly baseUrl: string, private readonly timeoutMs = 5000) {}

  private async call(method: string, path: string, body?: unknown): Promise<{ status: number; json: unknown }> {
    let res: Response;
    let text: string;
    try {
      const signal = AbortSignal.timeout(this.timeoutMs);
      res = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers: body ? { 'content-type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
        signal,
      });
      text = await res.text(); // same signal covers the body read
    } catch (e) {
      throw unavailable('ledger unreachable', { cause: String(e) });
    }
    let json: unknown;
    try { json = JSON.parse(text); } catch { json = undefined; }
    if (!res.ok) {
      const err = isObj(json) ? json.error : undefined;
      if (isObj(err) && isKnownCode(err.code)) {
        throw new PlatformError(err.code, typeof err.message === 'string' ? err.message : 'ledger error', isObj(err.detail) ? err.detail : {});
      }
      throw unavailable(`ledger returned ${res.status}`, { status: res.status });
    }
    if (json === undefined) throw unavailable('ledger returned an unparseable response', { status: res.status });
    return { status: res.status, json };
  }

  async post(req: PostEntryRequest): Promise<PostResult> {
    const { json } = await this.call('POST', '/v1/entries', requestToJson(req));
    if (!isObj(json) || !isObj(json.entry) || typeof json.replayed !== 'boolean') throw unavailable('malformed ledger response');
    return { entry: this.parseEntry(json.entry), replayed: json.replayed };
  }

  async find(client: string, idempotencyKey: string): Promise<LedgerEntry | null> {
    let json: unknown;
    try {
      ({ json } = await this.call('GET', `/v1/entries/lookup?client=${encodeURIComponent(client)}&key=${encodeURIComponent(idempotencyKey)}`));
    } catch (e) {
      if (e instanceof PlatformError && e.code === ErrorCode.NOT_FOUND && (e.detail as Record<string, unknown> | undefined)?.resource === 'entry') return null;
      if (e instanceof PlatformError && e.code === ErrorCode.NOT_FOUND) throw unavailable('ledger route not found', { status: 404 });
      throw e;
    }
    if (!isObj(json) || !isObj(json.entry)) throw unavailable('malformed ledger response');
    return this.parseEntry(json.entry);
  }

  async balance(currency: string, accountId: string): Promise<bigint> {
    const { json } = await this.call('GET', `/v1/balances/${encodeURIComponent(currency)}/${encodeURIComponent(accountId)}`);
    if (!isObj(json) || typeof json.balance !== 'string' || !INT_RE.test(json.balance)) throw unavailable('malformed ledger response');
    return BigInt(json.balance);
  }

  async balances(currency: string, prefix: string): Promise<AccountBalance[]> {
    const { json } = await this.call('GET', `/v1/balances/${encodeURIComponent(currency)}?prefix=${encodeURIComponent(prefix)}`);
    if (!isObj(json) || !Array.isArray(json.balances)) throw unavailable('malformed ledger response');
    return json.balances.map((b: unknown) => {
      if (!isObj(b) || typeof b.accountId !== 'string' || typeof b.balance !== 'string' || !INT_RE.test(b.balance)) throw unavailable('malformed ledger response');
      return { accountId: b.accountId, balance: BigInt(b.balance) };
    });
  }

  private parseEntry(raw: Record<string, unknown>): LedgerEntry {
    try { return entryFromJson(raw as unknown as LedgerEntryJson); } catch (e) { throw unavailable('malformed entry from ledger', { cause: String(e) }); }
  }
}

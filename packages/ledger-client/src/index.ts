import {
  ErrorCode, PlatformError, PlayerActivityJsonSchema, entryFromJson, requestToJson,
  type AccountBalance, type ActivityQuery, type LedgerActivityReader, type LedgerClient, type LedgerEntry, type LedgerEntryJson, type PlayerActivity, type PostEntryRequest, type PostResult,
} from '@gp/contracts';

const unavailable = (msg: string, detail: Record<string, unknown> = {}) => new PlatformError(ErrorCode.LEDGER_UNAVAILABLE, msg, detail);
const INT_RE = /^-?\d+$/;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
/** The definitive refusals callers act on: with one of these on a 4xx, the ledger did not apply the request. */
const REFUSALS: ReadonlySet<unknown> = new Set<ErrorCode>([ErrorCode.VALIDATION, ErrorCode.INSUFFICIENT_FUNDS, ErrorCode.IDEMPOTENCY_CONFLICT]);

interface RawResponse { status: number; ok: boolean; json: unknown }

const errorOf = (json: unknown): Record<string, unknown> => (isObj(json) && isObj(json.error) ? json.error : {});

/** Maps a non-2xx response to the error callers see. */
const failure = ({ status, json }: RawResponse): PlatformError => {
  const err = errorOf(json);
  if (status >= 400 && status < 500 && REFUSALS.has(err.code)) {
    return new PlatformError(err.code as ErrorCode, typeof err.message === 'string' ? err.message : 'ledger error', isObj(err.detail) ? err.detail : {});
  }
  return unavailable(`ledger returned ${status}`, { status, ...(typeof err.code === 'string' ? { code: err.code } : {}) });
};

/**
 * HTTP client for the ledger service. Failures fail closed with typed errors. Only VALIDATION, INSUFFICIENT_FUNDS and
 * IDEMPOTENCY_CONFLICT on a 4xx response pass through. Everything else is LEDGER_UNAVAILABLE: no response, every 5xx
 * (including a typed INTERNAL), an unknown route, any other code, and a malformed or truncated response. `find` returns
 * null only when the ledger says that the entry itself does not exist.
 *
 * Retry contract: any LEDGER_UNAVAILABLE on `post` is AMBIGUOUS, whatever its cause: the entry may have been applied, or
 * may still be applied after this call returned. Callers must retry with the SAME idempotency key (safe: the
 * ledger replays the original entry) or call `find` before treating the operation as not done.
 * Never mint a new key for the same intent.
 */
export class HttpLedgerClient implements LedgerClient, LedgerActivityReader {
  /** `headers`: added to every request, for the authentication of the caller. */
  constructor(private readonly baseUrl: string, private readonly timeoutMs = 5000, private readonly headers: () => Record<string, string> = () => ({})) {}

  private async request(method: string, path: string, body?: unknown): Promise<RawResponse> {
    let res: Response;
    let text: string;
    try {
      const signal = AbortSignal.timeout(this.timeoutMs);
      res = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers: { ...this.headers(), ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal,
      });
      text = await res.text(); // same signal covers the body read
    } catch (e) {
      throw unavailable('ledger unreachable', { cause: String(e) });
    }
    let json: unknown;
    try { json = JSON.parse(text); } catch { json = undefined; }
    return { status: res.status, ok: res.ok, json };
  }

  /** The parsed body of a 2xx response; throws for anything else. */
  private unwrap(res: RawResponse): unknown {
    if (!res.ok) throw failure(res);
    if (res.json === undefined) throw unavailable('ledger returned an unparseable response', { status: res.status });
    return res.json;
  }

  async post(req: PostEntryRequest): Promise<PostResult> {
    const json = this.unwrap(await this.request('POST', '/v1/entries', requestToJson(req)));
    if (!isObj(json) || !isObj(json.entry) || typeof json.replayed !== 'boolean') throw unavailable('malformed ledger response');
    return { entry: this.parseEntry(json.entry), replayed: json.replayed };
  }

  async find(client: string, idempotencyKey: string): Promise<LedgerEntry | null> {
    const res = await this.request('GET', `/v1/entries/lookup?client=${encodeURIComponent(client)}&key=${encodeURIComponent(idempotencyKey)}`);
    const err = errorOf(res.json);
    if (res.status === 404 && err.code === ErrorCode.NOT_FOUND && isObj(err.detail) && err.detail.resource === 'entry') return null;
    const json = this.unwrap(res);
    if (!isObj(json) || !isObj(json.entry)) throw unavailable('malformed ledger response');
    return this.parseEntry(json.entry);
  }

  async balance(currency: string, accountId: string): Promise<bigint> {
    const json = this.unwrap(await this.request('GET', `/v1/balances/${encodeURIComponent(currency)}/${encodeURIComponent(accountId)}`));
    if (!isObj(json) || typeof json.balance !== 'string' || !INT_RE.test(json.balance)) throw unavailable('malformed ledger response');
    return BigInt(json.balance);
  }

  async balances(currency: string, prefix: string): Promise<AccountBalance[]> {
    const json = this.unwrap(await this.request('GET', `/v1/balances/${encodeURIComponent(currency)}?prefix=${encodeURIComponent(prefix)}`));
    if (!isObj(json) || !Array.isArray(json.balances)) throw unavailable('malformed ledger response');
    return json.balances.map((b: unknown) => {
      if (!isObj(b) || typeof b.accountId !== 'string' || typeof b.balance !== 'string' || !INT_RE.test(b.balance)) throw unavailable('malformed ledger response');
      return { accountId: b.accountId, balance: BigInt(b.balance) };
    });
  }

  /** Refuses an answer that is malformed, contradicts itself, or is about another player, currency or window. */
  async activity({ playerId, currency, from, to }: ActivityQuery): Promise<PlayerActivity> {
    for (const d of [from, to]) if (!(d instanceof Date) || Number.isNaN(d.getTime())) throw new PlatformError(ErrorCode.VALIDATION, 'from and to must be valid dates');
    const query = new URLSearchParams({ currency, from: from.toISOString(), to: to.toISOString() });
    const parsed = PlayerActivityJsonSchema.safeParse(this.unwrap(await this.request('GET', `/v1/players/${encodeURIComponent(playerId)}/activity?${query}`)));
    if (!parsed.success) throw unavailable('malformed ledger response');
    const a = parsed.data;
    if (a.playerId !== playerId || a.currency !== currency || a.from.getTime() !== from.getTime() || a.to.getTime() !== to.getTime()) {
      throw unavailable('ledger answered a different activity query');
    }
    return a;
  }

  private parseEntry(raw: Record<string, unknown>): LedgerEntry {
    try { return entryFromJson(raw as unknown as LedgerEntryJson); } catch (e) { throw unavailable('malformed entry from ledger', { cause: String(e) }); }
  }
}

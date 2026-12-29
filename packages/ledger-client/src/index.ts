import {
  ErrorCode, PlatformError, entryFromJson, requestToJson,
  type AccountBalance, type LedgerClient, type LedgerEntry, type LedgerEntryJson, type PostEntryRequest, type PostResult,
} from '@gp/contracts';

/** HTTP client for the ledger service. Network failures fail closed as LEDGER_UNAVAILABLE. */
export class HttpLedgerClient implements LedgerClient {
  constructor(private readonly baseUrl: string, private readonly timeoutMs = 5000) {}

  private async call(method: string, path: string, body?: unknown): Promise<{ status: number; json: any }> {
    let res: Response;
    try {
      res = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers: body ? { 'content-type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      throw new PlatformError(ErrorCode.LEDGER_UNAVAILABLE, 'ledger unreachable', { cause: String(e) });
    }
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = json?.error;
      if (err?.code && err.code in ErrorCode) throw new PlatformError(err.code, err.message, err.detail ?? {});
      throw new PlatformError(ErrorCode.LEDGER_UNAVAILABLE, `ledger returned ${res.status}`);
    }
    return { status: res.status, json };
  }

  async post(req: PostEntryRequest): Promise<PostResult> {
    const { json } = await this.call('POST', '/v1/entries', requestToJson(req));
    return { entry: entryFromJson(json.entry as LedgerEntryJson), replayed: json.replayed };
  }

  async find(client: string, idempotencyKey: string): Promise<LedgerEntry | null> {
    try {
      const { json } = await this.call('GET', `/v1/entries/lookup?client=${encodeURIComponent(client)}&key=${encodeURIComponent(idempotencyKey)}`);
      return entryFromJson(json.entry as LedgerEntryJson);
    } catch (e) {
      if (e instanceof PlatformError && e.code === ErrorCode.NOT_FOUND) return null;
      throw e;
    }
  }

  async balance(currency: string, accountId: string): Promise<bigint> {
    const { json } = await this.call('GET', `/v1/balances/${currency}/${encodeURIComponent(accountId)}`);
    return BigInt(json.balance);
  }

  async balances(currency: string, prefix: string): Promise<AccountBalance[]> {
    const { json } = await this.call('GET', `/v1/balances/${currency}?prefix=${encodeURIComponent(prefix)}`);
    return json.balances.map((b: { accountId: string; balance: string }) => ({ accountId: b.accountId, balance: BigInt(b.balance) }));
  }
}

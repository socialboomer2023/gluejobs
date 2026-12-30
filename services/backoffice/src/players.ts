import { ErrorCode, PlatformError, type PlayerStatus } from '@gp/contracts';
import { path, type Upstream } from '@gp/service-kit';

export interface PlayerSources { player: Upstream; wallet: Upstream; ledger: Upstream; rules: Upstream; rgs: Upstream; cashier: Upstream; gateway: Upstream }
export interface PlayerRecord { id: string; status: PlayerStatus; selfExcludedUntil: string | null; jurisdiction: string; kycLevel: number }

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Players as operators see them, put together from the services that own the data. Nothing is stored here. */
export class PlayerDesk {
  constructor(private readonly s: PlayerSources) {}

  async get(playerId: string, requestId?: string): Promise<PlayerRecord> {
    if (!UUID_RE.test(playerId)) throw new PlatformError(ErrorCode.NOT_FOUND, 'player not found');
    return this.s.player.call('GET', path`/v1/players/${playerId}`, requestId ? { requestId } : {});
  }

  /** By player id, exact e-mail address or beginning of the user name. */
  async search(q: string, requestId?: string): Promise<{ playerId: string; username: string | null; email: string | null }[]> {
    const o = requestId ? { requestId } : {};
    const text = q.trim();
    if (!UUID_RE.test(text)) return (await this.s.gateway.call('GET', '/v1/accounts', { query: { q: text }, ...o })).accounts;
    try {
      const p = await this.get(text, requestId);
      const { account } = await this.s.gateway.call('GET', path`/v1/accounts/${p.id}`, o);
      return [{ playerId: p.id, username: account?.username ?? null, email: null }];
    } catch (e) {
      if (e instanceof PlatformError && e.code === ErrorCode.NOT_FOUND) return [];
      throw e;
    }
  }

  async currencies(): Promise<{ code: string; kind: string; exponent: number; active: boolean }[]> { return (await this.s.wallet.call('GET', '/v1/currencies')).currencies; }

  /** One page about a player. A part whose service does not answer is null and named in `unavailable`; the rest is shown. */
  async detail(playerId: string, requestId?: string) {
    const o = requestId ? { requestId } : {};
    const player = await this.get(playerId, requestId);
    const id = player.id;
    const parts = {
      account: this.s.gateway.call('GET', path`/v1/accounts/${id}`, o).then((r) => r.account),
      balances: this.currencies().then((all) => Promise.all(all.map(async (c) => {
        const b = await this.s.wallet.call('GET', path`/v1/players/${id}/balances/${c.code}`, o);
        return { currency: c.code, kind: c.kind, exponent: c.exponent, cash: b.cash as string, reserved: b.reserved as string };
      }))),
      limits: this.s.rules.call('GET', path`/v1/players/${id}/limits`, o).then((r) => r.limits),
      entries: this.s.ledger.call('GET', path`/v1/players/${id}/entries`, { query: { limit: '50' }, ...o }).then((r) => (r.entries as any[]).map((e) => ({ id: e.id, kind: e.kind, ref: e.ref, currency: e.currency, createdAt: e.createdAt, cash: e.cash, reserved: e.reserved }))),
      history: this.s.rgs.call('GET', path`/v1/players/${id}/history`, { query: { limit: '50' }, ...o }).then((r) => r.items),
      deposits: this.s.cashier.call('GET', path`/v1/players/${id}/deposits`, o).then((r) => r.deposits),
    };
    const names = Object.keys(parts) as (keyof typeof parts)[];
    const results = await Promise.allSettled(names.map((n) => parts[n]));
    return {
      player, ...(Object.fromEntries(names.map((n, i) => [n, results[i]!.status === 'fulfilled' ? (results[i] as PromiseFulfilledResult<unknown>).value : null])) as Record<keyof typeof parts, any>),
      unavailable: names.filter((_, i) => results[i]!.status === 'rejected'),
    };
  }

  setStatus(playerId: string, q: { status: PlayerStatus; reason: string; actor: string }, requestId?: string): Promise<PlayerRecord> {
    return this.s.player.call('PUT', path`/v1/players/${playerId}/status`, { body: q, ...(requestId ? { requestId } : {}) });
  }
  setLimit(playerId: string, q: object, requestId?: string) { return this.s.rules.call('PUT', path`/v1/players/${playerId}/limits`, { body: q, ...(requestId ? { requestId } : {}) }); }
}

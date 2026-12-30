export interface ApiFailure { code: string; message: string; detail: Record<string, unknown>; status: number }
/** A refusal or an outage, in words that can be shown. */
export class ApiError extends Error implements ApiFailure {
  override name = 'ApiError';
  constructor(readonly status: number, readonly code: string, message: string, readonly detail: Record<string, unknown> = {}) { super(message); }
  /** Nobody can tell whether it has happened: the same request, with the same key, may be sent again. */
  get retryable(): boolean { return this.status === 0 || (this.status === 503 && this.detail.retryable !== false); }
  get reason(): string | undefined { return typeof this.detail.reason === 'string' ? this.detail.reason : typeof this.detail.rule === 'string' ? this.detail.rule : undefined; }
}

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;
export interface ApiOptions {
  base: string;
  /** Gets a new token when the old one has expired, or null: log in again. */
  renew?: () => Promise<string | null>;
  /** The session is over. */
  onLoggedOut?: () => void;
  fetch?: Fetch;
  sleep?: (ms: number) => Promise<void>;
}

const TRIES = 4;

/** Calls one of the two APIs. The token lives in this object and nowhere else: neither in storage nor in a URL. */
export class Api {
  token: string | null = null;
  constructor(private readonly o: ApiOptions) {}

  get<T = any>(path: string): Promise<T> { return this.send<T>('GET', path); }
  post<T = any>(path: string, body: object = {}): Promise<T> { return this.send<T>('POST', path, body); }
  put<T = any>(path: string, body: object): Promise<T> { return this.send<T>('PUT', path, body); }
  delete<T = any>(path: string): Promise<T> { return this.send<T>('DELETE', path); }

  /**
   * Repeats what got no answer. That is safe for every request here: those that move money carry a key by which the server knows them
   * again. Logins and registrations use `once`.
   */
  private async send<T>(method: string, path: string, body?: object): Promise<T> {
    for (let n = 1; ; n++) {
      try { return await this.withToken<T>(method, path, body); } catch (e) {
        if (!(e instanceof ApiError) || !e.retryable || n >= TRIES) throw e;
        await (this.o.sleep ?? ((ms) => new Promise((ok) => setTimeout(ok, ms))))(250 * 2 ** (n - 1));
      }
    }
  }

  private async withToken<T>(method: string, path: string, body?: object): Promise<T> {
    const used = this.token;
    try { return await this.once<T>(method, path, body); } catch (e) {
      if (!(e instanceof ApiError) || e.status !== 401 || used === null) throw e;
      if (this.token === used) this.token = (await this.o.renew?.()) ?? null; // else another request has renewed it meanwhile
      if (this.token === null) { this.o.onLoggedOut?.(); throw e; }
      return this.once<T>(method, path, body);
    }
  }

  async once<T = any>(method: string, path: string, body?: object): Promise<T> {
    let res: Response;
    try {
      res = await (this.o.fetch ?? fetch)(this.o.base + path, {
        method, credentials: 'same-origin', cache: 'no-store', headers: { ...(this.token === null ? {} : { authorization: `Bearer ${this.token}` }), ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch { throw new ApiError(0, 'OFFLINE', 'No connection. Check your network and try again.'); }
    const answer = (await res.json().catch(() => undefined)) as { error?: Partial<ApiFailure> } | undefined;
    if (res.ok) return answer as T;
    throw new ApiError(res.status, answer?.error?.code ?? 'UNKNOWN', answer?.error?.message ?? 'The service is not available at the moment.', answer?.error?.detail ?? {});
  }
}

/** A key by which the server knows a repeated request again. */
export function newKey(): string {
  return [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const WORDS: Record<string, string> = {
  seat_taken: 'Somebody else has just taken this seat.', max_seats_per_player: 'You cannot take more seats.', decision_time_over: 'The time to decide was over.', illegal_action: 'That is not possible with this hand.', hand_over: 'This hand is over.', nothing_to_decide: 'There is nothing to decide for this seat.', superseded: 'You have chosen something else meanwhile.',
  betting_closed: 'Betting is closed for this round.', bet_min: 'This stake is below the minimum.', bet_max: 'This stake is above the maximum for this position.', exposure_limit: 'The table cannot take a bet of this size.', loss_limit: 'This would exceed your loss limit.',
  wager_limit: 'This would exceed your wager limit.', deposit_limit: 'This would exceed a deposit limit.', session_limit: 'You have reached the longest play time. Take a break first.', player_status: 'Your account cannot play or deposit at the moment.', self_exclusion: 'You have excluded yourself from playing.',
  self_approval: 'Somebody else has to approve this.', daily_cap: 'This exceeds what one operator may move in a day.', override_required: 'This player is not active. A credit needs a reason for the exception.', permission: 'Your role does not allow this.', operator_maximum: 'This is more than the operator allows.',
};
export const messageOf = (e: unknown): string => {
  if (!(e instanceof ApiError)) return 'Something went wrong. Please try again.';
  if (e.code === 'INSUFFICIENT_FUNDS') return 'Your balance is too low for this.';
  if (e.code === 'RATE_LIMITED') return `${e.message.charAt(0).toUpperCase()}${e.message.slice(1)}.`;
  const known = e.reason === undefined ? undefined : WORDS[e.reason];
  return known ?? `${e.message.charAt(0).toUpperCase()}${e.message.slice(1)}${/[.!?]$/.test(e.message) ? '' : '.'}`;
};

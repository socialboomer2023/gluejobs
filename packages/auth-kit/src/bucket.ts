export interface RateLimiterOptions {
  /** Requests at once. */
  capacity: number;
  perSecond: number;
  /** Most keys that are remembered. When there are more, those not seen for longest are forgotten. Default 100 000. */
  maxKeys?: number;
  /** Monotonic, in ms. */
  now?: () => number;
}

/** A token bucket per key, in the memory of this instance: with n instances behind a balancer the limit is up to n times as high. */
export class RateLimiter {
  /** In the order in which they were last used. */
  private readonly buckets = new Map<string, { tokens: number; at: number }>();
  private readonly now: () => number;
  constructor(private readonly o: RateLimiterOptions) { this.now = o.now ?? (() => performance.now()); }

  get size(): number { return this.buckets.size; }

  /** 0: go ahead. Otherwise nothing was taken, and this is the time to wait in ms. */
  take(key: string, cost = 1): number {
    const { capacity, perSecond, maxKeys = 100_000 } = this.o;
    const at = this.now();
    const b = this.buckets.get(key) ?? { tokens: capacity, at };
    const tokens = Math.min(capacity, b.tokens + ((at - b.at) / 1000) * perSecond);
    const enough = tokens >= cost;
    this.buckets.delete(key);
    this.buckets.set(key, { tokens: enough ? tokens - cost : tokens, at });
    if (this.buckets.size > maxKeys) this.buckets.delete(this.buckets.keys().next().value!);
    return enough ? 0 : Math.ceil(((cost - tokens) / perSecond) * 1000);
  }
}

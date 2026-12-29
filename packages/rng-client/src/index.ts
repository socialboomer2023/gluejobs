import { z } from 'zod';
import {
  ErrorCode, PlatformError, RNG_ID_RE,
  type DrawRequest, type DrawResult, type DrawSpec, type ResultProvider,
} from '@gp/contracts';

const DrawResultSchema = z.object({
  drawId: z.string().min(1),
  roundId: z.string().regex(RNG_ID_RE),
  drawSeq: z.number().int().min(0),
  purpose: z.string().regex(RNG_ID_RE),
  mode: z.enum(['standard', 'fair']),
  value: z.union([z.number().int(), z.array(z.number().int()), z.string().regex(/^[0-9a-f]+$/)]),
  seq: z.number().int().min(1),
});

/** `retryable` tells the caller whether trying again later may succeed: true for transport/5xx failures, false for malformed or mismatched answers. */
const unavailable = (message: string, detail: Record<string, unknown> = {}, retryable = false) => new PlatformError(ErrorCode.RNG_UNAVAILABLE, message, { ...detail, retryable });

/** Error codes the RNG service can return for a request it understood. Anything else, and every 5xx, is "unavailable". */
const PASS_THROUGH: ReadonlySet<string> = new Set([ErrorCode.VALIDATION, ErrorCode.IDEMPOTENCY_CONFLICT, ErrorCode.INVALID_STATE, ErrorCode.NOT_FOUND]);

/**
 * HTTP client for the RNG service. It fails closed: a network failure, timeout, 5xx or malformed answer is RNG_UNAVAILABLE,
 * and the caller must not start (or must void) the round: there is no fallback randomness.
 * Retrying a `draw` with the same (roundId, purpose, drawSeq) is always safe: the service returns the stored draw.
 */
export class HttpRngClient {
  constructor(private readonly baseUrl: string, private readonly timeoutMs = 5000) {}

  private async call(method: 'GET' | 'POST', path: string, body?: unknown): Promise<unknown> {
    let status: number;
    let text: string;
    try {
      const res = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers: body === undefined ? undefined : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      status = res.status;
      text = await res.text();
    } catch (e) {
      throw unavailable('rng unreachable', { cause: String(e) }, true);
    }
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw unavailable('rng returned a malformed response', { status });
    }
    if (status >= 200 && status < 300) return json;
    const err = (json as { error?: { code?: unknown; message?: unknown; detail?: unknown } } | null)?.error;
    const detail = typeof err?.detail === 'object' && err.detail !== null ? (err.detail as Record<string, unknown>) : {};
    // A NOT_FOUND that does not name a round is a wrong URL or version, not an unknown round: that is "unavailable".
    const understood = typeof err?.code === 'string' && PASS_THROUGH.has(err.code) && (err.code !== ErrorCode.NOT_FOUND || typeof detail.roundId === 'string');
    if (status < 500 && understood) {
      throw new PlatformError(err!.code as ErrorCode, typeof err!.message === 'string' ? err!.message : 'rng error', detail);
    }
    if (status >= 500) {
      const retryable = status === 503 && err?.code === ErrorCode.RNG_UNAVAILABLE && typeof detail.retryable === 'boolean' ? detail.retryable : true;
      throw unavailable(typeof err?.message === 'string' && err.code === ErrorCode.RNG_UNAVAILABLE ? err.message : `rng returned ${status}`, { status }, retryable);
    }
    throw unavailable(`rng returned ${status}`, { status });
  }

  async draw(req: DrawRequest): Promise<DrawResult> {
    const parsed = DrawResultSchema.safeParse(await this.call('POST', '/v1/draws', req));
    if (!parsed.success) throw unavailable('rng returned a malformed draw');
    const d = parsed.data;
    if (d.roundId !== req.roundId || d.drawSeq !== req.drawSeq || d.purpose !== req.spec.purpose) throw unavailable('rng answered a different draw than requested');
    return d;
  }

  async commit(roundId: string, clientSeed: string): Promise<{ commitment: string }> {
    const parsed = z.object({ commitment: z.string().regex(/^[0-9a-f]{64}$/) }).safeParse(await this.call('POST', `/v1/rounds/${encodeURIComponent(roundId)}/commit`, { clientSeed }));
    if (!parsed.success) throw unavailable('rng returned a malformed commitment');
    return parsed.data;
  }

  async close(roundId: string): Promise<{ state: 'CLOSED' | 'REVEALED' }> {
    const parsed = z.object({ state: z.enum(['CLOSED', 'REVEALED']) }).safeParse(await this.call('POST', `/v1/rounds/${encodeURIComponent(roundId)}/close`, {}));
    if (!parsed.success) throw unavailable('rng returned a malformed state');
    return parsed.data;
  }

  async reveal(roundId: string): Promise<{ serverSeed: string; commitment: string; clientSeed: string }> {
    const parsed = z
      .object({ serverSeed: z.string().regex(/^[0-9a-f]{64}$/), commitment: z.string().regex(/^[0-9a-f]{64}$/), clientSeed: z.string().min(1) })
      .safeParse(await this.call('POST', `/v1/rounds/${encodeURIComponent(roundId)}/reveal`, {}));
    if (!parsed.success) throw unavailable('rng returned a malformed reveal');
    return parsed.data;
  }
}

/**
 * Outcomes from our own RNG. `drawSeq` is the occurrence number of each purpose within the round (the second 'die' draw is
 * drawSeq 1), so calling getResults again for the same round and specs returns the same results and consumes no randomness.
 */
export class VirtualProvider implements ResultProvider {
  constructor(private readonly client: Pick<HttpRngClient, 'draw'>, private readonly mode: 'standard' | 'fair' = 'standard') {}

  async getResults(roundId: string, specs: DrawSpec[]): Promise<DrawResult[]> {
    const seen = new Map<string, number>();
    const out: DrawResult[] = [];
    for (const spec of specs) {
      const drawSeq = seen.get(spec.purpose) ?? 0;
      seen.set(spec.purpose, drawSeq + 1);
      out.push(await this.client.draw({ roundId, drawSeq, spec, mode: this.mode }));
    }
    return out;
  }
}

/** Placeholder for a live-studio feed: until one is configured it refuses, so a round can never start without a result source. */
export class LiveStudioProvider implements ResultProvider {
  async getResults(): Promise<DrawResult[]> {
    throw unavailable('live studio provider is not configured');
  }
}

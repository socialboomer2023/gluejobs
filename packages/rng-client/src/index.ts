import { z } from 'zod';
import {
  DrawRequestSchema, DrawSpecSchema, ErrorCode, PlatformError, RNG_ID_RE, isIsoInstant, validateDrawValue,
  type DrawRequest, type DrawResult, type DrawSpec, type LoggedDraw, type ResultProvider, type RoundRelease,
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

const instant = z.string().refine(isIsoInstant);

const LoggedDrawsSchema = z.object({
  draws: z.array(
    DrawResultSchema.extend({ spec: DrawSpecSchema, hash: z.string().regex(/^[0-9a-f]{64}$/), createdAt: instant }).refine((d) => d.spec.purpose === d.purpose && validateDrawValue(d.spec, d.value), 'does not fit its request'),
  ),
});

/** `retryable` tells the caller whether trying again later may succeed: true for transport/5xx failures, false for malformed or mismatched answers. */
const unavailable = (message: string, detail: Record<string, unknown> = {}, retryable = false) => new PlatformError(ErrorCode.RNG_UNAVAILABLE, message, { ...detail, retryable });

/** Largest answer that is read. The largest legitimate one, a shuffle of 10 000, is about 60 kB. */
export const MAX_RESPONSE_BYTES = 1024 * 1024;
/** Longest error message of the server that is passed on, in characters. */
const MAX_MESSAGE_LENGTH = 200;
/** Most specs in one `VirtualProvider.getResults` call. */
export const MAX_SPECS = 1000;

/** Kept for compatibility: the function now lives in @gp/contracts, where the audit uses it too. */
export { validateDrawValue };

const validation = (message: string, detail: Record<string, unknown> = {}) => new PlatformError(ErrorCode.VALIDATION, message, detail);

/** Reads a body of at most MAX_RESPONSE_BYTES (after decompression); hangs up as soon as it proves larger. */
async function readCapped(res: Response): Promise<string> {
  const tooLarge = () => unavailable('rng returned an oversized response', { status: res.status });
  if (!res.body) return '';
  if (Number(res.headers.get('content-length')) > MAX_RESPONSE_BYTES) {
    await res.body.cancel().catch(() => undefined);
    throw tooLarge();
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return new TextDecoder().decode(Buffer.concat(chunks));
    size += value.byteLength;
    if (size > MAX_RESPONSE_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw tooLarge();
    }
    chunks.push(value);
  }
}

/** Error codes the RNG service can return for a request it understood. Anything else, and every 5xx, is "unavailable". */
const PASS_THROUGH: ReadonlySet<string> = new Set([ErrorCode.VALIDATION, ErrorCode.IDEMPOTENCY_CONFLICT, ErrorCode.INVALID_STATE, ErrorCode.NOT_FOUND]);

/**
 * HTTP client for the RNG service. It fails closed: a network failure, timeout, 5xx, malformed or oversized answer is
 * RNG_UNAVAILABLE, and the caller must not start (or must void) the round: there is no fallback randomness. The same holds for a
 * draw that is not an answer to the request: another round, purpose or mode, or a value the spec cannot produce.
 * Retrying a `draw` with the same (roundId, purpose, drawSeq) is always safe: the service returns the stored draw.
 */
export class HttpRngClient {
  /** `timeoutMs` belongs to the client: it applies to each request separately, from connecting to the end of the answer. */
  /** `headers`: added to every request, for the authentication of the caller. */
  constructor(private readonly baseUrl: string, private readonly timeoutMs = 5000, private readonly headers: () => Record<string, string> = () => ({})) {}

  private async call(method: 'GET' | 'POST', path: string, body?: unknown): Promise<unknown> {
    let status: number;
    let text: string;
    try {
      const res = await fetch(`${this.baseUrl}${path}`, {
        method,
        headers: { ...this.headers(), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      status = res.status;
      text = await readCapped(res);
    } catch (e) {
      if (e instanceof PlatformError) throw e;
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
    const message = typeof err?.message === 'string' ? err.message.slice(0, MAX_MESSAGE_LENGTH) : undefined;
    const detail = typeof err?.detail === 'object' && err.detail !== null && !Array.isArray(err.detail) ? (err.detail as Record<string, unknown>) : {};
    // A NOT_FOUND that does not name a round is a wrong URL or version, not an unknown round: that is "unavailable".
    const understood = typeof err?.code === 'string' && PASS_THROUGH.has(err.code) && (err.code !== ErrorCode.NOT_FOUND || typeof detail.roundId === 'string');
    if (status < 500 && understood) {
      throw new PlatformError(err!.code as ErrorCode, message ?? 'rng error', detail);
    }
    if (status >= 500) {
      const retryable = status === 503 && err?.code === ErrorCode.RNG_UNAVAILABLE && typeof detail.retryable === 'boolean' ? detail.retryable : true;
      throw unavailable(message !== undefined && err?.code === ErrorCode.RNG_UNAVAILABLE ? message : `rng returned ${status}`, { status }, retryable);
    }
    throw unavailable(`rng returned ${status}`, { status });
  }

  /** An invalid request is refused with VALIDATION and never sent. */
  async draw(raw: DrawRequest): Promise<DrawResult> {
    const checked = DrawRequestSchema.safeParse(raw);
    if (!checked.success) throw validation('invalid draw request', { issues: checked.error.issues });
    const req: DrawRequest = checked.data;
    const parsed = DrawResultSchema.safeParse(await this.call('POST', '/v1/draws', req));
    if (!parsed.success) throw unavailable('rng returned a malformed draw');
    const d = parsed.data;
    if (d.roundId !== req.roundId || d.drawSeq !== req.drawSeq || d.purpose !== req.spec.purpose) throw unavailable('rng answered a different draw than requested');
    if (d.mode !== (req.mode ?? 'standard')) throw unavailable('rng answered in a different mode than requested');
    if (!validateDrawValue(req.spec, d.value)) throw unavailable('rng returned a value that does not fit the request');
    return d;
  }

  /** Step 1 of a provably-fair round. Show the commitment to the player before asking for their client seed. */
  async commit(roundId: string): Promise<{ commitment: string }> {
    const parsed = z.object({ commitment: z.string().regex(/^[0-9a-f]{64}$/) }).safeParse(await this.call('POST', `/v1/rounds/${encodeURIComponent(roundId)}/commit`, {}));
    if (!parsed.success) throw unavailable('rng returned a malformed commitment');
    return parsed.data;
  }

  /** Step 2: stores the player's client seed, once, before the first fair draw. A retry with the same value is safe. */
  async setClientSeed(roundId: string, clientSeed: string): Promise<{ clientSeed: string }> {
    const parsed = z.object({ clientSeed: z.string() }).safeParse(await this.call('POST', `/v1/rounds/${encodeURIComponent(roundId)}/client-seed`, { clientSeed }));
    if (!parsed.success) throw unavailable('rng returned a malformed client seed');
    if (parsed.data.clientSeed !== clientSeed) throw unavailable('rng stored a different client seed than requested');
    return parsed.data;
  }

  /**
   * Every draw that was ever logged for a round, in the order of the log. For auditors: compare it with the draws the published
   * rules allow, because an extra draw is as suspicious as a missing one. Never makes a draw. Empty for an unknown round.
   */
  async listDraws(roundId: string): Promise<LoggedDraw[]> {
    if (!RNG_ID_RE.test(roundId)) throw validation('invalid round id');
    const parsed = LoggedDrawsSchema.safeParse(await this.call('GET', `/v1/rounds/${encodeURIComponent(roundId)}/draws`));
    if (!parsed.success) throw unavailable('rng returned a malformed list of draws');
    if (parsed.data.draws.some((d) => d.roundId !== roundId)) throw unavailable('rng answered with draws of another round');
    return parsed.data.draws;
  }

  /**
   * Makes the RNG service refuse every draw of the round until `release`. Call it before anybody can know the round id. Safe to
   * repeat until the release. INVALID_STATE when the round has draws or was released already.
   */
  async hold(roundId: string): Promise<{ roundId: string; held: true }> {
    const parsed = z.object({ roundId: z.literal(roundId), held: z.literal(true) }).safeParse(await this.call('POST', `/v1/rounds/${encodeURIComponent(roundId)}/hold`, {}));
    if (!parsed.success) throw unavailable('rng did not confirm the hold');
    return parsed.data;
  }

  /** Lets the round be drawn. Safe to repeat: the first release counts, and every call gives its answer. */
  async release(roundId: string): Promise<RoundRelease> {
    const parsed = z
      .object({ roundId: z.literal(roundId), held: z.boolean(), afterSeq: z.number().int().min(0), releasedAt: instant })
      .safeParse(await this.call('POST', `/v1/rounds/${encodeURIComponent(roundId)}/release`, {}));
    if (!parsed.success) throw unavailable('rng returned a malformed release');
    return parsed.data;
  }

  async close(roundId: string): Promise<{ state: 'CLOSED' | 'REVEALED' }> {
    const parsed = z.object({ state: z.enum(['CLOSED', 'REVEALED']) }).safeParse(await this.call('POST', `/v1/rounds/${encodeURIComponent(roundId)}/close`, {}));
    if (!parsed.success) throw unavailable('rng returned a malformed state');
    return parsed.data;
  }

  /** `clientSeed` is null when the round never had one, and so no fair draws. */
  async reveal(roundId: string): Promise<{ serverSeed: string; commitment: string; clientSeed: string | null }> {
    const parsed = z
      .object({ serverSeed: z.string().regex(/^[0-9a-f]{64}$/), commitment: z.string().regex(/^[0-9a-f]{64}$/), clientSeed: z.string().min(1).nullable() })
      .safeParse(await this.call('POST', `/v1/rounds/${encodeURIComponent(roundId)}/reveal`, {}));
    if (!parsed.success) throw unavailable('rng returned a malformed reveal');
    return parsed.data;
  }
}

/**
 * Outcomes from our own RNG. `drawSeq` is the occurrence number of each purpose within the round (the second 'die' draw is
 * drawSeq 1), so calling getResults again for the same round and specs returns the same results and consumes no randomness.
 *
 * In `fair` mode the round must have been prepared: `commit(roundId)`, then `setClientSeed(roundId, ...)` with the seed the player
 * supplied after seeing the commitment. Until then getResults fails with NOT_FOUND or INVALID_STATE and draws nothing.
 */
export class VirtualProvider implements ResultProvider {
  constructor(private readonly client: Pick<HttpRngClient, 'draw'>, private readonly mode: 'standard' | 'fair' = 'standard') {}

  /**
   * Draws the specs strictly one after the other, in the order given. The first failure is thrown and nothing after it is drawn;
   * the draws before it stay stored. Calling again with the whole, unchanged list therefore resumes it: the stored draws are
   * returned as they were and only the missing ones are made. Never drop or reorder specs for a retry, that changes `drawSeq`.
   *
   * More than MAX_SPECS specs are refused with VALIDATION before anything is drawn. There is no time limit for the whole list:
   * the timeout of the client applies to each draw.
   */
  async getResults(roundId: string, specs: DrawSpec[]): Promise<DrawResult[]> {
    if (specs.length > MAX_SPECS) throw validation(`at most ${MAX_SPECS} specs per call`, { max: MAX_SPECS });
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

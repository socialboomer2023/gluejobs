import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestDatabase, type TestDatabase } from '@gp/db';
import { ErrorCode, PlatformError, type DrawRequest, type DrawSpec } from '@gp/contracts';
import { buildRngApp, createDrawService, DeterministicSeedSource, rngMigrations, testSealKey, verifyFairDraw } from '@gp/rng';
import { HttpRngClient, LiveStudioProvider, MAX_RESPONSE_BYTES, MAX_SPECS, validateDrawValue, VirtualProvider } from './index';

const SEAL_KEY = testSealKey(4);
const wheel: DrawSpec = { kind: 'int', purpose: 'wheel', min: 0, max: 36 };

/** A tiny server returning scripted responses, for the failure cases a real service would not produce. */
async function scripted(status: number, body: string): Promise<{ url: string; close(): Promise<void> }> {
  const server: Server = createServer((_req, res) => { res.statusCode = status; res.setHeader('content-type', 'application/json'); res.end(body); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => new Promise((r) => server.close(() => r())) };
}

describe('against the real RNG service', () => {
  let db: TestDatabase;
  let app: ReturnType<typeof buildRngApp>;
  let service: Awaited<ReturnType<typeof createDrawService>>;
  let client: HttpRngClient;
  beforeAll(async () => {
    db = await createTestDatabase('rngc', [rngMigrations]);
    service = await createDrawService({ pool: db.pool, seedSource: new DeterministicSeedSource('client'), sealKey: SEAL_KEY });
    app = buildRngApp(service);
    client = new HttpRngClient(await app.listen({ port: 0, host: '127.0.0.1' }));
  });
  afterAll(async () => { await app?.close(); await service?.shutdown(); await db?.drop(); });

  it('a hold keeps a round from being drawn, over the real API', async () => {
    expect(await client.hold('gated')).toEqual({ roundId: 'gated', held: true });
    await expect(client.draw({ roundId: 'gated', drawSeq: 0, spec: wheel })).rejects.toMatchObject({ code: ErrorCode.INVALID_STATE, detail: { reason: 'round_not_released' } });
    const release = await client.release('gated');
    expect(release).toEqual({ roundId: 'gated', held: true, afterSeq: expect.any(Number), releasedAt: expect.any(String) });
    expect((await client.draw({ roundId: 'gated', drawSeq: 0, spec: wheel })).seq).toBeGreaterThan(release.afterSeq);
  });

  it('draws and replays', async () => {
    const a = await client.draw({ roundId: 'c1', drawSeq: 0, spec: wheel });
    expect(a).toMatchObject({ roundId: 'c1', purpose: 'wheel', mode: 'standard' });
    expect(await client.draw({ roundId: 'c1', drawSeq: 0, spec: wheel })).toEqual(a);
  });

  it('passes typed client errors through', async () => {
    await client.draw({ roundId: 'c2', drawSeq: 0, spec: wheel });
    await expect(client.draw({ roundId: 'c2', drawSeq: 0, spec: { ...wheel, max: 5 } })).rejects.toMatchObject({ code: ErrorCode.IDEMPOTENCY_CONFLICT });
    await expect(client.draw({ roundId: 'bad id', drawSeq: 0, spec: wheel })).rejects.toMatchObject({ code: ErrorCode.VALIDATION });
    await expect(client.close('missing')).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
  });

  it('VirtualProvider numbers repeated purposes and is idempotent per round', async () => {
    const provider = new VirtualProvider(client);
    const specs: DrawSpec[] = [{ kind: 'int', purpose: 'die', min: 1, max: 6 }, { kind: 'int', purpose: 'die', min: 1, max: 6 }, { kind: 'shuffle', purpose: 'deck', n: 52 }];
    const first = await provider.getResults('c3', specs);
    expect(first.map((r) => [r.purpose, r.drawSeq])).toEqual([['die', 0], ['die', 1], ['deck', 0]]);
    expect(await provider.getResults('c3', specs)).toEqual(first);
  });

  it('lists the logged draws of a round', async () => {
    const drawn = await client.draw({ roundId: 'listed', drawSeq: 0, spec: wheel });
    expect(await client.listDraws('listed')).toEqual([{ ...drawn, spec: wheel, hash: expect.stringMatching(/^[0-9a-f]{64}$/), createdAt: expect.stringMatching(/Z$/) }]);
    expect(await client.listDraws('no-draws')).toEqual([]);
    await expect(client.listDraws('bad id')).rejects.toMatchObject({ code: ErrorCode.VALIDATION });
  });

  it('accepts what the service really draws, for every kind and mode', async () => {
    const specs: DrawSpec[] = [
      wheel, { kind: 'int', purpose: 'one', min: -3, max: -3 }, { kind: 'int', purpose: 'wide', min: -Number.MAX_SAFE_INTEGER, max: -1 },
      { kind: 'shuffle', purpose: 's1', n: 1 }, { kind: 'shuffle', purpose: 's', n: 10_000 },
      { kind: 'weighted', purpose: 'w1', weights: [1] }, { kind: 'weighted', purpose: 'w', weights: Array.from({ length: 1000 }, (_, i) => i + 1) },
      { kind: 'bytes', purpose: 'b1', n: 1 }, { kind: 'bytes', purpose: 'b', n: 1024 },
    ];
    await client.commit('kinds-fair');
    await client.setClientSeed('kinds-fair', 'cs');
    for (const mode of ['standard', 'fair'] as const) {
      const out = await new VirtualProvider(client, mode).getResults(`kinds-${mode}`, specs);
      expect(out.map((d) => d.mode)).toEqual(specs.map(() => mode));
      out.forEach((d, i) => expect(validateDrawValue(specs[i]!, d.value)).toBe(true));
    }
  });

  it('VirtualProvider stops at the first failure, and a retry of the whole list resumes with the stored draws', async () => {
    const specs: DrawSpec[] = Array.from({ length: 6 }, (_, i) => ({ kind: 'int', purpose: i % 2 ? 'die' : 'coin', min: 0, max: 1_000_000_000 }));
    const asked: string[] = [];
    let running = 0;
    let failAt: number | undefined = 3;
    const seen: unknown[] = [];
    const provider = new VirtualProvider({
      draw: async (req: DrawRequest) => {
        expect(++running).toBe(1); // strictly one at a time
        try {
          asked.push(`${req.spec.purpose}-${req.drawSeq}`);
          if (asked.length - 1 === failAt) throw new PlatformError(ErrorCode.RNG_UNAVAILABLE, 'down', { retryable: true });
          const d = await client.draw(req);
          seen.push(d);
          return d;
        } finally { running--; }
      },
    });
    await expect(provider.getResults('partial', specs)).rejects.toMatchObject({ code: ErrorCode.RNG_UNAVAILABLE, detail: { retryable: true } });
    expect(asked).toEqual(['coin-0', 'die-0', 'coin-1', 'die-1']); // nothing after the failure
    const stored = [...seen];
    expect(stored).toHaveLength(3);
    failAt = undefined;
    const all = await provider.getResults('partial', specs);
    expect(all).toHaveLength(6);
    expect(all.slice(0, 3)).toEqual(stored); // the same draws, down to their ids and log positions
    expect(await provider.getResults('partial', specs)).toEqual(all);
  });

  it('a provably fair round verifies from the client side', async () => {
    const fair = new VirtualProvider(client, 'fair');
    const { commitment } = await client.commit('c4');
    await expect(fair.getResults('c4', [wheel])).rejects.toMatchObject({ code: ErrorCode.INVALID_STATE, message: 'client seed not set' });
    expect(await client.setClientSeed('c4', 'my-seed')).toEqual({ clientSeed: 'my-seed' });
    const [r] = await fair.getResults('c4', [wheel]);
    await client.close('c4');
    const reveal = await client.reveal('c4');
    expect(reveal).toMatchObject({ commitment, clientSeed: 'my-seed' });
    expect(verifyFairDraw({ serverSeedHex: reveal.serverSeed, commitment, clientSeed: 'my-seed', roundId: 'c4', drawSeq: 0, spec: wheel, claimed: r!.value })).toBe(true);
  });
});

describe('client seed', () => {
  it('passes the typed errors of setClientSeed through, and reveals a round without one', async () => {
    const db = await createTestDatabase('rngc_seed', [rngMigrations]);
    const service = await createDrawService({ pool: db.pool, seedSource: new DeterministicSeedSource('client-seed'), sealKey: SEAL_KEY });
    const app = buildRngApp(service);
    try {
      const client = new HttpRngClient(await app.listen({ port: 0, host: '127.0.0.1' }));
      await expect(client.setClientSeed('cs1', 'a')).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
      // @ts-expect-error a client seed is not a parameter of commit
      const { commitment } = await client.commit('cs1', 'a');
      await expect(client.setClientSeed('cs1', 'has space')).rejects.toMatchObject({ code: ErrorCode.VALIDATION });
      await client.setClientSeed('cs1', 'a');
      expect(await client.setClientSeed('cs1', 'a')).toEqual({ clientSeed: 'a' });
      await expect(client.setClientSeed('cs1', 'b')).rejects.toMatchObject({ code: ErrorCode.IDEMPOTENCY_CONFLICT });
      expect(await client.commit('cs1')).toEqual({ commitment });
      await client.close('cs1');
      await expect(client.setClientSeed('cs1', 'a')).rejects.toMatchObject({ code: ErrorCode.INVALID_STATE });
      await client.commit('cs2');
      await client.close('cs2');
      expect((await client.reveal('cs2')).clientSeed).toBeNull();
    } finally { await app.close(); await service.shutdown(); await db.drop(); }
  });

  it('refuses an answer that does not echo the client seed, or a malformed one', async () => {
    for (const body of ['{}', 'null', '{"clientSeed":"other"}', '{"clientSeed":null}', '{"clientSeed":["mine"]}']) {
      const s = await scripted(200, body);
      try { await expect(new HttpRngClient(s.url).setClientSeed('r', 'mine'), body).rejects.toMatchObject({ code: ErrorCode.RNG_UNAVAILABLE, detail: { retryable: false } }); } finally { await s.close(); }
    }
    const seeds = { serverSeed: 'a'.repeat(64), commitment: 'b'.repeat(64) };
    for (const clientSeed of [undefined, '', 5]) {
      const s = await scripted(200, JSON.stringify({ ...seeds, clientSeed }));
      try { await expect(new HttpRngClient(s.url).reveal('r'), String(clientSeed)).rejects.toMatchObject({ code: ErrorCode.RNG_UNAVAILABLE }); } finally { await s.close(); }
    }
  });
});

describe('fails closed', () => {
  const req = { roundId: 'f1', drawSeq: 0, spec: wheel };
  const good = { drawId: 'd', roundId: 'f1', drawSeq: 0, purpose: 'wheel', mode: 'standard', value: 5, seq: 1 };

  it('treats an unreachable service as RNG_UNAVAILABLE', async () => {
    await expect(new HttpRngClient('http://127.0.0.1:1', 500).draw(req)).rejects.toMatchObject({ code: ErrorCode.RNG_UNAVAILABLE });
  });

  it('treats 5xx, malformed bodies, wrong shapes and a different draw than requested as RNG_UNAVAILABLE', async () => {
    const cases: [number, string][] = [
      [500, JSON.stringify({ error: { code: 'INTERNAL', message: 'x', detail: {} } })],
      [503, 'not json'],
      [200, 'not json'],
      [200, '{}'],
      [200, JSON.stringify({ ...good, value: 1.5 })],
      [200, JSON.stringify({ ...good, mode: 'other' })],
      [200, JSON.stringify({ ...good, roundId: 'someone-else' })],
      [200, JSON.stringify({ ...good, drawSeq: 9 })],
      [404, JSON.stringify({ error: { code: 'NOT_FOUND', message: 'route not found', detail: {} } })], // wrong URL or version
      [409, JSON.stringify({ error: { code: 'toString', message: 'x', detail: {} } })],
      [400, JSON.stringify({ error: { code: 'INTERNAL', message: 'x', detail: {} } })],
    ];
    for (const [status, body] of cases) {
      const s = await scripted(status, body);
      try {
        await expect(new HttpRngClient(s.url).draw(req)).rejects.toMatchObject({ code: ErrorCode.RNG_UNAVAILABLE });
      } finally {
        await s.close();
      }
    }
  });

  it('passes a NOT_FOUND through only when it names the round', async () => {
    const s = await scripted(404, JSON.stringify({ error: { code: 'NOT_FOUND', message: 'round has no commitment', detail: { roundId: 'f1' } } }));
    try {
      await expect(new HttpRngClient(s.url).draw({ ...req, mode: 'fair' })).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND, detail: { roundId: 'f1' } });
    } finally {
      await s.close();
    }
  });

  it('propagates detail.retryable from a server RNG_UNAVAILABLE and defaults it otherwise', async () => {
    const body = (detail: unknown) => JSON.stringify({ error: { code: 'RNG_UNAVAILABLE', message: 'down', detail } });
    const cases: [number, string, boolean][] = [
      [503, body({ retryable: false }), false],
      [503, body({ retryable: true }), true],
      [503, body({ retryable: 'yes' }), true],
      [503, body({}), true],
      [500, JSON.stringify({ error: { code: 'INTERNAL', message: 'x', detail: {} } }), true],
      [503, 'not json', false],
      [200, '{}', false],
      [200, JSON.stringify({ ...good, roundId: 'someone-else' }), false],
    ];
    for (const [status, text, retryable] of cases) {
      const s = await scripted(status, text);
      try {
        await expect(new HttpRngClient(s.url).draw(req)).rejects.toMatchObject({ code: ErrorCode.RNG_UNAVAILABLE, detail: { retryable } });
      } finally {
        await s.close();
      }
    }
    await expect(new HttpRngClient('http://127.0.0.1:1', 500).draw(req)).rejects.toMatchObject({ code: ErrorCode.RNG_UNAVAILABLE, detail: { retryable: true } });
  });

  it('accepts a well-formed answer', async () => {
    const s = await scripted(200, JSON.stringify(good));
    try {
      expect(await new HttpRngClient(s.url).draw(req)).toEqual(good);
    } finally {
      await s.close();
    }
  });

  it('LiveStudioProvider refuses until configured', async () => {
    await expect(new LiveStudioProvider().getResults()).rejects.toMatchObject({ code: ErrorCode.RNG_UNAVAILABLE });
  });
});

const permutation = (n: number) => Array.from({ length: n }, (_, i) => n - 1 - i);
const int = (min: number, max: number): DrawSpec => ({ kind: 'int', purpose: 'p', min, max });
const shuffleOf = (n: number): DrawSpec => ({ kind: 'shuffle', purpose: 'p', n });
const weighted = (...weights: number[]): DrawSpec => ({ kind: 'weighted', purpose: 'p', weights });
const bytes = (n: number): DrawSpec => ({ kind: 'bytes', purpose: 'p', n });
const MAX = Number.MAX_SAFE_INTEGER;

const VALID: [DrawSpec, unknown][] = [
  [int(0, 36), 0], [int(0, 36), 17], [int(0, 36), 36], [int(-5, -1), -5], [int(-5, -1), -1], [int(7, 7), 7], [int(-MAX, -1), -MAX], [int(1, MAX), MAX],
  [shuffleOf(1), [0]], [shuffleOf(5), [0, 1, 2, 3, 4]], [shuffleOf(5), [4, 2, 0, 1, 3]], [shuffleOf(10_000), permutation(10_000)],
  [weighted(1, 2), 0], [weighted(1, 2), 1], [weighted(9), 0], [weighted(...Array(1000).fill(1)), 999],
  [bytes(1), '00'], [bytes(1), 'ff'], [bytes(8), '0123456789abcdef'], [bytes(1024), 'ab'.repeat(1024)],
];
/** Never the value of any draw. */
const NEVER: unknown[] = [null, undefined, true, false, {}, NaN, Infinity, -Infinity, 0.5, '', { length: 0 }, new Date(0), 5n];
const INVALID: [DrawSpec, unknown][] = [
  ...[-1, 37, 99, 1.5, -0, MAX, -MAX, '5', '00', [1, 2], [5], []].map((v): [DrawSpec, unknown] => [int(0, 36), v]),
  [int(-5, -1), 0], [int(-5, -1), -6], [int(7, 7), 6], [int(7, 7), 8],
  ...[
    [0, 0, 1, 2, 3], [0, 1, 2, 3], [0, 1, 2, 3, 4, 5], [0, 1, 2, 3, 5], [1, 2, 3, 4, 5], [-1, 0, 1, 2, 3], [0, 1, 2, 3, 3.5], [0, 1, 2, 3, '4'], [0, 1, 2, 3, null],
    [0, 1, 2, 3, [4]], [4, 3, 2, 1, -0], [], Array(5), Object.assign([0, 1, 2, 3], { length: 5 }), 5, 0, '01234', { 0: 0, 1: 1, 2: 2, 3: 3, 4: 4, length: 5 }, [[0, 1, 2, 3, 4]],
  ].map((v): [DrawSpec, unknown] => [shuffleOf(5), v]),
  [shuffleOf(1), [1]], [shuffleOf(1), 0], [shuffleOf(10_000), [...permutation(9_999), 5]],
  ...[2, 5, -1, 0.5, -0, [1], [0], '1', '0'].map((v): [DrawSpec, unknown] => [weighted(1, 2), v]),
  [weighted(9), 1],
  ...['00', 'abc', 5, 'ab'.repeat(7), 'ab'.repeat(9), `${'ab'.repeat(7)}a`, 'AB'.repeat(8), 'zz'.repeat(8), `${'ab'.repeat(8)}\n`, `0x${'ab'.repeat(7)}`, ['ab'.repeat(8)], Array(16).fill('a')].map((v): [DrawSpec, unknown] => [bytes(8), v]),
  ...[int(0, 36), shuffleOf(5), weighted(1, 2), bytes(8)].flatMap((spec) => NEVER.map((v): [DrawSpec, unknown] => [spec, v])),
];
const short = (v: unknown) => { const t = typeof v === 'bigint' ? `${v}n` : Object.is(v, -0) ? '-0' : JSON.stringify(v) ?? String(v); return t.length > 40 ? `${t.slice(0, 40)}...` : t; };
const named = (rows: [DrawSpec, unknown][]) => rows.map(([spec, value]) => ({ name: `${short(spec)} / ${short(value)}`, spec, value }));

describe('an answer that does not fit the request', () => {
  /** Runs one draw against a server that answers with `value` in an otherwise matching result. */
  const answered = async (req: DrawRequest, over: Record<string, unknown>) => {
    const s = await scripted(200, JSON.stringify({ drawId: 'd', roundId: req.roundId, drawSeq: req.drawSeq, purpose: req.spec.purpose, mode: req.mode ?? 'standard', seq: 1, ...over }));
    try { return await new HttpRngClient(s.url).draw(req).then((value) => ({ value }), (error: PlatformError) => ({ error })); } finally { await s.close(); }
  };
  const failure = { code: ErrorCode.RNG_UNAVAILABLE, detail: { retryable: false } };

  it('refuses every invalid value that JSON can carry, without repeating it', async () => {
    for (const [spec, value] of INVALID) {
      if (typeof value === 'bigint') continue;
      const out = await answered({ roundId: 'v', drawSeq: 0, spec }, { value });
      // JSON has no -0, no holes and no NaN: what arrives can be valid after all, or null.
      const sent = value === undefined ? undefined : JSON.parse(JSON.stringify(value)) as unknown;
      if (validateDrawValue(spec, sent)) continue;
      expect(out, `${short(spec)} / ${short(value)}`).toMatchObject({ error: failure });
      expect(Object.keys((out as { error: PlatformError }).error.detail)).toEqual(['retryable']);
    }
    const secret = await answered({ roundId: 'v', drawSeq: 0, spec: wheel }, { value: 424242 });
    expect(JSON.stringify([(secret as { error: PlatformError }).error.message, (secret as { error: PlatformError }).error.detail])).not.toContain('424242');
  }, 30_000);

  it('accepts every valid value', async () => {
    for (const [spec, value] of VALID) expect(await answered({ roundId: 'v', drawSeq: 0, spec }, { value }), short(spec)).toMatchObject({ value: { value } });
  });

  it('refuses a draw made in another mode than requested', async () => {
    const req = { roundId: 'v', drawSeq: 0, spec: wheel };
    expect(await answered({ ...req, mode: 'fair' }, { value: 5, mode: 'standard' })).toMatchObject({ error: failure });
    expect(await answered({ ...req, mode: 'standard' }, { value: 5, mode: 'fair' })).toMatchObject({ error: failure });
    expect(await answered(req, { value: 5, mode: 'fair' })).toMatchObject({ error: failure });
    expect(await answered({ ...req, mode: 'fair' }, { value: 5 })).toMatchObject({ value: { mode: 'fair', value: 5 } });
  });
});

describe('what is sent', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('never sends an invalid request', async () => {
    const sent = vi.spyOn(globalThis, 'fetch');
    const client = new HttpRngClient('http://127.0.0.1:1');
    const bad: unknown[] = [
      int(5, 4), int(0, 0.5), int(-MAX, MAX), { ...wheel, min: '0' }, { ...wheel, player: 'x' }, { ...wheel, purpose: 'has space' }, shuffleOf(0), shuffleOf(10_001),
      weighted(), weighted(0), weighted(MAX, 1), bytes(0), bytes(1025), { kind: 'dice', purpose: 'p' }, null, undefined, 'int',
    ];
    for (const spec of bad) await expect(client.draw({ roundId: 'r', drawSeq: 0, spec: spec as DrawSpec }), short(spec)).rejects.toMatchObject({ code: ErrorCode.VALIDATION });
    for (const over of [{ roundId: 'bad id' }, { drawSeq: -1 }, { mode: 'other' }, { bet: 5 }]) {
      await expect(client.draw({ roundId: 'r', drawSeq: 0, spec: wheel, ...over } as DrawRequest), short(over)).rejects.toMatchObject({ code: ErrorCode.VALIDATION });
    }
    expect(sent).not.toHaveBeenCalled();
  });

  it('sends the parsed spec', async () => {
    const sent = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}'));
    await new HttpRngClient('http://127.0.0.1:1').draw({ roundId: 'r', drawSeq: 0, spec: int(-0, 3) }).catch(() => undefined);
    expect(JSON.parse(sent.mock.calls[0]![1]!.body as string)).toEqual({ roundId: 'r', drawSeq: 0, spec: { kind: 'int', purpose: 'p', min: 0, max: 3 } });
  });

  it(`refuses a list of more than ${MAX_SPECS} specs before drawing anything`, async () => {
    expect(MAX_SPECS).toBe(1000);
    let drawn = 0;
    const provider = new VirtualProvider({ draw: async (r) => { drawn++; return { drawId: 'd', roundId: r.roundId, drawSeq: r.drawSeq, purpose: r.spec.purpose, mode: 'standard', value: 0, seq: 1 }; } });
    const list = (n: number) => Array.from({ length: n }, () => wheel);
    await expect(provider.getResults('r', list(1001))).rejects.toMatchObject({ code: ErrorCode.VALIDATION });
    expect(drawn).toBe(0);
    expect(await provider.getResults('r', list(1000))).toHaveLength(1000);
    expect(await provider.getResults('r', [])).toEqual([]);
  });
});

describe('oversized answers', () => {
  afterEach(() => { vi.restoreAllMocks(); });
  const req = { roundId: 'f1', drawSeq: 0, spec: wheel };
  const tooLarge = { code: ErrorCode.RNG_UNAVAILABLE, detail: { retryable: false } };
  const CHUNK = 64 * 1024;
  const TOTAL = 5 * 1024 * 1024;

  /** Streams 5 MB in chunks slow enough for a reading client to keep up, and counts what it handed over before being cut off. */
  async function streaming(status: number, contentLength: boolean) {
    const seen = { sent: 0, cutOff: false };
    const server = createServer((_req, res) => {
      res.writeHead(status, { 'content-type': 'application/json', ...(contentLength ? { 'content-length': String(TOTAL) } : {}) });
      res.flushHeaders();
      const next = () => {
        if (res.destroyed) return;
        if (seen.sent >= TOTAL) { res.end(); return; }
        seen.sent += CHUNK;
        res.write(Buffer.alloc(CHUNK, 0x20), () => { setTimeout(next, 5); });
      };
      res.on('close', () => { seen.cutOff = !res.writableFinished; });
      setTimeout(next, 5);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    return { seen, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => new Promise<void>((r) => { server.close(() => r()); server.closeAllConnections(); }) };
  }

  it.each([[200, true], [200, false], [503, false]] as const)('cuts off a 5 MB answer (status %i, content-length: %s)', async (status, contentLength) => {
    const s = await streaming(status, contentLength);
    try {
      await expect(new HttpRngClient(s.url).draw(req)).rejects.toMatchObject(tooLarge);
      await expect.poll(() => s.seen.cutOff).toBe(true);
      // The announced one is refused unread. Otherwise a few chunks can be on their way when the client hangs up.
      expect(s.seen.sent).toBeLessThanOrEqual(contentLength ? 4 * CHUNK : MAX_RESPONSE_BYTES + 4 * CHUNK);
    } finally { await s.close(); }
  });

  it('reads at most the cap and one chunk, and accepts exactly the cap', async () => {
    expect(MAX_RESPONSE_BYTES).toBe(1024 * 1024);
    const good = JSON.stringify({ drawId: 'd', roundId: 'f1', drawSeq: 0, purpose: 'wheel', mode: 'standard', value: 5, seq: 1 });
    /** An answer of `size` bytes without content-length that counts what is pulled out of it. */
    const answer = (size: number) => {
      const state = { pulled: 0, cancelled: false };
      const text = Buffer.from(good.padEnd(size, ' '));
      const body = new ReadableStream<Uint8Array>({
        pull(c) { const part = text.subarray(state.pulled, state.pulled + CHUNK); state.pulled += part.length; if (part.length) c.enqueue(part); else c.close(); },
        cancel() { state.cancelled = true; },
      }, { highWaterMark: 0 });
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(body));
      return state;
    };
    const client = new HttpRngClient('http://127.0.0.1:1');
    const big = answer(TOTAL);
    await expect(client.draw(req)).rejects.toMatchObject(tooLarge);
    expect(big.pulled).toBeLessThanOrEqual(MAX_RESPONSE_BYTES + CHUNK);
    expect(big.cancelled).toBe(true);
    answer(MAX_RESPONSE_BYTES + 1);
    await expect(client.draw(req)).rejects.toMatchObject(tooLarge);
    answer(MAX_RESPONSE_BYTES);
    expect(await client.draw(req)).toMatchObject({ value: 5 });
  });

  it('decodes characters that are split across chunks', async () => {
    const text = Buffer.from(JSON.stringify({ error: { code: 'VALIDATION', message: 'zu groß für €', detail: {} } }));
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(new ReadableStream<Uint8Array>({ start(c) { for (const b of text) c.enqueue(Uint8Array.of(b)); c.close(); } }), { status: 400 }));
    await expect(new HttpRngClient('http://127.0.0.1:1').draw(req)).rejects.toMatchObject({ code: ErrorCode.VALIDATION, message: 'zu groß für €' });
  });

  it('shortens the message of the server to 200 characters', async () => {
    const cases: [number, string, string][] = [
      [400, 'VALIDATION', 'x'.repeat(1_000_000)], [503, 'RNG_UNAVAILABLE', 'x'.repeat(1_000_000)], [400, 'VALIDATION', 'x'.repeat(200)], [400, 'VALIDATION', 'short'],
    ];
    for (const [status, code, message] of cases) {
      const s = await scripted(status, JSON.stringify({ error: { code, message, detail: {} } }));
      try {
        await expect(new HttpRngClient(s.url).draw(req)).rejects.toMatchObject({ code, message: message.slice(0, 200) });
      } finally { await s.close(); }
    }
  });

  it('takes only a plain object as detail', async () => {
    for (const [detail, expected] of [[{ a: 1 }, { a: 1 }], [[1, 2], {}], ['text', {}], [5, {}], [null, {}]] as const) {
      const s = await scripted(409, JSON.stringify({ error: { code: 'INVALID_STATE', message: 'x', detail } }));
      try {
        const e = await new HttpRngClient(s.url).draw(req).catch((x: unknown) => x) as PlatformError;
        expect(e.code).toBe(ErrorCode.INVALID_STATE);
        expect(e.detail).toEqual(expected);
      } finally { await s.close(); }
    }
  });
});

describe('listDraws refuses', () => {
  const good = { drawId: 'd', roundId: 'r', drawSeq: 0, purpose: 'wheel', mode: 'standard', value: 3, seq: 1, spec: wheel, hash: 'a'.repeat(64), createdAt: '2026-01-01T00:00:00.000Z' };
  it('nothing about a sound list', async () => {
    const s = await scripted(200, JSON.stringify({ draws: [good] }));
    try { expect(await new HttpRngClient(s.url).listDraws('r')).toEqual([good]); } finally { await s.close(); }
  });
  it.each<[string, unknown]>([
    ['a draw of another round', { draws: [{ ...good, roundId: 'other' }] }], ['a value outside its spec', { draws: [{ ...good, value: 37 }] }], ['a purpose unlike its spec', { draws: [{ ...good, purpose: 'x' }] }],
    ['a broken hash', { draws: [{ ...good, hash: 'A' }] }], ['no time', { draws: [{ ...good, createdAt: undefined }] }], ['a broken time', { draws: [{ ...good, createdAt: 'yesterday' }] }], ['no list', { draws: null }], ['a bare list', [good]], ['a broken spec', { draws: [{ ...good, spec: { ...wheel, max: -1 } }] }],
  ])('%s', async (_what, body) => {
    const s = await scripted(200, JSON.stringify(body));
    try {
      await expect(new HttpRngClient(s.url).listDraws('r')).rejects.toMatchObject({ code: ErrorCode.RNG_UNAVAILABLE, detail: { retryable: false } });
    } finally { await s.close(); }
  });
});

describe('hold and release', () => {
  it.each<[string, (c: HttpRngClient) => Promise<unknown>, object]>([
    ['the hold of another round', (c) => c.hold('r'), { roundId: 'x', held: true }], ['a hold that is not confirmed', (c) => c.hold('r'), { roundId: 'r', held: false }],
    ['the release of another round', (c) => c.release('r'), { roundId: 'x', held: true, afterSeq: 1, releasedAt: '2026-01-01T00:00:00.000Z' }],
    ['a release without a position', (c) => c.release('r'), { roundId: 'r', held: true, releasedAt: '2026-01-01T00:00:00.000Z' }],
  ])('do not accept %s', async (_what, ask, body) => {
    const s = await scripted(200, JSON.stringify(body));
    try { await expect(ask(new HttpRngClient(s.url))).rejects.toMatchObject({ code: ErrorCode.RNG_UNAVAILABLE }); } finally { await s.close(); }
  });
});

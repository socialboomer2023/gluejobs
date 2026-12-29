import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '@gp/db';
import { ErrorCode, type DrawSpec } from '@gp/contracts';
import { buildRngApp, createDrawService, DeterministicSeedSource, rngMigrations, verifyFairDraw } from '@gp/rng';
import { HttpRngClient, LiveStudioProvider, VirtualProvider } from './index';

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
    service = await createDrawService({ pool: db.pool, seedSource: new DeterministicSeedSource('client'), sealKey: Buffer.alloc(32, 4) });
    app = buildRngApp(service);
    client = new HttpRngClient(await app.listen({ port: 0, host: '127.0.0.1' }));
  });
  afterAll(async () => { await app?.close(); await service?.shutdown(); await db?.drop(); });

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

  it('a provably fair round verifies from the client side', async () => {
    const fair = new VirtualProvider(client, 'fair');
    const { commitment } = await client.commit('c4', 'my-seed');
    const [r] = await fair.getResults('c4', [wheel]);
    await client.close('c4');
    const reveal = await client.reveal('c4');
    expect(reveal.commitment).toBe(commitment);
    expect(verifyFairDraw({ serverSeedHex: reveal.serverSeed, commitment, clientSeed: 'my-seed', roundId: 'c4', drawSeq: 0, spec: wheel, claimed: r!.value })).toBe(true);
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

import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ErrorCode, PlatformError } from '@gp/contracts';
import { createApp, type CreateAppOptions } from './index';

describe('createApp typed errors', () => {
  const build = (opts = {}) => {
    const app = createApp(opts);
    app.post('/echo', async (req) => ({ ok: req.body }));
    app.get('/boom', async () => { throw new Error('secret-db-password'); });
    app.get('/platform', async () => { throw new PlatformError(ErrorCode.INSUFFICIENT_FUNDS, 'no money', { need: 1 }); });
    app.get('/zod', async () => { z.object({ a: z.string() }).parse({}); });
    return app;
  };

  it('malformed JSON -> 400 VALIDATION', async () => {
    const res = await build().inject({ method: 'POST', url: '/echo', headers: { 'content-type': 'application/json' }, payload: '{bad' });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatchObject({ code: 'VALIDATION' });
    expect(res.json().error).toHaveProperty('detail');
  });

  it('wrong content type -> 415 typed', async () => {
    const res = await build().inject({ method: 'POST', url: '/echo', headers: { 'content-type': 'application/x-weird' }, payload: 'x' });
    expect(res.statusCode).toBe(415);
    expect(res.json().error.code).toBe('VALIDATION');
  });

  it('body too large -> 413 typed', async () => {
    const res = await build({ bodyLimit: 10 }).inject({ method: 'POST', url: '/echo', headers: { 'content-type': 'application/json' }, payload: JSON.stringify({ a: 'x'.repeat(100) }) });
    expect(res.statusCode).toBe(413);
    expect(res.json().error.code).toBe('VALIDATION');
  });

  it('unknown route -> 404 NOT_FOUND', async () => {
    const res = await build().inject({ method: 'GET', url: '/nope' });
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe('NOT_FOUND');
  });

  it('unexpected error -> 500 INTERNAL without leaking', async () => {
    const res = await build().inject({ method: 'GET', url: '/boom' });
    expect(res.statusCode).toBe(500);
    expect(res.json().error.code).toBe('INTERNAL');
    expect(res.body).not.toContain('secret-db-password');
  });

  it('logs unexpected errors, and only those, to an injected logger', async () => {
    const lines: string[] = [];
    const app = build({ logger: { level: 'error', stream: { write: (l: string) => { lines.push(l); } } } } satisfies CreateAppOptions);
    await app.inject({ method: 'GET', url: '/platform' });
    expect(lines).toEqual([]);
    await app.inject({ method: 'GET', url: '/boom' });
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!).err.message).toBe('secret-db-password');
  });

  it('maps PlatformError and ZodError', async () => {
    const app = build();
    const p = await app.inject({ method: 'GET', url: '/platform' });
    expect(p.statusCode).toBe(409);
    expect(p.json().error).toEqual({ code: 'INSUFFICIENT_FUNDS', message: 'no money', detail: { need: 1 } });
    const z = await app.inject({ method: 'GET', url: '/zod' });
    expect(z.statusCode).toBe(400);
    expect(z.json().error.code).toBe('VALIDATION');
  });
});

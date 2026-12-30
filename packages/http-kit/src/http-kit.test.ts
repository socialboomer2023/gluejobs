import { once } from 'node:events';
import { Agent, get, type IncomingMessage } from 'node:http';
import { connect } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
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

  it('logs unexpected errors, but no client errors, to an injected logger', async () => {
    const lines: string[] = [];
    const app = build({ logger: { level: 'error', stream: { write: (l: string) => { lines.push(l); } } } } satisfies CreateAppOptions);
    await app.inject({ method: 'GET', url: '/platform' });
    expect(lines).toEqual([]);
    await app.inject({ method: 'GET', url: '/boom' });
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!).err.message).toBe('secret-db-password');
  });

  it('logs an unexpected error as a sanitized record: name, code, message and stack, nothing else', async () => {
    const lines: string[] = [];
    const app = createApp({ logger: { level: 'trace', stream: { write: (l: string) => { lines.push(l); } } } });
    const pgError = () => Object.assign(new Error('duplicate key value violates unique constraint "rounds_pkey"'), {
      name: 'DatabaseError', code: '23505', detail: 'Failing row contains (SECRET-SEED-VALUE)', where: 'SQL statement WHERE-SECRET', hint: 'HINT-SECRET',
      parameters: ['SECRET'], routine: 'ROUTINE-SECRET', table: 'rounds', column: 'sealed_seed', constraint: 'CONSTRAINT-SECRET', schema: 'public',
      cause: Object.assign(new Error('CAUSE-SECRET'), { detail: 'CAUSE-DETAIL-SECRET' }), body: { password: 'BODY-SECRET' },
    });
    app.post('/pg', async () => { throw pgError(); });
    app.get('/long', async () => { throw new Error('m'.repeat(5000)); });
    app.get('/string', async () => { throw 'thrown-string-SECRET'; }); // eslint-disable-line @typescript-eslint/only-throw-error
    const res = await app.inject({ method: 'POST', url: '/pg', payload: { password: 'BODY-SECRET' } });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ error: { code: 'INTERNAL', message: 'internal error', detail: {} } });
    const errors = lines.map((l) => JSON.parse(l)).filter((l) => l.level >= 50);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ msg: 'unexpected error', err: { name: 'DatabaseError', code: '23505', message: 'duplicate key value violates unique constraint "rounds_pkey"' } });
    expect(errors[0].err.stack).toContain('duplicate key value');
    expect(Object.keys(errors[0].err).filter((k) => k !== 'type').sort()).toEqual(['code', 'message', 'name', 'stack']);
    expect(lines.join('')).not.toMatch(/SECRET|Failing row|"parameters"|"detail"|"where"|"hint"|"cause"|"table"|"column"|"routine"|"constraint"/);
    await app.inject({ method: 'GET', url: '/long' });
    await app.inject({ method: 'GET', url: '/string' });
    const more = lines.map((l) => JSON.parse(l)).filter((l) => l.level >= 50).slice(1);
    expect(more[0].err.message).toHaveLength(2000);
    expect(more[0].err.stack.length).toBeLessThanOrEqual(2000);
    expect(more[1].msg).toBe('unexpected error');
    expect(lines.join('')).not.toContain('thrown-string-SECRET');
  });

  it('logs a PlatformError with a 5xx status: code, detail and only the message of its cause', async () => {
    const lines: string[] = [];
    const app = createApp({ logger: { level: 'trace', stream: { write: (l: string) => { lines.push(l); } } } });
    const fail = (code: ErrorCode, cause?: unknown) => async () => { throw Object.assign(new PlatformError(code, `failed ${code}`, { retryable: false }), { cause }); };
    app.get('/unavailable', fail(ErrorCode.RNG_UNAVAILABLE, Object.assign(new Error('slot 7 offline'), { seed: Buffer.from('top-secret') })));
    app.get('/internal', fail(ErrorCode.INTERNAL));
    app.get('/odd-cause', fail(ErrorCode.INTERNAL, { seed: Buffer.from('top-secret') }));
    app.get('/client', fail(ErrorCode.INVALID_STATE, new Error('not worth a line')));
    for (const url of ['/unavailable', '/internal', '/odd-cause', '/client']) {
      const res = await app.inject({ method: 'GET', url });
      expect(res.body).not.toMatch(/slot 7|cause/);
    }
    const errors = lines.map((l) => JSON.parse(l)).filter((l) => l.level >= 50);
    expect(errors).toHaveLength(3);
    expect(errors[0]).toMatchObject({ level: 50, code: 'RNG_UNAVAILABLE', detail: { retryable: false }, causeMessage: 'slot 7 offline', msg: 'failed RNG_UNAVAILABLE' });
    for (const e of errors.slice(1)) {
      expect(e).toMatchObject({ level: 50, code: 'INTERNAL', msg: 'failed INTERNAL' });
      expect(e).not.toHaveProperty('causeMessage');
    }
    const all = lines.join('');
    expect(all).not.toMatch(/top-secret|"seed"|"data"/);
    expect(all).not.toContain([...Buffer.from('top-secret')].join(','));
    expect(all).not.toContain('not worth a line');
  });

  it('clips the logged cause message of a PlatformError with a 5xx status to 2000 characters', async () => {
    const lines: string[] = [];
    const app = createApp({ logger: { level: 'trace', stream: { write: (l: string) => { lines.push(l); } } } });
    app.get('/long', async () => { throw Object.assign(new PlatformError(ErrorCode.INTERNAL, 'failed', {}), { cause: new Error('x'.repeat(5000)) }); });
    expect((await app.inject({ method: 'GET', url: '/long' })).statusCode).toBe(500);
    const logged = lines.map((l) => JSON.parse(l)).find((l) => l.level >= 50);
    expect(logged.causeMessage).toHaveLength(2000);
  });

  it('never fails while logging an unexpected error: hostile names, codes and messages still give the generic 500', async () => {
    const lines: string[] = [];
    const app = createApp({ logger: { level: 'trace', stream: { write: (l: string) => { lines.push(l); } } } });
    const boom = { toString() { throw new Error('boom'); } };
    const hostile = [
      Object.assign(new Error('m'), { name: boom }),
      Object.assign(new Error('m'), { code: boom }),
      Object.assign(new Error('m'), { message: boom }),
      new Proxy(new Error('m'), { get() { throw new Error('trap'); }, getPrototypeOf() { return Error.prototype; } }),
    ];
    hostile.forEach((e, i) => app.get(`/h${i}`, async () => { throw e; }));
    for (let i = 0; i < hostile.length; i++) {
      const res = await app.inject({ method: 'GET', url: `/h${i}` });
      expect(res.statusCode, String(i)).toBe(500);
      expect(res.json()).toEqual({ error: { code: 'INTERNAL', message: 'internal error', detail: {} } });
    }
    expect(lines.map((l) => JSON.parse(l)).filter((l) => l.msg === 'unexpected error')).toHaveLength(hostile.length);
  });

  it('returns at most 20 validation issues and says how many there were', async () => {
    const app = createApp();
    app.post('/numbers', async (req) => { z.array(z.number()).parse(req.body); });
    const detailOf = async (n: number) => {
      const res = await app.inject({ method: 'POST', url: '/numbers', payload: Array(n).fill('x') });
      expect(res.statusCode).toBe(400);
      return res.json().error.detail;
    };
    const few = await detailOf(20);
    expect(Object.keys(few)).toEqual(['issues']);
    expect(few.issues).toHaveLength(20);
    const many = await detailOf(5000);
    expect(many).toMatchObject({ truncated: true, issueCount: 5000 });
    expect(many.issues.map((i: { path: number[] }) => i.path[0])).toEqual(Array.from({ length: 20 }, (_, i) => i));
  });

  it('accepts bodies up to 1 MiB unless told otherwise', async () => {
    const send = async (length: number) => (await build().inject({ method: 'POST', url: '/echo', headers: { 'content-type': 'application/json' }, payload: `"${'x'.repeat(length - 2)}"` })).statusCode;
    expect(await send(1024 * 1024)).toBe(200);
    expect(await send(1024 * 1024 + 1)).toBe(413);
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

describe('createApp router-level errors and options', () => {
  const build = (opts: CreateAppOptions = {}) => {
    const app = createApp(opts);
    app.get('/items/:id', async (req) => ({ id: (req.params as { id: string }).id }));
    app.post('/echo', async (req) => ({ body: req.body === undefined ? 'undefined' : req.body }));
    app.get('/audit', async () => ({ ran: true }));
    app.get('/retry/:flag', async (req) => {
      throw new PlatformError(ErrorCode.RNG_UNAVAILABLE, 'x', { retryable: (req.params as { flag: string }).flag === 'yes' });
    });
    app.get('/other503', async () => { throw new PlatformError(ErrorCode.RNG_UNAVAILABLE, 'x'); });
    app.get('/conflict', async () => { throw new PlatformError(ErrorCode.INSUFFICIENT_FUNDS, 'x', { retryable: true }); });
    return app;
  };

  it('bad percent-encoding -> typed 400', async () => {
    for (const url of ['/items/%', '/items/%zz']) {
      const res = await build().inject({ method: 'GET', url });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({ error: { code: 'VALIDATION', message: expect.any(String), detail: { reason: 'FST_ERR_BAD_URL' } } });
    }
  });

  it('over-long path param -> typed 414', async () => {
    const res = await build().inject({ method: 'GET', url: `/items/${'a'.repeat(201)}` });
    expect(res.statusCode).toBe(414);
    expect(res.json()).toEqual({ error: { code: 'VALIDATION', message: expect.any(String), detail: { reason: 'FST_ERR_MAX_PARAM_LENGTH' } } });
    expect((await build().inject({ method: 'GET', url: `/items/${'a'.repeat(200)}` })).statusCode).toBe(200);
  });

  it('unknown route stays typed 404', async () => {
    const res = await build().inject({ method: 'GET', url: '/nope' });
    expect(res.statusCode).toBe(404);
    expect(res.json().error.code).toBe('NOT_FOUND');
  });

  it('HEAD of a GET route is a typed 404 and does not run the handler', async () => {
    const res = await build().inject({ method: 'HEAD', url: '/audit' });
    expect(res.statusCode).toBe(404);
  });

  it('empty JSON body: rejected by default, undefined with allowEmptyJsonBody', async () => {
    const h = { 'content-type': 'application/json' };
    const def = await build().inject({ method: 'POST', url: '/echo', headers: h, payload: '' });
    expect(def.statusCode).toBe(400);
    expect(def.json().error.code).toBe('VALIDATION');
    const app = build({ allowEmptyJsonBody: true });
    const empty = await app.inject({ method: 'POST', url: '/echo', headers: h, payload: '' });
    expect(empty.statusCode).toBe(200);
    expect(empty.json()).toEqual({ body: 'undefined' });
    expect((await app.inject({ method: 'POST', url: '/echo', headers: h, payload: '{"a":1}' })).json()).toEqual({ body: { a: 1 } });
    expect((await app.inject({ method: 'POST', url: '/echo', headers: h, payload: 'null' })).json()).toEqual({ body: null });
    const bad = await app.inject({ method: 'POST', url: '/echo', headers: h, payload: '{bad' });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error.code).toBe('VALIDATION');
    for (const payload of ['{"__proto__":{"x":1}}', '{"constructor":{"prototype":{"x":1}}}']) {
      const p = await app.inject({ method: 'POST', url: '/echo', headers: h, payload });
      expect(p.statusCode).toBe(400);
      expect(p.json().error.code).toBe('VALIDATION');
    }
  });

  it('Retry-After: 1 only for a retryable 503', async () => {
    const app = build();
    const yes = await app.inject({ method: 'GET', url: '/retry/yes' });
    expect(yes.statusCode).toBe(503);
    expect(yes.headers['retry-after']).toBe('1');
    const no = await app.inject({ method: 'GET', url: '/retry/no' });
    expect(no.statusCode).toBe(503);
    expect(no.headers['retry-after']).toBeUndefined();
    expect((await app.inject({ method: 'GET', url: '/other503' })).headers['retry-after']).toBeUndefined();
    const c = await app.inject({ method: 'GET', url: '/conflict' });
    expect(c.statusCode).toBe(409);
    expect(c.headers['retry-after']).toBeUndefined();
  });
});

describe('closing', () => {
  /** A connection on which nothing was ever sent, as a client leaves behind that gave up while connecting. */
  const silentConnection = async (url: string) => {
    const socket = connect(Number(new URL(url).port), '127.0.0.1');
    socket.on('error', () => undefined);
    await once(socket, 'connect');
    return socket;
  };
  it('with closeGraceMs, a silent connection cannot hold up close, and a request in hand is still answered', async () => {
    const app = createApp({ closeGraceMs: 150 });
    let release!: () => void;
    let arrived!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    const inHand = new Promise<void>((r) => { arrived = r; });
    app.get('/slow', async () => { arrived(); await held; return { ok: true }; });
    const url = await app.listen({ port: 0, host: '127.0.0.1' });
    const socket = await silentConnection(url);
    await fetch(`${url}/none`); // the server has seen the socket by now
    const answer = fetch(`${url}/slow`).then((r) => r.json());
    await inHand;
    const closed = app.close();
    release();
    expect(await answer).toEqual({ ok: true });
    await closed;
    socket.destroy();
  });
  describe('with a keep-alive client', () => {
    /** An app with a request in hand, on a connection that the client wants to keep. `early`: the head of the answer is already sent. */
    const inHand = async (closeGraceMs: number, early: boolean) => {
      const app = createApp({ closeGraceMs });
      let release!: () => void;
      const held = new Promise<void>((r) => { release = r; });
      const arrived = new Promise<void>((r) => {
        app.get('/slow', async (_req, reply) => {
          if (early) { reply.hijack(); reply.raw.writeHead(200); reply.raw.write('a'); r(); await held; reply.raw.end('b'); return; }
          r(); await held; return 'ab';
        });
      });
      const url = await app.listen({ port: 0, host: '127.0.0.1' });
      const agent = new Agent({ keepAlive: true });
      const answer = new Promise<{ headers: IncomingMessage['headers']; body: string }>((resolve, reject) => {
        get(`${url}/slow`, { agent }, (res) => { let body = ''; res.setEncoding('utf8').on('data', (d) => { body += d; }).on('end', () => resolve({ headers: res.headers, body })).on('error', reject); }).on('error', reject);
      });
      await arrived;
      return { app, release, answer, agent, url };
    };
    it.each([[20_000, false], [20_000, true], [0, false], [0, true]])('closeGraceMs %i, head sent %s: close waits for the request in hand and no longer', async (grace, early) => {
      const { app, release, answer, agent } = await inHand(grace, early);
      let done = false;
      const closed = app.close().then(() => { done = true; });
      await new Promise((r) => setTimeout(r, 300));
      expect(done).toBe(false);
      release();
      const released = performance.now();
      const { headers, body } = await answer;
      expect(body).toBe('ab');
      if (!early) expect(headers.connection).toBe('close');
      await closed;
      expect(performance.now() - released).toBeLessThan(1_000);
      agent.destroy();
    });
    it('a silent connection beside it still has the whole grace', async () => {
      const { app, release, answer, agent, url } = await inHand(600, false);
      const accepted = once(app.server, 'connection');
      const socket = await silentConnection(url);
      await accepted;
      const started = performance.now();
      const closed = app.close();
      release();
      await answer;
      await closed;
      expect(performance.now() - started).toBeGreaterThan(550);
      expect(performance.now() - started).toBeLessThan(1_600);
      agent.destroy();
      socket.destroy();
    });
    it('answers keep the connection open as long as the app is not closing', async () => {
      const { app, release, answer, agent } = await inHand(100, false);
      release();
      expect((await answer).headers.connection).toBe('keep-alive');
      await app.close();
      agent.destroy();
    });
    it('no timer goes on after close', async () => {
      const [set, clear] = [vi.spyOn(globalThis, 'setInterval'), vi.spyOn(globalThis, 'clearInterval')];
      try {
        const app = createApp();
        await app.listen({ port: 0, host: '127.0.0.1' });
        await app.close();
        expect(set).toHaveBeenCalledTimes(1);
        expect(clear.mock.calls.flat()).toContain(set.mock.results[0]!.value);
      } finally { set.mockRestore(); clear.mockRestore(); }
    });
    it('an app that never listened closes at once and leaves no timer behind', async () => {
      const interval = vi.spyOn(globalThis, 'setInterval');
      try { await createApp().close(); expect(interval).not.toHaveBeenCalled(); } finally { interval.mockRestore(); }
    });
  });
  it('with closeGraceMs: 0 there is no limit: close waits for the client', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const app = createApp({ closeGraceMs: 0 });
      const url = await app.listen({ port: 0, host: '127.0.0.1' });
      const accepted = once(app.server, 'connection');
      const socket = await silentConnection(url);
      await accepted;
      let done = false;
      const closed = app.close().then(() => { done = true; });
      for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r));
      await vi.advanceTimersByTimeAsync(60_000);
      for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r));
      expect(done).toBe(false);
      socket.destroy();
      await closed;
    } finally { vi.useRealTimers(); }
  });
  it('refuses a grace that is not a non-negative integer', () => { for (const closeGraceMs of [-1, 1.5, NaN, Infinity]) expect(() => createApp({ closeGraceMs })).toThrow(/closeGraceMs/); });
});

describe('text that a database cannot store', () => {
  const build = () => {
    const app = createApp();
    app.post('/echo/:id', async (req) => ({ params: req.params, query: req.query, body: req.body }));
    return app;
  };
  const post = (url: string, payload: string) => build().inject({ method: 'POST', url, headers: { 'content-type': 'application/json' }, payload });
  it.each<[string, string, string]>([
    ['NUL in a body', '/echo/a', '{"a":"x\\u0000"}'], ['NUL deep in a body', '/echo/a', '{"a":[1,{"b":["\\u0000"]}]}'], ['NUL in a key', '/echo/a', '{"a":{"\\u0000":1}}'], ['NUL as the body', '/echo/a', '"\\u0000"'],
    ['half a surrogate pair', '/echo/a', '{"a":"\\ud83d"}'], ['NUL in the path', '/echo/a%00b', '{}'], ['NUL in the query', '/echo/a?q=%00', '{}'], ['NUL in a repeated query', '/echo/a?q=1&q=%00', '{}'], ['NUL in the name of a query', '/echo/a?%00=1', '{}'],
  ])('is refused with a typed 400 before any handler sees it: %s', async (_what, url, body) => {
    const res = await post(url, body);
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: { code: 'VALIDATION', message: 'text must not contain NUL or incomplete characters', detail: { reason: 'unstorable_text' } } });
  });
  it('and all other text passes, also from beyond the basic plane and however deep', async () => {
    const res = await post('/echo/%C3%BC?q=%F0%9F%98%80', JSON.stringify({ a: ['\u0001\n', '😀', null, 1, true] }));
    expect(res.json()).toEqual({ params: { id: 'ü' }, query: { q: '😀' }, body: { a: ['\u0001\n', '😀', null, 1, true] } });
    expect((await post('/echo/a', `${'['.repeat(100_000)}${']'.repeat(100_000)}`)).statusCode, 'no overflow').not.toBe(400);
  });
});

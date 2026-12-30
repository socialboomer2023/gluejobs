import { connect, type AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { ErrorCode, PlatformError } from '@gp/contracts';
import { Metrics, createApp } from './index';

const until = async (check: () => Promise<boolean>) => { for (let i = 0; i < 200; i++) { if (await check()) return; await new Promise((ok) => setTimeout(ok, 10)); } throw new Error('never'); };

describe('metrics', () => {
  it('are written in the format of Prometheus', async () => {
    const m = new Metrics();
    m.counter('gp_things_total', 'Things\nof ours', ['kind']).inc({ kind: 'a "quoted"\\ \n one' });
    m.counter('gp_things_total', 'Things', ['kind']).inc({ kind: 'b' }, 2);
    m.gauge('gp_open', 'Open').set({}, 3);
    const h = m.histogram('gp_seconds', 'Time', ['route'], [0.1, 1]);
    for (const v of [0.05, 0.1, 0.5, 5]) h.observe({ route: 'x' }, v);
    const text = await m.render();
    expect(text).toBe([
      '# HELP gp_things_total Things\\nof ours', '# TYPE gp_things_total counter', 'gp_things_total{kind="a \\"quoted\\"\\\\ \\n one"} 1', 'gp_things_total{kind="b"} 2', '# HELP gp_open Open', '# TYPE gp_open gauge', 'gp_open 3',
      '# HELP gp_seconds Time', '# TYPE gp_seconds histogram', 'gp_seconds_bucket{route="x",le="0.1"} 2', 'gp_seconds_bucket{route="x",le="1"} 3', 'gp_seconds_bucket{route="x",le="+Inf"} 4', 'gp_seconds_sum{route="x"} 5.65', 'gp_seconds_count{route="x"} 4',
      '# HELP gp_metrics_collect_failures Values that could not be asked for at this reading', '# TYPE gp_metrics_collect_failures gauge', 'gp_metrics_collect_failures 0', '',
    ].join('\n'));
  });
  it('have room for so many series and no more, whatever they are given', async () => {
    const m = new Metrics(3);
    const c = m.counter('gp_x_total', 'x', ['id']);
    for (let i = 0; i < 1_000; i++) c.inc({ id: `player-${i}` });
    const lines = (await m.render()).split('\n').filter((l) => l.startsWith('gp_x_total'));
    expect(lines).toEqual(['gp_x_total{id="player-0"} 1', 'gp_x_total{id="player-1"} 1', 'gp_x_total{id="player-2"} 1', 'gp_x_total{id="other"} 997']);
  });
  it('are strict about names and labels', () => {
    const m = new Metrics();
    const c = m.counter('gp_x_total', 'x', ['a']);
    expect(() => c.inc({})).toThrow('labels');
    expect(() => c.inc({ a: 1, b: 2 })).toThrow('labels');
    expect(() => c.inc({ a: 1 }, -1)).toThrow('up');
    expect(() => m.gauge('gp_x_total', 'x', ['a'])).toThrow('something else');
    expect(() => m.counter('gp_x_total', 'x', ['b'])).toThrow('something else');
    for (const name of ['', 'X', 'a b', 'a{']) expect(() => m.counter(name, 'x')).toThrow('not a name');
  });
  it('a value that cannot be asked for does not take the others away', async () => {
    const m = new Metrics();
    const g = m.gauge('gp_lag', 'x');
    m.collect(() => { throw new Error('away'); });
    m.collect(async () => { g.set({}, 7); });
    expect(await m.render()).toMatch(/gp_lag 7\n[\s\S]*gp_metrics_collect_failures 1/);
  });
});

describe('the requests of an app', () => {
  const app = (metrics: Metrics) => {
    const a = createApp({ metrics });
    a.get('/v1/players/:id', async (req) => { if ((req.params as { id: string }).id === 'broken') throw new Error('secret detail'); if ((req.params as { id: string }).id === 'none') throw new PlatformError(ErrorCode.NOT_FOUND, 'x'); return { ok: true }; });
    a.get('/slow', async (_req, reply) => { await new Promise((ok) => setTimeout(ok, 200)); return reply.send({}); });
    return a;
  };
  it('are counted by route and status class, never by what callers write into the path', async () => {
    const m = new Metrics();
    const a = app(m);
    for (let i = 0; i < 60; i++) await a.inject(`/v1/players/player-${i}?token=S3CRET`);
    for (let i = 0; i < 60; i++) await a.inject(`/nothing/${i}`);
    await a.inject('/v1/players/none');
    await a.inject('/v1/players/broken');
    const text = await m.render();
    const requests = text.split('\n').filter((l) => l.startsWith('gp_http_requests_total{'));
    expect(requests.sort()).toEqual(['gp_http_requests_total{route="GET /v1/players/:id",status="2xx"} 60', 'gp_http_requests_total{route="GET /v1/players/:id",status="4xx"} 1', 'gp_http_requests_total{route="GET /v1/players/:id",status="5xx"} 1', 'gp_http_requests_total{route="unmatched",status="4xx"} 60']);
    expect(text).toContain('gp_http_request_duration_seconds_count{route="GET /v1/players/:id"} 62');
    expect(text).toContain('gp_http_unhandled_errors_total 1');
    expect(text).toContain('gp_http_requests_in_flight 0');
    expect(text).not.toMatch(/player-\d|S3CRET|secret|nothing/);
    await a.close();
  });
  it('count as in flight until they are answered or their client is gone, once', async () => {
    const m = new Metrics();
    const a = app(m);
    await a.listen({ port: 0, host: '127.0.0.1' });
    const socket = connect((a.server.address() as AddressInfo).port, '127.0.0.1');
    socket.on('error', () => undefined);
    socket.write('GET /slow HTTP/1.1\r\nHost: x\r\n\r\n');
    await until(async () => (await m.render()).includes('gp_http_requests_in_flight 1'));
    socket.destroy();
    await until(async () => (await m.render()).includes('gp_http_requests_in_flight 0'));
    await new Promise((ok) => setTimeout(ok, 300));
    const text = await m.render();
    expect(text).toContain('gp_http_requests_in_flight 0');
    expect(text).toContain('gp_http_requests_total{route="GET /slow",status="aborted"} 1');
    expect(text).not.toContain('route="GET /slow",status="2xx"');
    await a.close();
  });
});

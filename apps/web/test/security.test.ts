import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, createServer, preview } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { headersFile, pageOf, securityHeaders } from '../security';

const configFile = fileURLToPath(new URL('../vite.config.ts', import.meta.url));
const FIXED = { 'x-frame-options': 'DENY', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' };
const policyOf = (text: string | null) => Object.fromEntries((text ?? '').split('; ').map((d) => { const [k, ...v] = d.split(' '); return [k, v]; }));
const inline = (html: string) => [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)].filter((m) => !/\ssrc=/.test(m[1]!) || m[2]!.trim() !== '');

describe('the policy', () => {
  it('allows what is our own and nothing written into the page', () => {
    const p = policyOf(securityHeaders('player')['Content-Security-Policy']!);
    expect(p).toMatchObject({ 'default-src': ["'self'"], 'script-src': ["'self'"], 'style-src': ["'self'"], 'connect-src': ["'self'"], 'frame-ancestors': ["'none'"], 'base-uri': ["'none'"], 'object-src': ["'none'"] });
    expect(policyOf(securityHeaders('player', { dev: true })['Content-Security-Policy']!)).toMatchObject({ 'script-src': ["'self'"], 'style-src': ["'self'", "'unsafe-inline'"] });
  });
  it('lets each page call only its own API', () => {
    const o = { gateway: 'https://play.example', backoffice: 'https://office.example' };
    expect(policyOf(securityHeaders('player', o)['Content-Security-Policy']!)['connect-src']).toEqual(["'self'", 'https://play.example', 'wss://play.example']);
    expect(policyOf(securityHeaders('admin', o)['Content-Security-Policy']!)['connect-src']).toEqual(["'self'", 'https://office.example', 'wss://office.example']);
    for (const gateway of ['https://play.example/', '*', 'https://a.example; script-src *', 'javascript:alert(1)']) expect(() => securityHeaders('player', { gateway }), gateway).toThrow();
    expect(['/admin', '/admin/', '/admin?x', '/admin/x', '/', '/administrator'].map(pageOf)).toEqual(['admin', 'admin', 'admin', 'admin', 'player', 'player']);
    expect(headersFile(o)).toMatch(/^\/\*\n[\s\S]*play\.example[\s\S]*\n\/admin\/\*\n {2}! Content-Security-Policy\n.*office\.example.*\n$/);
  });
});

describe.each(['dev', 'built'] as const)('the web server, %s', (mode) => {
  let base: string;
  let stop: () => Promise<unknown>;
  const dir = mkdtempSync(join(tmpdir(), 'gp-web-'));
  beforeAll(async () => {
    const common = { configFile, logLevel: 'silent' as const, cacheDir: join(dir, 'cache') };
    if (mode === 'dev') {
      const s = await createServer({ ...common, optimizeDeps: { noDiscovery: true }, server: { port: 0, strictPort: false, hmr: false, watch: null } });
      await s.listen();
      base = `http://127.0.0.1:${(s.httpServer!.address() as AddressInfo).port}`;
      stop = () => s.close();
    } else {
      const outDir = join(dir, 'dist');
      await build({ ...common, build: { outDir, emptyOutDir: true } });
      const s = await preview({ ...common, build: { outDir }, preview: { port: 0, strictPort: false } });
      base = `http://127.0.0.1:${(s.httpServer.address() as AddressInfo).port}`;
      stop = () => new Promise((ok) => { s.httpServer.close(ok); (s.httpServer as unknown as { closeAllConnections?: () => void }).closeAllConnections?.(); });
      expect(readFileSync(join(outDir, '_headers'), 'utf8')).toBe(headersFile());
    }
  }, 60_000);
  afterAll(async () => { await stop?.(); rmSync(dir, { recursive: true, force: true }); });

  it('sends the headers with every page and file, and there is no script in a page', async () => {
    for (const [path, page] of [['/', 'player'], ['/index.html', 'player'], ['/admin/', 'admin'], ['/icon.svg', 'player'], ['/nothing-here', 'player']] as const) {
      const r = await fetch(base + path);
      expect(Object.fromEntries(r.headers), path).toMatchObject({ ...FIXED, 'content-security-policy': securityHeaders(page, { dev: mode === 'dev' })['Content-Security-Policy'] });
      const html = await r.text();
      if (r.status === 200 && path !== '/icon.svg') { expect(html).toContain('<script'); expect(inline(html), path).toEqual([]); expect(html).not.toMatch(/\son\w+=|<style/); }
    }
  });
  it('and /admin leads to the console', async () => {
    const r = await fetch(`${base}/admin`, { redirect: 'manual' });
    expect([r.status, r.headers.get('location')]).toEqual([302, '/admin/']);
  });
});

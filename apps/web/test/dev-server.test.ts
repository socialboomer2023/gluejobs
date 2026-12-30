import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer, type ViteDevServer } from 'vite';
import { afterAll, beforeAll, expect, it } from 'vitest';

/** The development server, as the stack starts it, against somebody who asks it for files. */
const web = fileURLToPath(new URL('..', import.meta.url));
const repo = join(web, '../..');
let server: ViteDevServer;
let base: string;
let cache: string;
let inside: string;
const SECRET = 'this-must-not-get-out';
const SECRETS = ['dev-credentials.txt', '.env', '.env.local', '.env.production', '.dev/state.json', '.dev/logs/gateway.txt', 'gateway.log', 'key.pem', 'cert.crt', '.git/config'];
/** A file as Vite addresses it, with forward slashes on Windows too. */
const fs = (file: string): string => `/@fs/${file.replaceAll('\\', '/').replace(/^\//, '')}`;
beforeAll(async () => {
  cache = mkdtempSync(join(tmpdir(), 'gp-vite-'));
  // Below the pages, where files may be read: here only the list of names protects.
  inside = mkdtempSync(join(web, 'src', 'tmp-'));
  for (const f of SECRETS) { mkdirSync(join(inside, f, '..'), { recursive: true }); writeFileSync(join(inside, f), `export default '${SECRET}';\n`); }
  writeFileSync(join(inside, 'harmless.ts'), `export default 'harmless';\n`);
  server = await createServer({ configFile: join(web, 'vite.config.ts'), logLevel: 'silent', cacheDir: cache, optimizeDeps: { noDiscovery: true }, server: { port: 0, strictPort: false, hmr: false, watch: null } });
  await server.listen();
  base = `http://127.0.0.1:${(server.httpServer!.address() as AddressInfo).port}`;
});
afterAll(async () => { await server?.close(); for (const d of [cache, inside]) if (d) rmSync(d, { recursive: true, force: true }); });

const ways = ['', '?raw', '?import&raw', '?url', '?inline', '?import&url', '?raw??', '?import&raw??', '?.svg?.wasm?init', '?x/x/x/vite/preload-helper.js'];

it('listens on this machine only', () => { expect(server.httpServer!.address()).toMatchObject({ address: '127.0.0.1' }); });
it('serves the pages and what they are made of', async () => {
  for (const path of ['/', '/admin/', '/src/player/main.tsx', '/icon.svg', fs(join(inside, 'harmless.ts')), fs(join(repo, 'packages/money/src/index.ts')), fs(join(repo, 'node_modules/react/index.js'))]) expect((await fetch(base + path)).status, path).toBe(200);
});
it.each(SECRETS)('does not serve %s, also not from a folder that it may read', async (name) => {
  for (const way of ways) {
    for (const path of [fs(join(inside, name)), `/${join('src', inside.slice(inside.lastIndexOf('tmp-')), name).replaceAll('\\', '/')}`]) {
      const r = await fetch(base + path + way);
      const text = await r.text();
      expect(text, path + way).not.toContain(SECRET);
      expect(text, path + way).not.toContain(Buffer.from(SECRET).toString('base64').slice(0, 16));
      if (way === '' && path.startsWith('/@fs')) expect([403, 404], path).toContain(r.status);
    }
  }
});
it('serves nothing else of the repository', async () => {
  for (const file of ['package.json', 'README.md', '.gitignore', 'tools/dev-stack/src/settings.ts', 'services/backoffice/src/admins.ts', '.env.local', 'dev-credentials.txt', '.dev/pids.json']) {
    for (const way of ways.slice(0, 3)) expect([403, 404], file + way).toContain((await fetch(base + fs(join(repo, file)) + way)).status);
  }
});

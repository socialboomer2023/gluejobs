import { join, resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const port = (name: string, fallback: number): number => Number(process.env[name] ?? fallback);
const root = import.meta.dirname;
const repo = resolve(root, '../..');

/** `/admin` without a slash would show the page for players. */
const adminSlash: Plugin = {
  name: 'admin-slash',
  configureServer: (server) => { server.middlewares.use((req, res, next) => { if (req.url === '/admin') { res.statusCode = 302; res.setHeader('Location', '/admin/'); res.end(); } else next(); }); },
};

/**
 * Two pages: the site for players and the console for operators. In development this server also stands in front of the two APIs, so that
 * the browser sees one origin. In production they belong on different ones; whoever serves the pages sets their security headers.
 */
export default defineConfig({
  root,
  appType: 'mpa',
  plugins: [react(), adminSlash],
  server: {
    // By number: a name could stand for something else than this machine alone.
    host: '127.0.0.1', port: port('GP_WEB_PORT', 5173), strictPort: true,
    // By default the whole repository can be read under /@fs/, with the secrets and logs of the development stack in it. Both lists count.
    fs: {
      strict: true,
      allow: [join(root, 'src'), join(root, 'public'), join(root, 'admin'), join(root, 'index.html'), join(repo, 'packages'), join(repo, 'node_modules'), join(root, 'node_modules')],
      deny: ['.env', '.env.*', '*.{crt,pem,key}', '**/.git/**', '**/.dev/**', 'dev-credentials*', '*.log'],
    },
    proxy: {
      '/api': { target: `http://127.0.0.1:${port('GP_GATEWAY_PORT', 8080)}`, rewrite: (p) => p.replace(/^\/api/, ''), ws: true, xfwd: true },
      '/admin-api': { target: `http://127.0.0.1:${port('GP_BACKOFFICE_PORT', 8090)}`, rewrite: (p) => p.replace(/^\/admin-api/, ''), xfwd: true },
    },
  },
  build: { rollupOptions: { input: { player: resolve(root, 'index.html'), admin: resolve(root, 'admin/index.html') } } },
});

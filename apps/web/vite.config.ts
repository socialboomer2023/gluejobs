import { join, resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig, type Connect, type Plugin } from 'vite';
import { headersFile, pageOf, securityHeaders } from './security';

const port = (name: string, fallback: number): number => Number(process.env[name] ?? fallback);
const root = import.meta.dirname;
const repo = resolve(root, '../..');

/** `/admin` without a slash would show the page for players. */
const redirect: Connect.NextHandleFunction = (req, res, next) => { if (req.url === '/admin') { res.statusCode = 302; res.setHeader('Location', '/admin/'); res.end(); } else next(); };
const adminSlash: Plugin = { name: 'admin-slash', configureServer: (s) => { s.middlewares.use(redirect); }, configurePreviewServer: (s) => { s.middlewares.use(redirect); } };

/** The security headers of security.ts, on everything but the two APIs, which send their own. */
const origins = { gateway: process.env.GP_GATEWAY_ORIGIN || undefined, backoffice: process.env.GP_BACKOFFICE_ORIGIN || undefined };
const headers = (dev: boolean): Connect.NextHandleFunction => (req, res, next) => {
  if (!/^\/(api|admin-api)\//.test(req.url ?? '')) for (const [k, v] of Object.entries(securityHeaders(pageOf(req.url ?? '/'), { dev, ...origins }))) res.setHeader(k, v);
  next();
};
const security: Plugin = {
  name: 'security-headers',
  configureServer: (s) => { s.middlewares.use(headers(true)); },
  configurePreviewServer: (s) => { s.middlewares.use(headers(false)); },
  generateBundle() { this.emitFile({ type: 'asset', fileName: '_headers', source: headersFile(origins) }); },
};

/** The React plugin writes a script into the page in development. As a file of its own, the policy need not allow such scripts. */
const PREAMBLE = '/@gp/preamble.js';
const preamble = (): Plugin => {
  let code = '';
  return {
    name: 'preamble-as-file', apply: 'serve', enforce: 'post',
    configureServer: (s) => { s.middlewares.use((req, res, next) => { if (req.url !== PREAMBLE) return next(); res.setHeader('Content-Type', 'text/javascript'); res.end(code); }); },
    transformIndexHtml: { order: 'post', handler: (html) => html.replace(/<script type="module">([\s\S]*?)<\/script>/, (_, script: string) => { code = script; return `<script type="module" src="${PREAMBLE}"></script>`; }) },
  };
};

/**
 * Two pages: the site for players and the console for operators. In development this server also stands in front of the two APIs, so that
 * the browser sees one origin. In production the two sites belong on different ones, each with its API below the same origin.
 */
export default defineConfig({
  root,
  appType: 'mpa',
  plugins: [security, react(), adminSlash, preamble()],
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
  preview: { host: '127.0.0.1' },
  build: { rollupOptions: { input: { player: resolve(root, 'index.html'), admin: resolve(root, 'admin/index.html') } } },
});

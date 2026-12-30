/**
 * What the pages may do, as headers. Whoever serves them must send these: the development server and `vite preview` do it with the
 * plugin in vite.config.ts, and a build writes them into `dist/_headers`.
 */
export interface SecurityOptions {
  /** The development server puts styles into the page. Scripts in the page are not allowed there either. */
  dev?: boolean;
  /** Origins that a page may call besides its own, where the APIs are at /api and /admin-api. */
  gateway?: string | undefined;
  backoffice?: string | undefined;
}
export type Page = 'player' | 'admin';

const origins = (text: string | undefined): string[] => {
  if (!text) return [];
  const u = new URL(text);
  if (!/^https?:$/.test(u.protocol) || u.origin !== text) throw new Error(`not an origin: ${text}`);
  return [u.origin, u.origin.replace(/^http/, 'ws')];
};

export function securityHeaders(page: Page, o: SecurityOptions = {}): Record<string, string> {
  const policy = {
    'default-src': ["'self'"], 'script-src': ["'self'"], 'style-src': ["'self'", ...(o.dev ? ["'unsafe-inline'"] : [])], 'connect-src': ["'self'", ...origins(page === 'player' ? o.gateway : o.backoffice)],
    'object-src': ["'none'"], 'base-uri': ["'none'"], 'form-action': ["'self'"], 'frame-ancestors': ["'none'"],
  };
  return {
    'Content-Security-Policy': Object.entries(policy).map(([k, v]) => `${k} ${v.join(' ')}`).join('; '),
    'X-Frame-Options': 'DENY', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
  };
}
export const pageOf = (path: string): Page => (/^\/admin(\/|\?|$)/.test(path) ? 'admin' : 'player');

/** In the format of `_headers` files, which several hosts read. The longer path wins there, so the console removes the first policy. */
export function headersFile(o: SecurityOptions = {}): string {
  const lines = (page: Page) => Object.entries(securityHeaders(page, o)).map(([k, v]) => `  ${k}: ${v}`);
  return ['/*', ...lines('player'), '', '/admin/*', '  ! Content-Security-Policy', `  Content-Security-Policy: ${securityHeaders('admin', o)['Content-Security-Policy']}`, ''].join('\n');
}

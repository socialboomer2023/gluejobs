import { z } from 'zod';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH, RateLimiter, addressKey, unauthenticated } from '@gp/auth-kit';
import { ACTION_RE, AmountString, ErrorCode, LIMIT_KINDS, PERIOD_KINDS, PlatformError } from '@gp/contracts';
import { createApp, type CreateAppOptions, type FastifyInstance } from '@gp/http-kit';
import { isCurrencyCode } from '@gp/money';
import { Upstream, mapDbErrors, path } from '@gp/service-kit';
import type { Accounts, Identity, Origin, Tokens } from './accounts';
import type { RealtimeStore } from './realtime';

declare module 'fastify' {
  interface FastifyRequest { /** Who is logged in. Set for every route that is not marked `public`. */ me?: Identity }
  interface FastifyContextConfig { /** May be used without logging in. */ public?: true }
}

export interface Upstreams { player: Upstream; wallet: Upstream; ledger: Upstream; rules: Upstream; rgs: Upstream; cashier: Upstream }

export interface GatewayAppOptions {
  /** For counters. */
  onLogin?: (outcome: LoginOutcome) => unknown;
  /** Web origins that may use the API from a browser, such as `https://play.example.com`. */
  allowedOrigins: readonly string[];
  /** False only for development over plain HTTP. */
  secureCookies: boolean;
  /** Where the browser sees the routes below /v1/auth. Default `/v1/auth`; with a prefix when a proxy adds one. */
  cookiePath?: string;
  /** Key for the pseudonyms of network addresses. */
  addressPepper: string;
  jurisdictions: readonly string[];
  /** What a player can choose, in days. */
  exclusionDays: readonly number[];
  /** For the ticket that opens a socket. */
  realtime?: Pick<RealtimeStore, 'issueTicket'>;
  limits?: Partial<{ address: Rate; login: Rate; money: Rate }>;
}
interface Rate { capacity: number; perSecond: number }
/** Per instance. Several instances behind a balancer allow as many times more. */
export const DEFAULT_RATES = { address: { capacity: 200, perSecond: 50 }, login: { capacity: 10, perSecond: 0.5 }, money: { capacity: 40, perSecond: 10 } } satisfies Record<string, Rate>;
/** `closed`: the account is blocked. */
export type LoginOutcome = 'ok' | 'wrong' | 'throttled' | 'closed' | 'error';
export const GATEWAY_BODY_LIMIT = 64 * 1024;

const text = (max: number) => z.string().min(1).max(max);
const currency = z.string().refine(isCurrencyCode, 'invalid currency');
const amount = AmountString.refine((s) => /^[1-9]/.test(s), 'amount must be positive');
const id = z.string().regex(/^[A-Za-z0-9_.:-]{1,100}$/);
const digits = z.string().regex(/^\d{1,9}$/);

const RegisterBody = z.object({ username: text(100), email: text(300), password: text(1_000), jurisdiction: text(10).optional(), ageConfirmed: z.literal(true) }).strict();
const LoginBody = z.object({ identifier: text(300), password: text(1_000) }).strict();
const PasswordBody = z.object({ currentPassword: text(1_000), newPassword: text(1_000) }).strict();
const CardBody = z.object({ number: z.string().max(40), expMonth: z.number(), expYear: z.number(), cvv: z.string().max(10) }).strict();
const DepositBody = z.object({ depositKey: id, currency, amount, cardToken: text(200) }).strict();
const BetBody = z.object({ betKey: id, currency, amount, selection: z.record(z.unknown()) }).strict();
const InstantBody = z.object({ roundKey: id, tableId: id }).strict();
const PlayBody = z.object({ clientSeed: text(200) }).strict();
/** `turn`: how many actions of the seat the player has seen. */
const ActionBody = z.object({ seat: z.number().int().min(0).max(100), turn: z.number().int().min(0).max(1_000), action: z.string().regex(ACTION_RE), actionId: id }).strict();
const limitRef = { currency, kind: z.enum(LIMIT_KINDS), period: z.enum(PERIOD_KINDS) };
const LimitBody = z.object({ ...limitRef, amount: AmountString.refine((s) => !s.startsWith('-'), 'must not be negative').nullable() }).strict();
const LimitQuery = z.object(limitRef).strict();
const RulesQuery = z.object({ roundId: z.string().min(1).max(100).optional() }).strict();
const HistoryQuery = z.object({ limit: digits.optional(), cursor: digits.optional() }).strict();
const StatementQuery = z.object({ currency: currency.optional(), limit: digits.optional(), before: z.string().regex(/^\d{1,16}$/).optional() }).strict();
const NoBody = z.union([z.undefined(), z.null(), z.object({}).strict()]);

const DAY = 86_400_000;
const COOKIE = 'gp_refresh';
const param = (req: FastifyRequest, name: string): string => (req.params as Record<string, string>)[name]!;

/** The value of one cookie, or undefined. */
export function readCookie(header: string | undefined, name: string): string | undefined {
  for (const part of (header ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return undefined;
}

/**
 * The only API that players reach. It knows who is asking, limits how often, and passes requests on to the services behind it, always
 * with the player id of the session: no route takes one from the request.
 *
 * Every route needs a login unless it is marked `public`, so that a route that forgets to say anything is closed.
 */
export function buildGatewayApp(accounts: Accounts, up: Upstreams, o: GatewayAppOptions, opts: CreateAppOptions = {}): FastifyInstance {
  const app = createApp({ allowEmptyJsonBody: true, mapError: mapDbErrors, auth: 'public', ...opts, bodyLimit: opts.bodyLimit ?? GATEWAY_BODY_LIMIT });
  const rates = { ...DEFAULT_RATES, ...o.limits };
  const perAddress = new RateLimiter(rates.address);
  const perLogin = new RateLimiter(rates.login);
  const perPlayer = new RateLimiter(rates.money);
  const origins = new Set(o.allowedOrigins);
  const cookieName = o.secureCookies ? `__Secure-${COOKIE}` : COOKIE;

  const spend = (limiter: RateLimiter, key: string) => {
    const wait = limiter.take(key);
    if (wait > 0) throw new PlatformError(ErrorCode.RATE_LIMITED, 'too many requests, slow down', { retryAfterMs: wait });
  };
  const from = (req: FastifyRequest): Origin => ({ addressKey: addressKey(req.ip, o.addressPepper), device: String(req.headers['user-agent'] ?? 'unknown') });

  // ---- for every request ----

  app.addHook('onRequest', async (req, reply) => {
    const { origin } = req.headers;
    reply.headers({
      'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
      'Cache-Control': 'no-store', 'Cross-Origin-Resource-Policy': 'same-site', Vary: 'Origin', ...(o.secureCookies ? { 'Strict-Transport-Security': 'max-age=31536000; includeSubDomains' } : {}),
    });
    spend(perAddress, from(req).addressKey);
    if (origin !== undefined) {
      if (!origins.has(origin)) throw new PlatformError(ErrorCode.FORBIDDEN, 'this web site may not use the API', { reason: 'origin' });
      reply.headers({ 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Credentials': 'true' });
      if (req.method === 'OPTIONS') {
        return reply.headers({ 'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE', 'Access-Control-Allow-Headers': 'authorization, content-type', 'Access-Control-Max-Age': '600' }).status(204).send();
      }
    }
    if (req.routeOptions.url === undefined || req.routeOptions.config.public === true) return;
    const token = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1];
    if (!token) throw unauthenticated();
    req.me = await accounts.authenticate(token);
    if (req.method !== 'GET') spend(perPlayer, req.me.playerId);
  });
  const open = { config: { public: true as const } };
  const me = (req: FastifyRequest): Identity => req.me ?? (() => { throw unauthenticated(); })();
  const player = (req: FastifyRequest): string => me(req).playerId;

  // ---- accounts ----

  const setCookie = (reply: FastifyReply, value: string, expires: Date) =>
    reply.header('Set-Cookie', `${cookieName}=${value}; Path=${o.cookiePath ?? '/v1/auth'}; Expires=${expires.toUTCString()}; HttpOnly; SameSite=Strict${o.secureCookies ? '; Secure' : ''}`);
  const answer = (reply: FastifyReply, t: Tokens) => {
    setCookie(reply, t.refreshToken, t.refreshExpiresAt);
    return { accessToken: t.accessToken, expiresAt: t.expiresAt, playerId: t.playerId };
  };
  const loginLimit = (req: FastifyRequest) => spend(perLogin, from(req).addressKey);

  app.get('/v1/config', open, async () => ({
    jurisdictions: o.jurisdictions, exclusionDays: o.exclusionDays, password: { minLength: MIN_PASSWORD_LENGTH, maxLength: MAX_PASSWORD_LENGTH },
  }));
  app.post('/v1/auth/register', open, async (req, reply) => {
    loginLimit(req);
    const { ageConfirmed: _age, ...q } = RegisterBody.parse(req.body);
    return reply.status(201).send(answer(reply, await accounts.register(q, from(req))));
  });
  app.post('/v1/auth/login', open, async (req, reply) => {
    loginLimit(req);
    const q = LoginBody.parse(req.body);
    let outcome: LoginOutcome = 'error';
    try {
      const t = await accounts.login(q.identifier, q.password, from(req));
      outcome = 'ok';
      return answer(reply, t);
    } catch (e) {
      if (e instanceof PlatformError) outcome = ({ UNAUTHENTICATED: 'wrong', RATE_LIMITED: 'throttled', FORBIDDEN: 'closed' } as const)[e.code as string as 'FORBIDDEN'] ?? 'error';
      throw e;
    } finally { o.onLogin?.(outcome); }
  });
  app.post('/v1/auth/refresh', open, async (req, reply) => {
    NoBody.parse(req.body);
    // The cookie comes along whoever makes the browser ask, so here the page must be one of ours. Browsers always say which one it is.
    if (req.headers.origin === undefined) throw new PlatformError(ErrorCode.FORBIDDEN, 'an Origin header is required', { reason: 'origin' });
    const token = readCookie(req.headers.cookie, cookieName);
    if (!token) throw unauthenticated();
    try { return answer(reply, await accounts.refresh(token)); } catch (e) {
      if (e instanceof PlatformError && e.code === ErrorCode.UNAUTHENTICATED) setCookie(reply, '', new Date(0));
      throw e;
    }
  });
  app.post('/v1/auth/logout', async (req, reply) => {
    NoBody.parse(req.body);
    await accounts.logout(me(req));
    setCookie(reply, '', new Date(0));
    return { ok: true };
  });
  app.get('/v1/auth/sessions', async (req) => ({ sessions: await accounts.sessions(me(req)) }));
  app.delete('/v1/auth/sessions/:sessionId', async (req) => { await accounts.revoke(me(req), param(req, 'sessionId')); return { ok: true }; });
  app.post('/v1/auth/password', async (req) => {
    loginLimit(req);
    const q = PasswordBody.parse(req.body);
    await accounts.changePassword(me(req), q.currentPassword, q.newPassword);
    return { ok: true };
  });

  app.get('/v1/me', async (req) => {
    const p = await up.player.call('GET', path`/v1/players/${player(req)}`, { requestId: req.id });
    return { playerId: player(req), ...(await accounts.profile(me(req))), status: p.status, selfExcludedUntil: p.selfExcludedUntil, jurisdiction: p.jurisdiction, kycLevel: p.kycLevel };
  });

  // ---- money ----

  app.get('/v1/balances', async (req) => {
    const { currencies } = await up.wallet.call<{ currencies: { code: string; kind: string; exponent: number; active: boolean }[] }>('GET', '/v1/currencies', { requestId: req.id });
    return {
      balances: await Promise.all(currencies.filter((c) => c.active).map(async ({ code, kind, exponent }) => {
        const b = await up.wallet.call('GET', path`/v1/players/${player(req)}/balances/${code}`, { requestId: req.id });
        return { currency: code, kind, exponent, cash: b.cash, reserved: b.reserved };
      })),
    };
  });
  app.get('/v1/statement', async (req) => {
    const r = await up.ledger.call<{ entries: any[]; next: string | null }>('GET', path`/v1/players/${player(req)}/entries`, { query: StatementQuery.parse(req.query), requestId: req.id });
    return { entries: r.entries.map((e) => ({ id: e.id, kind: e.kind, ref: e.ref, currency: e.currency, createdAt: e.createdAt, cash: e.cash, reserved: e.reserved })), next: r.next };
  });
  app.get('/v1/cashier', async (req) => up.cashier.call('GET', '/v1/config', { requestId: req.id }));
  app.post('/v1/cashier/card-tokens', async (req, reply) => {
    const card = CardBody.safeParse(req.body);
    // Whatever is wrong with it: nothing of a card in an answer.
    if (!card.success) throw new PlatformError(ErrorCode.VALIDATION, 'the card details are not complete', { reason: 'card_details' });
    return reply.status(201).send(await up.cashier.call('POST', '/v1/card-tokens', { body: { playerId: player(req), ...card.data }, requestId: req.id }));
  });
  app.post('/v1/deposits', async (req, reply) => {
    const { replayed, playerId: _own, ...d } = await up.cashier.call('POST', '/v1/deposits', { body: { ...DepositBody.parse(req.body), playerId: player(req) }, requestId: req.id });
    return reply.status(replayed ? 200 : 201).send(d);
  });
  app.get('/v1/deposits', async (req) => up.cashier.call('GET', path`/v1/players/${player(req)}/deposits`, { requestId: req.id }));
  app.get('/v1/deposits/:depositId', async (req) => up.cashier.call('GET', path`/v1/players/${player(req)}/deposits/${param(req, 'depositId')}`, { requestId: req.id }));

  /** From the payment provider. The signature is checked where the secret is; the text must arrive there as it was signed. */
  app.register(async (raw) => {
    raw.removeAllContentTypeParsers();
    raw.addContentTypeParser('*', { parseAs: 'string' }, (_req, body, done) => done(null, body));
    raw.post('/v1/psp/webhooks', open, async (req) => {
      const signature = req.headers['x-psp-signature'];
      if (typeof signature !== 'string' || typeof req.body !== 'string') throw unauthenticated();
      return up.cashier.call('POST', '/v1/webhooks', { body: { payload: req.body, signature }, requestId: req.id });
    });
  });

  // ---- games ----

  app.get('/v1/tables', async (req) => up.rgs.call('GET', '/v1/tables', { requestId: req.id }));
  app.get('/v1/tables/:tableId/round', async (req) => up.rgs.call('GET', path`/v1/tables/${param(req, 'tableId')}/round`, { requestId: req.id }));
  /** With `roundId`, those that this round is played by: a round keeps the version that it was opened with. */
  app.get('/v1/tables/:tableId/rules', async (req) => {
    const { roundId } = RulesQuery.parse(req.query);
    return up.rgs.call('GET', path`/v1/tables/${param(req, 'tableId')}/rules`, { ...(roundId === undefined ? {} : { query: { roundId, playerId: player(req) } }), requestId: req.id });
  });
  app.get('/v1/tables/:tableId/results', async (req) => up.rgs.call('GET', path`/v1/tables/${param(req, 'tableId')}/results`, { requestId: req.id }));
  app.get('/v1/rounds/:roundId', async (req) => up.rgs.call('GET', path`/v1/players/${player(req)}/rounds/${param(req, 'roundId')}`, { requestId: req.id }));
  app.post('/v1/rounds/:roundId/bets', async (req, reply) => {
    const b = await up.rgs.call('POST', path`/v1/rounds/${param(req, 'roundId')}/bets`, { body: { ...BetBody.parse(req.body), playerId: player(req) }, requestId: req.id });
    return reply.status(b.replayed ? 200 : 201).send(b);
  });
  app.post('/v1/instant-rounds', async (req) => up.rgs.call('POST', '/v1/instant-rounds', { body: { ...InstantBody.parse(req.body), playerId: player(req) }, requestId: req.id }));
  app.post('/v1/rounds/:roundId/play', async (req) => up.rgs.call('POST', path`/v1/rounds/${param(req, 'roundId')}/play`, { body: { ...PlayBody.parse(req.body), playerId: player(req) }, requestId: req.id }));
  app.post('/v1/rounds/:roundId/actions', async (req) => up.rgs.call('POST', path`/v1/rounds/${param(req, 'roundId')}/actions`, { body: { ...ActionBody.parse(req.body), playerId: player(req) }, requestId: req.id }));
  app.get('/v1/rounds/:roundId/hand', async (req) => up.rgs.call('GET', path`/v1/players/${player(req)}/rounds/${param(req, 'roundId')}/hand`, { requestId: req.id }));
  app.get('/v1/bets/:betId', async (req) => up.rgs.call('GET', path`/v1/players/${player(req)}/bets/${param(req, 'betId')}`, { requestId: req.id }));
  app.get('/v1/history', async (req) => up.rgs.call('GET', path`/v1/players/${player(req)}/history`, { query: HistoryQuery.parse(req.query), requestId: req.id }));

  const { realtime } = o;
  if (realtime) app.post('/v1/realtime/ticket', async (req) => { NoBody.parse(req.body); return realtime.issueTicket(me(req)); });

  // ---- responsible gambling ----

  const audit = (req: FastifyRequest) => ({ actor: `player:${player(req)}`, reason: 'player request' });
  app.get('/v1/limits', async (req) => up.rules.call('GET', path`/v1/players/${player(req)}/limits`, { requestId: req.id }));
  app.put('/v1/limits', async (req) => up.rules.call('PUT', path`/v1/players/${player(req)}/limits`, { body: { ...LimitBody.parse(req.body), ...audit(req) }, requestId: req.id }));
  app.delete('/v1/limits/pending', async (req) => up.rules.call('DELETE', path`/v1/players/${player(req)}/limits/pending`, { query: { ...LimitQuery.parse(req.query), ...audit(req) }, requestId: req.id }));

  const ExcludeBody = z.object({ days: z.number().refine((d) => o.exclusionDays.includes(d), 'not one of the offered periods'), confirm: z.literal(true) }).strict();
  app.post('/v1/self-exclusion', async (req) => {
    const { days } = ExcludeBody.parse(req.body);
    // A minute more, so that the shortest period is not below the minimum by the time that this request takes.
    const until = new Date((await accounts.clock.now(accounts.db)).getTime() + days * DAY + 60_000).toISOString();
    const p = await up.player.call('POST', path`/v1/players/${player(req)}/self-exclusion`, { body: { until }, requestId: req.id });
    return { status: p.status, selfExcludedUntil: p.selfExcludedUntil };
  });

  app.get('/v1/play-session', async (req) => up.rules.call('GET', path`/v1/players/${player(req)}/session`, { requestId: req.id }));
  app.post('/v1/play-session', async (req) => { NoBody.parse(req.body); return up.rules.call('POST', '/v1/sessions', { body: { playerId: player(req) }, requestId: req.id }); });
  /** Only the player's own session: its id comes from the rules service, and the one in the request must be the same. */
  const ownSession = async (req: FastifyRequest): Promise<string> => {
    NoBody.parse(req.body);
    const { session } = await up.rules.call<{ session: { id: string } | null }>('GET', path`/v1/players/${player(req)}/session`, { requestId: req.id });
    if (!session || session.id !== param(req, 'id')) throw new PlatformError(ErrorCode.NOT_FOUND, 'unknown session');
    return session.id;
  };
  app.post('/v1/play-session/:id/reality-check', async (req) => up.rules.call('POST', path`/v1/sessions/${await ownSession(req)}/reality-check`, { body: {}, requestId: req.id }));
  app.post('/v1/play-session/:id/end', async (req) => up.rules.call('POST', path`/v1/sessions/${await ownSession(req)}/end`, { body: {}, requestId: req.id }));

  return app;
}

const SearchQuery = z.object({ q: z.string().min(1).max(254) }).strict();
/** For the back office only, on a port of its own. */
export function buildGatewayInternalApp(accounts: Accounts, opts: CreateAppOptions = {}): FastifyInstance {
  const app = createApp({ mapError: mapDbErrors, ...opts, bodyLimit: opts.bodyLimit ?? GATEWAY_BODY_LIMIT });
  app.get('/v1/accounts', async (req) => ({ accounts: await accounts.search(SearchQuery.parse(req.query).q) }));
  app.get('/v1/accounts/:playerId', async (req) => ({ account: await accounts.byPlayer(param(req, 'playerId')) }));
  return app;
}

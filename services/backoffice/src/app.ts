import { z } from 'zod';
import type { FastifyRequest } from 'fastify';
import { RateLimiter, unauthenticated } from '@gp/auth-kit';
import { AmountString, ErrorCode, LIMIT_KINDS, PERIOD_KINDS, PlatformError } from '@gp/contracts';
import { withTx } from '@gp/db';
import { createApp, type CreateAppOptions, type FastifyInstance } from '@gp/http-kit';
import { isCurrencyCode } from '@gp/money';
import { mapDbErrors } from '@gp/service-kit';
import type { Admins, AdminChange, Me } from './admins';
import { audit, readAudit, verifyAudit, type Actor, type AuditInput } from './audit';
import { UUID_RE, type PlayerDesk } from './players';
import type { AdjustmentCurrency, Reason, Requests } from './requests';

/** `public`: no login. `any`: every operator. `password`: also those who must change their password first. Else a permission of a role. */
export type Access = 'public' | 'any' | 'password' | `${string}.${string}`;
declare module 'fastify' {
  interface FastifyRequest { admin?: Me }
  interface FastifyContextConfig { access?: Access }
}

export interface BackofficeAppOptions {
  /** Origin of the console. That of the player site is not among them. */
  allowedOrigins: readonly string[];
  secure: boolean;
  currencies: ReadonlyMap<string, AdjustmentCurrency>;
  reasons: readonly Reason[];
  allowSelfApproval: boolean;
  twoFactor: 'required' | 'optional';
  limits?: Partial<{ address: Rate; login: Rate; admin: Rate }>;
}
interface Rate { capacity: number; perSecond: number }
const DEFAULT_RATES = { address: { capacity: 100, perSecond: 20 }, login: { capacity: 10, perSecond: 0.5 }, admin: { capacity: 30, perSecond: 5 } } satisfies Record<string, Rate>;
export const BACKOFFICE_BODY_LIMIT = 64 * 1024;

const text = (max: number) => z.string().min(1).max(max);
const key = z.string().regex(/^[A-Za-z0-9_.:-]{8,100}$/);
const uuid = z.string().uuid();
const note = text(500);
const currency = z.string().refine(isCurrencyCode, 'invalid currency');
const roles = z.array(z.string().regex(/^[a-z_]{1,40}$/)).min(1).max(10);

const LoginBody = z.object({ username: text(100), password: text(1_000), code: z.string().max(10).optional() }).strict();
const ActivationBody = z.object({ username: text(100), code: text(100) }).strict();
const ActivateBody = ActivationBody.extend({ password: text(1_000), totp: z.string().max(10).optional() }).strict();
const PasswordBody = z.object({ currentPassword: text(1_000), newPassword: text(1_000) }).strict();
const AdjustBody = z.object({
  currency, amount: AmountString.refine((s) => /^[1-9]/.test(s), 'amount must be positive').transform((s) => BigInt(s)), direction: z.enum(['credit', 'debit']), reasonCode: text(40), note, overrideReason: text(500).optional(), idempotencyKey: key,
}).strict();
const RefundBody = z.object({ note, idempotencyKey: key }).strict();
const ApproveBody = z.object({ note: text(500).optional() }).strict();
const RejectBody = z.object({ note }).strict();
const StatusBody = z.object({ status: z.enum(['active', 'suspended', 'blocked']), reason: z.string().min(10).max(250) }).strict();
const LimitBody = z.object({ currency, kind: z.enum(LIMIT_KINDS), period: z.enum(PERIOD_KINDS), amount: AmountString.refine((s) => !s.startsWith('-'), 'must not be negative').nullable(), reason: z.string().min(10).max(250) }).strict();
const NewAdminBody = z.object({ username: text(100), roles, note, idempotencyKey: key }).strict();
const RolesBody = z.object({ roles, note, idempotencyKey: key }).strict();
const NoteBody = z.object({ note, idempotencyKey: key }).strict();
const SearchQuery = z.object({ q: z.string().trim().min(1).max(254) }).strict();
const number = z.string().regex(/^\d{1,15}$/).transform(Number);
const limit = number.pipe(z.number().min(1).max(200)).default('50');
const RequestsQuery = z.object({ state: z.enum(['PENDING', 'APPROVED', 'EXECUTED', 'FAILED', 'REJECTED', 'EXPIRED']).optional(), playerId: text(64).optional(), limit }).strict();
const AuditQuery = z.object({ before: number.optional(), actorId: text(64).optional(), targetId: text(100).optional(), limit }).strict();
const NoBody = z.union([z.undefined(), z.null(), z.object({}).strict()]);
const param = (req: FastifyRequest, name: string): string => (req.params as Record<string, string>)[name]!;

/**
 * The API of the back office, on an origin of its own. Every route says who may use it; the app does not start with one that does not.
 * What an operator may do is read with every request, so that a role that is taken away is gone at once.
 */
export function buildBackofficeApp({ admins, requests, desk }: { admins: Admins; requests: Requests; desk: PlayerDesk }, o: BackofficeAppOptions, opts: CreateAppOptions = {}): FastifyInstance {
  const app = createApp({ allowEmptyJsonBody: true, mapError: mapDbErrors, auth: 'public', ...opts, bodyLimit: opts.bodyLimit ?? BACKOFFICE_BODY_LIMIT });
  const rates = { ...DEFAULT_RATES, ...o.limits };
  const perAddress = new RateLimiter(rates.address);
  const perLogin = new RateLimiter(rates.login);
  const perAdmin = new RateLimiter(rates.admin);
  const origins = new Set(o.allowedOrigins);
  const spend = (limiter: RateLimiter, k: string) => { const wait = limiter.take(k); if (wait > 0) throw new PlatformError(ErrorCode.RATE_LIMITED, 'too many requests, slow down', { retryAfterMs: wait }); };
  const write = (actor: Actor, input: AuditInput) => withTx(admins.pool, async (c) => audit(c, await admins.clock.now(c), actor, input));

  app.addHook('onRoute', (r) => { if (r.config?.access === undefined && (r.config as { public?: boolean } | undefined)?.public !== true) throw new Error(`${String(r.method)} ${r.url} does not say who may use it`); });
  app.addHook('onRequest', async (req, reply) => {
    const { origin } = req.headers;
    reply.headers({
      'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'", 'Cache-Control': 'no-store', 'Cross-Origin-Resource-Policy': 'same-site', Vary: 'Origin',
      ...(o.secure ? { 'Strict-Transport-Security': 'max-age=31536000; includeSubDomains' } : {}),
    });
    spend(perAddress, admins.networkOf(req.ip));
    if (origin !== undefined) {
      if (!origins.has(origin)) throw new PlatformError(ErrorCode.FORBIDDEN, 'this web site may not use the API', { reason: 'origin' });
      reply.header('Access-Control-Allow-Origin', origin);
      if (req.method === 'OPTIONS') return reply.headers({ 'Access-Control-Allow-Methods': 'GET, POST, PUT', 'Access-Control-Allow-Headers': 'authorization, content-type', 'Access-Control-Max-Age': '600' }).status(204).send();
    }
    const { access } = req.routeOptions.config;
    if (req.routeOptions.url === undefined || access === undefined || access === 'public') return;
    const token = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1];
    if (!token) throw unauthenticated();
    const me = await admins.authenticate(token);
    req.admin = me;
    if (req.method !== 'GET') spend(perAdmin, me.adminId);
    if (me.mustChangePassword && access !== 'password') throw new PlatformError(ErrorCode.FORBIDDEN, 'choose a password of your own first', { reason: 'password_change_required' });
    if (access !== 'any' && access !== 'password' && !me.permissions.has(access)) {
      await write(actorOf(req), { action: 'access_denied', detail: { route: `${req.method} ${req.routeOptions.url}`, permission: access } });
      throw new PlatformError(ErrorCode.FORBIDDEN, 'your role does not allow this', { reason: 'permission' });
    }
  });
  const me = (req: FastifyRequest): Me => req.admin ?? (() => { throw unauthenticated(); })();
  const actorOf = (req: FastifyRequest): Actor => ({ id: me(req).adminId, name: me(req).username, address: req.ip, requestId: req.id });
  const access = (a: Access) => ({ config: { access: a } });
  /** For the services behind, which keep the actor in their own trails. */
  const actorText = (req: FastifyRequest) => `admin:${me(req).adminId}`;

  // ---- the operator ----

  app.post('/v1/auth/login', access('public'), async (req) => {
    spend(perLogin, admins.networkOf(req.ip));
    const q = LoginBody.parse(req.body);
    return admins.login(q, { address: req.ip, requestId: req.id });
  });
  // The first login of an operator, with the code that others have handed over. Only they see the second factor.
  app.post('/v1/auth/activation', access('public'), async (req) => { spend(perLogin, admins.networkOf(req.ip)); return admins.startActivation(ActivationBody.parse(req.body), { address: req.ip, requestId: req.id }); });
  app.post('/v1/auth/activation/complete', access('public'), async (req) => { spend(perLogin, admins.networkOf(req.ip)); await admins.activate(ActivateBody.parse(req.body), { address: req.ip, requestId: req.id }); return { ok: true }; });
  app.post('/v1/auth/renew', access('password'), async (req) => { NoBody.parse(req.body); return admins.renew(me(req)); });
  app.post('/v1/auth/logout', access('password'), async (req) => { NoBody.parse(req.body); await admins.logout(me(req), actorOf(req)); return { ok: true }; });
  app.post('/v1/auth/password', access('password'), async (req) => { const q = PasswordBody.parse(req.body); await admins.changePassword(me(req), actorOf(req), q.currentPassword, q.newPassword); return { ok: true }; });
  app.get('/v1/me', access('password'), async (req) => { const { permissions, sessionId: _s, rank: _r, ...m } = me(req); return { ...m, permissions: [...permissions].sort() }; });
  app.get('/v1/config', access('any'), async () => ({
    currencies: (await desk.currencies()).map((c) => { const a = o.currencies.get(c.code); return { ...c, adjustments: a ? { autoApproveBelow: a.autoApproveBelow.toString(), dailyCapPerAdmin: a.dailyCapPerAdmin.toString() } : null }; }),
    reasons: o.reasons, allowSelfApproval: o.allowSelfApproval, twoFactor: o.twoFactor,
  }));

  // ---- players ----

  app.get('/v1/players', access('player.read'), async (req) => {
    const { q } = SearchQuery.parse(req.query);
    // Whom somebody looks for is on record, but the trail is for ever and must not collect names and addresses.
    const detail = { kind: UUID_RE.test(q) ? 'player_id' : q.includes('@') ? 'email' : 'name', length: q.length, search: admins.pseudonym(q) };
    let players: Awaited<ReturnType<PlayerDesk['search']>> | null = null;
    try { players = await desk.search(q, req.id); } finally { await write(actorOf(req), { action: 'player_searched', detail: { ...detail, players: (players ?? []).slice(0, 20).map((p) => p.playerId), failed: players === null } }); }
    return { players };
  });
  app.get('/v1/players/:playerId', access('player.read'), async (req) => {
    const d = await desk.detail(param(req, 'playerId'), req.id);
    await write(actorOf(req), { action: 'player_viewed', target: { type: 'player', id: d.player.id } });
    return { ...d, requests: await requests.list({ playerId: d.player.id, limit: 50 }) };
  });
  app.put('/v1/players/:playerId/status', access('player.block'), async (req) => {
    const q = StatusBody.parse(req.body);
    const before = await desk.get(param(req, 'playerId'), req.id);
    const target = { type: 'player', id: before.id };
    // Two entries: if we die in between, the first says what was tried, and the player service has the change in its own history.
    await write(actorOf(req), { action: 'player_status_requested', target, before: { status: before.status }, after: { status: q.status }, detail: { reason: q.reason } });
    const after = await desk.setStatus(before.id, { ...q, actor: actorText(req) }, req.id);
    await write(actorOf(req), { action: 'player_status_changed', target, before: { status: before.status }, after: { status: after.status } });
    return after;
  });
  app.put('/v1/players/:playerId/limits', access('player.limits'), async (req) => {
    const q = LimitBody.parse(req.body);
    const { id } = await desk.get(param(req, 'playerId'), req.id);
    const target = { type: 'player', id };
    await write(actorOf(req), { action: 'player_limit_requested', target, detail: q });
    const r = await desk.setLimit(id, { ...q, actor: actorText(req) }, req.id);
    await write(actorOf(req), { action: 'player_limit_set', target, after: r });
    return r;
  });

  // ---- money, with two people ----

  app.post('/v1/players/:playerId/adjustments', access('adjustment.create'), async (req, reply) => {
    const q = AdjustBody.parse(req.body);
    const { id } = await desk.get(param(req, 'playerId'), req.id);
    const r = await requests.adjust(me(req), actorOf(req), { ...q, playerId: id });
    return reply.status(r.replayed ? 200 : 201).send(r);
  });
  app.post('/v1/players/:playerId/deposits/:depositId/refund', access('refund.create'), async (req, reply) => {
    const q = RefundBody.parse(req.body);
    const { id } = await desk.get(param(req, 'playerId'), req.id);
    const r = await requests.refund(me(req), actorOf(req), { ...q, playerId: id, depositId: param(req, 'depositId') });
    return reply.status(r.replayed ? 200 : 201).send(r);
  });
  app.get('/v1/requests', access('request.read'), async (req) => ({ requests: await requests.list(RequestsQuery.parse(req.query)) }));
  app.get('/v1/requests/:requestId', access('request.read'), async (req) => requests.get(param(req, 'requestId')));
  // Which permission a decision needs depends on the kind of the request: checked by `Requests`.
  app.post('/v1/requests/:requestId/approve', access('request.read'), async (req) => requests.approve(me(req), actorOf(req), uuid.parse(param(req, 'requestId')), ApproveBody.parse(req.body ?? {}).note ?? null));
  app.post('/v1/requests/:requestId/reject', access('request.read'), async (req) => requests.reject(me(req), actorOf(req), uuid.parse(param(req, 'requestId')), RejectBody.parse(req.body).note));

  // ---- operators ----

  app.get('/v1/admins', access('admin.read'), async () => ({ admins: await admins.list(), roles: await admins.roles() }));
  const change = async (req: FastifyRequest, c: AdminChange, q: { note: string; idempotencyKey: string }) => requests.changeAdmin(me(req), actorOf(req), c, q.note, q.idempotencyKey);
  app.post('/v1/admins', access('admin.manage'), async (req) => { const q = NewAdminBody.parse(req.body); return change(req, { type: 'create', username: q.username, roles: q.roles }, q); });
  app.put('/v1/admins/:adminId/roles', access('admin.manage'), async (req) => { const q = RolesBody.parse(req.body); return change(req, { type: 'set_roles', adminId: param(req, 'adminId'), roles: q.roles }, q); });
  for (const [route, type] of [['disable', 'disable'], ['enable', 'enable'], ['reset-credentials', 'reset_credentials']] as const) {
    app.post(`/v1/admins/:adminId/${route}`, access('admin.manage'), async (req) => change(req, { type, adminId: param(req, 'adminId') }, NoteBody.parse(req.body)));
  }

  // ---- audit ----

  app.get('/v1/audit', access('audit.read'), async (req) => readAudit(admins.pool, AuditQuery.parse(req.query)));
  app.get('/v1/audit/verify', access('audit.read'), async () => verifyAudit(admins.pool));
  return app;
}

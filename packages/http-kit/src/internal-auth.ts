import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify, type KeyObject } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { ErrorCode, PlatformError } from '@gp/contracts';

/**
 * Who is calling: a token that the calling service signs with its own Ed25519 key, for one audience and for one minute. There is one
 * format and one algorithm, and nothing in the token chooses between any. A bearer token: TLS between the services keeps it secret.
 */
export const SERVICE_TOKEN_HEADER = 'x-gp-service-token';
export const SERVICE_TOKEN_TTL_MS = 60_000;
/** Room for clocks that are not exactly in step. */
const SKEW_MS = 30_000;
/** A token is used again until it has less than this left. */
const RENEW_BEFORE_MS = 20_000;
const MAX_TOKEN_LENGTH = 1_000;

export type HeaderSource = () => Record<string, string>;
type Clock = () => number;

declare module 'fastify' {
  interface FastifyRequest {
    /** The service that calls. Undefined when authentication is off. */
    caller?: string;
  }
}

const ed25519 = (key: KeyObject): KeyObject => {
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('not Ed25519');
  return key;
};
const readKey = (what: string, read: () => KeyObject): KeyObject => {
  try { return ed25519(read()); } catch { throw new Error(`${what} is not an Ed25519 key (base64 of DER)`); }
};

/** A new key pair, as base64 of DER: one line, fit for an environment variable. */
export function generateServiceKey(): { privateKey: string; publicKey: string } {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return { privateKey: privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64'), publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64') };
}

export interface ServiceIdentity {
  readonly name: string;
  /** Headers for calls to one service. Call the result for every request: tokens are short-lived. */
  headersFor(audience: string): HeaderSource;
}

export function createServiceIdentity(name: string, privateKey: string, now: Clock = Date.now): ServiceIdentity {
  const key = readKey('the private key of the service', () => createPrivateKey({ key: Buffer.from(privateKey, 'base64'), format: 'der', type: 'pkcs8' }));
  return {
    name,
    headersFor(audience) {
      let current: { token: string; exp: number } | undefined;
      return () => {
        const iat = now();
        if (!current || current.exp - iat < RENEW_BEFORE_MS) {
          const exp = iat + SERVICE_TOKEN_TTL_MS;
          const payload = Buffer.from(JSON.stringify({ iss: name, aud: audience, iat, exp })).toString('base64url');
          current = { exp, token: `${payload}.${sign(null, Buffer.from(payload), key).toString('base64url')}` };
        }
        return { [SERVICE_TOKEN_HEADER]: current.token };
      };
    },
  };
}

export interface InternalAuthOptions {
  /** The name of this service. */
  audience: string;
  /** Per caller, base64 of the DER (SPKI) form. */
  publicKeys: Readonly<Record<string, string>>;
  /** What each caller may use, as `METHOD /route/:pattern`. Anything else is refused. */
  allow: Readonly<Record<string, readonly string[]>>;
  now?: Clock;
}
export interface InternalAuth { readonly kind: 'internal'; check(req: FastifyRequest): void }

/** Open to load balancers and to the orchestrator. They say nothing about players or money. */
const OPEN: ReadonlySet<string> = new Set(['GET /health', 'GET /ready']);
const refused = () => new PlatformError(ErrorCode.UNAUTHENTICATED, 'service authentication required');

export function internalAuth({ audience, publicKeys, allow, now = Date.now }: InternalAuthOptions): InternalAuth {
  const keys = new Map(Object.entries(publicKeys).map(([name, k]) => [name, readKey(`the public key of ${name}`, () => createPublicKey({ key: Buffer.from(k, 'base64'), format: 'der', type: 'spki' }))]));
  const rights = new Map(Object.entries(allow).map(([name, routes]) => [name, new Set(routes)]));

  const callerOf = (token: unknown): string => {
    if (typeof token !== 'string' || token.length > MAX_TOKEN_LENGTH) throw refused();
    const [payload, signature, more] = token.split('.');
    if (!payload || !signature || more !== undefined) throw refused();
    let p: { iss?: unknown; aud?: unknown; iat?: unknown; exp?: unknown };
    try { p = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')); } catch { throw refused(); }
    const key = typeof p?.iss === 'string' ? keys.get(p.iss) : undefined;
    if (!key || !verify(null, Buffer.from(payload), key, Buffer.from(signature, 'base64url'))) throw refused();
    const t = now();
    const { iat, exp } = p;
    const inTime = typeof iat === 'number' && typeof exp === 'number' && exp - iat <= SERVICE_TOKEN_TTL_MS && iat <= t + SKEW_MS && t <= exp + SKEW_MS;
    if (p.aud !== audience || !inTime) throw refused();
    return p.iss as string;
  };

  return {
    kind: 'internal',
    check(req) {
      const route = `${req.method} ${req.routeOptions.url ?? ''}`;
      if (OPEN.has(route)) return;
      const caller = callerOf(req.headers[SERVICE_TOKEN_HEADER]);
      if (req.routeOptions.url !== undefined && !rights.get(caller)?.has(route)) throw new PlatformError(ErrorCode.FORBIDDEN, 'this service may not use this route', { caller });
      req.caller = caller;
    },
  };
}

/**
 * How an app knows its callers. `public`: it does so itself, with accounts of its own. `off`: it does not, which is possible only
 * while NODE_ENV is exactly `test` or `development`; so is saying nothing.
 */
export type AuthMode = InternalAuth | 'public' | 'off';

export function checkAuthMode(auth: AuthMode | undefined): InternalAuth | undefined {
  if (typeof auth === 'object') return auth;
  if (auth !== 'public' && process.env.NODE_ENV !== 'test' && process.env.NODE_ENV !== 'development') throw new Error('createApp needs `auth`: outside tests no internal API may be open to callers that are not known');
  return undefined;
}

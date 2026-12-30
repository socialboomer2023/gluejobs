import { createPrivateKey, createPublicKey, type KeyObject } from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';
import { ErrorCode, PlatformError } from '@gp/contracts';

export interface SessionClaims { /** The account: a player id or an operator id. */ sub: string; /** The session. */ sid: string; /** Changes when a session gets a new token. */ jti?: string }
export interface JwtIssuerOptions {
  /** Ed25519, base64 of the DER (PKCS 8) form. */
  privateKey: string;
  issuer: string;
  /** Separates the realms: a token for players is worth nothing in the back office, and the other way round. */
  audience: string;
  ttlMs: number;
  now?: () => number;
}

const TYPE = 'at+jwt';
const MAX_LENGTH = 2_000;
export const unauthenticated = (): PlatformError => new PlatformError(ErrorCode.UNAUTHENTICATED, 'log in first');

/** Short-lived access tokens. One algorithm, EdDSA; whatever the header of a token says cannot choose another. */
export class JwtIssuer {
  private readonly key: KeyObject;
  private readonly publicKey: KeyObject;
  private readonly now: () => number;
  constructor(private readonly o: JwtIssuerOptions) {
    try { this.key = createPrivateKey({ key: Buffer.from(o.privateKey, 'base64'), format: 'der', type: 'pkcs8' }); } catch { throw new Error('the key for tokens is not readable'); }
    if (this.key.asymmetricKeyType !== 'ed25519') throw new Error('the key for tokens must be Ed25519');
    this.publicKey = createPublicKey(this.key);
    this.now = o.now ?? Date.now;
  }

  async sign({ sub, sid, jti }: SessionClaims): Promise<{ token: string; expiresAt: Date }> {
    const iat = Math.floor(this.now() / 1000);
    const exp = iat + Math.floor(this.o.ttlMs / 1000);
    const token = await new SignJWT({ sid, ...(jti === undefined ? {} : { jti }) }).setProtectedHeader({ alg: 'EdDSA', typ: TYPE }).setSubject(sub).setIssuer(this.o.issuer).setAudience(this.o.audience).setIssuedAt(iat).setExpirationTime(exp).sign(this.key);
    return { token, expiresAt: new Date(exp * 1000) };
  }

  /** Throws UNAUTHENTICATED, always the same, whatever is wrong. */
  async verify(token: unknown): Promise<SessionClaims> {
    if (typeof token !== 'string' || token.length > MAX_LENGTH) throw unauthenticated();
    try {
      const { payload } = await jwtVerify(token, this.publicKey, {
        algorithms: ['EdDSA'], typ: TYPE, issuer: this.o.issuer, audience: this.o.audience, requiredClaims: ['exp', 'iat', 'sub', 'sid'], currentDate: new Date(this.now()),
      });
      if (typeof payload.sid !== 'string' || typeof payload.sub !== 'string') throw unauthenticated();
      return { sub: payload.sub, sid: payload.sid, ...(payload.jti === undefined ? {} : { jti: payload.jti }) };
    } catch { throw unauthenticated(); }
  }
}

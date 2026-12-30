import { createHmac, generateKeyPairSync } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SignJWT, UnsecuredJWT } from 'jose';
import { createTestDatabase, type TestDatabase } from '@gp/db';
import {
  DbClock, JwtIssuer, PasswordHasher, RateLimiter, Throttle, addressKey, authMigrations, base32, checkPassword, hashToken, newTotpSecret, open, otpauthUri, randomToken, sameText, seal, totpCode, verifyTotp,
} from './index';

const FAST = { logN: 10, maxConcurrent: 2, maxQueue: 5 };

describe('passwords', () => {
  const h = new PasswordHasher(FAST);
  it('verifies the right one only, and keeps the parameters with the hash', async () => {
    const a = await h.hash('correct horse battery');
    expect(a).toMatch(/^scrypt\$10\$8\$1\$[\w-]{22}\$[\w-]{43}$/);
    expect(a).not.toBe(await h.hash('correct horse battery'));
    expect(await h.verify('correct horse battery', a)).toEqual({ ok: true, outdated: false });
    expect((await h.verify('correct horse batterz', a)).ok).toBe(false);
    expect((await h.verify('', a)).ok).toBe(false);
    expect(await new PasswordHasher({ ...FAST, logN: 11 }).verify('correct horse battery', a)).toEqual({ ok: true, outdated: true });
  });
  it('treats the same text in another Unicode form as the same password', async () => {
    expect((await h.verify('cafe\u0301 au lait 12', await h.hash('caf\u00e9 au lait 12'))).ok).toBe(true);
  });
  it('an unknown account costs a hash too, and never matches', async () => {
    let work = 0;
    const counting = new (class extends PasswordHasher { protected override derive(...a: Parameters<PasswordHasher['derive']>) { work++; return super.derive(...a); } })(FAST);
    expect(await counting.verify('anything', null)).toEqual({ ok: false, outdated: false });
    expect(work).toBe(1);
  });
  it.each(['', 'x', 'scrypt$10$8$1$$', 'scrypt$30$8$1$AAAAAAAAAAAAAAAAAAAAAA$AAAA', 'bcrypt$10$8$1$a$b'])('a damaged hash %j matches nothing', async (stored) => { expect((await h.verify('x', stored)).ok).toBe(false); });
  it('does not take more work than it was given room for', async () => {
    const results = await Promise.allSettled(Array.from({ length: 20 }, () => h.hash('correct horse battery')));
    const refused = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    expect(refused).toHaveLength(13);
    expect(refused[0]!.reason).toMatchObject({ code: 'RATE_LIMITED' });
    await expect(h.hash('and works again after')).resolves.toBeTypeOf('string');
  });
  it('uses the recommended cost by default', () => { expect(new PasswordHasher().logN).toBe(17); });

  it.each([['short', 'too_short'], ['a'.repeat(129), 'too_long'], ['aaaaaaaaaaaa', 'too_simple'], ['123412341234', 'too_simple'], ['password1234', 'too_common'], ['PASSWORD1234', 'too_common'], ['maria.gonzalez', 'like_username'], ['xmaria.gonzalez1', 'like_username']])('policy: %s is %s', async (password, reason) => {
    await expect(checkPassword(password, { username: 'maria.gonzalez' })).rejects.toMatchObject({ code: 'VALIDATION', detail: { reason } });
  });
  it('policy: length is enough, and a breach service can refuse', async () => {
    await expect(checkPassword('all lower case words', { username: 'bob' })).resolves.toBeUndefined();
    await expect(checkPassword('all lower case words', { username: 'bob', breached: async () => true })).rejects.toMatchObject({ detail: { reason: 'breached' } });
    await expect(checkPassword('all lower case words', { username: 'bob', breached: async () => { throw new Error('down'); } })).resolves.toBeUndefined();
  });
});

describe('throttle', () => {
  let db: TestDatabase;
  let skew = 0;
  let t: Throttle;
  beforeAll(async () => { db = await createTestDatabase('throttle', [authMigrations]); t = new Throttle(db.pool, new DbClock(() => skew)); });
  afterAll(() => db.drop());
  beforeEach(() => { skew = 0; });
  let n = 0;
  const key = (free = 5) => ({ scope: 'account', key: `k${++n}`, free, baseMs: 60_000, maxMs: 3_600_000, forgetMs: 86_400_000 });
  const code = (p: Promise<unknown>) => p.then(() => 'ok', (e) => e.code);

  it('counts guesses that are made at the same time, before any of them is checked', async () => {
    const k = key();
    const r = await Promise.all(Array.from({ length: 100 }, () => code(t.attempt([k]))));
    expect(r.filter((x) => x === 'ok')).toHaveLength(5);
    expect(r.filter((x) => x === 'RATE_LIMITED')).toHaveLength(95);
  });
  it('lets the next one through after a wait that doubles', async () => {
    const k = key();
    for (let i = 0; i < 5; i++) await t.attempt([k]);
    for (const minutes of [1, 2, 4, 8, 16, 32, 60, 60]) {
      skew += minutes * 60_000 - 5_000;
      await expect(t.attempt([k])).rejects.toMatchObject({ code: 'RATE_LIMITED', detail: { retryAfterMs: expect.any(Number) } });
      skew += 10_000;
      await t.attempt([k]);
    }
  });
  it('a success clears the account, and gives the address back one attempt and no more', async () => {
    const account = key();
    const address = { ...key(), scope: 'address' };
    for (let i = 0; i < 5; i++) await t.attempt([account, address]);
    await t.succeeded([account], [address]);
    await t.attempt([account]);
    await t.attempt([address]);
    expect(await code(t.attempt([address]))).toBe('RATE_LIMITED');
    expect(await code(t.attempt([account]))).toBe('ok');
  });
  it('forgets after a while, and stores no names', async () => {
    const k = key();
    for (let i = 0; i < 5; i++) await t.attempt([k]);
    skew = 86_500_000;
    for (let i = 0; i < 5; i++) await t.attempt([k]);
    expect(JSON.stringify((await db.pool.query('select * from auth_throttle')).rows)).not.toContain(k.key + '"');
    expect(await t.prune(2 * 86_400_000)).toBe(0);
    skew = 300_000_000;
    expect(await t.prune(2 * 86_400_000)).toBeGreaterThan(3);
  });
});

describe('access tokens', () => {
  const pair = generateKeyPairSync('ed25519');
  const other = generateKeyPairSync('ed25519');
  const b64 = (k: typeof pair.privateKey) => k.export({ format: 'der', type: 'pkcs8' }).toString('base64');
  let now = Date.parse('2026-01-01T00:00:00Z');
  const make = (o: object = {}) => new JwtIssuer({ privateKey: b64(pair.privateKey), issuer: 'gateway', audience: 'gp-player', ttlMs: 600_000, now: () => now, ...o });
  const jwt = make();
  const claims = { sub: 'player-1', sid: 'session-1' };
  const refused = (token: unknown) => expect(jwt.verify(token)).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
  beforeEach(() => { now = Date.parse('2026-01-01T00:00:00Z'); });

  it('gives back what was signed, for as long as it is valid', async () => {
    const { token, expiresAt } = await jwt.sign(claims);
    expect(expiresAt.getTime()).toBe(now + 600_000);
    expect(await jwt.verify(token)).toMatchObject(claims);
    now += 599_000;
    expect(await jwt.verify(token)).toMatchObject(claims);
    now += 2_000;
    await refused(token);
  });
  it('refuses another audience, issuer and key', async () => {
    await refused((await make({ audience: 'gp-admin' }).sign(claims)).token);
    await refused((await make({ issuer: 'backoffice' }).sign(claims)).token);
    await refused((await make({ privateKey: b64(other.privateKey) }).sign(claims)).token);
  });
  it('refuses every other algorithm, `none` and an HMAC with the public key included', async () => {
    const base = { ...claims, iss: 'gateway', aud: 'gp-player', iat: now / 1000, exp: now / 1000 + 600 };
    await refused(new UnsecuredJWT(base).encode());
    const publicPem = pair.publicKey.export({ format: 'pem', type: 'spki' }).toString();
    for (const secret of [publicPem, pair.publicKey.export({ format: 'der', type: 'spki' })]) {
      const head = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'at+jwt' })).toString('base64url');
      const body = Buffer.from(JSON.stringify(base)).toString('base64url');
      await refused(`${head}.${body}.${createHmac('sha256', secret).update(`${head}.${body}`).digest('base64url')}`);
    }
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
    await refused(await new SignJWT(base).setProtectedHeader({ alg: 'RS256', typ: 'at+jwt', jwk: rsa.publicKey.export({ format: 'jwk' }) as never }).sign(rsa.privateKey));
  });
  it('refuses a changed token, one without expiry or session, another type, and what is no token', async () => {
    const { token } = await jwt.sign(claims);
    const [h, p, s] = token.split('.') as [string, string, string];
    await refused(`${h}.${Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(p, 'base64url').toString()), sub: 'player-2' })).toString('base64url')}.${s}`);
    await refused(`${h}.${p}.`);
    const sign = (payload: object, typ = 'at+jwt') => new SignJWT({ iss: 'gateway', aud: 'gp-player', ...payload }).setProtectedHeader({ alg: 'EdDSA', typ }).sign(pair.privateKey);
    const time = { iat: now / 1000, exp: now / 1000 + 60 };
    await expect(jwt.verify(await sign({ ...claims, ...time }))).resolves.toBeDefined();
    await refused(await sign({ ...claims, iat: time.iat }));
    await refused(await sign({ sub: 'player-1', ...time }));
    await refused(await sign({ sid: 's', ...time }));
    await refused(await sign({ ...claims, ...time }, 'JWT'));
    for (const x of [undefined, null, '', 'abc', 5, {}, 'a'.repeat(5000)]) await refused(x);
  });
});

describe('one-time codes', () => {
  // RFC 6238, appendix B, for SHA-1, cut to six digits.
  const secret = Buffer.from('12345678901234567890');
  it.each([[59, '287082'], [1111111109, '081804'], [1111111111, '050471'], [1234567890, '005924'], [2000000000, '279037'], [20000000000, '353130']])('vector of RFC 6238 at %i s', (seconds, expected) => {
    expect(totpCode(secret, Math.floor(seconds / 30))).toBe(expected);
  });
  it('accepts a step before and after, each step once, and nothing older than the last', () => {
    const at = 1_000_000 * 30_000;
    const code = (d: number) => totpCode(secret, 1_000_000 + d);
    expect(verifyTotp(secret, code(0), at, null)).toBe(1_000_000);
    expect(verifyTotp(secret, code(-1), at, null)).toBe(999_999);
    expect(verifyTotp(secret, code(1), at, null)).toBe(1_000_001);
    expect(verifyTotp(secret, code(-2), at, null)).toBeNull();
    expect(verifyTotp(secret, code(2), at, null)).toBeNull();
    expect(verifyTotp(secret, code(0), at, 1_000_000)).toBeNull();
    expect(verifyTotp(secret, code(-1), at, 1_000_000)).toBeNull();
    for (const x of ['', '12345', '1234567', 'abcdef', undefined, null, 287082]) expect(verifyTotp(secret, x, at, null)).toBeNull();
  });
  it('gives apps what they expect', () => {
    expect(base32(Buffer.from('foobar'))).toBe('MZXW6YTBOI');
    expect(newTotpSecret()).toHaveLength(20);
    expect(otpauthUri('Demo & Co', 'maria', secret)).toBe('otpauth://totp/Demo%20%26%20Co:maria?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=Demo%20%26%20Co&algorithm=SHA1&digits=6&period=30');
  });
});

describe('small tools', () => {
  it('sealed text opens only with its key and in its place', () => {
    const key = Buffer.alloc(32, 7);
    const s = seal(key, Buffer.from('totp secret'), 'admin:1');
    expect(s).not.toBe(seal(key, Buffer.from('totp secret'), 'admin:1'));
    expect(open(key, s, 'admin:1').toString()).toBe('totp secret');
    expect(() => open(key, s, 'admin:2')).toThrow();
    expect(() => open(Buffer.alloc(32, 8), s, 'admin:1')).toThrow();
    expect(() => open(key, `${s.slice(0, -2)}AA`, 'admin:1')).toThrow();
  });
  it('opaque tokens are long, different and stored as a hash', () => {
    const t = randomToken();
    expect(Buffer.from(t, 'base64url')).toHaveLength(32);
    expect(hashToken(t)).toMatch(/^[0-9a-f]{64}$/);
    expect([sameText('a', 'a'), sameText('a', 'b'), sameText('a', 'aa')]).toEqual([true, false, false]);
  });
  it('an IPv6 customer is one address, whatever the last half says', () => {
    const pepper = 'p';
    expect(addressKey('2001:db8:1:2:3:4:5:6', pepper)).toBe(addressKey('2001:db8:1:2:ffff::1', pepper));
    expect(addressKey('2001:db8::1', pepper)).not.toBe(addressKey('2001:db8:0:1::1', pepper));
    expect(addressKey('::ffff:10.0.0.1', pepper)).toBe(addressKey('10.0.0.1', pepper));
    expect(addressKey('10.0.0.1', pepper)).not.toBe(addressKey('10.0.0.2', pepper));
    expect(addressKey('10.0.0.1', pepper)).not.toContain('10.0');
  });
  it('the token bucket refills, tells how long to wait, and does not grow without bound', () => {
    let now = 0;
    const r = new RateLimiter({ capacity: 3, perSecond: 1, maxKeys: 100, now: () => now });
    expect([1, 2, 3, 4].map(() => r.take('a'))).toEqual([0, 0, 0, 1000]);
    expect(r.take('b')).toBe(0);
    now = 2_000;
    expect([1, 2, 3].map(() => r.take('a'))).toEqual([0, 0, 1000]);
    for (let i = 0; i < 1_000; i++) r.take(`k${i}`);
    expect(r.size).toBeLessThanOrEqual(100);
    expect(() => { for (let i = 0; i < 3; i++) if (r.take('z', 2) > 0) throw new Error('empty'); }).toThrow('empty');
  });
});

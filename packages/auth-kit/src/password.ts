import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { ErrorCode, PlatformError } from '@gp/contracts';

export interface HasherOptions {
  /** log2 of the cost N. Default 17: 128 MiB and some tenths of a second per password. */
  logN?: number;
  /** Hashes at the same time. Each takes 128 * N * r bytes. Default 4. */
  maxConcurrent?: number;
  /** Requests that may wait for their turn. Further ones are refused with RATE_LIMITED. Default 50. */
  maxQueue?: number;
}

const R = 8;
const P = 1;
const KEY_BYTES = 32;
const STORED_RE = /^scrypt\$(\d{1,2})\$8\$1\$([\w-]{22})\$([\w-]{43})$/;
/** A stored cost above this would be an attack on ourselves. */
const MAX_LOG_N = 20;

/**
 * Passwords with scrypt from Node itself: no native module that would have to be compiled. The cost is stored with each hash, so
 * that it can be raised: `outdated` says that a password that was just verified should be stored anew.
 */
export class PasswordHasher {
  readonly logN: number;
  private readonly maxConcurrent: number;
  private readonly maxQueue: number;
  private active = 0;
  private readonly waiting: (() => void)[] = [];

  constructor({ logN = 17, maxConcurrent = 4, maxQueue = 50 }: HasherOptions = {}) {
    if (!Number.isInteger(logN) || logN < 10 || logN > MAX_LOG_N) throw new Error(`logN must be from 10 to ${MAX_LOG_N}`);
    this.logN = logN;
    this.maxConcurrent = maxConcurrent;
    this.maxQueue = maxQueue;
  }

  protected derive(password: string, salt: Buffer, logN: number): Promise<Buffer> {
    const N = 2 ** logN;
    return new Promise((ok, no) => scrypt(password.normalize('NFKC'), salt, KEY_BYTES, { N, r: R, p: P, maxmem: 256 * N * R }, (e, key) => (e ? no(e) : ok(key))));
  }

  private async inTurn<T>(work: () => Promise<T>): Promise<T> {
    if (this.active >= this.maxConcurrent) {
      if (this.waiting.length >= this.maxQueue) throw new PlatformError(ErrorCode.RATE_LIMITED, 'too many requests, try again shortly', { retryAfterMs: 1_000 });
      await new Promise<void>((go) => this.waiting.push(go));
    } else this.active++;
    try { return await work(); } finally {
      const next = this.waiting.shift(); // takes over the place
      if (next) next(); else this.active--;
    }
  }

  async hash(password: string): Promise<string> {
    const salt = randomBytes(16);
    const key = await this.inTurn(() => this.derive(password, salt, this.logN));
    return `scrypt$${this.logN}$${R}$${P}$${salt.toString('base64url')}$${key.toString('base64url')}`;
  }

  /** `stored` null: there is no such account. That costs as much as a wrong password, so that nobody can tell from the time. */
  async verify(password: string, stored: string | null): Promise<{ ok: boolean; outdated: boolean }> {
    const m = stored === null ? null : STORED_RE.exec(stored);
    const logN = m ? Number(m[1]) : this.logN;
    if (!m || logN < 1 || logN > MAX_LOG_N) {
      await this.inTurn(() => this.derive(password, randomBytes(16), this.logN));
      return { ok: false, outdated: false };
    }
    const key = await this.inTurn(() => this.derive(password, Buffer.from(m[2]!, 'base64url'), logN));
    const ok = timingSafeEqual(key, Buffer.from(m[3]!, 'base64url'));
    return { ok, outdated: ok && logN !== this.logN };
  }
}

export const MIN_PASSWORD_LENGTH = 12;
export const MAX_PASSWORD_LENGTH = 128;

/** Common passwords that are long enough to pass otherwise. A real list belongs behind `breached`. */
const COMMON = new Set([
  'password1234', 'password12345', 'password123456', 'passwordpassword', 'qwertyuiop12', 'qwertyuiop123', 'qwerty123456', '1q2w3e4r5t6y', '1qaz2wsx3edc', 'q1w2e3r4t5y6', 'administrator', 'administrator1',
  'letmeinletmein', 'iloveyou1234', 'welcome12345', 'welcome123456', 'changeme1234', 'changeme12345', 'abcdefghijkl', 'abcdefghijklm', 'abc123456789', 'superman1234', 'football1234', 'baseball1234', 'trustno1trustno1',
  '123456789012', '1234567890123', '0123456789ab', 'casino123456', 'roulette1234', 'blackjack123', 'adminadminadmin', 'admin1234567', 'admin12345678', 'p@ssw0rd1234', 'passw0rd1234',
]);

export interface PasswordContext {
  username: string;
  /** Asks a service whether the password is known from a breach. When it does not answer, the password is accepted. */
  breached?: ((password: string) => Promise<boolean>) | undefined;
}

/** Length counts, composition does not. Throws VALIDATION with a reason that a form can explain. */
export async function checkPassword(password: string, { username, breached }: PasswordContext): Promise<void> {
  const refuse = (reason: string, message: string): never => { throw new PlatformError(ErrorCode.VALIDATION, message, { reason }); };
  const length = [...password].length;
  if (length < MIN_PASSWORD_LENGTH) refuse('too_short', `the password needs at least ${MIN_PASSWORD_LENGTH} characters`);
  if (length > MAX_PASSWORD_LENGTH) refuse('too_long', `the password may have at most ${MAX_PASSWORD_LENGTH} characters`);
  const lower = password.normalize('NFKC').toLowerCase();
  if (new Set(lower).size < 5) refuse('too_simple', 'the password repeats too few characters');
  if (COMMON.has(lower)) refuse('too_common', 'this password is one of the first that anybody tries');
  if (username.length >= 4 && lower.includes(username.toLowerCase())) refuse('like_username', 'the password must not contain the user name');
  if (breached && await breached(password).catch(() => false)) refuse('breached', 'this password is known from a data breach');
}

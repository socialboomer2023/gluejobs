import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/** One-time codes by RFC 6238 as all apps know them: SHA-1, six digits, 30 seconds. */
const STEP_MS = 30_000;
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export const newTotpSecret = (): Buffer => randomBytes(20);

export function base32(bytes: Uint8Array): string {
  const bits = [...bytes].map((b) => b.toString(2).padStart(8, '0')).join('');
  return (bits.match(/.{1,5}/g) ?? []).map((g) => ALPHABET[parseInt(g.padEnd(5, '0'), 2)]).join('');
}

export function totpCode(secret: Uint8Array, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac('sha1', secret).update(counter).digest();
  return String((mac.readUInt32BE(mac[19]! & 15) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

/** The step of a correct code, or null. Accepts one step of clock difference, and no step up to `lastStep`: a code works once. */
export function verifyTotp(secret: Uint8Array, code: unknown, nowMs: number, lastStep: number | null): number | null {
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) return null;
  const now = Math.floor(nowMs / STEP_MS);
  let found: number | null = null;
  for (const step of [now - 1, now, now + 1]) {
    if (timingSafeEqual(Buffer.from(totpCode(secret, step)), Buffer.from(code)) && (lastStep === null || step > lastStep)) found = step;
  }
  return found;
}

export function otpauthUri(issuer: string, account: string, secret: Uint8Array): string {
  const e = encodeURIComponent;
  return `otpauth://totp/${e(issuer)}:${e(account)}?secret=${base32(secret)}&issuer=${e(issuer)}&algorithm=SHA1&digits=6&period=30`;
}

import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { isIPv6 } from 'node:net';

/** 256 random bits: for refresh tokens and tickets. Only `hashToken` of it is stored. */
export const randomToken = (): string => randomBytes(32).toString('base64url');
export const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex');

export const sameText = (a: string, b: string): boolean => timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());

/** AES-256-GCM. `place` says where the text belongs, such as `admin:<id>`: moved to another row, it does not open. */
export function seal(key: Uint8Array, text: Uint8Array, place: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv).setAAD(Buffer.from(place));
  return Buffer.concat([iv, cipher.update(text), cipher.final(), cipher.getAuthTag()]).toString('base64url');
}
export function open(key: Uint8Array, sealed: string, place: string): Buffer {
  const b = Buffer.from(sealed, 'base64url');
  if (b.length < 28) throw new Error('not sealed text');
  const decipher = createDecipheriv('aes-256-gcm', key, b.subarray(0, 12)).setAAD(Buffer.from(place)).setAuthTag(b.subarray(-16));
  return Buffer.concat([decipher.update(b.subarray(12, -16)), decipher.final()]);
}

/** The first four groups of an IPv6 address, with `::` written out. */
function network64(address: string): string {
  const [head = '', tail] = address.split('::');
  const groups = (s: string) => (s === '' ? [] : s.split(':'));
  const h = groups(head);
  const t = tail === undefined ? [] : groups(tail);
  return [...h, ...Array<string>(tail === undefined ? 0 : Math.max(0, 8 - h.length - t.length)).fill('0'), ...t].slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(':');
}

/** A pseudonym for a network address, for counters and logs. One IPv6 customer usually has a /64, so that is what counts. */
export function addressKey(address: string, pepper: string): string {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1];
  return createHmac('sha256', pepper).update(mapped ?? (isIPv6(address) ? network64(address) : address)).digest('hex').slice(0, 32);
}

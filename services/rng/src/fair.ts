import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

/** The protocol itself is in a package of its own, because those who verify draws need it without the service. */
export { CLIENT_SEED_RE, FAIR_PROTOCOL_VERSION, evaluateSpec, fairByteSource, sha256Hex, verifyFairDraw } from '@gp/fair';

/** AES-256-GCM sealing for server seeds at rest: iv (12) || tag (16) || ciphertext. The key comes from the environment/KMS. */
export function seal(key: Uint8Array, plaintext: Uint8Array, aad: string): Buffer {
  if (key.length !== 32) throw new Error('seal key must be 32 bytes');
  if (!(plaintext instanceof Uint8Array)) throw new TypeError('plaintext must be a Uint8Array');
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([c.update(plaintext), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]);
}

export function open(key: Uint8Array, sealed: Uint8Array, aad: string): Buffer {
  if (key.length !== 32) throw new Error('seal key must be 32 bytes');
  if (!(sealed instanceof Uint8Array)) throw new TypeError('sealed must be a Uint8Array');
  if (sealed.length < 28) throw new Error('sealed value too short');
  const buf = Buffer.from(sealed);
  const d = createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12));
  d.setAAD(Buffer.from(aad));
  d.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([d.update(buf.subarray(28)), d.final()]);
}

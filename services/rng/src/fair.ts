import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';
import type { DrawSpec, DrawValue } from '@gp/contracts';
import { bytesOf, drawInt, shuffle, weightedIndex, type ByteSource } from './sampling';

export const CLIENT_SEED_RE = /^[A-Za-z0-9_.:=+/-]{1,128}$/;

export const sha256Hex = (data: Uint8Array | string): string => createHash('sha256').update(data).digest('hex');

/**
 * Deterministic byte stream for one provably-fair draw: block i is HMAC-SHA256(serverSeed, "clientSeed:roundId:purpose:drawSeq:i").
 * Anyone holding the revealed server seed and the client seed can recompute every fair draw of a round.
 */
export function fairByteSource(serverSeed: Uint8Array, clientSeed: string, roundId: string, purpose: string, drawSeq: number): ByteSource {
  let block = 0;
  let buffer = Buffer.alloc(0);
  return (n) => {
    while (buffer.length < n) {
      buffer = Buffer.concat([buffer, createHmac('sha256', serverSeed).update(`${clientSeed}:${roundId}:${purpose}:${drawSeq}:${block++}`).digest()]);
    }
    const out = buffer.subarray(0, n);
    buffer = buffer.subarray(n);
    return Uint8Array.from(out);
  };
}

/** Maps a spec onto the sampling functions; shared by the generator, the fair-draw verifier and the audit. */
export function evaluateSpec(spec: DrawSpec, read: ByteSource): DrawValue {
  switch (spec.kind) {
    case 'int': return drawInt(spec.min, spec.max, read);
    case 'shuffle': return shuffle(spec.n, read);
    case 'weighted': return weightedIndex(spec.weights, read);
    case 'bytes': return Buffer.from(bytesOf(spec.n, read)).toString('hex');
  }
}

/** What a player (or auditor) runs after the server seed is revealed. */
export function verifyFairDraw(args: { serverSeedHex: string; commitment: string; clientSeed: string; roundId: string; drawSeq: number; spec: DrawSpec; claimed: DrawValue }): boolean {
  const seed = Buffer.from(args.serverSeedHex, 'hex');
  if (sha256Hex(seed) !== args.commitment) return false;
  const value = evaluateSpec(args.spec, fairByteSource(seed, args.clientSeed, args.roundId, args.spec.purpose, args.drawSeq));
  return JSON.stringify(value) === JSON.stringify(args.claimed);
}

/** AES-256-GCM sealing for server seeds at rest: iv (12) || tag (16) || ciphertext. The key comes from the environment/KMS. */
export function seal(key: Uint8Array, plaintext: Uint8Array, aad: string): Buffer {
  if (key.length !== 32) throw new Error('seal key must be 32 bytes');
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([c.update(plaintext), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]);
}

export function open(key: Uint8Array, sealed: Uint8Array, aad: string): Buffer {
  if (key.length !== 32) throw new Error('seal key must be 32 bytes');
  const buf = Buffer.from(sealed);
  const d = createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12));
  d.setAAD(Buffer.from(aad));
  d.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([d.update(buf.subarray(28)), d.final()]);
}

import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';
import { DrawSpecSchema, RNG_ID_RE, type DrawSpec, type DrawValue } from '@gp/contracts';
import { bytesOf, drawInt, shuffle, weightedIndex, type ByteSource } from './sampling';

export const CLIENT_SEED_RE = /^[A-Za-z0-9_.:=+/-]{1,128}$/;

export const sha256Hex = (data: Uint8Array | string): string => createHash('sha256').update(data).digest('hex');

/** Protocol identifier mixed into every HMAC message (domain separation + versioning). Documented in docs/fairness/provably-fair-v1.md. */
export const FAIR_PROTOCOL_VERSION = 'gp-rng-fair-v1';

const MAX_DRAW_SEQ = 1_000_000;
const HEX64_RE = /^[0-9a-f]{64}$/;

/**
 * Deterministic byte stream for one provably-fair draw. Block i (i = 0, 1, ...) is
 * HMAC-SHA256(serverSeed, UTF8(JSON.stringify([FAIR_PROTOCOL_VERSION, clientSeed, roundId, purpose, drawSeq, i]))).
 * A JSON array of strings and integers is an injective encoding, so no two distinct inputs share a stream.
 * Anyone holding the revealed server seed and the client seed can recompute every fair draw of a round.
 */
export function fairByteSource(serverSeed: Uint8Array, clientSeed: string, roundId: string, purpose: string, drawSeq: number): ByteSource {
  if (!(serverSeed instanceof Uint8Array)) throw new TypeError('serverSeed must be a Uint8Array');
  if (serverSeed.length !== 32) throw new RangeError('serverSeed must be exactly 32 bytes');
  if (typeof clientSeed !== 'string') throw new TypeError('clientSeed must be a string');
  if (!CLIENT_SEED_RE.test(clientSeed)) throw new RangeError('clientSeed has an invalid format');
  if (typeof roundId !== 'string') throw new TypeError('roundId must be a string');
  if (!RNG_ID_RE.test(roundId)) throw new RangeError('roundId has an invalid format');
  if (typeof purpose !== 'string') throw new TypeError('purpose must be a string');
  if (!RNG_ID_RE.test(purpose)) throw new RangeError('purpose has an invalid format');
  if (typeof drawSeq !== 'number' || !Number.isInteger(drawSeq) || drawSeq < 0 || drawSeq > MAX_DRAW_SEQ) throw new RangeError(`drawSeq must be an integer in 0..${MAX_DRAW_SEQ}`);
  const key = Uint8Array.from(serverSeed);
  let block = 0;
  let pending: Buffer = Buffer.alloc(0);
  return (n) => {
    if (pending.length < n) {
      const parts: Buffer[] = [pending];
      let have = pending.length;
      while (have < n) {
        const msg = JSON.stringify([FAIR_PROTOCOL_VERSION, clientSeed, roundId, purpose, drawSeq, block++]);
        const digest = createHmac('sha256', key).update(msg, 'utf8').digest();
        parts.push(digest);
        have += digest.length;
      }
      pending = Buffer.concat(parts, have);
    }
    const out = Uint8Array.from(pending.subarray(0, n));
    pending = pending.subarray(n);
    return out;
  };
}

/** Maps a spec onto the sampling functions; shared by the generator, the fair-draw verifier and the audit. */
export function evaluateSpec(spec: DrawSpec, read: ByteSource): DrawValue {
  switch (spec.kind) {
    case 'int': return drawInt(spec.min, spec.max, read);
    case 'shuffle': return shuffle(spec.n, read);
    case 'weighted': return weightedIndex(spec.weights, read);
    case 'bytes': return Buffer.from(bytesOf(spec.n, read)).toString('hex');
    default: {
      const unreachable: never = spec;
      void unreachable;
      throw new TypeError('unknown draw kind');
    }
  }
}

/**
 * What a player (or auditor) runs after the server seed is revealed. Returns false (never throws) for any malformed input. A null
 * client seed means that the round never had one, so no fair draw was made in it: no claimed value verifies.
 */
export function verifyFairDraw(args: { serverSeedHex: string; commitment: string; clientSeed: string | null; roundId: string; drawSeq: number; spec: DrawSpec; claimed: DrawValue }): boolean {
  try {
    if (args.clientSeed === null) return false;
    if (typeof args.serverSeedHex !== 'string' || typeof args.commitment !== 'string') return false;
    const seedHex = args.serverSeedHex.toLowerCase();
    if (!HEX64_RE.test(seedHex) || !HEX64_RE.test(args.commitment.toLowerCase())) return false;
    const seed = Buffer.from(seedHex, 'hex');
    if (sha256Hex(seed) !== args.commitment.toLowerCase()) return false;
    // Validate against the contract first so oversized specs cannot allocate unbounded memory; evaluate the PARSED value.
    const parsed = DrawSpecSchema.safeParse(args.spec);
    if (!parsed.success) return false;
    const spec = parsed.data;
    const value = evaluateSpec(spec, fairByteSource(seed, args.clientSeed, args.roundId, spec.purpose, args.drawSeq));
    return JSON.stringify(value) === JSON.stringify(args.claimed);
  } catch {
    return false;
  }
}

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

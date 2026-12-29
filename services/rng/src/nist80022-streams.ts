import { RngEngine } from './engine';
import { bitsFromBytes } from './nist80022';
import { DeterministicSeedSource } from './testing';

/** Bit streams taken from the real engine, for the statistical battery. `label` selects the deterministic seed. */
type Stream = (label: string, nBits: number) => Promise<Uint8Array>;

const engine = (label: string): Promise<RngEngine> => RngEngine.create({ seedSource: new DeterministicSeedSource(label) });

export const STREAMS = {
  /** The raw output of the generator. */
  bytes: async (label, nBits) => {
    const e = await engine(label);
    const nBytes = Math.ceil(nBits / 8);
    const parts: Uint8Array[] = [];
    for (let left = nBytes; left > 0; left -= 65_536) parts.push(await e.bytes(Math.min(left, 65_536)));
    return bitsFromBytes(Buffer.concat(parts)).subarray(0, nBits);
  },

  /** One byte per draw of int(0, 255): the path through the sampler, with a reseed every 1000 draws. */
  int: async (label, nBits) => {
    const e = await engine(label);
    const bytes = new Uint8Array(Math.ceil(nBits / 8));
    for (let i = 0; i < bytes.length; i++) bytes[i] = await e.int(0, 255);
    return bitsFromBytes(bytes).subarray(0, nBits);
  },

  /**
   * 26 bits per shuffle(52), one for each pair of neighbouring positions (0,1), (2,3), ... holding cards a and b:
   * the parity of a if a and b have different parity, otherwise whether a < b.
   *
   * The parities of all 52 positions cannot be used directly: exactly 26 of them are odd, so they are not independent even for
   * a perfect shuffle. The rule above gives opposite bits for (a, b) and (b, a). In a uniform permutation both orders of each
   * pair are equally likely, independently of the other pairs, so the 26 bits are fair and independent.
   */
  shuffle: async (label, nBits) => {
    const e = await engine(label);
    const bits = new Uint8Array(nBits);
    for (let i = 0; i < nBits;) {
      const deck = await e.shuffle(52);
      for (let k = 0; k < 52 && i < nBits; k += 2) {
        const a = deck[k]!;
        const b = deck[k + 1]!;
        bits[i++] = a % 2 !== b % 2 ? a % 2 : Number(a < b);
      }
    }
    return bits;
  },
} satisfies Record<string, Stream>;

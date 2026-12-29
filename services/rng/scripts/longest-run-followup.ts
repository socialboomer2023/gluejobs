/**
 * Follow-up to a result of nist80022.slow.test.ts: in seed set sp800-22-a the longest-run test on the int(0, 255) stream passed
 * for 96 of 100 seeds, just below the limit of 0.9602. This repeats that one test on independent seeds, ten times as many.
 *
 *   npx tsx services/rng/scripts/longest-run-followup.ts [bytes|int] [first] [count]
 *
 * Prints one p-value per seed (labels followup-<stream>-<i>, 1,000,000 bits each). Rule, fixed before the first run, for 1000
 * seeds: at least 0.99 - 3 * sqrt(0.99 * 0.01 / 1000) = 0.98056 pass, so 981, and the uniformity p-value is at least 0.0001.
 * A generator whose true pass rate is 0.96 would miss that limit almost surely.
 */
import { longestRunTest } from '../src/nist80022';
import { STREAMS } from '../src/nist80022-streams';

async function main(): Promise<void> {
  const [stream = 'int', first = '0', count = '1000'] = process.argv.slice(2);
  if (stream !== 'int' && stream !== 'bytes') throw new Error('usage: longest-run-followup.ts [bytes|int] [first] [count]');
  for (let i = Number(first); i < Number(first) + Number(count); i++) {
    console.log(longestRunTest(await STREAMS[stream](`followup-${stream}-${i}`, 1_000_000)).pValue);
  }
}

void main();

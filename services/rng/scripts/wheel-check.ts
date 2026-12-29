/** Chi-square test of a file written by `export-random.ts <count> <seed> wheel`: npx tsx wheel-check.ts <file> */
import { readFileSync } from 'node:fs';
import { uniformityTest } from '../src/stats';

const counts = new Array<number>(37).fill(0);
const draws = readFileSync(process.argv[2]!);
for (const v of draws) {
  if (v > 36) throw new Error(`value out of range: ${v}`);
  counts[v]!++;
}
const t = uniformityTest(counts);
console.log(`draws ${draws.length}, count per number ${Math.min(...counts)}..${Math.max(...counts)} (expected ${(draws.length / 37).toFixed(1)})`);
console.log(`chi-square ${t.statistic.toFixed(4)}, df 36, p = ${t.pValue.toFixed(6)}, ${t.pass ? 'pass' : 'FAIL'} at 0.001`);

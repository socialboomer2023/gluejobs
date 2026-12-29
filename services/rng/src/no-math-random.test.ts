import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(__dirname, '../../..');
const needle = ['Math', 'random'].join('.'); // written this way so this file does not match itself

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) sources(full, out);
    else if (full.endsWith('.ts')) out.push(full);
  }
  return out;
}

describe('randomness policy', () => {
  it('no source file in packages/ or services/ uses the non-cryptographic generator', () => {
    const files = ['packages', 'services'].flatMap((d) => sources(join(root, d)));
    expect(files.length).toBeGreaterThan(50); // the scan really covers the repo
    expect(files.filter((f) => readFileSync(f, 'utf8').includes(needle))).toEqual([]);
  });
});

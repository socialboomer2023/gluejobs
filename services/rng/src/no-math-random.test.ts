import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findMathRandom, sourceFiles } from './math-random-scan';

const root = resolve(__dirname, '../../..');
const code = (template: string): string => template.replaceAll('M@th', 'Math'); // so that this file does not match itself

describe('randomness policy', () => {
  it('no source file in packages/, services/, apps/ or tools/ uses the non-cryptographic generator', () => {
    const files = ['packages', 'services', 'apps', 'tools'].flatMap((d) => sourceFiles(join(root, d)));
    expect(files.length).toBeGreaterThan(50); // the scan really covers the repo
    expect(files).toContain(__filename);
    expect(files.filter((f) => f.includes('node_modules'))).toEqual([]);
    expect(findMathRandom(files)).toEqual([]);
  });
});

describe('the scan finds every banned form', () => {
  const banned: Record<string, string> = {
    'call.ts': 'const x = M@th.random();',
    'single-quotes.mts': "const x = M@th['random']();",
    'double-quotes.cts': 'const x = M@th["random"]();',
    'backticks.tsx': 'const x = M@th[`random`]();',
    'global.js': 'const x = globalThis.M@th.random();',
    'global-index.js': "const x = globalThis['M@th'].random();",
    'optional.ts': 'const x = M@th?.random();',
    'reference.mjs': 'const shuffle = (rng = M@th.random) => rng();',
    'line-break.ts': 'const x = M@th\n  .random();',
    'destructured.cjs': 'const { random } = M@th;',
    'destructured-global.ts': 'const { random } = globalThis.M@th;',
    'destructured-renamed.ts': 'const {\n  floor,\n  random: r,\n} = M@th;',
    'nested/deep/call.ts': 'export const x = M@th.random();',
  };
  const clean: Record<string, string> = {
    'clean.ts': "import { randomBytes } from 'node:crypto';\nconst { floor } = M@th;\ncrypto.getRandomValues(new Uint8Array(1));\nconst { random } = M@thy; M@th.floor(randomBytes(1)[0]!); myM@th.random; M@th.randomize;",
    'notes.md': 'M@th.random()',
    'node_modules/dep/index.js': 'M@th.random()',
    '.cache/x.js': 'M@th.random()',
  };
  let dir: string;
  let outside: string;

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'scan-'));
    outside = mkdtempSync(join(tmpdir(), 'scan-outside-'));
    for (const [name, text] of Object.entries({ ...banned, ...clean })) {
      mkdirSync(join(dir, name, '..'), { recursive: true });
      writeFileSync(join(dir, name), code(text));
    }
    writeFileSync(join(outside, 'linked.ts'), code('M@th.random()'));
    symlinkSync(outside, join(dir, 'linked-dir'));
    symlinkSync(join(outside, 'linked.ts'), join(dir, 'linked.ts'));
    symlinkSync(dir, join(dir, 'loop'));
    symlinkSync(join(dir, 'missing'), join(dir, 'dangling.ts'));
  });
  afterAll(() => { for (const d of [dir, outside]) rmSync(d, { recursive: true, force: true }); });

  it('reports each of them, and neither clean files nor anything behind a symlink', () => {
    expect(findMathRandom(sourceFiles(dir)).sort()).toEqual(Object.keys(banned).map((name) => join(dir, name)).sort());
  });
});

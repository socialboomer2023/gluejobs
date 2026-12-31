import { execFileSync } from 'node:child_process';
import { basename, dirname } from 'node:path';
import { expect, it } from 'vitest';

/** Windows and macOS do not tell `Blackjack` from `blackjack`: an import of one then finds the other. */
it('no two source files of a folder have names that differ only in case, with or without the extension', () => {
  const files = execFileSync('git', ['ls-files', '--', '*.ts', '*.tsx'], { cwd: new URL('../../..', import.meta.url), encoding: 'utf8' }).split('\n').filter(Boolean);
  const seen = new Map<string, string>();
  const clashes: string[] = [];
  for (const f of files) {
    const stem = `${dirname(f)}/${basename(f).replace(/\.(test\.)?tsx?$/, '$1').toLowerCase()}`;
    const other = seen.get(stem);
    if (other && other !== f && !other.endsWith('.d.ts')) clashes.push(`${other} <-> ${f}`);
    seen.set(stem, f);
  }
  expect(clashes).toEqual([]);
});

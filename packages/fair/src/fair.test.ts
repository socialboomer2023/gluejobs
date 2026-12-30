import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import * as rng from '@gp/rng';
import * as fair from './index';

const root = resolve(__dirname, '../../..');
const importsOf = (dir: string): string[] => readdirSync(join(root, dir)).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
  .flatMap((f) => [...readFileSync(join(root, dir, f), 'utf8').matchAll(/from '([^'.][^']*)'/g)].map((m) => m[1]!));

it('the RNG service draws with the very functions that others verify with', () => {
  const names = Object.keys(fair) as (keyof typeof fair)[];
  expect(names).toEqual(expect.arrayContaining(['fairByteSource', 'evaluateSpec', 'verifyFairDraw', 'drawInt', 'shuffle', 'weightedIndex', 'bytesOf', 'uniformBelow']));
  for (const name of names) expect(rng[name], name).toBe(fair[name]);
});

it('is pure, and the game engine does not import the service itself', () => {
  expect(new Set(importsOf('packages/fair/src'))).toEqual(new Set(['node:crypto', '@gp/contracts']));
  expect(importsOf('services/rgs/src').filter((m) => m === '@gp/rng' || m.startsWith('@gp/rng/'))).toEqual([]);
});

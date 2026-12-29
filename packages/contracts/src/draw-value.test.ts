import { describe, expect, it } from 'vitest';
import { validateDrawValue, type DrawSpec } from './index';

const permutation = (n: number) => Array.from({ length: n }, (_, i) => n - 1 - i);
const int = (min: number, max: number): DrawSpec => ({ kind: 'int', purpose: 'p', min, max });
const shuffleOf = (n: number): DrawSpec => ({ kind: 'shuffle', purpose: 'p', n });
const weighted = (...weights: number[]): DrawSpec => ({ kind: 'weighted', purpose: 'p', weights });
const bytes = (n: number): DrawSpec => ({ kind: 'bytes', purpose: 'p', n });
const MAX = Number.MAX_SAFE_INTEGER;

const VALID: [DrawSpec, unknown][] = [
  [int(0, 36), 0], [int(0, 36), 17], [int(0, 36), 36], [int(-5, -1), -5], [int(-5, -1), -1], [int(7, 7), 7], [int(-MAX, -1), -MAX], [int(1, MAX), MAX],
  [shuffleOf(1), [0]], [shuffleOf(5), [0, 1, 2, 3, 4]], [shuffleOf(5), [4, 2, 0, 1, 3]], [shuffleOf(10_000), permutation(10_000)],
  [weighted(1, 2), 0], [weighted(1, 2), 1], [weighted(9), 0], [weighted(...Array(1000).fill(1)), 999],
  [bytes(1), '00'], [bytes(1), 'ff'], [bytes(8), '0123456789abcdef'], [bytes(1024), 'ab'.repeat(1024)],
];
/** Never the value of any draw. */
const NEVER: unknown[] = [null, undefined, true, false, {}, NaN, Infinity, -Infinity, 0.5, '', { length: 0 }, new Date(0), 5n];
const INVALID: [DrawSpec, unknown][] = [
  ...[-1, 37, 99, 1.5, -0, MAX, -MAX, '5', '00', [1, 2], [5], []].map((v): [DrawSpec, unknown] => [int(0, 36), v]),
  [int(-5, -1), 0], [int(-5, -1), -6], [int(7, 7), 6], [int(7, 7), 8],
  ...[
    [0, 0, 1, 2, 3], [0, 1, 2, 3], [0, 1, 2, 3, 4, 5], [0, 1, 2, 3, 5], [1, 2, 3, 4, 5], [-1, 0, 1, 2, 3], [0, 1, 2, 3, 3.5], [0, 1, 2, 3, '4'], [0, 1, 2, 3, null],
    [0, 1, 2, 3, [4]], [4, 3, 2, 1, -0], [], Array(5), Object.assign([0, 1, 2, 3], { length: 5 }), 5, 0, '01234', { 0: 0, 1: 1, 2: 2, 3: 3, 4: 4, length: 5 }, [[0, 1, 2, 3, 4]],
  ].map((v): [DrawSpec, unknown] => [shuffleOf(5), v]),
  [shuffleOf(1), [1]], [shuffleOf(1), 0], [shuffleOf(10_000), [...permutation(9_999), 5]],
  ...[2, 5, -1, 0.5, -0, [1], [0], '1', '0'].map((v): [DrawSpec, unknown] => [weighted(1, 2), v]),
  [weighted(9), 1],
  ...['00', 'abc', 5, 'ab'.repeat(7), 'ab'.repeat(9), `${'ab'.repeat(7)}a`, 'AB'.repeat(8), 'zz'.repeat(8), `${'ab'.repeat(8)}\n`, `0x${'ab'.repeat(7)}`, ['ab'.repeat(8)], Array(16).fill('a')].map((v): [DrawSpec, unknown] => [bytes(8), v]),
  ...[int(0, 36), shuffleOf(5), weighted(1, 2), bytes(8)].flatMap((spec) => NEVER.map((v): [DrawSpec, unknown] => [spec, v])),
];
const short = (v: unknown) => { const t = typeof v === 'bigint' ? `${v}n` : Object.is(v, -0) ? '-0' : JSON.stringify(v) ?? String(v); return t.length > 40 ? `${t.slice(0, 40)}...` : t; };
const named = (rows: [DrawSpec, unknown][]) => rows.map(([spec, value]) => ({ name: `${short(spec)} / ${short(value)}`, spec, value }));

describe('validateDrawValue', () => {
  it.each(named(VALID))('accepts $name', ({ spec, value }) => { expect(validateDrawValue(spec, value)).toBe(true); });
  it.each(named(INVALID))('rejects $name', ({ spec, value }) => { expect(validateDrawValue(spec, value)).toBe(false); });
  it('rejects a kind it does not know', () => { expect(validateDrawValue({ kind: 'dice', purpose: 'p' } as unknown as DrawSpec, 1)).toBe(false); });
});

import { expect, it } from 'vitest';
import { holdsOnlyStorableText } from './text';

it.each<[string, unknown]>([['a NUL', 'a\u0000'], ['the first half of a pair', '\ud800'], ['the second half', '\udc00x'], ['a list', [1, ['\u0000']]], ['a value', { a: { b: '\u0000' } }], ['a key', { '\u0000': 1 }], ['an object without prototype', Object.assign(Object.create(null), { a: '\u0000' })]])('finds %s', (_what, v) => {
  expect(holdsOnlyStorableText(v)).toBe(false);
});
it('lets everything else pass, whatever it is and however deep', () => {
  for (const v of ['', 'ü😀\n\u0001', 1, 1n, null, undefined, true, new Date(NaN), Buffer.from([0]), { a: [null, { b: 'x' }] }]) expect(holdsOnlyStorableText(v)).toBe(true);
  let deep: unknown = 'x';
  for (let i = 0; i < 200_000; i++) deep = [deep];
  expect(holdsOnlyStorableText(deep)).toBe(true);
});

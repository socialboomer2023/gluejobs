import { afterEach, expect, it, vi } from 'vitest';
import { TableSounds, noise } from './tableSounds';

afterEach(() => vi.unstubAllGlobals());

it('the noise is the same every time, in range and without a drift', () => {
  const a = noise(12_000);
  expect(noise(12_000)).toEqual(a);
  expect(a.every((x) => x >= -1 && x <= 1)).toBe(true);
  expect(Math.abs(a.reduce((x, y) => x + y, 0) / a.length)).toBeLessThan(0.05);
});
it('a browser that does not let the page sound yet, or cannot, is no error, and nothing is made up for later', () => {
  new TableSounds().play('card');
  const resume = vi.fn(() => Promise.reject(new Error('no gesture')));
  const createBufferSource = vi.fn();
  vi.stubGlobal('AudioContext', class { state = 'suspended'; resume = resume; createBufferSource = createBufferSource; });
  new TableSounds().play('card');
  expect(resume).toHaveBeenCalledOnce();
  expect(createBufferSource).not.toHaveBeenCalled();
});

import { getEventListeners } from 'node:events';
import { describe, expect, it } from 'vitest';
import { errorText, fullJitter, notify, sleep, withTimeout } from './util';

describe('fullJitter', () => {
  it('spreads over the whole range, doubles the limit, and respects the maximum', () => {
    const o = { baseMs: 10, maxMs: 1000 };
    const max = (attempt: number) => Math.max(...Array.from({ length: 3000 }, () => fullJitter(attempt, o)));
    const min = (attempt: number) => Math.min(...Array.from({ length: 3000 }, () => fullJitter(attempt, o)));
    expect(max(0)).toBe(10);
    expect(min(0)).toBe(0);
    expect(max(3)).toBeGreaterThan(60);
    expect(max(3)).toBeLessThanOrEqual(80);
    for (const huge of [20, 1000, Number.MAX_SAFE_INTEGER]) expect(max(huge)).toBeLessThanOrEqual(1000);
    expect(fullJitter(5, { baseMs: 0, maxMs: 0 })).toBe(0);
  });
});

describe('sleep', () => {
  it('ends at once when aborted, before or during the wait, and leaves no listener', async () => {
    const c = new AbortController();
    const waiting = sleep(60_000, c.signal);
    expect(getEventListeners(c.signal, 'abort')).toHaveLength(1);
    c.abort();
    await waiting;
    await sleep(60_000, c.signal);
    const d = new AbortController();
    await sleep(1, d.signal);
    expect(getEventListeners(d.signal, 'abort')).toHaveLength(0);
  });
});

describe('notify, errorText, withTimeout', () => {
  it('drops whatever a hook throws', async () => {
    notify(() => { throw new Error('x'); }, 1);
    notify(async () => { throw new Error('x'); }, 1);
    notify(undefined, 1);
    await sleep(1); // an unhandled rejection would fail the run
  });
  it('reads any thrown value', () => {
    expect(errorText(new Error('a'.repeat(1000)))).toHaveLength(300);
    expect(errorText('x')).toBe('x');
    expect(errorText({ toString() { throw new Error('no'); } })).toBe('unreadable error');
  });
  it('gives up after the time and swallows the late rejection', async () => {
    let fail!: (e: Error) => void;
    const work = new Promise<void>((_, r) => { fail = r; });
    await expect(withTimeout(work, 1, () => new Error('late'))).rejects.toThrow('late');
    fail(new Error('ignored'));
    expect(await withTimeout(Promise.resolve(5), 60_000, () => new Error('late'))).toBe(5);
  });
});

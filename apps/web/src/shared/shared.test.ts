import { describe, expect, it } from 'vitest';
import { Api, ApiError, messageOf, newKey } from './api';
import { amountText, changeText, moneyText, parseAmount } from './money';

describe('money', () => {
  it.each([['0', 2, '0.00'], ['5', 2, '0.05'], ['123456', 2, '1,234.56'], ['-123456', 2, '-1,234.56'], ['1234567', 0, '1,234,567'], ['9007199254740993', 2, '90,071,992,547,409.93'], ['1', 8, '0.00000001'], ['100000', 2, '1,000.00'], ['99999', 2, '999.99']])('%s with %i decimals is %s', (minor, exponent, text) => { expect(amountText(minor, exponent)).toBe(text); });
  it('names the currency and the sign', () => {
    expect(moneyText(500n, 2, 'DEMO')).toBe('5.00 DEMO');
    expect([changeText('500', 2, 'X'), changeText('-500', 2, 'X'), changeText('0', 2, 'X')]).toEqual(['+5.00 X', '-5.00 X', '0.00 X']);
  });
  it.each([['12.5', 1250n], ['12,50', 1250n], [' 7 ', 700n], ['0.01', 1n], ['90071992547409.93', 9007199254740993n]])('reads %s', (typed, minor) => { expect(parseAmount(typed, 2)).toBe(minor); });
  it.each(['', '0', '-5', '1.234', '1,000', '1.000,00', 'abc', '1e3', '٣'])('refuses %j', (typed) => { expect(parseAmount(typed, 2)).toBeNull(); });
});

describe('the API client', () => {
  type Reply = { status: number; body?: unknown } | 'offline';
  const make = (replies: Reply[], renew?: () => Promise<string | null>) => {
    const calls: { url: string; init: RequestInit }[] = [];
    const events: string[] = [];
    const api = new Api({
      base: '/api', ...(renew ? { renew } : {}), onLoggedOut: () => events.push('out'), sleep: async (ms) => { events.push(`wait ${ms}`); },
      fetch: async (url, init) => { calls.push({ url, init }); const r = replies.shift()!; if (r === 'offline') throw new TypeError('x'); return new Response(JSON.stringify(r.body ?? {}), { status: r.status }); },
    });
    return { api, calls, events };
  };
  const auth = (i: RequestInit) => (i.headers as Record<string, string>).authorization;

  it('repeats what got no answer, with the same body, and gives up in the end', async () => {
    const { api, calls, events } = make(['offline', { status: 503, body: { error: { code: 'X', message: 'm', detail: { retryable: true } } } }, { status: 200, body: { ok: 1 } }]);
    expect(await api.post('/v1/deposits', { depositKey: 'k' })).toEqual({ ok: 1 });
    expect(new Set(calls.map((c) => c.init.body)).size).toBe(1);
    expect(events).toEqual(['wait 250', 'wait 500']);
    const never = make(Array(9).fill('offline'));
    await expect(never.api.get('/x')).rejects.toMatchObject({ code: 'OFFLINE' });
    expect(never.calls).toHaveLength(4);
  });
  it('does not repeat a refusal, nor an outage that lasts, nor a login', async () => {
    for (const r of [{ status: 409, body: { error: { code: 'INVALID_STATE', message: 'm', detail: {} } } }, { status: 503, body: { error: { code: 'PAYMENTS_UNAVAILABLE', message: 'm', detail: { retryable: false } } } }]) {
      const { api, calls } = make([r]);
      await expect(api.post('/x')).rejects.toBeInstanceOf(ApiError);
      expect(calls).toHaveLength(1);
    }
    const { api, calls } = make(['offline']);
    await expect(api.once('POST', '/login', {})).rejects.toMatchObject({ status: 0 });
    expect(calls).toHaveLength(1);
  });
  it('gets a new token once and goes on; without one, the player is logged out', async () => {
    const { api, calls } = make([{ status: 401 }, { status: 200, body: { ok: 1 } }], async () => 'new');
    api.token = 'old';
    expect(await api.get('/x')).toEqual({ ok: 1 });
    expect(calls.map((c) => auth(c.init))).toEqual(['Bearer old', 'Bearer new']);
    expect(calls.every((c) => !c.url.includes('old') && !c.url.includes('new'))).toBe(true);
    const out = make([{ status: 401 }], async () => null);
    out.api.token = 'old';
    await expect(out.api.get('/x')).rejects.toMatchObject({ status: 401 });
    expect(out.events).toEqual(['out']);
  });
  it('explains refusals', () => {
    expect(messageOf(new ApiError(403, 'RULE_VIOLATION', 'x', { rule: 'loss_limit' }))).toBe('This would exceed your loss limit.');
    expect(messageOf(new ApiError(409, 'INSUFFICIENT_FUNDS', 'insufficient funds in player:1:cash'))).toBe('Your balance is too low for this.');
    expect(messageOf(new ApiError(400, 'VALIDATION', 'the password is short', { reason: 'too_short' }))).toBe('The password is short.');
    expect(messageOf(new TypeError('x of undefined'))).toBe('Something went wrong. Please try again.');
    expect(newKey()).toMatch(/^[0-9a-f]{32}$/);
    expect(newKey()).not.toBe(newKey());
  });
});

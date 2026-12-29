import { describe, expect, it } from 'vitest';
import {
  ErrorCode, PostEntryBody, accountAllowsNegative, entryFromJson, entryToJson, httpStatusFor, isValidAccountId, playerAccount,
  requestToJson,
} from './index';

describe('accounts', () => {
  it('builds and validates account ids', () => {
    expect(playerAccount('p1', 'cash')).toBe('player:p1:cash');
    expect(() => playerAccount('bad:id', 'cash')).toThrow();
    expect(isValidAccountId('house:wagers')).toBe(true);
    expect(isValidAccountId('house:jackpot:j-1')).toBe(true);
    expect(isValidAccountId('pot:round_9')).toBe(true);
    expect(isValidAccountId('external:deposits')).toBe(true);
    expect(isValidAccountId('player:p1:other')).toBe(false);
    expect(isValidAccountId('nonsense')).toBe(false);
  });

  it('only counterparty accounts may go negative', () => {
    expect(accountAllowsNegative('player:p1:cash')).toBe(false);
    expect(accountAllowsNegative('pot:r1')).toBe(false);
    expect(accountAllowsNegative('house:payouts')).toBe(true);
    expect(accountAllowsNegative('external:deposits')).toBe(true);
  });
});

describe('wire format', () => {
  it('round-trips ledger entries with bigint amounts', () => {
    const entry = {
      id: 'e1', seq: 3, client: 'wallet', idempotencyKey: 'k', kind: 'k', ref: null, currency: 'USD',
      postings: [{ accountId: 'house:wagers', amount: 9_007_199_254_740_993n }, { accountId: 'player:p:cash', amount: -9_007_199_254_740_993n }],
      prevHash: 'a', hash: 'b', createdAt: new Date('2026-01-01T00:00:00.000Z'),
    };
    expect(entryFromJson(JSON.parse(JSON.stringify(entryToJson(entry))))).toEqual(entry);
  });

  it('maps error codes to HTTP status', () => {
    expect(httpStatusFor(ErrorCode.INSUFFICIENT_FUNDS)).toBe(409);
    expect(httpStatusFor(ErrorCode.LEDGER_UNAVAILABLE)).toBe(503);
  });
});

describe('account id strictness', () => {
  it('rejects malformed ids', () => {
    for (const id of ['house:wagers\n', 'player:p1:cash:x', 'house:Wagers', 'player::cash']) {
      expect(isValidAccountId(id), id).toBe(false);
    }
  });

  it('accountAllowsNegative fails closed on invalid ids', () => {
    for (const id of ['', 'garbage', 'Player:x:cash', 'pots:1', 'house:Wagers', 'house:wagers\n']) {
      expect(accountAllowsNegative(id), id).toBe(false);
    }
    expect(accountAllowsNegative('house:payouts')).toBe(true);
    expect(accountAllowsNegative('external:deposits')).toBe(true);
    expect(accountAllowsNegative('player:p1:cash')).toBe(false);
    expect(accountAllowsNegative('pot:r1')).toBe(false);
  });
});

describe('PostEntryBody', () => {
  const MAX = '9223372036854775807';
  const body = (a: string, b: string, extra: Record<string, unknown> = {}) => ({
    client: 'wallet', idempotencyKey: 'k1', kind: 'wager', currency: 'USD',
    postings: [{ accountId: 'house:wagers', amount: a }, { accountId: 'player:p1:cash', amount: b }],
    ...extra,
  });
  const ok = (v: unknown) => PostEntryBody.safeParse(v).success;

  it('accepts a valid balanced body', () => {
    expect(ok(body('100', '-100'))).toBe(true);
  });

  it('accepts +/- int64 max when balanced', () => {
    expect(ok(body(MAX, `-${MAX}`))).toBe(true);
    expect(ok(body(`-${MAX}`, MAX))).toBe(true);
  });

  it('rejects non-canonical or out-of-range amounts', () => {
    for (const bad of ['1.5', '+1', '', '007', '-0', '1'.repeat(25), '9223372036854775808']) {
      expect(ok(body(bad, '-1')), bad).toBe(false);
    }
    expect(ok(body('-9223372036854775808', '9223372036854775808'))).toBe(false);
  });

  it('rejects invalid account ids, currency, duplicates, zero, unbalanced', () => {
    expect(ok({ ...body('1', '-1'), postings: [{ accountId: 'nonsense', amount: '1' }, { accountId: 'player:p1:cash', amount: '-1' }] })).toBe(false);
    expect(ok(body('1', '-1', { currency: 'usd' }))).toBe(false);
    expect(ok(body('1', '-1', { postings: [{ accountId: 'house:wagers', amount: '1' }, { accountId: 'house:wagers', amount: '-1' }] }))).toBe(false);
    expect(ok(body('0', '0'))).toBe(false);
    expect(ok(body('2', '-1'))).toBe(false);
  });
});

describe('httpStatusFor', () => {
  it('covers every code', () => {
    const expected: Record<string, number> = {
      VALIDATION: 400, NOT_FOUND: 404, INSUFFICIENT_FUNDS: 409, IDEMPOTENCY_CONFLICT: 409, INVALID_STATE: 409,
      RULE_VIOLATION: 403, CURRENCY_INACTIVE: 422, LEDGER_UNAVAILABLE: 503, INTERNAL: 500,
    };
    expect(Object.keys(ErrorCode).sort()).toEqual(Object.keys(expected).sort());
    for (const [code, status] of Object.entries(expected)) expect(httpStatusFor(code as ErrorCode)).toBe(status);
  });
});

describe('requestToJson', () => {
  it('round-trips bigint amounts through PostEntryBody', () => {
    const req = {
      client: 'wallet', idempotencyKey: 'k', kind: 'wager', currency: 'USD',
      postings: [{ accountId: 'house:wagers', amount: 9_007_199_254_740_993n }, { accountId: 'player:p1:cash', amount: -9_007_199_254_740_993n }],
    };
    const json = JSON.parse(JSON.stringify(requestToJson(req)));
    expect(json.postings[0].amount).toBe('9007199254740993');
    const parsed = PostEntryBody.parse(json);
    expect(parsed.postings.map((p) => BigInt(p.amount))).toEqual(req.postings.map((p) => p.amount));
  });
});

import { describe, expect, it } from 'vitest';
import {
  ErrorCode, accountAllowsNegative, entryFromJson, entryToJson, httpStatusFor, isValidAccountId, playerAccount,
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

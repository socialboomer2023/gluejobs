import { describe, expect, it } from 'vitest';
import { BET_RULES, CheckAnswerSchema, CheckBetBody, CheckDepositBody, DEPOSIT_RULES, ErrorCode, httpStatusFor } from './index';

const bet = { betId: 'b:1', roundId: 'r.1', playerId: 'p1', currency: 'USD', currencyKind: 'real', amount: '500' };
const deposit = { depositId: 'd-1', playerId: 'p1', currency: 'USD', currencyKind: 'real', amount: '500' };

describe('rule names', () => {
  it('are listed in the order of evaluation', () => {
    expect(BET_RULES).toEqual(['player_status', 'self_exclusion', 'jurisdiction_allowed', 'kyc_level', 'currency_kind_policy', 'bet_min', 'bet_max', 'session_limit', 'wager_limit', 'loss_limit']);
    expect(DEPOSIT_RULES).toEqual(['player_status', 'self_exclusion', 'jurisdiction_allowed', 'kyc_level', 'currency_kind_policy', 'deposit_limit']);
  });
  it('RULES_UNAVAILABLE is a 503', () => { expect(httpStatusFor(ErrorCode.RULES_UNAVAILABLE)).toBe(503); });
});

describe('check bodies', () => {
  it('accept a valid check, with or without a game', () => {
    expect(CheckBetBody.parse(bet)).toEqual({ ...bet, amount: 500n });
    expect(CheckBetBody.parse({ ...bet, game: 'crazy-time' }).game).toBe('crazy-time');
    expect(CheckDepositBody.parse(deposit)).toEqual({ ...deposit, amount: 500n });
  });
  it('refuse missing, unknown and malformed fields without throwing', () => {
    for (const [schema, good] of [[CheckBetBody, bet], [CheckDepositBody, deposit]] as const) {
      for (const k of Object.keys(good)) { const b: Record<string, unknown> = { ...good }; delete b[k]; expect(schema.safeParse(b).success, k).toBe(false); }
      for (const extra of [{ note: 'x' }, { amount: '0' }, { amount: '-1' }, { amount: '007' }, { amount: 5 }, { amount: '9223372036854775808' }, { currency: 'usd' },
        { currencyKind: 'gold' }, { playerId: 'a:b' }, { playerId: 'x'.repeat(65) }]) {
        expect(schema.safeParse({ ...good, ...extra }).success, JSON.stringify(extra)).toBe(false);
      }
    }
    expect(CheckBetBody.safeParse({ ...bet, betId: 'x'.repeat(101) }).success).toBe(false);
    expect(CheckBetBody.safeParse({ ...bet, betId: 'a b' }).success).toBe(false);
    expect(CheckBetBody.safeParse({ ...bet, game: '../x' }).success).toBe(false);
  });
});

describe('check answers', () => {
  const allow = { id: 'b1', kind: 'bet', playerId: 'p1', currency: 'USD', amount: '500', verdict: 'allow', rule: null, reason: null, configVersion: 'global@1', realityCheckDue: false, replayed: false };
  const deny = { ...allow, verdict: 'deny', rule: 'loss_limit', reason: 'loss limit for the day reached' };
  const ok = (v: unknown) => CheckAnswerSchema.safeParse(v).success;
  it('accept an allowance and a denial', () => {
    expect(ok(allow)).toBe(true);
    expect(ok({ ...allow, realityCheckDue: true, replayed: true })).toBe(true);
    expect(ok(deny)).toBe(true);
    expect(ok({ ...deny, kind: 'deposit', rule: 'deposit_limit' })).toBe(true);
  });
  it('refuse contradictions, unknown rules, missing and unknown fields', () => {
    const bad = [{ ...allow, rule: 'loss_limit' }, { ...allow, reason: 'x' }, { ...deny, rule: null }, { ...deny, reason: null }, { ...deny, rule: 'nonsense' }, { ...deny, rule: 'deposit_limit' },
      { ...deny, kind: 'deposit' }, { ...deny, realityCheckDue: true }, { ...allow, kind: 'deposit', realityCheckDue: true }, { ...allow, verdict: 'allowed' }, { ...allow, verdict: true },
      { ...allow, configVersion: '' }, { ...allow, playerId: 'a:b' }, { ...allow, currency: 'usd' }, { ...allow, amount: 500 }, { ...allow, amount: '0' }, { ...allow, amount: '0500' }, { ...allow, extra: 1 }, {}, null, 'allow', []];
    for (const b of bad) expect(ok(b), JSON.stringify(b)).toBe(false);
    for (const k of Object.keys(allow)) { const b: Record<string, unknown> = { ...allow }; delete b[k]; expect(ok(b), k).toBe(false); }
  });
});

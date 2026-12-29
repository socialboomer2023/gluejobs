import { describe, expect, it } from 'vitest';
import { MoneyError, add, deserialize, eq, format, fromMajor, isNegative, isZero, money, negate, serialize, sub } from './index';

describe('money', () => {
  it('creates immutable bigint minor-unit values', () => {
    const m = money(1050n, 'USD');
    expect(m.amount).toBe(1050n);
    expect(Object.isFrozen(m)).toBe(true);
  });

  it('rejects non-bigint amounts and bad currency codes', () => {
    expect(() => money(10 as unknown as bigint, 'USD')).toThrow(MoneyError);
    expect(() => money(10n, 'usd')).toThrow(MoneyError);
    expect(() => money(10n, '')).toThrow(MoneyError);
  });

  it('rejects amounts outside the signed 64-bit range', () => {
    expect(() => money(9_223_372_036_854_775_808n, 'USD')).toThrow(MoneyError);
    expect(() => money(-9_223_372_036_854_775_808n, 'USD')).toThrow(MoneyError);
  });

  it('adds and subtracts within one currency', () => {
    expect(add(money(5n, 'USD'), money(7n, 'USD')).amount).toBe(12n);
    expect(sub(money(5n, 'USD'), money(7n, 'USD')).amount).toBe(-2n);
  });

  it('refuses to mix currencies', () => {
    expect(() => add(money(5n, 'USD'), money(7n, 'GC'))).toThrow(/currency mismatch/);
    expect(() => sub(money(5n, 'USD'), money(7n, 'GC'))).toThrow(/currency mismatch/);
  });

  it('negates and compares', () => {
    expect(negate(money(5n, 'USD')).amount).toBe(-5n);
    expect(isNegative(money(-1n, 'USD'))).toBe(true);
    expect(isZero(money(0n, 'USD'))).toBe(true);
    expect(eq(money(5n, 'USD'), money(5n, 'USD'))).toBe(true);
    expect(eq(money(5n, 'USD'), money(5n, 'GC'))).toBe(false);
  });

  it('round-trips through the JSON form', () => {
    const m = money(-123456789012345678n, 'GC');
    const json = serialize(m);
    expect(json).toEqual({ amount: '-123456789012345678', currency: 'GC' });
    expect(deserialize(JSON.parse(JSON.stringify(json)))).toEqual(m);
  });

  it('rejects malformed serialized amounts', () => {
    expect(() => deserialize({ amount: '1.5', currency: 'USD' })).toThrow(MoneyError);
    expect(() => deserialize({ amount: '', currency: 'USD' })).toThrow(MoneyError);
  });

  it('formats minor units for display', () => {
    expect(format(money(1050n, 'USD'), 2)).toBe('10.50 USD');
    expect(format(money(-5n, 'USD'), 2)).toBe('-0.05 USD');
    expect(format(money(7n, 'JPY'), 0)).toBe('7 JPY');
  });

  it('parses major-unit strings exactly, never via floats', () => {
    expect(fromMajor('10.5', 2, 'USD').amount).toBe(1050n);
    expect(fromMajor('0.07', 2, 'USD').amount).toBe(7n);
    expect(fromMajor('-3', 2, 'USD').amount).toBe(-300n);
    expect(() => fromMajor('1.234', 2, 'USD')).toThrow(MoneyError);
    expect(() => fromMajor('abc', 2, 'USD')).toThrow(MoneyError);
  });
});

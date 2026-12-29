export type CurrencyCode = string;

export interface Money {
  readonly amount: bigint;
  readonly currency: CurrencyCode;
}

export interface MoneyJson {
  amount: string;
  currency: CurrencyCode;
}

export class MoneyError extends Error {}

const CURRENCY_RE = /^[A-Z][A-Z0-9_]{1,9}$/;
const MAX_AMOUNT = 9_223_372_036_854_775_807n; // Postgres bigint max

export function isCurrencyCode(code: string): boolean {
  return CURRENCY_RE.test(code);
}

export function money(amount: bigint, currency: CurrencyCode): Money {
  if (typeof amount !== 'bigint') throw new MoneyError('amount must be a bigint of minor units');
  if (!isCurrencyCode(currency)) throw new MoneyError(`invalid currency code: ${currency}`);
  if (amount > MAX_AMOUNT || amount < -MAX_AMOUNT) throw new MoneyError('amount out of 64-bit range');
  return Object.freeze({ amount, currency });
}

function assertSame(a: Money, b: Money): void {
  if (a.currency !== b.currency) throw new MoneyError(`currency mismatch: ${a.currency} vs ${b.currency}`);
}

export const add = (a: Money, b: Money): Money => (assertSame(a, b), money(a.amount + b.amount, a.currency));
export const sub = (a: Money, b: Money): Money => (assertSame(a, b), money(a.amount - b.amount, a.currency));
export const negate = (a: Money): Money => money(-a.amount, a.currency);
export const isZero = (a: Money): boolean => a.amount === 0n;
export const isNegative = (a: Money): boolean => a.amount < 0n;
export const eq = (a: Money, b: Money): boolean => a.currency === b.currency && a.amount === b.amount;

export function parseMinor(text: string): bigint {
  if (!/^-?\d+$/.test(text)) throw new MoneyError(`invalid minor-unit amount: "${text}"`);
  return BigInt(text);
}

export const serialize = (m: Money): MoneyJson => ({ amount: m.amount.toString(), currency: m.currency });
export const deserialize = (j: MoneyJson): Money => money(parseMinor(j.amount), j.currency);

export function format(m: Money, exponent: number): string {
  const negative = m.amount < 0n;
  const digits = (negative ? -m.amount : m.amount).toString().padStart(exponent + 1, '0');
  const whole = digits.slice(0, digits.length - exponent);
  const frac = exponent > 0 ? `.${digits.slice(digits.length - exponent)}` : '';
  return `${negative ? '-' : ''}${whole}${frac} ${m.currency}`;
}

export function fromMajor(text: string, exponent: number, currency: CurrencyCode): Money {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(text);
  if (!match) throw new MoneyError(`invalid major-unit amount: "${text}"`);
  const [, sign, whole, frac = ''] = match;
  if (frac.length > exponent) throw new MoneyError(`too many decimal places for exponent ${exponent}: "${text}"`);
  const minor = BigInt(whole + frac.padEnd(exponent, '0'));
  return money(sign === '-' ? -minor : minor, currency);
}

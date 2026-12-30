import { format, fromMajor, money, parseMinor } from '@gp/money';

/** `123456` with two decimals: `1,234.56`. Whole numbers all the way: no amount ever becomes a floating point number. */
export function amountText(minor: string | bigint, exponent: number): string {
  const [text] = format(money(typeof minor === 'bigint' ? minor : parseMinor(minor), 'XXX'), exponent).split(' ');
  const [whole, fraction] = text!.split('.');
  return whole!.replace(/\B(?=(\d{3})+$)/g, ',') + (fraction === undefined ? '' : `.${fraction}`);
}
export const moneyText = (minor: string | bigint, exponent: number, currency: string): string => `${amountText(minor, exponent)} ${currency}`;
/** With its sign, for changes. */
export const changeText = (minor: string, exponent: number, currency: string): string => `${minor.startsWith('-') || minor === '0' ? '' : '+'}${moneyText(minor, exponent, currency)}`;

/** What somebody typed, `12.5` or `12,50`, in minor units; null if it is not a positive amount. A comma is a decimal sign: `1,000` is refused where two decimals are the most. */
export function parseAmount(typed: string, exponent: number): bigint | null {
  try {
    const { amount } = fromMajor(typed.trim().replace(',', '.'), exponent, 'XXX');
    return amount > 0n ? amount : null;
  } catch { return null; }
}

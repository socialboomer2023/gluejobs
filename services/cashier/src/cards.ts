import { ErrorCode, PlatformError } from '@gp/contracts';
import type { CardDetails } from './provider';

export type Behaviour = 'approve' | 'processing' | 'card_declined' | 'insufficient_funds' | 'expired_card';

/** Numbers that payment providers publish for tests. They belong to nobody and no bank would accept them. */
export const TEST_CARDS: readonly { number: string; brand: string; behaviour: Behaviour; label: string }[] = [
  { number: '4242424242424242', brand: 'visa', behaviour: 'approve', label: 'Approved' },
  { number: '5555555555554444', brand: 'mastercard', behaviour: 'approve', label: 'Approved (Mastercard)' },
  { number: '4000000000000002', brand: 'visa', behaviour: 'card_declined', label: 'Declined by the bank' },
  { number: '4000000000009995', brand: 'visa', behaviour: 'insufficient_funds', label: 'Declined: insufficient funds' },
  { number: '4000000000000069', brand: 'visa', behaviour: 'expired_card', label: 'Declined: card expired' },
  { number: '4000000000000077', brand: 'visa', behaviour: 'processing', label: 'Approved after some seconds of processing' },
];

export function passesLuhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    const d = Number(digits[digits.length - 1 - i]);
    sum += i % 2 === 0 ? d : d > 4 ? d * 2 - 9 : d * 2;
  }
  return sum % 10 === 0;
}

const refuse = (reason: string, message: string): never => { throw new PlatformError(ErrorCode.VALIDATION, message, { reason }); };

/**
 * Finds the test card, or refuses. A number that is not on the list may belong to somebody: it is not processed, not stored and not
 * repeated in the answer. No message here may contain any part of the input.
 */
export function readTestCard(c: CardDetails, now: Date) {
  const digits = typeof c.number === 'string' ? c.number.replace(/[ -]/g, '') : '';
  if (!/^\d{12,19}$/.test(digits) || !passesLuhn(digits)) return refuse('card_number', 'this is not a valid card number');
  const known = TEST_CARDS.find((t) => t.number === digits);
  if (!known) return refuse('not_a_test_card', 'Only the published test cards are accepted here. Do not enter a real card: this one was neither processed nor stored.');
  const { expMonth, expYear } = c;
  if (!Number.isInteger(expMonth) || !Number.isInteger(expYear) || expMonth < 1 || expMonth > 12 || expYear < 2000 || expYear > 2100) return refuse('expiry', 'the expiry date is not valid');
  if (Date.UTC(expYear, expMonth, 1) <= now.getTime()) return refuse('expiry', 'the expiry date has passed');
  if (typeof c.cvv !== 'string' || !/^\d{3}$/.test(c.cvv)) return refuse('cvv', 'the security code has three digits');
  return { behaviour: known.behaviour, card: { brand: known.brand, last4: digits.slice(-4), expMonth, expYear } };
}

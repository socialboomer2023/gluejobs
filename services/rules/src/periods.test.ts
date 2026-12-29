import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { PERIOD_KINDS, type PeriodKind } from '@gp/contracts';
import { BUCKET_MS, bucketStart, periodEnd, periodStart } from './periods';

const d = (s: string) => new Date(s);
const window = (kind: PeriodKind, at: string, offset = 0) => [periodStart(kind, d(at), offset).toISOString(), periodEnd(kind, d(at), offset).toISOString()];
const z = (s: string) => `${s}.000Z`;

describe('periods in UTC', () => {
  it.each<[PeriodKind, string, string, string]>([
    ['day', '2026-03-10T00:00:00.000Z', '2026-03-10T00:00:00', '2026-03-11T00:00:00'],
    ['day', '2026-03-09T23:59:59.999Z', '2026-03-09T00:00:00', '2026-03-10T00:00:00'],
    ['day', '2028-02-29T12:00:00.000Z', '2028-02-29T00:00:00', '2028-03-01T00:00:00'],
    // Weeks begin on Monday. 2026-03-09 is a Monday.
    ['week', '2026-03-09T00:00:00.000Z', '2026-03-09T00:00:00', '2026-03-16T00:00:00'],
    ['week', '2026-03-08T23:59:59.999Z', '2026-03-02T00:00:00', '2026-03-09T00:00:00'],
    ['week', '2026-03-15T23:59:59.999Z', '2026-03-09T00:00:00', '2026-03-16T00:00:00'],
    // ISO week 53 of 2026 runs into 2027, and week 1 of 2025 begins in 2024.
    ['week', '2027-01-03T12:00:00.000Z', '2026-12-28T00:00:00', '2027-01-04T00:00:00'],
    ['week', '2025-01-01T00:00:00.000Z', '2024-12-30T00:00:00', '2025-01-06T00:00:00'],
    ['week', '2028-02-29T00:00:00.000Z', '2028-02-28T00:00:00', '2028-03-06T00:00:00'],
    ['month', '2026-02-28T23:59:59.999Z', '2026-02-01T00:00:00', '2026-03-01T00:00:00'],
    ['month', '2028-02-29T23:59:59.999Z', '2028-02-01T00:00:00', '2028-03-01T00:00:00'],
    ['month', '2026-04-30T23:59:59.999Z', '2026-04-01T00:00:00', '2026-05-01T00:00:00'],
    ['month', '2026-12-31T23:59:59.999Z', '2026-12-01T00:00:00', '2027-01-01T00:00:00'],
    ['month', '2027-01-01T00:00:00.000Z', '2027-01-01T00:00:00', '2027-02-01T00:00:00'],
  ])('%s of %s', (kind, at, from, to) => { expect(window(kind, at)).toEqual([z(from), z(to)]); });
});

describe('periods at a fixed offset', () => {
  it.each<[PeriodKind, string, number, string, string]>([
    ['day', '2026-03-09T18:29:59.999Z', 330, '2026-03-08T18:30:00', '2026-03-09T18:30:00'], // India
    ['day', '2026-03-09T18:30:00.000Z', 330, '2026-03-09T18:30:00', '2026-03-10T18:30:00'],
    ['day', '2026-03-10T03:29:59.999Z', -210, '2026-03-09T03:30:00', '2026-03-10T03:30:00'], // Newfoundland
    ['day', '2026-03-10T12:00:00.000Z', -720, '2026-03-10T12:00:00', '2026-03-11T12:00:00'],
    ['week', '2026-03-08T10:00:00.000Z', 840, '2026-03-08T10:00:00', '2026-03-15T10:00:00'], // Monday already
    ['week', '2026-03-09T04:59:59.999Z', -300, '2026-03-02T05:00:00', '2026-03-09T05:00:00'], // still Sunday
    ['month', '2026-02-28T22:59:59.999Z', 60, '2026-01-31T23:00:00', '2026-02-28T23:00:00'],
    ['month', '2026-02-28T23:00:00.000Z', 60, '2026-02-28T23:00:00', '2026-03-31T23:00:00'],
  ])('%s of %s at %i minutes', (kind, at, offset, from, to) => { expect(window(kind, at, offset)).toEqual([z(from), z(to)]); });
});

it('every instant lies in exactly one period, which consists of whole buckets', () => {
  fc.assert(fc.property(fc.constantFrom(...PERIOD_KINDS), fc.date({ min: d('1999-01-01T00:00:00Z'), max: d('2101-01-01T00:00:00Z'), noInvalidDate: true }), fc.integer({ min: -48, max: 56 }), (kind, at, quarters) => {
    const offset = quarters * 15;
    const start = periodStart(kind, at, offset);
    const end = periodEnd(kind, at, offset);
    expect(start <= at && at < end).toBe(true);
    expect(periodStart(kind, end, offset)).toEqual(end);
    expect(periodStart(kind, new Date(end.getTime() - 1), offset)).toEqual(start);
    expect(periodEnd(kind, start, offset)).toEqual(end);
    expect(start.getTime() % BUCKET_MS).toBe(0);
    const b = bucketStart(at);
    expect(b.getTime() % BUCKET_MS === 0 && b <= at && at.getTime() < b.getTime() + BUCKET_MS && b >= start).toBe(true);
  }), { numRuns: 2000 });
});

it('refuses an offset that does not consist of whole buckets, and an invalid date', () => {
  for (const o of [1, 14, 0.5, NaN, 855, -735]) expect(() => periodStart('day', d('2026-01-01T00:00:00Z'), o), String(o)).toThrow(/offset/);
  expect(() => periodStart('day', d('nonsense'), 0)).toThrow();
});

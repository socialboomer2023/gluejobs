import type { PeriodKind } from '@gp/contracts';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** 1970-01-05, the first Monday after the epoch. */
const FIRST_MONDAY = 4 * DAY;

/** Counters are kept in buckets of this length. Every offset is a multiple of it, so that every period consists of whole buckets. */
export const BUCKET_MS = 15 * MINUTE;
export const MIN_OFFSET_MINUTES = -720;
export const MAX_OFFSET_MINUTES = 840;

export const isOffset = (minutes: number): boolean => Number.isInteger(minutes / 15) && minutes >= MIN_OFFSET_MINUTES && minutes <= MAX_OFFSET_MINUTES;

const floorTo = (ms: number, unit: number, origin = 0): number => origin + Math.floor((ms - origin) / unit) * unit;

/** Applies `f` to the local wall clock, expressed as if it were UTC, and converts the result back. */
function local(at: Date, offsetMinutes: number, f: (ms: number) => number): Date {
  if (!isOffset(offsetMinutes)) throw new Error('the offset must be a multiple of 15 minutes from -720 to 840');
  const ms = at.getTime();
  if (Number.isNaN(ms)) throw new Error('invalid date');
  const shift = offsetMinutes * MINUTE;
  return new Date(f(ms + shift) - shift);
}

const month = (ms: number, ahead: number): number => { const d = new Date(ms); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + ahead, 1); };

/** Start of the day, ISO week (from Monday) or calendar month that contains `at`, on a clock that is always `offsetMinutes` ahead of UTC. */
export function periodStart(kind: PeriodKind, at: Date, offsetMinutes: number): Date {
  return local(at, offsetMinutes, (ms) => (kind === 'day' ? floorTo(ms, DAY) : kind === 'week' ? floorTo(ms, 7 * DAY, FIRST_MONDAY) : month(ms, 0)));
}

/** The first instant after that period. */
export function periodEnd(kind: PeriodKind, at: Date, offsetMinutes: number): Date {
  return local(at, offsetMinutes, (ms) => (kind === 'day' ? floorTo(ms, DAY) + DAY : kind === 'week' ? floorTo(ms, 7 * DAY, FIRST_MONDAY) + 7 * DAY : month(ms, 1)));
}

export const bucketStart = (at: Date): Date => new Date(floorTo(at.getTime(), BUCKET_MS));

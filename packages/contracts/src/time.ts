const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

/** The last instant that `isIsoInstant` accepts: ISO text needs a sign and six digits for later years. */
export const MAX_ISO_INSTANT = new Date('9999-12-31T23:59:59.999Z');

/** A UTC instant such as `2026-12-29T10:00:00.123Z`. Impossible dates (30 February, hour 24) are refused, not rolled over. */
export const isIsoInstant = (v: unknown): v is string => {
  if (typeof v !== 'string' || !ISO_INSTANT.test(v)) return false;
  const d = new Date(v);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 19) === v.slice(0, 19);
};

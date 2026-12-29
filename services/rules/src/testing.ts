import type { Rules } from './config';

/** TEST ONLY. A complete global configuration that allows everything a test does not forbid. The values mean nothing. */
export const GLOBAL_RULES = {
  jurisdictionAllowed: true,
  kycMinLevel: { bet: 0, deposit: 0 },
  currencyKinds: {
    real: { betAllowed: true, depositAllowed: true },
    sweeps: { betAllowed: true, depositAllowed: true },
    virtual: { betAllowed: true, depositAllowed: true },
  },
  session: { maxDurationMs: null, realityCheckIntervalMs: null, idleTimeoutMs: 1_800_000, minBreakMs: 1_800_000 },
} satisfies Rules;

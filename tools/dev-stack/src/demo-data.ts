// Every value here is a PLACEHOLDER to try the platform with. What a licence demands is not known yet and must replace them.

const MINUTE = 60_000;
const both = <T>(value: T) => ({ DEMO: value, FUN: value });

export const DEMO_RULES = {
  jurisdictionAllowed: true,
  utcOffsetMinutes: 0,
  kycMinLevel: { bet: 0, deposit: 0 }, // there is no KYC provider yet
  currencyKinds: {
    real: { betAllowed: true, depositAllowed: true },
    sweeps: { betAllowed: false, depositAllowed: false },
    virtual: { betAllowed: true, depositAllowed: true, exemptFromKyc: true },
  },
  betMin: '10', betMax: '100000',
  limits: { deposit: { day: '1000000', week: '2500000', month: '5000000' } },
  session: { maxDurationMs: 6 * 60 * MINUTE, realityCheckIntervalMs: 60 * MINUTE, idleTimeoutMs: 30 * MINUTE, minBreakMs: 30 * MINUTE },
  limitRaiseCoolingOffMs: 24 * 60 * MINUTE,
};

export const DEMO_RTP_BOUNDS = { version: 2, rtpFloorBps: 9_000, rtpCeilingBps: 9_900, createdBy: 'dev-seed', reason: 'PLACEHOLDER for development, not a licence value' };

export const DEMO_GAME = {
  configKey: 'roulette-demo', version: 1, gameId: 'european-roulette', gameVersion: '1.0.0', createdBy: 'dev-seed',
  config: { rtpBounds: { minBps: 9_000, maxBps: 9_900 }, currencies: both({ exposureCap: '100000000', limits: { default: { min: '10', max: '100000' }, straight: { min: '10', max: '20000' } } }), game: {} },
};
/** `windowMs`: how long bets are taken. `pauseMs`: from then until the next round, so that people see the result. */
export const demoTables = (windowMs: number, pauseMs = 8_000) => [
  { tableId: 'roulette-live', configKey: 'roulette-demo', mode: 'live', bettingWindowMs: windowMs, cadenceMs: windowMs + pauseMs, drawDeadlineMs: 60_000, actor: 'dev-seed' },
  { tableId: 'roulette-solo', configKey: 'roulette-demo', mode: 'instant', bettingWindowMs: 10 * MINUTE, drawDeadlineMs: 60_000, actor: 'dev-seed' },
];

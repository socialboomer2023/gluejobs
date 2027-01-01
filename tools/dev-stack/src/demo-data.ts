import { EXAMPLE_WHEEL } from '@gp/game-money-wheel';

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

/** In order, for each is a version of its own. Blackjack returns more than 99 % to whoever plays it well, a tie at baccarat 85.64 %. */
export const DEMO_RTP_BOUNDS = [
  { version: 2, rtpFloorBps: 9_000, rtpCeilingBps: 9_900, createdBy: 'dev-seed', reason: 'PLACEHOLDER for development, not a licence value' },
  { version: 3, rtpFloorBps: 9_000, rtpCeilingBps: 9_975, loosen: true, createdBy: 'dev-seed', reason: 'PLACEHOLDER for development: blackjack with basic strategy returns about 99.7 %' },
  { version: 4, rtpFloorBps: 8_500, rtpCeilingBps: 9_975, loosen: true, createdBy: 'dev-seed', reason: 'PLACEHOLDER for development: tie and pairs of baccarat return less than 90 %' },
];

export const DEMO_GAME = {
  configKey: 'roulette-demo', version: 1, gameId: 'european-roulette', gameVersion: '1.0.0', createdBy: 'dev-seed',
  config: { rtpBounds: { minBps: 9_000, maxBps: 9_900 }, currencies: both({ exposureCap: '100000000', limits: { default: { min: '10', max: '100000' }, straight: { min: '10', max: '20000' } } }), game: {} },
};
const blackjack = (configKey: string, game: object) => ({
  configKey, version: 1, gameId: 'blackjack', gameVersion: '1.0.0', createdBy: 'dev-seed',
  // Insurance is half of a stake, and the rules above allow no bet below 10.
  config: { rtpBounds: { minBps: 9_000, maxBps: 9_975 }, currencies: both({ exposureCap: '100000000', limits: { default: { min: '100', max: '50000' } } }), game: { decks: 6, surrender: 'late', ...game } },
});
export const DEMO_BLACKJACK = [blackjack('blackjack-demo', { seats: 5, maxSeatsPerPlayer: 3 }), blackjack('blackjack-solo-demo', { seats: 1 })];

const baccarat = (configKey: string, game: object) => ({
  configKey, version: 1, gameId: 'baccarat', gameVersion: '1.0.0', createdBy: 'dev-seed',
  config: {
    rtpBounds: { minBps: 8_500, maxBps: 9_900 },
    currencies: both({ exposureCap: '100000000', limits: { default: { min: '100', max: '100000' }, tie: { min: '100', max: '20000' }, player_pair: { min: '100', max: '10000' }, banker_pair: { min: '100', max: '10000' }, either_pair: { min: '100', max: '10000' }, player_dragon: { min: '100', max: '5000' }, banker_dragon: { min: '100', max: '5000' } } }),
    game: { decks: 8, banker: { rule: 'commission', commissionBps: 500 }, eitherPairPays: 5, dragonBonus: { natural: 1, by: [1, 2, 4, 6, 10, 30] }, ...game },
  },
});
/** The cut card lies 14 cards before the end. */
export const DEMO_BACCARAT = [baccarat('baccarat-demo', { cutCard: 402 }), baccarat('baccarat-solo-demo', { cutCard: null })];

/**
 * A bonus can pay 20 000 to 1. So no player gets more than 500 000.00 from a round, and a round takes no bet that could make it cost more than
 * 10 000 000.00.
 */
export const DEMO_WHEEL = {
  configKey: 'wheel-demo', version: 1, gameId: 'money-wheel', gameVersion: '1.0.0', createdBy: 'dev-seed',
  config: {
    rtpBounds: { minBps: 9_400, maxBps: 9_700 },
    currencies: both({
      exposureCap: '1000000000', maxWin: '50000000',
      limits: { default: { min: '10', max: '10000' }, number_1: { min: '10', max: '100000' }, number_2: { min: '10', max: '100000' }, number_5: { min: '10', max: '50000' }, number_10: { min: '10', max: '25000' } },
    }),
    game: EXAMPLE_WHEEL,
  },
};

/** `windowMs`: how long bets are taken. `pauseMs`: from then until the next round, so that people see the result. */
export const demoTables = (windowMs: number, pauseMs = 8_000) => [
  { tableId: 'roulette-live', configKey: 'roulette-demo', mode: 'live', bettingWindowMs: windowMs, cadenceMs: windowMs + pauseMs, drawDeadlineMs: 60_000, actor: 'dev-seed' },
  { tableId: 'roulette-solo', configKey: 'roulette-demo', mode: 'instant', bettingWindowMs: 10 * MINUTE, drawDeadlineMs: 60_000, actor: 'dev-seed' },
  { tableId: 'blackjack-live', configKey: 'blackjack-demo', mode: 'live', bettingWindowMs: windowMs, cadenceMs: windowMs, drawDeadlineMs: 60_000, decisionMs: 20_000, resultPauseMs: pauseMs, actor: 'dev-seed' },
  { tableId: 'blackjack-solo', configKey: 'blackjack-solo-demo', mode: 'instant', bettingWindowMs: 10 * MINUTE, drawDeadlineMs: 60_000, decisionMs: 5 * MINUTE, actor: 'dev-seed' },
  { tableId: 'baccarat-live', configKey: 'baccarat-demo', mode: 'live', bettingWindowMs: windowMs, cadenceMs: windowMs + pauseMs, drawDeadlineMs: 60_000, resultPauseMs: pauseMs, actor: 'dev-seed' },
  { tableId: 'baccarat-solo', configKey: 'baccarat-solo-demo', mode: 'instant', bettingWindowMs: 10 * MINUTE, drawDeadlineMs: 60_000, actor: 'dev-seed' },
  // The time for the wheel and the bonus comes on top: it is in the configuration of the game.
  { tableId: 'wheel-live', configKey: 'wheel-demo', mode: 'live', bettingWindowMs: windowMs, cadenceMs: windowMs, drawDeadlineMs: 60_000, resultPauseMs: Math.min(pauseMs, 5_000), actor: 'dev-seed' },
];

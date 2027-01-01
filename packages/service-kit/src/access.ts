/**
 * Which service may call what, by route pattern. Whoever is not listed is refused, and so is a new route until it is added here.
 * `operator` is not a service: it is the identity of scripts that configure games and rules, and of audits. Nor is `monitor`, which
 * reads the metrics of all and can do nothing else.
 */
export const SERVICES = ['ledger', 'wallet', 'player', 'rng', 'rules', 'rgs', 'cashier', 'gateway', 'backoffice', 'operator', 'monitor'] as const;
export type ServiceName = (typeof SERVICES)[number];

type Access = Partial<Record<ServiceName, readonly string[]>>;
const BUSINESS: Record<Exclude<ServiceName, 'operator' | 'monitor' | 'backoffice'>, Access> = {
  ledger: {
    wallet: ['POST /v1/entries', 'GET /v1/entries/lookup', 'GET /v1/balances/:currency/:accountId', 'GET /v1/balances/:currency'],
    rules: ['GET /v1/entries/lookup', 'GET /v1/balances/:currency', 'GET /v1/players/:playerId/activity'],
    rgs: ['GET /v1/entries/lookup'],
    cashier: ['POST /v1/entries', 'GET /v1/entries/lookup'],
    backoffice: ['POST /v1/entries', 'GET /v1/entries/lookup', 'GET /v1/balances/:currency/:accountId', 'GET /v1/players/:playerId/entries'],
    gateway: ['GET /v1/players/:playerId/entries'],
    operator: ['GET /v1/audit/:currency', 'GET /v1/balances/:currency', 'GET /v1/balances/:currency/:accountId', 'GET /v1/entries/lookup', 'GET /v1/players/:playerId/activity'],
  },
  wallet: {
    rgs: ['POST /v1/reservations', 'POST /v1/reservations/:betId/settle', 'POST /v1/reservations/:betId/refund'],
    cashier: ['POST /v1/deposits', 'GET /v1/currencies'],
    gateway: ['GET /v1/players/:playerId/balances/:currency', 'GET /v1/currencies'],
    backoffice: ['GET /v1/players/:playerId/balances/:currency', 'GET /v1/currencies'],
    operator: ['GET /v1/players/:playerId/balances/:currency', 'GET /v1/currencies'],
  },
  player: {
    gateway: ['POST /v1/players', 'GET /v1/players', 'GET /v1/players/:id', 'POST /v1/players/:id/self-exclusion'],
    backoffice: ['GET /v1/players/:id', 'PUT /v1/players/:id/status'],
  },
  rng: {
    rgs: [
      'POST /v1/draws', 'POST /v1/rounds/:roundId/commit', 'POST /v1/rounds/:roundId/client-seed', 'POST /v1/rounds/:roundId/close', 'POST /v1/rounds/:roundId/reveal',
      'POST /v1/rounds/:roundId/hold', 'POST /v1/rounds/:roundId/release', 'GET /v1/rounds/:roundId/draws',
    ],
    operator: ['GET /v1/audit', 'GET /v1/rounds/:roundId/draws'],
  },
  rules: {
    wallet: ['POST /v1/checks/bet', 'POST /v1/checks/deposit'],
    cashier: ['POST /v1/checks/deposit'],
    gateway: [
      'GET /v1/players/:playerId/limits', 'PUT /v1/players/:playerId/limits', 'DELETE /v1/players/:playerId/limits/pending',
      'POST /v1/sessions', 'GET /v1/players/:playerId/session', 'POST /v1/sessions/:id/reality-check', 'POST /v1/sessions/:id/end',
    ],
    backoffice: ['GET /v1/players/:playerId/limits', 'PUT /v1/players/:playerId/limits'],
    operator: ['POST /v1/configs', 'GET /v1/configs/effective', 'POST /v1/reconciliations'],
  },
  rgs: {
    gateway: [
      'GET /v1/tables', 'GET /v1/tables/:tableId/round', 'GET /v1/tables/:tableId/results', 'GET /v1/tables/:tableId/rules', 'GET /v1/players/:playerId/rounds/:roundId', 'POST /v1/rounds/:roundId/bets', 'POST /v1/instant-rounds', 'POST /v1/rounds/:roundId/play',
      'POST /v1/rounds/:roundId/actions', 'GET /v1/players/:playerId/rounds/:roundId/hand', 'GET /v1/players/:playerId/bets/:betId', 'GET /v1/players/:playerId/history',
    ],
    backoffice: ['GET /v1/players/:playerId/history', 'GET /v1/rounds/:roundId'],
    operator: [
      'GET /v1/tables', 'POST /v1/tables', 'PATCH /v1/tables/:tableId', 'POST /v1/rounds/:roundId/void', 'POST /v1/rounds/:roundId/damaged-shoe', 'POST /v1/rounds/:roundId/damaged-shoe/confirm', 'POST /v1/rounds/:roundId/stuck', 'POST /v1/rounds/:roundId/stuck/confirm', 'POST /v1/game-configs', 'GET /v1/game-configs/:configKey',
      'GET /v1/platform/rtp-bounds', 'POST /v1/platform/rtp-bounds', 'GET /v1/rtp', 'GET /v1/audit/rounds/:roundId', 'POST /v1/audit/rounds/:roundId/verify',
    ],
  },
  cashier: {
    gateway: ['GET /v1/config', 'POST /v1/card-tokens', 'POST /v1/deposits', 'GET /v1/players/:playerId/deposits', 'GET /v1/players/:playerId/deposits/:depositId', 'POST /v1/webhooks'],
    backoffice: ['GET /v1/players/:playerId/deposits', 'GET /v1/players/:playerId/deposits/:depositId', 'POST /v1/players/:playerId/deposits/:depositId/refund'],
  },
  /** Its second listener, which is not public. */
  gateway: { backoffice: ['GET /v1/accounts', 'GET /v1/accounts/:playerId'] },
};

const METRICS = ['GET /metrics'] as const;
/** The back office knows operators; for services there are only its metrics. */
export const ACCESS = { ...Object.fromEntries(Object.entries(BUSINESS).map(([s, a]) => [s, { ...a, monitor: METRICS }])), backoffice: { monitor: METRICS } } as unknown as Record<Exclude<ServiceName, 'operator' | 'monitor'>, Access>;

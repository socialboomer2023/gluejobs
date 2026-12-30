export type PlayerSubAccount = 'cash' | 'bonus' | 'reserved';

export const PLAYER_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export const HOUSE_WAGERS = 'house:wagers';
export const HOUSE_PAYOUTS = 'house:payouts';
export const HOUSE_RAKE = 'house:rake';
/** The other side of every manual credit and debit. */
export const HOUSE_ADJUSTMENTS = 'house:adjustments';
export const EXTERNAL_DEPOSITS = 'external:deposits';
export const EXTERNAL_WITHDRAWALS = 'external:withdrawals';

export const playerAccount = (playerId: string, sub: PlayerSubAccount): string => {
  if (!PLAYER_ID_RE.test(playerId)) throw new Error(`invalid player id: ${playerId}`);
  return `player:${playerId}:${sub}`;
};

const ACCOUNT_RES = [
  /^player:[A-Za-z0-9_-]{1,64}:(cash|bonus|reserved)$/,
  /^house:[a-z_]+(:[A-Za-z0-9_-]{1,64})?$/,
  /^pot:[A-Za-z0-9_-]{1,64}$/,
  /^external:(deposits|withdrawals)$/,
];

export const isValidAccountId = (id: string): boolean => ACCOUNT_RES.some((re) => re.test(id));

/**
 * Only house and external counterparty accounts may go negative. Fails closed: anything that is not a
 * valid account id (or is a player/pot account) returns false.
 */
export const accountAllowsNegative = (id: string): boolean =>
  isValidAccountId(id) && (id.startsWith('house:') || id.startsWith('external:'));

/** The life of a deposit. Only CREDITED has given the player money. */
export const DEPOSIT_STATES = ['CREATED', 'AUTHORIZING', 'AUTHORIZED', 'CREDITED', 'DECLINED', 'FAILED', 'EXPIRED', 'REFUNDED'] as const;
export type DepositState = (typeof DEPOSIT_STATES)[number];

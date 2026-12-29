export const PLAYER_STATUSES = ['active', 'suspended', 'blocked', 'self_excluded'] as const;
export type PlayerStatus = (typeof PLAYER_STATUSES)[number];
export type CurrencyKind = 'real' | 'sweeps' | 'virtual';

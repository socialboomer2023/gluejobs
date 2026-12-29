export interface BetCheck {
  /** The rules service answers a repeated check of the same bet with the same verdict. */
  betId: string;
  playerId: string;
  currency: string;
  currencyKind: 'real' | 'sweeps' | 'virtual';
  roundId: string;
  amount: bigint;
}

export type RulesVerdict = { allowed: true } | { allowed: false; rule: string; reason: string };

/** The wallet asks this before accepting a bet. The real implementation arrives with the rules service. */
export interface RulesClient {
  checkBet(check: BetCheck): Promise<RulesVerdict>;
}

export const allowAllRules: RulesClient = { checkBet: async () => ({ allowed: true }) };

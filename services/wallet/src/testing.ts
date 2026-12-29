import type { RulesClient } from './rules';

/**
 * TEST ONLY: allows every bet and deposit. Not exported by the package. Wallet refuses to be built with it unless it is given
 * `allowTestRules: true` and NODE_ENV is 'test' or 'development'.
 */
export const allowAllRulesForTests: RulesClient & { readonly testOnly: true } = {
  testOnly: true,
  checkBet: async () => ({ allowed: true }),
  checkDeposit: async () => ({ allowed: true }),
};

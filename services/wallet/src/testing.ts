import type { RulesClient } from './rules';

/**
 * TEST ONLY: allows every bet and deposit. Not exported by the package. It carries `testOnly`, and Wallet refuses to be built with
 * it while NODE_ENV is 'production'.
 */
export const allowAllRulesForTests: RulesClient & { readonly testOnly: true } = {
  testOnly: true,
  checkBet: async () => ({ allowed: true }),
  checkDeposit: async () => ({ allowed: true }),
};

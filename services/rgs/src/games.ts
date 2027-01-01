import type { Pool } from '@gp/db';
import type { LedgerClient } from '@gp/contracts';
import { baccarat } from '@gp/game-baccarat';
import { blackjack } from '@gp/game-blackjack';
import { moneyWheel } from '@gp/game-money-wheel';
import { europeanRoulette } from '@gp/game-roulette';
import { GameRegistry } from '@gp/game-sdk';
import { Configs } from './configs';
import { Guard } from './errors';
import { Rounds, type RngPort } from './rounds';
import { databaseTime } from './store';
import { Verifier } from './verify';

/** The games of this build. To add a game, or a version of one, add its definition here; never remove a version that was played. */
export const productionGames = (): GameRegistry => new GameRegistry([europeanRoulette, blackjack, baccarat, moneyWheel]);
/** With a blackjack and a baccarat whose first cards are in their configuration, and a money wheel whose draws are. The registry refuses them unless NODE_ENV is `test` or `development`; their code is not loaded before. */
export async function developmentGames(): Promise<GameRegistry> {
  const { scriptedBlackjack } = await import('@gp/game-blackjack/testing');
  const { scriptedBaccarat } = await import('@gp/game-baccarat/testing');
  const { scriptedWheel } = await import('@gp/game-money-wheel/testing');
  return new GameRegistry([europeanRoulette, blackjack, baccarat, moneyWheel, scriptedBlackjack, scriptedBaccarat, scriptedWheel], { allowTestGames: true });
}

/** A verifier on its own, for the command line: it needs no wallet and can use a read-only connection. */
export function createVerifier(o: { pool: Pool; rng: RngPort; ledger: Pick<LedgerClient, 'find'>; games?: GameRegistry }): Verifier {
  const configs = new Configs({ pool: o.pool, games: o.games ?? productionGames(), now: databaseTime });
  // It only reads rounds: the last two would let it open none.
  const rounds = new Rounds({ pool: o.pool, configs, rng: o.rng, guard: new Guard(), now: databaseTime, maxOpenInstantRounds: 0, reservationTtlMs: 0 });
  return new Verifier({ pool: o.pool, configs, rounds, rng: o.rng, ledger: o.ledger, now: databaseTime });
}

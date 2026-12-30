import { ErrorCode, GAME_ID_RE, GAME_VERSION_RE, PlatformError } from '@gp/contracts';
import type { AnyGame } from './definition';

/** The games built into a service, by id and exact version. Keep old versions: rounds played with them can be disputed for years. */
export class GameRegistry {
  private readonly games = new Map<string, AnyGame>();

  /** `allowTestGames`: TEST ONLY, and effective only while NODE_ENV is exactly 'test' or 'development'. */
  constructor(games: readonly AnyGame[], opts: { allowTestGames?: boolean } = {}) {
    const test = opts.allowTestGames === true && (process.env.NODE_ENV === 'test' || process.env.NODE_ENV === 'development');
    for (const g of games) {
      if (!GAME_ID_RE.test(g.id) || !GAME_VERSION_RE.test(g.version) || !/^[\x21-\x7e]{1,64}$/.test(g.rulesVersion)) throw new Error(`invalid name or version of game ${g.id}@${g.version}`);
      if (g.testOnly && !test) throw new Error(`${g.id} is a test game`);
      const key = `${g.id}@${g.version}`;
      if (this.games.has(key)) throw new Error(`game ${key} is registered twice`);
      this.games.set(key, g);
    }
  }

  has(id: string, version: string): boolean { return this.games.has(`${id}@${version}`); }

  get(id: string, version: string): AnyGame {
    const game = this.games.get(`${id}@${version}`);
    if (!game) throw new PlatformError(ErrorCode.NOT_FOUND, 'this version of the game is not available', { gameId: id, gameVersion: version });
    return game;
  }
}

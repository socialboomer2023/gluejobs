import { BPS, type BaccaratBetType, type Rules } from './rules';

/** What a round comes down to for those who have bet. */
export interface Facts {
  /** The totals in the end. */
  player: number;
  banker: number;
  /** Decided by the first two cards of each, one of which had 8 or 9. */
  natural: boolean;
  playerPair: boolean;
  bankerPair: boolean;
}

/** Returns are counted in parts of the stake of this size: a whole number, for every rule and every result. */
export const UNIT = BigInt(2 * BPS);
const pays = (odds: number): bigint => UNIT * BigInt(1 + odds);

function dragon(mine: number, other: number, natural: boolean, table: NonNullable<Rules['dragonBonus']>): bigint {
  if (natural) return mine > other ? pays(table.natural) : mine === other ? UNIT : 0n;
  const margin = mine - other;
  return margin >= 4 ? pays(table.by[margin - 4]!) : 0n;
}

/** What comes back for a stake of `UNIT`, stake included. */
export function returnOf(betType: BaccaratBetType, f: Facts, r: Rules): bigint {
  const tie = f.player === f.banker;
  switch (betType) {
    case 'player': return tie ? UNIT : f.player > f.banker ? pays(1) : 0n;
    case 'banker':
      if (tie) return UNIT;
      if (f.player > f.banker) return 0n;
      if (r.banker.rule === 'commission') return pays(1) - 2n * BigInt(r.banker.commissionBps);
      return f.banker === 6 ? UNIT + UNIT / 2n : pays(1);
    case 'tie': return tie ? pays(r.tiePays) : 0n;
    case 'player_pair': return f.playerPair ? pays(r.pairPays) : 0n;
    case 'banker_pair': return f.bankerPair ? pays(r.pairPays) : 0n;
    case 'either_pair': return f.playerPair || f.bankerPair ? pays(r.eitherPairPays!) : 0n;
    case 'player_dragon': return dragon(f.player, f.banker, f.natural, r.dragonBonus!);
    case 'banker_dragon': return dragon(f.banker, f.player, f.natural, r.dragonBonus!);
  }
}

/** In minor units. A fraction can only occur where the table rounds; everywhere else the stake should not have been taken. */
export function payoutOf(betType: BaccaratBetType, amount: bigint, f: Facts, r: Rules): bigint {
  const parts = amount * returnOf(betType, f, r);
  if (r.rounding === 'refuse' && parts % UNIT !== 0n) throw new Error('a payout is not a whole number');
  return parts / UNIT;
}

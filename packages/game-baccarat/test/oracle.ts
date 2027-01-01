/*
 * Punto Banco a second time, for the tests. Shares nothing with the code under test: the tableau is a table written by hand, in the way it
 * is printed on cards for players, and odds are counted by values instead of ranks, in another order, with fractions of bigints.
 */

/** Row: the banker's total. Column: the player stood, or the value of the player's third card from 0 to 9. D: the banker draws. */
export const PRINTED: Record<number, string> = {
  //  -  0123456789
  0: 'D DDDDDDDDDD',
  1: 'D DDDDDDDDDD',
  2: 'D DDDDDDDDDD',
  3: 'D DDDDDDDDSD',
  4: 'D SSDDDDDDSS',
  5: 'D SSSSDDDDSS',
  6: 'S SSSSSSDDSS',
  7: 'S SSSSSSSSSS',
};
export const printedSays = (banker: number, third: number | null): boolean => PRINTED[banker]![third === null ? 0 : third + 2] === 'D';

const worth: Record<string, number> = { A: 1, '2': 2, '3': 3, '4': 4, '5': 5, '6': 6, '7': 7, '8': 8, '9': 9, T: 0, J: 0, Q: 0, K: 0 };
const add = (...cards: string[]): number => Number(String(cards.reduce((a, c) => a + worth[c[0]!]!, 0)).slice(-1));

export interface Dealt { player: string[]; banker: string[]; left: string[] }
/** Takes cards from the front, as a dealer does with a real shoe. */
export function dealByHand(cards: readonly string[]): Dealt {
  const left = [...cards];
  const [p1, b1, p2, b2] = [left.shift()!, left.shift()!, left.shift()!, left.shift()!];
  const player = [p1, p2];
  const banker = [b1, b2];
  if (['8', '9'].includes(String(add(p1, p2))) || ['8', '9'].includes(String(add(b1, b2)))) return { player, banker, left };
  let third: number | null = null;
  if (![6, 7].includes(add(p1, p2))) { player.push(left.shift()!); third = worth[player[2]![0]!]!; }
  if (printedSays(add(b1, b2), third)) banker.push(left.shift()!);
  return { player, banker, left };
}

export interface Paytable { commissionPercent: number | null; tie: number; pair: number; eitherPair: number; dragon: { natural: number; margins: Record<number, number> } }
/** What comes back for 20 units, stake included, by the words of the rules. */
export function twentyUnitsReturn(bet: string, { player, banker }: Pick<Dealt, 'player' | 'banker'>, t: Paytable): number {
  const [p, b] = [add(...player), add(...banker)];
  const pair = (h: string[]) => h[0]![0] === h[1]![0];
  const natural = player.length === 2 && banker.length === 2 && (p > 7 || b > 7);
  const to1 = (odds: number) => 20 + 20 * odds;
  const dragon = (mine: number, other: number) => {
    if (natural) return mine > other ? to1(t.dragon.natural) : mine === other ? 20 : 0;
    const margin = mine - other;
    return margin in t.dragon.margins ? to1(t.dragon.margins[margin]!) : 0;
  };
  switch (bet) {
    case 'player': return p === b ? 20 : p > b ? 40 : 0;
    case 'banker': return p === b ? 20 : p > b ? 0 : t.commissionPercent !== null ? 40 - 20 * (t.commissionPercent / 100) : b === 6 ? 30 : 40;
    case 'tie': return p === b ? to1(t.tie) : 0;
    case 'player_pair': return pair(player) ? to1(t.pair) : 0;
    case 'banker_pair': return pair(banker) ? to1(t.pair) : 0;
    case 'either_pair': return pair(player) || pair(banker) ? to1(t.eitherPair) : 0;
    case 'player_dragon': return dragon(p, b);
    case 'banker_dragon': return dragon(b, p);
    default: throw new Error(bet);
  }
}

/** How often, over all orders of a shoe with so many cards of each value, the totals end as `player-banker`, with `n` after it for naturals. */
export function countByValue(cards: readonly number[]): { ways: Map<string, bigint>; all: bigint } {
  const have = cards.map(BigInt);
  const size = have.reduce((a, b) => a + b, 0n);
  const ways = new Map<string, bigint>();
  const note = (p: number, b: number, natural: boolean, n: bigint) => { const k = `${p}-${b}${natural ? 'n' : ''}`; ways.set(k, (ways.get(k) ?? 0n) + n); };
  const with_ = (v: number, n: bigint, go: (n: bigint) => void) => { const c = have[v]!; if (c === 0n) return; have[v] = c - 1n; go(n * c); have[v] = c; };
  // Both banker cards first: the order in which positions are filled makes no difference to how many orders there are.
  for (let b1 = 0; b1 < 10; b1++) with_(b1, 1n, (n1) => {
    for (let b2 = 0; b2 < 10; b2++) with_(b2, n1, (n2) => {
      for (let p1 = 0; p1 < 10; p1++) with_(p1, n2, (n3) => {
        for (let p2 = 0; p2 < 10; p2++) with_(p2, n3, (n4) => {
          const [p, b] = [(p1 + p2) % 10, (b1 + b2) % 10];
          const rest = (size - 4n) * (size - 5n);
          if (p >= 8 || b >= 8) return note(p, b, true, n4 * rest);
          if (p >= 6) {
            if (!printedSays(b, null)) return note(p, b, false, n4 * rest);
            for (let x = 0; x < 10; x++) with_(x, n4, (n5) => note(p, (b + x) % 10, false, n5 * (size - 5n)));
            return;
          }
          for (let x = 0; x < 10; x++) with_(x, n4, (n5) => {
            if (!printedSays(b, x)) return note((p + x) % 10, b, false, n5 * (size - 5n));
            for (let y = 0; y < 10; y++) with_(y, n5, (n6) => note((p + x) % 10, (b + y) % 10, false, n6));
          });
        });
      });
    });
  });
  let all = 1n;
  for (let i = 0n; i < 6n; i++) all *= size - i;
  return { ways, all };
}
export const shoeByValue = (decks: number): number[] => [16 * decks, ...Array<number>(9).fill(4 * decks)];

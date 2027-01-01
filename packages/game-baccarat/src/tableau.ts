/** With 8 or 9 of two cards on either side nobody draws. */
export const isNatural = (player: number, banker: number): boolean => player >= 8 || banker >= 8;
export const playerDraws = (total: number): boolean => total <= 5;

/** For each total of the banker, the third cards of the player on which the banker draws, by value. */
const AGAINST: readonly (readonly number[])[] = [
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  [0, 1, 2, 3, 4, 5, 6, 7, 9],
  [2, 3, 4, 5, 6, 7],
  [4, 5, 6, 7],
  [6, 7],
  [],
];
/** `third`: the value of the player's third card, null if the player stood. Then the banker draws like the player. */
export const bankerDraws = (total: number, third: number | null): boolean => (third === null ? total <= 5 : AGAINST[total]!.includes(third));

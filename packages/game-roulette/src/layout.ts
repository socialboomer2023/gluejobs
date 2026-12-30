/**
 * The betting table of European roulette: zero on top, below it twelve rows of three numbers. Which numbers can be bet on together
 * follows from where they are; there is no list of legal bets that could contain a typing error.
 */
export const POCKETS = 37;
const COLUMNS = 3;

const rowOf = (n: number): number => Math.floor((n - 1) / COLUMNS); // 0..11, for n >= 1
const columnOf = (n: number): number => (n - 1) % COLUMNS; // 0..2, for n >= 1

export const INSIDE_SIZES = { straight: 1, split: 2, street: 3, corner: 4, six_line: 6 } as const;
export type InsideType = keyof typeof INSIDE_SIZES;

/** Whether the numbers, ascending and different, fill the rectangle that they span, and it is `rows` high and `columns` wide. */
function isBlock(numbers: readonly number[], rows: number, columns: number): boolean {
  const first = numbers[0]!;
  if (first === 0 || numbers.length !== rows * columns || columnOf(first) + columns > COLUMNS) return false;
  return numbers.every((n, i) => rowOf(n) === rowOf(first) + Math.floor(i / columns) && columnOf(n) === columnOf(first) + (i % columns));
}

/** Zero touches the whole first row: it goes together with any neighbouring numbers of that row. */
function isWithZero(numbers: readonly number[]): boolean {
  const [zero, ...rest] = numbers;
  return zero === 0 && rest.length > 0 && isBlock(rest, 1, rest.length) && rowOf(rest[0]!) === 0;
}

/** Whether one chip can lie on exactly these numbers. `numbers`: ascending, different, each from 0 to 36, as many as the type has. */
export function isInsideBet(type: InsideType, numbers: readonly number[]): boolean {
  switch (type) {
    case 'straight': return true;
    case 'split': return isBlock(numbers, 1, 2) || isBlock(numbers, 2, 1) || isWithZero(numbers);
    case 'street': return isBlock(numbers, 1, 3) || isWithZero(numbers);
    case 'corner': return isBlock(numbers, 2, 2) || isWithZero(numbers);
    case 'six_line': return isBlock(numbers, 2, 3);
  }
}

const RED: ReadonlySet<number> = new Set([1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36]);
export type Color = 'red' | 'black' | 'green';
export const colorOf = (n: number): Color => (n === 0 ? 'green' : RED.has(n) ? 'red' : 'black');

/** The outside bets. Zero wins none of them. */
export const OUTSIDE_BETS = {
  column: { indexed: true, covers: (n: number, index: number) => columnOf(n) === index - 1 },
  dozen: { indexed: true, covers: (n: number, index: number) => Math.floor((n - 1) / 12) === index - 1 },
  red: { indexed: false, covers: (n: number) => colorOf(n) === 'red' },
  black: { indexed: false, covers: (n: number) => colorOf(n) === 'black' },
  odd: { indexed: false, covers: (n: number) => n % 2 === 1 },
  even: { indexed: false, covers: (n: number) => n % 2 === 0 },
  low: { indexed: false, covers: (n: number) => n <= 18 },
  high: { indexed: false, covers: (n: number) => n > 18 },
} as const;
export type OutsideType = keyof typeof OUTSIDE_BETS;

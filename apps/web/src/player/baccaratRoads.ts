import type { Winner } from './baccaratModel';

/** Of a result that everybody has seen. Nothing here knows more, and nothing here says anything about the next round. */
export interface Result { winner: Winner; playerPair: boolean; bankerPair: boolean }
export const ROWS = 6;
export interface Bead extends Result { column: number; row: number }
/** A win on the big road, with the ties that came after it. */
export interface Mark extends Bead { winner: 'player' | 'banker'; ties: number }

/** Every result in its order: down a column, and then the next one. */
export const beadPlate = (results: readonly Result[]): Bead[] => results.map((r, i) => ({ winner: r.winner, playerPair: r.playerPair, bankerPair: r.bankerPair, column: Math.floor(i / ROWS), row: i % ROWS }));

/**
 * Wins of the same side go down a column. Where the column ends or something lies in the way, they go on to the right. Another winner
 * begins a new column. A tie is a stroke on the mark before it; `ties`: those that no mark could take, as nobody had won yet.
 */
export function bigRoad(results: readonly Result[]): { cells: Mark[]; ties: number } {
  const cells: Mark[] = [];
  const taken = new Set<string>();
  const free = (column: number, row: number): boolean => row < ROWS && !taken.has(`${column}/${row}`);
  let ties = 0;
  let top = -1;
  let turned = false;
  for (const r of results) {
    const last = cells.at(-1);
    if (r.winner === 'tie') { if (last) last.ties++; else ties++; continue; }
    let [column, row] = [0, 0];
    if (last?.winner === r.winner) {
      if (!turned && free(last.column, last.row + 1)) [column, row] = [last.column, last.row + 1];
      else { turned = true; [column, row] = [last.column + 1, last.row]; }
    } else {
      turned = false;
      do top++; while (!free(top, 0));
      column = top;
    }
    taken.add(`${column}/${row}`);
    cells.push({ winner: r.winner, playerPair: r.playerPair, bankerPair: r.bankerPair, column, row, ties });
    ties = 0;
  }
  return { cells, ties };
}

export function countOf(results: readonly Result[]): { player: number; banker: number; tie: number; playerPair: number; bankerPair: number } {
  const of = (test: (r: Result) => boolean) => results.filter(test).length;
  return { player: of((r) => r.winner === 'player'), banker: of((r) => r.winner === 'banker'), tie: of((r) => r.winner === 'tie'), playerPair: of((r) => r.playerPair), bankerPair: of((r) => r.bankerPair) };
}

import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { ROWS, beadPlate, bigRoad, countOf, type Result } from './baccaratRoads';

const list = (s: string): Result[] => [...s].map((c) => ({ winner: ({ P: 'player', B: 'banker', T: 'tie' } as const)[c as 'P'], playerPair: false, bankerPair: false }));
/** The big road as somebody would draw it on paper: `P`, `B`, and how many ties lie on a mark. */
const draw = (s: string): string[] => {
  const { cells } = bigRoad(list(s));
  const width = Math.max(0, ...cells.map((c) => c.column + 1));
  return Array.from({ length: ROWS }, (_, row) => Array.from({ length: width }, (_x, column) => { const c = cells.find((x) => x.column === column && x.row === row); return c ? (c.winner === 'player' ? 'P' : 'B') + (c.ties || '') : '.'; }).join(' ')).filter((r) => /[PB]/.test(r));
};

describe('the bead plate', () => {
  it('fills column after column from the top', () => {
    expect(beadPlate(list('PBTPPBB')).map((c) => [c.column, c.row, c.winner])).toEqual([[0, 0, 'player'], [0, 1, 'banker'], [0, 2, 'tie'], [0, 3, 'player'], [0, 4, 'player'], [0, 5, 'banker'], [1, 0, 'banker']]);
  });
});

describe('the big road', () => {
  it('a new column whenever the winner changes, ties on the mark before them', () => {
    expect(draw('PPBTTBP')).toEqual(['P B2 P', 'P B .']);
    expect(draw('')).toEqual([]);
  });
  it('ties before the first winner lie on the first mark', () => { expect(draw('TTPB')).toEqual(['P2 B']); expect(bigRoad(list('TT'))).toEqual({ cells: [], ties: 2 }); });
  it('turns right at the bottom, and where something lies in its way', () => {
    expect(draw('PPPPPPPPB')).toEqual(['P B .', 'P . .', 'P . .', 'P . .', 'P . .', 'P P P']);
    // The second row turns one row higher, for the first one lies below it.
    expect(draw('PPPPPPPPBBBBBBB')).toEqual(['P B . .', 'P B . .', 'P B . .', 'P B . .', 'P B B B', 'P P P .']);
    // Once it has turned it goes on to the right, also where there is room below again.
    expect(draw('PPPPPPPPBBBBBBBBB')).toEqual(['P B . . . .', 'P B . . . .', 'P B . . . .', 'P B . . . .', 'P B B B B B', 'P P P . . .']);
  });
  it('keeps the pairs', () => {
    expect(bigRoad([{ winner: 'banker', playerPair: true, bankerPair: false }, { winner: 'tie', playerPair: false, bankerPair: true }]).cells).toMatchObject([{ playerPair: true, bankerPair: false, ties: 1 }]);
  });
  it('whatever comes: one mark for each win, none on another, each streak in one piece, and every tie counted', () => {
    fc.assert(fc.property(fc.array(fc.constantFrom('P', 'B', 'T'), { maxLength: 110 }), (s) => {
      const text = s.join('');
      const { cells, ties } = bigRoad(list(text));
      const wins = text.replaceAll('T', '');
      expect(cells.map((c) => (c.winner === 'player' ? 'P' : 'B')).join('')).toBe(wins);
      expect(new Set(cells.map((c) => `${c.column}/${c.row}`)).size).toBe(cells.length);
      expect(ties + cells.reduce((a, c) => a + c.ties, 0)).toBe(text.length - wins.length);
      let top = -1;
      cells.forEach((c, i) => {
        expect(c.row).toBeLessThan(ROWS);
        const before = cells[i - 1];
        if (!before || before.winner !== c.winner) { expect(c.row).toBe(0); expect(c.column).toBeGreaterThan(top); top = c.column; } else expect([[c.column, c.row - 1], [c.column - 1, c.row]]).toContainEqual([before.column, before.row]);
      });
    }), { numRuns: 500, seed: 7 });
  });
});

it('counts what came out', () => expect(countOf([...list('PPBT'), { winner: 'banker', playerPair: true, bankerPair: true }])).toEqual({ player: 2, banker: 2, tie: 1, playerPair: 1, bankerPair: 1 }));

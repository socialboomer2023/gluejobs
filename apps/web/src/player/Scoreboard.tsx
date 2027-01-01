import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { BET_LABELS } from './baccaratModel';
import { ROWS, beadPlate, bigRoad, countOf, type Bead, type Result } from './baccaratRoads';

const spoken = (r: Result): string => `${r.winner}${r.playerPair ? ' with player pair' : ''}${r.bankerPair ? ' with banker pair' : ''}`;
const Pairs = ({ playerPair, bankerPair }: Result) => <>{playerPair && <i className="pair player" />}{bankerPair && <i className="pair banker" />}</>;
/** A grid that shows its newest end. For screen readers it is one picture with its content in words. */
function Road({ name, label, columns, children }: { name: string; label: string; columns: number; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (ref.current) ref.current.scrollLeft = ref.current.scrollWidth; }, [columns]);
  return <div ref={ref} className={`road ${name}`} role="img" aria-label={label} tabIndex={0} data-testid={name}><div className="road-grid" aria-hidden="true">{children}</div></div>;
}
const at = ({ column, row }: Pick<Bead, 'column' | 'row'>) => ({ gridColumn: column + 1, gridRow: row + 1 });

/** Bead plate and big road of the shoe in use, drawn from results that everybody has seen. */
export function Scoreboard({ results }: { results: readonly Result[] }) {
  const n = countOf(results);
  const beads = beadPlate(results);
  const { cells, ties } = bigRoad(results);
  const words = results.length === 0 ? 'no results yet' : results.map(spoken).join(', ');
  return (
    <section className="card scoreboard" aria-labelledby="scoreboard">
      <h2 id="scoreboard">This shoe</h2>
      <p data-testid="score">{(['player', 'banker', 'tie'] as const).map((w) => <span key={w} className={`score ${w}`}>{BET_LABELS[w]} <strong>{n[w]}</strong></span>)}<span className="score">Pairs <strong>{n.playerPair + n.bankerPair}</strong></span></p>
      <div className="roads">
        <Road name="bead-plate" label={`Bead plate, oldest first: ${words}`} columns={Math.ceil(beads.length / ROWS)}>
          {beads.map((b, i) => <span key={i} className={`bead ${b.winner}`} style={at(b)}>{b.winner[0]!.toUpperCase()}<Pairs {...b} /></span>)}
        </Road>
        <Road name="big-road" label={`Big road: ${cells.length} wins in ${new Set(cells.filter((c) => c.row === 0).map((c) => c.column)).size} streaks${ties > 0 ? `, ${ties} ties before them` : ''}`} columns={Math.max(0, ...cells.map((c) => c.column + 1))}>
          {cells.map((c, i) => <span key={i} className={`mark ${c.winner}`} style={at(c)}>{c.ties > 0 && <b>{c.ties}</b>}<Pairs {...c} /></span>)}
        </Road>
      </div>
      <p className="hint">Every round is dealt from a shuffled shoe. What came before says nothing about what comes next.</p>
    </section>
  );
}

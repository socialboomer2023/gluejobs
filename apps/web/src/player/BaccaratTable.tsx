import { BET_LABELS, type Side } from './baccaratModel';
import type { Beat, ShownHand } from './baccaratShow';
import { DealerFigure } from './DealerFigure';
import { Card, Stack } from './TableParts';

/** A place for bets. Amounts are texts, for the page knows the currency. */
export interface Area {
  type: string;
  pays: string;
  /** Put down, and not sent yet. */
  staged: string | null;
  placed: string | null;
  /** What came back for the placed stakes, compared with them. Null: not known, or not seen yet. */
  end: 'won' | 'returned' | 'lost' | null;
}
export interface BaccaratTableProps {
  beat: Beat;
  /** Whether cards and chips move to their places. */
  moving: boolean;
  /** Nothing is left to be seen. */
  caughtUp: boolean;
  areas: readonly Area[];
  /** Null: no bets are taken now. */
  onBet: ((type: string) => void) | null;
}

function Hand({ side, hand, beat, moving }: { side: Side; hand: ShownHand | undefined; beat: Beat; moving: boolean }) {
  const result = beat.table?.result;
  const f = beat.flying;
  return (
    <section className={`punto ${side} ${result?.winner === side ? 'won' : ''}`} aria-label={`${BET_LABELS[side]} hand`} data-testid={`hand-${side}`}>
      <h2>{BET_LABELS[side]} {hand && hand.total !== null && <span className="total">{hand.total}</span>}</h2>
      <ul className="cards" aria-label={`Cards of the ${side}`}>{hand?.cards.map((c, i) => <Card key={i} card={c} moving={moving} arriving={moving && f?.side === side && f.index === i ? beat.ms : null} />)}</ul>
      {result?.winner === side && <span className="result win">Wins</span>}
    </section>
  );
}

/** The chips on a place: more of them after a win, none any more after a loss. */
function Chips({ area, beat, moving, caughtUp }: { area: Area; beat: Beat; moving: boolean; caughtUp: boolean }) {
  if (area.placed === null) return null;
  const ms = beat.paying && moving ? beat.ms : null;
  const end = beat.paying || caughtUp ? area.end : null;
  if (end === 'lost') return ms === null ? null : <Stack key="lost" kind="lost" ms={ms} />;
  return <><Stack key="stake" kind="stake" />{end === 'won' && <Stack key="won" kind="won" ms={ms} />}</>;
}

/** The dealer, both hands and the places for bets. Shows what the server has told, one beat after the other, and decides nothing. */
export function BaccaratTable({ beat, moving, caughtUp, areas, onBet }: BaccaratTableProps) {
  const { table } = beat;
  const burn = table?.burn;
  return (
    <div className={`felt baccarat ${moving ? 'moving' : 'still'}`}>
      <section className="dealer" aria-label="Dealer" data-testid="dealer">
        <p className="bubble" role="status" aria-label="The dealer says" data-testid="dealer-says">{beat.say}</p>
        <DealerFigure pose={beat.pose} />
        {burn && <div className="burn" data-testid="burn"><ul className="cards" aria-label="Burn card"><Card card={burn.card} moving={moving} arriving={moving && beat.flying?.side === 'burn' ? beat.ms : null} /></ul>{burn.card !== null && <span>{`and ${burn.count} face down, laid aside`}</span>}</div>}
      </section>
      <div className="punto-hands">{(['player', 'banker'] as const).map((side) => <Hand key={side} side={side} hand={table?.[side]} beat={beat} moving={moving} />)}</div>
      {table?.result?.winner === 'tie' && <p className="tie-said"><span className="result win">Tie</span></p>}
      <div className="areas" role="group" aria-label="Places for bets">
        {areas.map((a) => (
          <button
            key={a.type} type="button" className={`area ${a.type} ${table?.result?.winner === a.type || ((beat.paying || caughtUp) && a.end === 'won') ? 'won' : ''}`} data-spot={a.type} disabled={!onBet} onClick={() => onBet?.(a.type)}
            aria-label={[`${BET_LABELS[a.type]}, pays ${a.pays}`, ...(a.staged ? [`${a.staged} to be placed`] : []), ...(a.placed ? [`${a.placed} placed`] : [])].join(', ')}
          >
            <span className="name">{BET_LABELS[a.type]}</span>
            <span className="odds">{a.pays}</span>
            <span className="amounts"><Chips area={a} beat={beat} moving={moving} caughtUp={caughtUp} />{a.placed && <span className="placed">{a.placed}</span>}{a.staged && <span className="staged">+{a.staged}</span>}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

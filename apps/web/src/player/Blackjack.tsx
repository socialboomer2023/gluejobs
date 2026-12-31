import { useLayoutEffect, useRef, type RefObject } from 'react';
import type { HandResult, HandView } from '@gp/contracts';
import { moneyText } from '../shared/money';
import { Button } from '../shared/ui';
import { ACTIONS, RESULTS, cardText, totalText, type OwnSeat } from './blackjackModel';
import { DealerFigure } from './DealerFigure';
import { rest, tableOf, type Beat, type ShownCard, type ShownHand } from './tableShow';

/** The way that something takes over the table, from the shoe or to the tray. Browsers without this simply show it in its place. */
function useWay(place: 'shoe' | 'tray', ms: number | null, back = false) {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    const from = el?.closest('.felt')?.querySelector(`[data-place="${place}"]`)?.getBoundingClientRect();
    if (ms === null || !el?.animate || !from) return;
    const to = el.getBoundingClientRect();
    const away = { transform: `translate(${from.x + from.width / 2 - to.x - to.width / 2}px, ${from.y + from.height / 2 - to.y - to.height / 2}px) rotate(-24deg) scale(.6)` };
    const way = el.animate(back ? [{ transform: 'none' }, { ...away, opacity: 0 }] : [away, { transform: 'none' }], { duration: ms, easing: 'cubic-bezier(.2,.7,.3,1)', fill: back ? 'forwards' : 'none' });
    return () => way.cancel();
  }, [place, ms, back]);
  return ref;
}

/** Null: face down. Then the page does not say which card it is, for it does not know. `arriving`: on its way from the shoe, for so many ms. */
export function Card({ card, arriving = null, moving = false }: { card: ShownCard; arriving?: number | null; moving?: boolean }) {
  const ref = useWay('shoe', arriving) as RefObject<HTMLLIElement | null>;
  const wasDown = useRef(card === null);
  useLayoutEffect(() => {
    if (wasDown.current && card !== null && moving) ref.current?.animate?.([{ transform: 'rotateY(90deg)' }, { transform: 'none' }], { duration: 200, easing: 'ease-out' });
    wasDown.current = card === null;
  }, [card, moving, ref]);
  if (card === null) return <li ref={ref} className="playing-card back" role="img" aria-label="a card face down" />;
  const { rank, sign, name, red } = cardText(card);
  return <li ref={ref} className={`playing-card ${red ? 'red' : ''}`} role="img" aria-label={name}><span aria-hidden="true">{rank}</span><span aria-hidden="true">{sign}</span></li>;
}
const Cards = ({ label, cards, beat, moving, at, hand = 0 }: { label: string; cards: readonly ShownCard[]; beat: Beat; moving: boolean; at: number | 'dealer'; hand?: number }) => {
  const f = beat.flying;
  return <ul className="cards" aria-label={label}>{cards.map((c, i) => <Card key={i} card={c} moving={moving} arriving={moving && f?.seat === at && f.hand === hand && f.index === i ? beat.ms : null} />)}</ul>;
};

/** Chips as a picture. Whose they are and how much, the words beside them say. */
function Stack({ kind, count = 1, ms = null }: { kind: 'stake' | 'won' | 'lost'; count?: number; ms?: number | null }) {
  const ref = useWay('tray', kind === 'stake' ? null : ms, kind === 'lost') as RefObject<HTMLSpanElement | null>;
  return <span ref={ref} className={`stack ${kind}`} aria-hidden="true">{Array.from({ length: count }, (_, i) => <span key={i} className="disc" />)}</span>;
}
const WON: readonly (HandResult | null)[] = ['win', 'blackjack', 'charlie'];
const LOST: readonly (HandResult | null)[] = ['lose', 'bust'];
/** What lies on a hand: a second pile after a double, more after a win, nothing any more after a loss. */
function Chips({ hand, beat, moving }: { hand: ShownHand; beat: Beat; moving: boolean }) {
  const count = hand.doubled ? 2 : 1;
  const ms = beat.paying && moving ? beat.ms : null;
  if (LOST.includes(hand.result)) return ms === null ? null : <Stack key="lost" kind="lost" count={count} ms={ms} />;
  return <><Stack key="stake" kind="stake" count={count} />{WON.includes(hand.result) && <Stack key="won" kind="won" count={count} ms={ms} />}</>;
}

export interface TableProps {
  seats: number;
  hand: HandView | null;
  /** What is seen of it now. Without: all of it. */
  beat?: Beat;
  /** Whether cards and chips move to their places. */
  moving?: boolean;
  taken: readonly number[];
  own: readonly OwnSeat[];
  /** A table for this player only: every seat is theirs, also before the page has heard of the stake. */
  alone?: boolean;
  exponent: number;
  /** Seconds that a seat has left to decide. */
  left: (decideBy: string | null) => number;
  /** Null: no bets are taken now. */
  onSit: ((seat: number) => void) | null;
  /** What sitting down costs. */
  stake: string;
}

/**
 * The dealer and all seats. Shows what the server says and decides nothing. Cards come with the beat; who may sit down, who has to decide
 * and for how long comes from the hand itself, however far the cards are.
 */
export function HandTable({ seats, hand, beat: seen, moving = false, taken, own, alone = false, exponent, left, onSit, stake }: TableProps) {
  const beat: Beat = seen ?? (hand ? { pose: 'waiting', say: '', ms: 0, table: tableOf(hand) } : rest(null, []));
  const dealer = beat.table?.dealer;
  return (
    <div className={`felt ${moving ? 'moving' : 'still'}`}>
      <section className="dealer" aria-label="Dealer" data-testid="dealer">
        <p className="bubble" role="status" aria-label="The dealer says" data-testid="dealer-says">{beat.say}</p>
        <DealerFigure pose={beat.pose} />
        <h2>Dealer {dealer && dealer.total > 0 && <span className="total">{dealer.blackjack ? 'Blackjack' : totalText(dealer)}</span>}</h2>
        <Cards label="Cards of the dealer" cards={dealer?.cards ?? []} beat={beat} moving={moving} at="dealer" />
      </section>
      <ol className={`seats of-${seats}`} aria-label="Seats">
        {Array.from({ length: seats }, (_, seat) => {
          const mine = own.find((s) => s.seat === seat);
          const now = hand?.seats.find((x) => x.seat === seat);
          const s = beat.table?.seats.find((x) => x.seat === seat);
          const wait = now?.decideBy ? left(now.decideBy) : null;
          const inPlay = mine !== undefined || taken.includes(seat);
          return (
            <li key={seat} className={`seat ${mine ? 'mine' : ''} ${wait !== null ? 'deciding' : ''}`} data-testid={`seat-${seat}`}>
              <h3>{mine || alone ? 'You' : `Seat ${seat + 1}`}{wait !== null && <span className="clock"> {wait} s</span>}</h3>
              {s ? s.hands.map((h, i) => (
                <div key={i} className={`hand ${now?.active === i ? 'active' : ''}`} aria-current={now?.active === i || undefined}>
                  <Cards label={`Cards of ${mine || alone ? 'you' : `seat ${seat + 1}`}${s.hands.length > 1 ? `, hand ${i + 1}` : ''}`} cards={h.cards} beat={beat} moving={moving} at={seat} hand={i} />
                  <Chips hand={h} beat={beat} moving={moving} />
                  {h.total > 0 && <span className="total">{h.state === 'blackjack' ? 'Blackjack' : totalText(h)}{h.doubled && ' doubled'}</span>}
                  {h.result && <span className={`result ${h.result}`}>{RESULTS[h.result]}</span>}
                </div>
              )) : alone && !inPlay ? <p className="hint">Your cards come here</p> : !hand && !inPlay
                ? <Button disabled={!onSit} onClick={() => onSit?.(seat)}>Bet {stake} here</Button>
                : <p className="hint">{inPlay ? <><Stack kind="stake" /> In play</> : 'Empty'}</p>}
              {mine && <p className="hint">{mine.stakes.map((b) => moneyText(b.amount, exponent, mine.currency)).join(' + ')}</p>}
              {s?.insured && <p className="hint"><Stack kind="stake" /> Insured</p>}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

export interface ActionsProps { seat: OwnSeat; several: boolean; /** The cards that it is about, in words: they may still be on their way. */ about?: string; exponent: number; seconds: number; busy: boolean; onAct: (action: string) => void }
/** Only what the server allows now. */
export function Actions({ seat, several, about, exponent, seconds, busy, onAct }: ActionsProps) {
  const insurance = seat.legal.some((a) => a.action === 'insurance');
  return (
    <section className="card decide" aria-label="Your decision">
      <p><strong>{insurance ? 'The dealer shows an ace. Insurance?' : 'Your turn'}{several && ` (seat ${seat.seat + 1})`}</strong> <span data-testid="time-left">{seconds} s</span>{about && <span className="about"> {about}</span>}</p>
      <div className="actions">
        {seat.legal.map((a) => (
          <Button key={a.action} kind={a.action === 'hit' || a.action === 'no_insurance' ? 'primary' : 'plain'} busy={busy} onClick={() => onAct(a.action)}>
            {ACTIONS[a.action] ?? a.action}{a.stake !== null && `: ${moneyText(a.stake, exponent, seat.currency)}`}
          </Button>
        ))}
      </div>
    </section>
  );
}

import type { HandView } from '@gp/contracts';
import { moneyText } from '../shared/money';
import { Button } from '../shared/ui';
import { ACTIONS, RESULTS, cardText, totalText, type OwnSeat } from './blackjackModel';

export function Card({ card }: { card: string }) {
  const { rank, sign, name, red } = cardText(card);
  return <li className={`playing-card ${red ? 'red' : ''}`} role="img" aria-label={name}><span aria-hidden="true">{rank}</span><span aria-hidden="true">{sign}</span></li>;
}
const Cards = ({ label, cards, hidden = 0 }: { label: string; cards: readonly string[]; hidden?: number }) => (
  <ul className="cards" aria-label={label}>
    {cards.map((c, i) => <Card key={i} card={c} />)}
    {Array.from({ length: hidden }, (_, i) => <li key={`h${i}`} className="playing-card back" role="img" aria-label="a card face down" />)}
  </ul>
);

export interface TableProps {
  seats: number;
  hand: HandView | null;
  taken: readonly number[];
  own: readonly OwnSeat[];
  exponent: number;
  /** Seconds that a seat has left to decide. */
  left: (decideBy: string | null) => number;
  /** Null: no bets are taken now. */
  onSit: ((seat: number) => void) | null;
  /** What sitting down costs. */
  stake: string;
}

/** The dealer and all seats. Shows what the server says and decides nothing. */
export function HandTable({ seats, hand, taken, own, exponent, left, onSit, stake }: TableProps) {
  const dealer = hand?.dealer;
  return (
    <div className="felt">
      <section className="dealer" aria-label="Dealer" data-testid="dealer">
        <h2>Dealer {dealer && dealer.cards.length > 0 && <span className="total">{dealer.blackjack ? 'Blackjack' : totalText(dealer)}</span>}</h2>
        {dealer ? <Cards label="Cards of the dealer" cards={dealer.cards} hidden={dealer.hidden} /> : <p className="hint">The cards come after the bets.</p>}
      </section>
      <ol className="seats" aria-label="Seats">
        {Array.from({ length: seats }, (_, seat) => {
          const mine = own.find((s) => s.seat === seat);
          const s = hand?.seats.find((x) => x.seat === seat);
          const wait = s?.decideBy ? left(s.decideBy) : null;
          return (
            <li key={seat} className={`seat ${mine ? 'mine' : ''} ${wait !== null ? 'deciding' : ''}`} data-testid={`seat-${seat}`}>
              <h3>{mine ? 'You' : `Seat ${seat + 1}`}{wait !== null && <span className="clock"> {wait} s</span>}</h3>
              {s ? s.hands.map((h, i) => (
                <div key={i} className={`hand ${s.active === i ? 'active' : ''}`} aria-current={s.active === i || undefined}>
                  <Cards label={`Cards of ${mine ? 'you' : `seat ${seat + 1}`}${s.hands.length > 1 ? `, hand ${i + 1}` : ''}`} cards={h.cards} />
                  <span className="total">{h.state === 'blackjack' ? 'Blackjack' : totalText(h)}{h.doubled && ' doubled'}</span>
                  {h.result && <span className={`result ${h.result}`}>{RESULTS[h.result]}</span>}
                </div>
              )) : !hand && !taken.includes(seat) && !mine
                ? <Button disabled={!onSit} onClick={() => onSit?.(seat)}>Bet {stake} here</Button>
                : <p className="hint">{mine || taken.includes(seat) ? 'In play' : 'Empty'}</p>}
              {mine && <p className="hint">{mine.stakes.map((b) => moneyText(b.amount, exponent, mine.currency)).join(' + ')}</p>}
              {s?.insured && <p className="hint">Insured</p>}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

export interface ActionsProps { seat: OwnSeat; several: boolean; exponent: number; seconds: number; busy: boolean; onAct: (action: string) => void }
/** Only what the server allows now. */
export function Actions({ seat, several, exponent, seconds, busy, onAct }: ActionsProps) {
  const insurance = seat.legal.some((a) => a.action === 'insurance');
  return (
    <section className="card decide" aria-label="Your decision">
      <p><strong>{insurance ? 'The dealer shows an ace. Insurance?' : 'Your turn'}{several && ` (seat ${seat.seat + 1})`}</strong> <span data-testid="time-left">{seconds} s</span></p>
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

import { useLayoutEffect, useRef, type RefObject } from 'react';
import type { ShownCard } from './beats';
import { cardText } from './blackjackModel';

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
/** Chips as a picture. Whose they are and how much, the words beside them say. */
export function Stack({ kind, count = 1, ms = null }: { kind: 'stake' | 'won' | 'lost'; count?: number; ms?: number | null }) {
  const ref = useWay('tray', kind === 'stake' ? null : ms, kind === 'lost') as RefObject<HTMLSpanElement | null>;
  return <span ref={ref} className={`stack ${kind}`} aria-hidden="true">{Array.from({ length: count }, (_, i) => <span key={i} className="disc" />)}</span>;
}

import { useEffect, useState, type CSSProperties } from 'react';
import { COLUMN_SPOTS, DOZEN_SPOTS, EVEN_SPOTS, INSIDE_SPOTS, colorOf, type Spot } from './roulette';

export interface GridProps {
  disabled: boolean;
  /** Chips that lie there and have not been sent. */
  staged: (spot: string) => bigint;
  placed: (spot: string) => bigint;
  result: number | null;
  text: (minor: bigint) => string;
  onBet: (spot: string) => void;
}

const WIDE = '(min-width: 760px)';
/** The table lies on wide screens and stands on narrow ones, where its numbers would be too small to hit otherwise. */
export function useWide(): boolean {
  const [wide, set] = useState(() => typeof matchMedia === 'function' && matchMedia(WIDE).matches);
  useEffect(() => { if (typeof matchMedia !== 'function') return; const m = matchMedia(WIDE); const changed = () => set(m.matches); m.addEventListener('change', changed); return () => m.removeEventListener('change', changed); }, []);
  return wide;
}
/** In parts of the field: zero is one row of thirteen. */
const place = ({ x, y }: { x: number; y: number }, wide: boolean): CSSProperties => (wide ? { left: `${((y + 1) / 13) * 100}%`, top: `${((3 - x) / 3) * 100}%` } : { left: `${(x / 3) * 100}%`, top: `${((y + 1) / 13) * 100}%` });

export function BettingGrid(p: GridProps) {
  const wide = useWide();
  const chip = (key: string) => {
    const [mine, sent] = [p.staged(key), p.placed(key)];
    if (mine === 0n && sent === 0n) return null;
    return <span className={`on-table ${mine > 0n ? 'staged' : 'sent'}`} aria-hidden="true">{p.text(mine + sent)}</span>;
  };
  const label = (s: Spot) => { const n = p.staged(s.key) + p.placed(s.key); return n > 0n ? `${s.label}. Your stake: ${p.text(n)}` : s.label; };
  const button = (s: Spot, className: string, text?: string, style?: CSSProperties) => (
    <button key={s.key} type="button" className={className} style={style} data-spot={s.key} aria-label={label(s)} title={s.label} aria-disabled={p.disabled || undefined} onClick={() => { if (!p.disabled) p.onBet(s.key); }}>{text}{chip(s.key)}</button>
  );
  const numbers = INSIDE_SPOTS.filter((s) => s.selection.type === 'straight');
  const lines = INSIDE_SPOTS.filter((s) => s.selection.type !== 'straight');
  return (
    <div className={`grid ${wide ? 'wide' : 'tall'} ${p.disabled ? 'closed' : ''}`} role="group" aria-label="Betting table">
      <div className="field-of-numbers">
        {numbers.map((s) => {
          const n = s.selection.numbers![0]!;
          const at = place(s.at!, wide);
          const zero = n === 0;
          return button(s, `cell ${colorOf(n)} ${p.result === n ? 'hit' : ''}`, String(n), { ...at, width: wide ? `${100 / 13}%` : zero ? '100%' : `${100 / 3}%`, height: wide ? (zero ? '100%' : `${100 / 3}%`) : `${100 / 13}%` });
        })}
        {lines.map((s) => button(s, 'line', undefined, place(s.at!, wide)))}
      </div>
      <div className="columns-of-numbers">{(wide ? [...COLUMN_SPOTS].reverse() : COLUMN_SPOTS).map((s) => button(s, 'outside', '2 to 1'))}</div>
      <div className="dozens">{DOZEN_SPOTS.map((s) => button(s, 'outside', s.label.replace(/, pays.*/, '')))}</div>
      <div className="evens">{EVEN_SPOTS.map((s) => button(s, `outside ${s.key === 'red' ? 'red' : s.key === 'black' ? 'black' : ''}`, s.label.replace(/, pays.*/, '').replace(' to ', '–')))}</div>
    </div>
  );
}

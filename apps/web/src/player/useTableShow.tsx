import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '../shared/ui';
import type { Round } from './blackjackModel';
import { LIMIT_MS, URGENT_MS, next, type BaseBeat, type Show } from './beats';
import { START, follow, rest, type Beat } from './tableShow';
import { TableSounds } from './tableSounds';

/** A choice that this browser remembers. Where nothing may be kept it holds until the page is left. */
function useStored(key: string): [boolean, (on: boolean) => void] {
  const [on, set] = useState(() => { try { return localStorage.getItem(key) === 'on'; } catch { return false; } });
  return [on, useCallback((v: boolean) => { set(v); try { localStorage.setItem(key, v ? 'on' : 'off'); } catch { /* not kept */ } }, [key])];
}
const REDUCED = '(prefers-reduced-motion: reduce)';
function useReducedMotion(): boolean {
  const [on, set] = useState(() => globalThis.matchMedia?.(REDUCED).matches ?? false);
  useEffect(() => {
    const query = globalThis.matchMedia?.(REDUCED);
    const changed = () => set(query!.matches);
    query?.addEventListener('change', changed);
    return () => query?.removeEventListener('change', changed);
  }, []);
  return on;
}
/** Whoever does not look misses nothing: nothing is kept for later. */
function useHidden(): boolean {
  const [on, set] = useState(() => document.hidden);
  useEffect(() => { const changed = () => set(document.hidden); document.addEventListener('visibilitychange', changed); return () => document.removeEventListener('visibilitychange', changed); }, []);
  return on;
}

export interface Switches { still: boolean; sound: boolean; setStill: (on: boolean) => void; setSound: (on: boolean) => void }
export function useSwitches(): Switches {
  const [still, setStill] = useStored('gp-skip-animation');
  const [sound, setSound] = useStored('gp-table-sound');
  return { still, sound, setStill, setSound };
}
export const TableSwitches = ({ still, sound, setStill, setSound }: Switches) => (
  <div className="table-switches" role="group" aria-label="How the table is shown">
    <Button aria-pressed={still} onClick={() => setStill(!still)}>Skip animation</Button>
    <Button aria-pressed={sound} onClick={() => setSound(!sound)}>Sound</Button>
  </div>
);

/** What a game makes of the reports about its rounds. */
export interface Script<R, B extends BaseBeat> {
  start: Show<R, B>;
  follow: (show: Show<R, B>, round: R | null, o: { instant: boolean; limit: number }) => Show<R, B>;
  /** The table with nothing left to move. */
  rest: (round: R | null) => B;
}
/** Plays what the reports about the round say. `caughtUp`: nothing is left to be seen. `urgent`: this player has to decide, hurry. */
export function useShow<R, B extends BaseBeat>(round: R | null, script: Script<R, B>, { urgent = false, still, sound }: { urgent?: boolean; still: boolean; sound: boolean }): { beat: B; moving: boolean; caughtUp: boolean } {
  const reduced = useReducedMotion();
  const hidden = useHidden();
  const instant = still || reduced || hidden;
  const [show, setShow] = useState(script.start);
  const [taken, setTaken] = useState<{ round: R | null; instant: boolean; urgent: boolean }>({ round: null, instant, urgent });
  // While rendering, so that the page never shows a new round with the cards of the old one.
  if (taken.round !== round || taken.instant !== instant || taken.urgent !== urgent) {
    setTaken({ round, instant, urgent });
    setShow((s) => script.follow(s, round, { instant, limit: urgent ? URGENT_MS : LIMIT_MS }));
  }
  const caughtUp = show.queue.length === 0;
  const { now } = show;
  useEffect(() => {
    if (caughtUp) return;
    const timer = setTimeout(() => setShow(next), now.ms);
    return () => clearTimeout(timer);
  }, [now, caughtUp]);

  const sounds = useRef<TableSounds>(undefined);
  useEffect(() => () => { sounds.current?.close(); sounds.current = undefined; }, []);
  useEffect(() => {
    if (!sound || instant || now.ms === 0) return;
    const what = now.sound ?? (now.pose === 'shuffling' ? 'shuffle' : now.paying ? 'chips' : now.flying || now.pose === 'playing' ? 'card' : null);
    if (what) (sounds.current ??= new TableSounds()).play(what);
  }, [now, sound, instant]);

  // At rest it is worded anew: which seats are the own ones can be known later than the cards.
  return { beat: caughtUp ? script.rest(show.round) : now, moving: !instant, caughtUp };
}

export interface ShowOptions { solo: boolean; own: readonly number[]; urgent: boolean; still: boolean; sound: boolean }
/** For blackjack. */
export const useTableShow = (round: Round | null, { solo, own, ...o }: ShowOptions): { beat: Beat; moving: boolean; caughtUp: boolean } =>
  useShow<Round, Beat>(round, { start: START, follow: (s, r, x) => follow(s, r, { ...x, solo, own }), rest: (r) => rest(r, own) }, o);

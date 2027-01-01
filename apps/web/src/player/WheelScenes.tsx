import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { KIND_LABELS, KIND_SHORT, angleOf, cellCount, puckPath, segmentPath, type Kind, type Place, type WheelRules } from './wheelModel';
import { FLAPPERS, type BonusScene, type Scene } from './wheelShow';

/**
 * Turns something round, without an end or until `angle`. Where it stops is told to the browser only when it begins to slow down, as the end of
 * that motion; words and marks follow when it has stopped. Without motion, or in a browser without it, it is simply turned to its place.
 */
function useTurning(motion: 'free' | 'slowing' | null, angle: number | null, ms: number, moving: boolean) {
  const ref = useRef<SVGGElement>(null);
  const kept = useRef(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const now = (): number => { const m = /matrix\(([^)]+)\)/.exec(getComputedStyle(el).transform)?.[1]?.split(',').map(Number); return m ? (Math.atan2(m[1]!, m[0]!) * 180) / Math.PI : kept.current; };
    const turned = (a: number) => ({ transform: `rotate(${a}deg)` });
    const from = now();
    el.getAnimations?.().forEach((a) => a.cancel());
    if (motion === 'free') {
      el.style.transform = turned(from).transform;
      if (moving) el.animate?.([turned(from), turned(from + 360)], { duration: 1_500, iterations: Infinity });
      return;
    }
    if (angle === null) { el.style.transform = turned((kept.current = from)).transform; return; }
    kept.current = angle;
    if (motion === 'slowing' && moving && el.animate) {
      const way = (((angle - from) % 360) + 360) % 360;
      // The place itself is not written down before the end: `fill` holds it until then.
      el.animate([turned(from), turned(from + way + 720)], { duration: ms, easing: 'cubic-bezier(.2,.55,.25,1)', fill: 'forwards' });
      return;
    }
    el.style.transform = turned(angle).transform;
  }, [motion, angle, ms, moving]);
  return ref;
}

const Marks = ({ n, r }: { n: number; r: number }) => <>{Array.from({ length: n }, (_, i) => { const a = (i / n) * 2 * Math.PI; return <circle key={i} cx={(r * Math.sin(a)).toFixed(2)} cy={(-r * Math.cos(a)).toFixed(2)} r="1.7" fill="#fff4cf" />; })}</>;

/** The big wheel. The segments and their order are those of the configuration. */
export function Wheel({ segments, scene, ms, moving }: { segments: readonly Kind[]; scene: Scene['wheel']; ms: number; moving: boolean }) {
  const n = segments.length;
  const ref = useTurning(scene.motion, scene.index === null ? null : angleOf(scene.index, n), ms, moving);
  const face = useMemo(() => segments.map((k, i) => (
    <g key={i} className={`segment ${k}`}>
      <path d={segmentPath(i, n, 52, 146)} />
      <text transform={`rotate(${-angleOf(i, n)}) translate(0 -131) rotate(90)`} dominantBaseline="central">{KIND_SHORT[k]}</text>
    </g>
  )), [segments, n]);
  return (
    <svg className="wheel" viewBox="-160 -168 320 330" aria-hidden="true" focusable="false" data-testid="wheel" data-motion={scene.motion ?? 'none'} data-stopped={scene.stopped && scene.index !== null ? segments[scene.index] : undefined}>
      <circle r="157" fill="#3b1f5c" /><circle r="150" fill="#f0c75e" />
      <g ref={ref} className="turning">{face}<Marks n={n} r={148.5} /></g>
      <circle r="50" fill="#3b1f5c" stroke="#f0c75e" strokeWidth="4" /><path d="M0 -30L8 -9L30 -9L12 5L19 27L0 13L-19 27L-12 5L-30 -9L-8 -9Z" fill="#f0c75e" />
      <path className="pointer" d="M-11 -166H11L0 -136Z" fill="#e4572e" stroke="#fff" strokeWidth="2" />
    </svg>
  );
}

/** Above the wheel: which kind is multiplied in this round, and by how much. */
export function TopSlot({ slot, hit }: { slot: Scene['topSlot']; hit: boolean }) {
  const turning = slot === 'turning';
  const shown = turning ? null : slot;
  return (
    <div className={`top-slot ${turning ? 'turning' : ''} ${hit ? 'hit' : ''}`} role="group" aria-label="Top slot" data-testid="top-slot">
      <span className="reel">{turning ? <span aria-hidden="true">?</span> : shown ? shown.segment ? KIND_LABELS[shown.segment] : 'No match' : <span aria-hidden="true">–</span>}</span>
      <span className="reel">{turning ? <span aria-hidden="true">?</span> : shown ? `${shown.multiplier} ×` : <span aria-hidden="true">–</span>}</span>
    </div>
  );
}

type Of<T extends BonusScene['type']> = Extract<BonusScene, { type: T }>;

function Coin({ s, moving }: { s: Of<'coin_flip'>; moving: boolean }) {
  const side = s.side;
  return (
    <div className="coin-scene">
      {(['red', 'blue'] as const).map((c) => <p key={c} className={`coin-side ${c} ${side === c ? 'chosen' : ''}`} data-testid={`coin-${c}`}><span>{c === 'red' ? 'Red' : 'Blue'}</span><strong>{s[c] === null ? '?' : `${s[c]} ×`}</strong></p>)}
      <svg className={`coin ${s.turning && moving ? 'in-the-air' : ''} ${side ?? ''}`} viewBox="-50 -50 100 100" aria-hidden="true"><circle r="46" className="rim" /><circle r="37" className="face" /><path d="M0 -24L6 -7L24 -7L10 4L15 22L0 11L-15 22L-10 4L-24 -7L-6 -7Z" fill="#fff" opacity={s.turning || side === null ? 0.25 : 0.9} /></svg>
    </div>
  );
}

const SIGNS = ['M0 -9L9 7H-9Z', 'M-8 -8H8V8H-8Z', 'M0 -10L10 0L0 10L-10 0Z', 'M0 -9A9 9 0 1 0 .01 -9Z', 'M-3 -9H3V-3H9V3H3V9H-3V3H-9V-3H-3Z', 'M-9 -5L0 -9L9 -5L6 8H-6Z'];
/** What a player points at stays in this browser. Nothing is sent, and it changes nothing: the page says so. */
function Hunt({ s, cells }: { s: Of<'target_hunt'>; cells: number }) {
  const [pick, setPick] = useState<number | null>(null);
  return (
    <div className="hunt-scene">
      <p className="hint" id="hunt-note">{s.picking ? 'Point at a target, just for fun. One target is drawn for everybody, and your choice changes nothing.' : pick === null ? 'One target counts for everybody.' : `You pointed at target ${pick + 1}. One target counts for everybody.`}</p>
      <div className="hunt-grid" role="group" aria-label="Targets" aria-describedby="hunt-note">
        {Array.from({ length: cells }, (_, i) => (
          <button key={i} type="button" className={`target ${s.target === i ? 'drawn' : ''} ${pick === i ? 'picked' : ''} ${s.grid ? 'open' : ''}`} disabled={!s.picking} aria-pressed={pick === i} onClick={() => setPick(i)}
            aria-label={`Target ${i + 1}${s.grid ? `, ${s.grid[i]}` : ''}${s.target === i ? ', drawn' : ''}`}>
            {s.grid ? s.grid[i] : <svg viewBox="-12 -12 24 24" aria-hidden="true"><path d={SIGNS[(i * 5 + Math.floor(i / 8)) % SIGNS.length]} /></svg>}
          </button>
        ))}
      </div>
    </div>
  );
}

const ROWS = 9;
const placeText = (p: Place, factor: number): string => (typeof p === 'number' ? String(p * factor) : p === 'double' ? '2×' : '3×');
function Puck({ s, ms, moving, waiting }: { s: Of<'pachinko'>; ms: number; moving: boolean; waiting: readonly Place[] }) {
  const puck = useRef<SVGCircleElement>(null);
  const n = waiting.length;
  const w = 320 / n;
  const at = s.landed;
  useLayoutEffect(() => {
    const el = puck.current;
    el?.getAnimations?.().forEach((a) => a.cancel());
    if (!el?.animate || s.falling === null || !moving) return;
    const way = puckPath(s.falling, n, ROWS, s.drop);
    el.animate(way.map((x, i) => ({ transform: `translate(${(x * w).toFixed(1)}px, ${(i / (way.length - 1)) * 176 + 6}px)`, easing: 'cubic-bezier(.5,0,.9,.6)' })), { duration: ms, fill: 'forwards' });
  }, [s.falling, s.drop, ms, moving, n, w]);
  return (
    <svg className="puck-scene" viewBox="0 0 320 222" role="img" aria-label={s.slots ? `Slots: ${s.slots.map((p) => placeText(p, s.factor)).join(', ')}` : 'The slots are not mixed yet'}>
      <rect width="320" height="222" rx="10" fill="#241436" />
      {Array.from({ length: ROWS - 1 }, (_, r) => Array.from({ length: r % 2 ? n - 1 : n }, (_, i) => <circle key={`${r}-${i}`} cx={(i + (r % 2 ? 1 : 0.5)) * w} cy={26 + r * 19} r="2.2" fill="#f0c75e" />))}
      {Array.from({ length: n }, (_, i) => (
        <g key={i} className={`slot ${at === i ? 'hit' : ''} ${s.slots && typeof s.slots[i] !== 'number' ? 'times' : ''}`}>
          <rect x={i * w + 0.8} y="190" width={w - 1.6} height="30" rx="2" />
          <text x={(i + 0.5) * w} y="205" dominantBaseline="central">{s.slots ? placeText(s.slots[i]!, s.factor) : '?'}</text>
        </g>
      ))}
      <circle ref={puck} className="puck" r="6.5" style={{ transform: `translate(${at === null ? 160 : ((at + 0.5) * w).toFixed(1)}px, ${at === null ? 6 : 182}px)` }} />
    </svg>
  );
}

const FLAPPER_COLOURS = ['#3ba7ff', '#34c77b', '#ffb020'];
/** The flappers stand at a third of the wheel from each other. */
function Grand({ s, ms, moving, places }: { s: Of<'grand_wheel'>; ms: number; moving: boolean; places: readonly Place[] }) {
  const n = places.length;
  const third = (f: number) => (f - 1) * 70;
  const ref = useTurning(s.motion, s.at === null || s.flapper === null ? null : angleOf(s.at, n) + third(s.flapper), ms, moving);
  const landed = s.motion === null ? s.at : null;
  const face = useMemo(() => places.map((p, i) => (
    <g key={i} className={`grand-segment ${typeof p === 'number' ? `c${i % 4}` : 'times'}`}><path d={segmentPath(i, n, 60, 146)} /><text transform={`rotate(${-angleOf(i, n)}) translate(0 -131) rotate(90)`} dominantBaseline="central">{placeText(p, s.factor)}</text></g>
  )), [places, n, s.factor]);
  return (
    <div className="grand-scene">
      <svg className="wheel grand" viewBox="-175 -178 350 340" aria-hidden="true" data-motion={s.motion ?? 'none'}>
        <circle r="156" fill="#f0c75e" /><g ref={ref} className="turning">{face}</g><circle r="58" fill="#3b1f5c" stroke="#f0c75e" strokeWidth="4" />
        {FLAPPERS.map((name, f) => <path key={name} className={`flapper ${s.flapper === f ? 'counts' : ''}`} d="M-10 -174H10L0 -140Z" fill={FLAPPER_COLOURS[f]} transform={`rotate(${third(f)})`} />)}
      </svg>
      <p>{s.flapper === null ? 'One of three flappers is drawn, for everybody.' : `The ${FLAPPERS[s.flapper]} flapper counts.`}{landed !== null && <> It points at <strong data-testid="grand-stop">{placeText(places[landed]!, s.factor)}</strong>.</>}</p>
    </div>
  );
}

/** The scene of the bonus that is played. It gets only what has been shown, and shows nothing else. */
export function BonusStage({ scene, rules, ms, moving }: { scene: BonusScene; rules: WheelRules; ms: number; moving: boolean }) {
  return (
    <section className={`bonus-stage ${scene.type}`} aria-label={KIND_LABELS[scene.type]} data-testid="bonus-stage">
      <h2>{KIND_LABELS[scene.type]}</h2>
      {scene.type === 'coin_flip' && <Coin s={scene} moving={moving} />}
      {scene.type === 'target_hunt' && <Hunt s={scene} cells={cellCount(rules)} />}
      {scene.type === 'pachinko' && <Puck s={scene} ms={ms} moving={moving} waiting={rules.pachinko.slots} />}
      {scene.type === 'grand_wheel' && <Grand s={scene} ms={ms} moving={moving} places={rules.grandWheel.segments} />}
    </section>
  );
}
export const KindMark = ({ kind }: { kind: Kind }) => <span className={`kind-mark ${kind}`}>{KIND_SHORT[kind]}</span>;

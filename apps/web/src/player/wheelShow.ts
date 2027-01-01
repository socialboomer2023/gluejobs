import { GESTURE_MS, PAY_MS, enqueue, type BaseBeat, type Show as AnyShow } from './beats';
import { FACTOR, KIND_LABELS, resultText, slotText, type Bonus, type BonusKind, type Place, type Result, type Round, type Show as Times, type Spin, type WheelRules } from './wheelModel';

/** What is seen of a bonus. Null: not shown yet, and then the page does not have it. */
export type BonusScene =
  | { type: 'coin_flip'; red: number | null; blue: number | null; turning: boolean; side: 'red' | 'blue' | null }
  | { type: 'target_hunt'; /** People may point at a target, for fun. */ picking: boolean; target: number | null; grid: number[] | null }
  | { type: 'pachinko'; slots: Place[] | null; factor: number; /** The slot that the puck falls into now, and the one where it lies. */ falling: number | null; landed: number | null; drop: number }
  | { type: 'grand_wheel'; flapper: number | null; factor: number; motion: 'free' | 'slowing' | null; /** The segment at the flapper that counts, at the end of the motion. */ at: number | null; spin: number };
export interface Scene {
  topSlot: 'turning' | NonNullable<Spin['topSlot']> | null;
  wheel: { motion: 'free' | 'slowing' | null; /** Where it stops, from the moment that it slows down. */ index: number | null; stopped: boolean };
  bonus: BonusScene | null;
  result: Result | null;
}
export interface Beat extends BaseBeat { scene: Scene }
export type Show = AnyShow<Round, Beat>;
export interface Options { /** No motion: always what was told last. */ instant: boolean; /** Null: not known yet. */ rules: Pick<WheelRules, 'show' | 'grandWheel'> | null }

const nothing = (): Scene => ({ topSlot: null, wheel: { motion: null, index: null, stopped: false }, bonus: null, result: null });
const stoppedAt = (s: Spin): Scene => ({ topSlot: s.topSlot, wheel: { motion: null, index: s.wheel.index, stopped: true }, bonus: null, result: null });

const BLANK: Record<BonusKind, BonusScene> = {
  coin_flip: { type: 'coin_flip', red: null, blue: null, turning: false, side: null },
  target_hunt: { type: 'target_hunt', picking: true, target: null, grid: null },
  pachinko: { type: 'pachinko', slots: null, factor: 1, falling: null, landed: null, drop: 0 },
  grand_wheel: { type: 'grand_wheel', flapper: null, factor: 1, motion: null, at: null, spin: 0 },
};
/** A bonus with everything told. */
function finalScene(b: Bonus): BonusScene {
  switch (b.type) {
    case 'coin_flip': return { type: b.type, red: b.red, blue: b.blue, turning: false, side: b.side };
    case 'target_hunt': return { type: b.type, picking: false, target: b.target, grid: b.grid };
    case 'pachinko': return { type: b.type, slots: b.slots, factor: b.factor, falling: null, landed: b.drops.at(-1)!, drop: b.drops.length };
    case 'grand_wheel': return { type: b.type, flapper: b.flapper, factor: b.factor, motion: null, at: b.spins.at(-1)!, spin: b.spins.length };
  }
}

/** What the server has told, with nothing left to move. */
export function rest(round: Round | null): Beat {
  const beat = (pose: Beat['pose'], say: string, scene = nothing()): Beat => ({ pose, say, ms: 0, scene });
  if (!round) return beat('idle', 'Welcome to the wheel');
  if (round.result) return beat('cheering', resultText(round.result), { ...stoppedAt(round.result), bonus: round.result.bonus && finalScene(round.result.bonus), result: round.result });
  if (round.state === 'VOIDED') return beat('idle', 'This round was called off');
  if (round.spin) { const kind = round.spin.wheel.segment as BonusKind; return beat('presenting', `${KIND_LABELS[kind]}! The bonus begins`, { ...stoppedAt(round.spin), bonus: BLANK[kind] }); }
  return round.state === 'OPEN' ? beat('idle', 'Place your bets') : beat('no-more-bets', 'No more bets');
}

// ---- beats ----

/** From the last bet to the stop of the wheel. Only when it slows down the page has to know where it will stop. */
function spinBeats(s: Spin): Beat[] {
  const beats: Beat[] = [];
  const scene = nothing();
  const emit = (b: Omit<Beat, 'scene'>) => { beats.push({ ...b, scene: structuredClone(scene) }); };
  scene.wheel.motion = 'free';
  if (s.topSlot) {
    scene.topSlot = 'turning';
    emit({ pose: 'spinning', say: 'The wheel turns, and so does the top slot', ms: 1_900, sound: 'wheel' });
    scene.topSlot = s.topSlot;
    emit({ pose: 'presenting', say: slotText(s.topSlot), ms: 1_500, sound: 'chips' });
  } else emit({ pose: 'spinning', say: 'The wheel turns', ms: 2_400, sound: 'wheel' });
  scene.wheel = { motion: 'slowing', index: s.wheel.index, stopped: false };
  emit({ pose: 'waiting', say: 'Where will it stop?', ms: 3_500, sound: 'wheel' });
  return beats;
}

const placeSaid = (p: Place, factor: number, what: string): string => (typeof p === 'number' ? `${p * factor}!` : `${p === 'double' ? 'Double! Every' : 'Triple! Every'} ${what} is worth ${p === 'double' ? 'twice' : 'three times'} as much`);
const last = <T,>(list: readonly T[], i: number): boolean => i === list.length - 1;
function bonusBeats(b: Bonus, before: Scene, { grandWheel }: Pick<WheelRules, 'grandWheel'>): Beat[] {
  const beats: Beat[] = [];
  const emit = (scene: BonusScene, pose: Beat['pose'], say: string, ms: number, sound?: Beat['sound']) => { beats.push({ pose, say, ms, scene: { ...before, bonus: scene }, ...(sound ? { sound } : {}) }); };
  switch (b.type) {
    case 'coin_flip': {
      const s = BLANK.coin_flip as Extract<BonusScene, { type: 'coin_flip' }>;
      emit(s, 'presenting', 'Coin Flip: each side gets a multiplier', 1_500);
      emit({ ...s, red: b.red }, 'presenting', `Red is worth ${b.red}`, 1_600, 'card');
      emit({ ...s, red: b.red, blue: b.blue }, 'presenting', `Blue is worth ${b.blue}`, 1_800, 'card');
      emit({ ...s, red: b.red, blue: b.blue, turning: true }, 'spinning', 'The coin is in the air', 3_200, 'wheel');
      emit({ ...s, red: b.red, blue: b.blue, side: b.side }, 'cheering', `It is ${b.side}: ${b.multiplier}`, 1_600, 'card');
      break;
    }
    case 'target_hunt': {
      const s = BLANK.target_hunt as Extract<BonusScene, { type: 'target_hunt' }>;
      emit(s, 'presenting', 'Target Hunt: point at a target if you like, just for fun', 6_500);
      emit({ ...s, picking: false }, 'waiting', 'One target is drawn, for everybody', 1_300, 'shuffle');
      emit({ ...s, picking: false, target: b.target }, 'spinning', 'That one!', 2_000, 'card');
      emit({ ...s, picking: false, target: b.target, grid: b.grid }, 'cheering', `It hides ${b.multiplier}`, 3_200, 'chips');
      break;
    }
    case 'pachinko': {
      let factor = 1;
      const scene = (o: Partial<Extract<BonusScene, { type: 'pachinko' }>> = {}): BonusScene => ({ type: 'pachinko', slots: b.slots, factor, falling: null, landed: null, drop: 0, ...o });
      emit(scene(), 'presenting', 'Pachinko: the slots are mixed', 2_200, 'shuffle');
      b.drops.forEach((at, i) => {
        emit(scene({ falling: at, drop: i + 1 }), 'waiting', i === 0 ? 'The puck drops' : 'And once more', 3_800, 'wheel');
        const place = b.slots[at]!;
        emit(scene({ landed: at, drop: i + 1 }), 'cheering', placeSaid(place, factor, 'slot'), last(b.drops, i) ? 2_400 : 1_800, 'chips');
        if (typeof place !== 'number') factor *= FACTOR[place];
      });
      break;
    }
    case 'grand_wheel': {
      let factor = 1;
      const scene = (o: Partial<Extract<BonusScene, { type: 'grand_wheel' }>> = {}): BonusScene => ({ type: 'grand_wheel', flapper: b.flapper, factor, motion: null, at: null, spin: 0, ...o });
      emit(scene(), 'presenting', `The Grand Wheel: the ${FLAPPERS[b.flapper]} flapper counts, for everybody`, 2_000, 'card');
      b.spins.forEach((at, i) => {
        emit(scene({ motion: 'free', spin: i + 1 }), 'spinning', i === 0 ? 'It turns' : 'It turns again', 1_200, 'wheel');
        emit(scene({ motion: 'slowing', at, spin: i + 1 }), 'waiting', 'Where will it stop?', 3_200, 'wheel');
        const place = grandWheel.segments[at]!;
        emit(scene({ at, spin: i + 1 }), 'cheering', placeSaid(place, factor, 'segment'), last(b.spins, i) ? 2_400 : 1_400, 'chips');
        if (typeof place !== 'number') factor *= FACTOR[place];
      });
      break;
    }
  }
  return beats;
}
export const FLAPPERS = ['left', 'middle', 'right'] as const;

/** So that the page has shown everything when the server goes on. It is never slower than it was made to be looked at. */
function fit(beats: Beat[], available: number): Beat[] {
  const sum = beats.reduce((a, b) => a + b.ms, 0);
  return sum <= available ? beats : beats.map((b) => ({ ...b, ms: Math.floor((b.ms * available) / sum) }));
}
const triesOf = (b: Bonus): number => (b.type === 'pachinko' ? b.drops.length : b.type === 'grand_wheel' ? b.spins.length : 1);
/** As the server works it out for the time until the next round. */
export const bonusTime = (b: Bonus, t: Times): number => t.bonusMs[b.type] + t.repeatMs * (triesOf(b) - 1);

export const START: Show = { round: null, now: rest(null), queue: [] };

/** Takes a report about the round in. */
export function follow(show: Show, round: Round | null, o: Options): Show {
  if (!round) return show;
  const known = show.round?.roundId === round.roundId ? show.round : null;
  const end = rest(round);
  // Whoever comes in the middle sees what was told last.
  if (o.instant || !o.rules || (!show.round && round.state !== 'OPEN')) return { round, now: end, queue: [] };
  const times = o.rules.show;
  const fresh: Beat[] = [];
  const open = (known?.state ?? 'OPEN') === 'OPEN';
  const closing: Beat[] = open && round.state !== 'OPEN' && round.state !== 'VOIDED' ? [{ pose: 'no-more-bets', say: 'No more bets', ms: GESTURE_MS, scene: nothing() }] : [];
  const paying: Beat = { ...end, ms: PAY_MS, paying: true };
  let limit = times.spinMs;
  if (round.spin && !known?.spin) fresh.push(...fit([...closing, ...spinBeats(round.spin), ...(round.result?.bonus === null ? [paying] : [])], times.spinMs));
  else fresh.push(...closing);
  if (round.result?.bonus && !known?.result) {
    limit = bonusTime(round.result.bonus, times);
    fresh.push(...fit([...bonusBeats(round.result.bonus, stoppedAt(round.result), o.rules), paying], limit));
  }
  return enqueue(show, round, fresh, end, { known: known !== null, limit });
}

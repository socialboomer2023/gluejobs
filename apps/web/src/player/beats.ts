import type { Sound } from './tableSounds';

/**
 * What is seen at a table, one beat after the other. It only ever lags behind what the server has told and never runs ahead, and nothing
 * waits for it: decisions go by the round itself. Every game makes its own beats; how they follow each other is the same for all.
 */
/** The last three are those of a presenter: they turn a wheel, point at something, and are glad with the winners. */
export type Pose = 'idle' | 'shuffling' | 'no-more-bets' | 'dealing' | 'waiting' | 'playing' | 'paying' | 'spinning' | 'presenting' | 'cheering';
/** Null: face down. Nothing here knows what it is. */
export type ShownCard = string | null;
export interface BaseBeat {
  pose: Pose;
  say: string;
  /** How long it is seen, if something comes after it. */
  ms: number;
  /** A card comes from the shoe now. */
  flying?: unknown;
  /** Chips go to the winners and to the dealer now. */
  paying?: true;
  /** What is heard, if it is not what goes with the pose. */
  sound?: Sound;
}
export interface Show<R, B extends BaseBeat> { round: R | null; now: B; queue: B[] }

export const CARD_MS = 320;
export const LIMIT_MS = 4_000;
/** While this player has a decision to make. */
export const URGENT_MS = 2_000;
export const SHUFFLE_MS = 2_600;
export const GESTURE_MS = 700;
export const FLIP_MS = 600;
export const PAY_MS = 1_200;

export const next = <R, B extends BaseBeat>(s: Show<R, B>): Show<R, B> => (s.queue.length === 0 ? s : { ...s, now: s.queue[0]!, queue: s.queue.slice(1) });

function within<B extends BaseBeat>(limit: number, queue: B[]): B[] {
  const sum = queue.reduce((n, b) => n + b.ms, 0);
  return sum <= limit ? queue : queue.map((b) => ({ ...b, ms: Math.floor((b.ms * limit) / sum) }));
}

/**
 * Takes a report about the round in: what it adds is put behind what has not been seen yet, and all of it is hurried when it gets long.
 * `end`: the table as it is, by this report. `known`: the show has been about this round before.
 */
export function enqueue<R, B extends BaseBeat>(show: Show<R, B>, round: R, fresh: B[], end: B, o: { known: boolean; limit?: number | undefined }): Show<R, B> {
  // The end of the queue is always the table as it is, by the latest report.
  const waiting = o.known ? show.queue.slice(0, -1) : [];
  if (fresh.length + waiting.length === 0) return o.known && show.queue.length > 0 ? { round, now: show.now, queue: [end] } : { round, now: end, queue: [] };
  const running: Show<R, B> = { round, now: show.now, queue: within(o.limit ?? LIMIT_MS, [...waiting, ...fresh, end]) };
  const idle = !o.known || show.queue.length === 0 || (fresh.length > 0 && show.now.pose === 'shuffling');
  return idle ? next(running) : running;
}

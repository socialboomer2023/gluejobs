import { useRef } from 'react';
import { ApiError, newKey, type Api } from '../shared/api';

/** A request keeps its key for as long as nobody knows what became of it, so that sending it again does nothing twice. */
export function useKeyed(): <T>(name: string, send: (key: string) => Promise<T>) => Promise<T> {
  const keys = useRef(new Map<string, string>());
  return async (name, send) => {
    const key = keys.current.get(name) ?? newKey();
    keys.current.set(name, key);
    try { const r = await send(key); keys.current.delete(name); return r; } catch (e) { if (!(e instanceof ApiError && e.retryable)) keys.current.delete(name); throw e; }
  };
}

/** The key under which the next round of a single player was opened: a page that is loaded again finds the same one. */
const slotOf = (tableId: string): string => `gp-round-${tableId}`;
export const forgetRound = (tableId: string): void => sessionStorage.removeItem(slotOf(tableId));
/** The round for this player alone that is going on, or a new one. */
export async function openRound<R extends { state: string; closesAt: string; serverTime: string }>(api: Api, tableId: string): Promise<R> {
  for (;;) {
    const roundKey = sessionStorage.getItem(slotOf(tableId)) ?? newKey();
    sessionStorage.setItem(slotOf(tableId), roundKey);
    const r = await api.post<R>('/v1/instant-rounds', { roundKey, tableId });
    if (r.state !== 'VOIDED' && !(r.state === 'OPEN' && Date.parse(r.closesAt) < Date.parse(r.serverTime) + 30_000)) return r;
    forgetRound(tableId);
  }
}

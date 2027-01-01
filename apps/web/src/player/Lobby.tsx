import { Notice, useLoaded } from '../shared/ui';
import { useSession } from './session';
import { WHEEL_TITLE } from './wheelModel';

export interface TableInfo { tableId: string; gameId: string; mode: 'live' | 'instant'; status: 'open' | 'closed'; bettingWindowMs: number; pausedAt: string | null }

export const isBlackjack = (t: Pick<TableInfo, 'gameId'>): boolean => t.gameId.startsWith('blackjack');
export const isBaccarat = (t: Pick<TableInfo, 'gameId'>): boolean => t.gameId.startsWith('baccarat');
export const isWheel = (t: Pick<TableInfo, 'gameId'>): boolean => t.gameId.startsWith('money-wheel');
const nameOf = (t: TableInfo): string => (isWheel(t) ? WHEEL_TITLE : isBlackjack(t) ? 'Blackjack' : isBaccarat(t) ? 'Baccarat' : 'European Roulette');
function aboutOf(t: TableInfo): string {
  if (t.pausedAt) return 'Paused at the moment';
  if (t.mode === 'instant') return `A ${isBlackjack(t) ? 'hand' : 'round'} whenever you like, with cards that you can check`;
  if (isWheel(t)) return 'One wheel with a presenter, a top slot and four bonus rounds';
  if (isBlackjack(t)) return 'Five seats, a new shoe for every round';
  return isBaccarat(t) ? 'Eight decks, one shoe for many rounds, bound before the first bet' : `A new round about every ${Math.round(t.bettingWindowMs / 1000) + 8} seconds`;
}

export function Lobby() {
  const { api, me } = useSession();
  const { data, error } = useLoaded<{ tables: TableInfo[] }>(() => api.get('/v1/tables'), [api]);
  const tables = data?.tables.filter((t) => t.status === 'open' && (t.mode === 'live' || isBlackjack(t) || isBaccarat(t))) ?? [];
  return (
    <>
      <h1>Welcome, {me.username}</h1>
      <p className="hint">Your player id: <code data-testid="player-id">{me.playerId}</code></p>
      {error && <Notice kind="error">{error}</Notice>}
      {data && tables.length === 0 && <Notice>No table is open. Has the demo data been loaded?</Notice>}
      <ul className="tables">
        {tables.map((t) => (
          <li key={t.tableId}>
            <a className="card table-card" href={`#/table/${t.tableId}`}>
              <img src="/icon.svg" alt="" />
              <span><strong>{nameOf(t)}{t.mode === 'instant' && ', just you'}</strong><span className="hint">{aboutOf(t)}</span></span>
              <span className="button primary">Play</span>
            </a>
          </li>
        ))}
      </ul>
    </>
  );
}

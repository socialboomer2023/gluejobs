import { Notice, useLoaded } from '../shared/ui';
import { useSession } from './session';

interface TableInfo { tableId: string; mode: 'live' | 'instant'; status: 'open' | 'closed'; bettingWindowMs: number; pausedAt: string | null }

export function Lobby() {
  const { api, me } = useSession();
  const { data, error } = useLoaded<{ tables: TableInfo[] }>(() => api.get('/v1/tables'), [api]);
  const tables = data?.tables.filter((t) => t.mode === 'live' && t.status === 'open') ?? [];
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
              <span><strong>European Roulette</strong><span className="hint">{t.pausedAt ? 'Paused at the moment' : `A new round about every ${Math.round(t.bettingWindowMs / 1000) + 8} seconds`}</span></span>
              <span className="button primary">Play</span>
            </a>
          </li>
        ))}
      </ul>
    </>
  );
}

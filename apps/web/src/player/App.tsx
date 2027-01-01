import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Api } from '../shared/api';
import { moneyText } from '../shared/money';
import { Button, Notice, useLoaded, useRoute } from '../shared/ui';
import { Auth } from './Auth';
import { Deposit } from './Deposit';
import { History } from './History';
import { Lobby, isBaccarat, isBlackjack, isWheel, type TableInfo } from './Lobby';
import { Safer } from './Safer';
import { SessionContext, useSession, type Balance, type Profile, type Session } from './session';
import { BaccaratPage } from './BaccaratPage';
import { BlackjackPage } from './BlackjackPage';
import { TablePage } from './TablePage';
import { WheelPage } from './WheelPage';

const PAGES = [['', 'Lobby'], ['deposit', 'Deposit'], ['history', 'History'], ['safer', 'Safer gambling']] as const;

/** The page for the game that is played at the table. */
function Table({ tableId }: { tableId: string }) {
  const { api } = useSession();
  const { data, error } = useLoaded<{ tables: TableInfo[] }>(() => api.get('/v1/tables'), [api]);
  if (error) return <Notice kind="error">{error}</Notice>;
  if (!data) return <p role="status">Loading …</p>;
  const t = data.tables.find((x) => x.tableId === tableId);
  if (!t) return <Notice kind="warning">There is no such table.</Notice>;
  if (isWheel(t)) return <WheelPage tableId={tableId} />;
  if (isBaccarat(t)) return <BaccaratPage tableId={tableId} solo={t.mode === 'instant'} />;
  return isBlackjack(t) ? <BlackjackPage tableId={tableId} solo={t.mode === 'instant'} /> : <TablePage tableId={tableId} />;
}

/** The refresh cookie is good for one use, so two tabs must not send it at the same time. */
const alone = <T,>(run: () => Promise<T>): Promise<T> => (navigator.locks ? navigator.locks.request('gp-refresh', run) as Promise<T> : run());

export function App() {
  const [state, setState] = useState<'starting' | 'out' | 'in'>('starting');
  const [notice, setNotice] = useState<string>();
  const [me, setMe] = useState<Profile>();
  const [balances, setBalances] = useState<Balance[]>([]);
  const [code, setCode] = useState('DEMO');
  const route = useRoute();

  const api = useMemo(() => {
    const plain = new Api({ base: '/api' });
    const renew = () => alone(async () => { try { return (await plain.once<{ accessToken: string }>('POST', '/v1/auth/refresh', {})).accessToken; } catch { return null; } });
    const a = new Api({ base: '/api', renew, onLoggedOut: () => { setNotice('You have been logged out.'); setState('out'); } });
    return Object.assign(a, { renew });
  }, []);

  const refresh = useCallback(async () => { setBalances((await api.get('/v1/balances')).balances); }, [api]);
  const enter = useCallback(async () => {
    const [profile] = await Promise.all([api.get<Profile>('/v1/me'), refresh()]);
    setMe(profile);
    setNotice(undefined);
    setState('in');
  }, [api, refresh]);

  const began = useRef(false);
  useEffect(() => {
    if (began.current) return; // the cookie is used up by the first call
    began.current = true;
    void (async () => { api.token = await api.renew(); if (api.token === null) return setState('out'); try { await enter(); } catch { setState('out'); } })();
  }, [api, enter]);

  if (state === 'starting') return <main className="auth"><p role="status">Loading …</p></main>;
  if (state === 'out' || !me) return <Auth api={api} onIn={enter} notice={notice} />;

  const currency = balances.find((b) => b.currency === code) ?? balances[0];
  if (!currency) return <main className="auth"><Notice kind="warning">No currency is set up yet. Has the demo data been loaded?</Notice></main>;
  const session: Session = { api, me, balances, currency, choose: setCode, refresh, logout: async () => { await api.post('/v1/auth/logout').catch(() => undefined); api.token = null; setNotice(undefined); setState('out'); location.hash = ''; } };
  const table = /^table\/([a-z0-9_-]+)$/.exec(route)?.[1];
  return (
    <SessionContext.Provider value={session}>
      <a className="skip" href="#main" onClick={(e) => { e.preventDefault(); document.getElementById('main')?.focus(); }}>Skip to content</a>
      <header className="top">
        <a className="brand" href="#/"><img src="/icon.svg" alt="" /> Roulette <span className="tag">demo</span></a>
        <nav aria-label="Main">{PAGES.map(([p, label]) => <a key={p} href={`#/${p}`} aria-current={route === p ? 'page' : undefined}>{label}</a>)}</nav>
        <div className="wallet">
          <label className="visually-hidden" htmlFor="currency">Currency</label>
          <select id="currency" value={currency.currency} onChange={(e) => setCode(e.target.value)}>{balances.map((b) => <option key={b.currency}>{b.currency}</option>)}</select>
          <strong data-testid="balance" aria-live="polite">{moneyText(currency.cash, currency.exponent, currency.currency)}</strong>
          <Button onClick={() => void session.logout()}>Log out</Button>
        </div>
      </header>
      {me.status === 'self_excluded' && <Notice kind="warning">You have excluded yourself{me.selfExcludedUntil && ` until ${new Date(me.selfExcludedUntil).toLocaleDateString()}`}. You can look at your account, but not play or deposit.</Notice>}
      <main id="main" tabIndex={-1}>
        {table ? <Table key={table} tableId={table} /> : route === 'deposit' ? <Deposit /> : route === 'history' ? <History /> : route === 'safer' ? <Safer onStatus={enter} /> : <Lobby />}
      </main>
      <footer>Play money only. <a href="#/safer">Set limits or take a break</a></footer>
    </SessionContext.Provider>
  );
}

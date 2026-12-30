import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, messageOf, newKey } from '../shared/api';
import { amountText, moneyText } from '../shared/money';
import { Button, Dialog, Notice, useAction } from '../shared/ui';
import { BettingGrid, useWide } from './BettingGrid';
import { Live } from './live';
import { applyEvent, betsOf, colorOf, roundOf, selectionText, spotKey, stakeOn, totalOf, type Chips, type Round, type Selection } from './roulette';
import { playedText } from './Safer';
import { useSession } from './session';

interface MyBet { betId: string; roundId: string; selection: Selection; amount: string; state: string; payout: string | null; currency: string }
/** Multiples of the smallest whole unit of the currency. */
const CHIPS = [1n, 5n, 25n, 100n];

export function TablePage({ tableId }: { tableId: string }) {
  const { api, currency, refresh, me } = useSession();
  const [round, setRound] = useState<Round | null>(null);
  const [clock, setClock] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [state, setState] = useState<'live' | 'connecting'>('connecting');
  const [chips, setChips] = useState<Chips>([]);
  const [chip, setChip] = useState(CHIPS[0]!);
  const wide = useWide();
  const [mine, setMine] = useState<MyBet[]>([]);
  const [last, setLast] = useState<{ roundId: string; number: number }[]>([]);
  const [message, setMessage] = useState<{ kind: 'success' | 'info'; text: string }>();
  const [error, setError] = useState<string>();
  const [check, setCheck] = useState<{ id: string; playedMs: number }>();
  const unit = 10n ** BigInt(currency.exponent);
  const code = currency.currency;

  const loadBets = useCallback(async () => { setMine((await api.get<{ items: MyBet[] }>('/v1/history?limit=50')).items); }, [api]);
  const load = useCallback(async () => {
    const { round: r } = await api.get(`/v1/tables/${tableId}/round`);
    if (r) { setClock(Date.parse(r.serverTime) - Date.now()); setRound((old) => { const fresh = roundOf(r); return old && old.sequence > fresh.sequence ? old : fresh; }); }
    await Promise.all([loadBets(), refresh()]);
  }, [api, tableId, loadBets, refresh]);
  const checkSession = useCallback(async () => {
    const { session } = await api.get('/v1/play-session');
    setCheck(session?.realityCheckDue ? { id: session.id, playedMs: session.playedMs } : undefined);
  }, [api]);

  useEffect(() => {
    const fail = (e: unknown) => setError(messageOf(e));
    void load().catch(fail);
    if (me.status === 'active') void api.post('/v1/play-session').then(checkSession).catch(fail);
    // Several events come together when a round ends: one look at the server is enough for them.
    let soon: ReturnType<typeof setTimeout> | undefined;
    const later = () => { clearTimeout(soon); soon = setTimeout(() => void Promise.all([loadBets(), refresh()]).catch(fail), 150); };
    const live = new Live({
      channels: [`table:${tableId}`, 'me'], ticket: async () => (await api.post('/v1/realtime/ticket')).ticket,
      url: (t) => `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/v1/realtime?ticket=${encodeURIComponent(t)}`,
      onState: setState, onClock: setClock, onReload: () => void load().catch(fail),
      onEvent: (e) => {
        if (e.channel === 'me') return later();
        setRound((r) => applyEvent(r, e.event, e.payload));
        const number = e.payload.results?.number;
        if (e.event === 'round.resolved' && number !== undefined) setLast((l) => [{ roundId: e.payload.roundId, number }, ...l.filter((x) => x.roundId !== e.payload.roundId)].slice(0, 12));
        if (e.event === 'round.opened') setMessage(undefined);
      },
    }).start();
    const minute = setInterval(() => void checkSession().catch(() => undefined), 60_000);
    return () => { live.stop(); clearInterval(minute); clearTimeout(soon); };
  }, [api, tableId, load, loadBets, refresh, checkSession, me.status]);
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 250); return () => clearInterval(t); }, []);
  useEffect(() => { setChips([]); }, [code]);

  const left = round?.state === 'OPEN' ? Math.max(0, Date.parse(round.closesAt) - now - clock) : 0;
  const open = left > 0 && me.status === 'active';
  const own = useMemo(() => mine.filter((b) => b.roundId === round?.roundId && ['PENDING', 'ACCEPTED', 'SETTLED'].includes(b.state)), [mine, round?.roundId]);
  const placed = useMemo(() => { const m = new Map<string, bigint>(); for (const b of own) if (b.currency === code) m.set(spotKey(b.selection), (m.get(spotKey(b.selection)) ?? 0n) + BigInt(b.amount)); return m; }, [own, code]);

  /** A bet keeps its key for as long as nobody knows what became of it, so that sending it again cannot place it twice. */
  const keys = useRef(new Map<string, string>());
  const place = useAction(async () => {
    const target = round!;
    setMessage(undefined);
    let count = 0;
    const problems: string[] = [];
    for (const { spot, amount } of betsOf(chips)) {
      const name = `${target.roundId} ${spot.key} ${amount}`;
      const betKey = keys.current.get(name) ?? newKey();
      keys.current.set(name, betKey);
      try {
        const b = await api.post(`/v1/rounds/${target.roundId}/bets`, { betKey, currency: code, amount: amount.toString(), selection: spot.selection });
        if (b.realityCheckDue) void checkSession();
        count++;
        setChips((c) => c.filter((x) => x.spot !== spot.key));
        keys.current.delete(name);
      } catch (e) {
        problems.push(`${selectionText(spot.selection)}: ${messageOf(e)}`);
        if (!(e instanceof ApiError && e.retryable)) keys.current.delete(name);
        if (e instanceof ApiError && (e.reason === 'betting_closed' || e.code === 'INSUFFICIENT_FUNDS')) break;
      }
    }
    await Promise.all([loadBets(), refresh()]);
    if (count > 0) setMessage({ kind: 'success', text: `${count} bet${count === 1 ? '' : 's'} placed. Good luck!` });
    if (problems.length > 0) throw new ApiError(400, 'BETS', problems.join(' '));
  });
  const goOn = useAction(async () => { await api.post(`/v1/play-session/${check!.id}/reality-check`); setCheck(undefined); });
  const pause = useAction(async () => { await api.post(`/v1/play-session/${check!.id}/end`); setCheck(undefined); location.hash = '#/safer'; });

  const settled = own.filter((b) => b.state === 'SETTLED');
  const paid = settled.reduce((a, b) => a + BigInt(b.payout ?? 0), 0n);
  const total = totalOf(chips);
  const seconds = Math.ceil(left / 1000);
  // On a wide screen they stay in sight below the table. On a phone they would cover it, so they stand above.
  const controls = (
    <section className="controls card" aria-label="Chips">
      <div className="chips" role="radiogroup" aria-label="Value of a chip">
        {CHIPS.map((c) => <label key={String(c)} className={`chip v${c}`}><input type="radio" name="chip" checked={chip === c} onChange={() => setChip(c)} /><span>{String(c)}</span></label>)}
      </div>
      <div className="actions">
        <Button disabled={chips.length === 0 || place.busy} onClick={() => setChips((c) => c.slice(0, -1))}>Undo</Button>
        <Button disabled={chips.length === 0 || place.busy} onClick={() => setChips([])}>Clear</Button>
        <Button kind="primary" disabled={chips.length === 0 || !open} busy={place.busy} onClick={() => void place.go()}>{total === 0n ? 'Place bets' : `Place bets: ${moneyText(total, currency.exponent, code)}`}</Button>
      </div>
    </section>
  );
  return (
    <div className="table-page">
      <h1 className="visually-hidden">European Roulette</h1>
      <section className="round card" aria-label="Round">
        <div className={`ball ${round?.number == null ? '' : colorOf(round.number)}`} data-testid="result">{round?.number ?? '–'}</div>
        <div className="status">
          <strong data-testid="round-state">{!round ? 'Waiting for the next round' : left > 0 ? `Place your bets: ${seconds} s` : round.number !== null ? `${round.number} ${colorOf(round.number)}` : round.state === 'VOIDED' ? 'Round void, stakes returned' : 'No more bets'}</strong>
          <div className="countdown" aria-hidden="true"><span style={{ transform: `scaleX(${Math.min(1, left / 20_000)})` }} /></div>
          <p className="visually-hidden" aria-live="polite">{round?.number != null ? `The ball fell on ${round.number}, ${colorOf(round.number)}. ${settled.length ? `You get ${moneyText(paid, currency.exponent, code)}.` : ''}` : round?.state === 'OPEN' && left > 0 ? 'Bets are open.' : 'No more bets.'}</p>
          {settled.length > 0 && <p data-testid="won" className={paid > 0n ? 'win' : 'hint'}>{paid > 0n ? `You get ${moneyText(paid, currency.exponent, code)}` : 'No win this time'}</p>}
          {state === 'connecting' && <p className="hint">Connecting …</p>}
        </div>
        <ol className="last" aria-label="Last results">{last.map((r) => <li key={r.roundId} className={colorOf(r.number)}>{r.number}</li>)}</ol>
      </section>
      {error && <Notice kind="error">{error}</Notice>}
      {!wide && controls}
      <BettingGrid disabled={!open || place.busy} staged={(k) => stakeOn(chips, k)} placed={(k) => placed.get(k) ?? 0n} result={round?.number ?? null} text={(n) => amountText(n, currency.exponent).replace(/\.0+$/, '')}
        onBet={(spot) => setChips((c) => [...c, { spot, amount: chip * unit }])} />
      {wide && controls}
      {place.error && <Notice kind="error">{place.error}</Notice>}
      {message && <Notice kind={message.kind}>{message.text}</Notice>}
      <section className="card" aria-labelledby="my-bets">
        <h2 id="my-bets">My bets in this round</h2>
        {own.length === 0 ? <p className="hint">None yet. Choose a chip, then a place on the table.</p> : (
          <table data-testid="my-bets"><thead><tr><th scope="col">Bet</th><th scope="col" className="number">Stake</th><th scope="col" className="number">Paid</th></tr></thead>
            <tbody>{own.map((b) => <tr key={b.betId}><td>{selectionText(b.selection)}</td><td className="number">{amountText(b.amount, currency.exponent)}</td><td className="number">{b.state === 'SETTLED' ? amountText(b.payout!, currency.exponent) : '…'}</td></tr>)}</tbody></table>
        )}
      </section>
      {check && (
        <Dialog title="Time for a check">
          <p>You have been playing for <strong>{playedText(check.playedMs)}</strong>.</p>
          {(goOn.error ?? pause.error) && <Notice kind="error">{goOn.error ?? pause.error}</Notice>}
          <div className="actions"><Button busy={goOn.busy} onClick={() => void goOn.go()}>Go on playing</Button><Button kind="primary" busy={pause.busy} onClick={() => void pause.go()}>Stop for now</Button></div>
        </Dialog>
      )}
    </div>
  );
}

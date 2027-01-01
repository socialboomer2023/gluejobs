import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, messageOf, newKey } from '../shared/api';
import { amountText, moneyText } from '../shared/money';
import { Button, Field, Notice, useAction, useLoaded } from '../shared/ui';
import { BET_LABELS, applyEvent, betsOf, chipUnit, dealOf, newer, offered, pays, returnText, roundOf, versionOf, type Results, type Round, type RoundAnswer, type TableRules } from './baccaratModel';
import { START, follow, rest, type Beat } from './baccaratShow';
import { BaccaratTable, type Area } from './BaccaratTable';
import { secondsUntil } from './blackjackModel';
import { Live } from './live';
import { useRealityCheck } from './RealityCheck';
import { forgetRound, openRound, useKeyed } from './requests';
import { stakeOn, totalOf, type Chips } from './roulette';
import { Scoreboard } from './Scoreboard';
import { useSession } from './session';
import { TableSwitches, useShow, useSwitches } from './useTableShow';
import './table.css';

interface MyBet { betId: string; roundId: string; betType: string; amount: string; state: string; payout: string | null; currency: string }
interface PastRound { roundId: string; results: Results }
const CHIPS = [1n, 5n, 25n, 100n];
const over = (r: Round | null): boolean => r !== null && ['RESOLVED', 'SETTLING', 'SETTLED', 'VOIDED'].includes(r.state);
/** In minor units, as short as the places on the table are. */
const short = (n: bigint, exponent: number): string => amountText(n, exponent).replace(/\.0+$/, '');

/** `solo`: a round for this player alone, whenever they like, provably fair. Otherwise a table with other people and a shoe for many rounds. */
export function BaccaratPage({ tableId, solo }: { tableId: string; solo: boolean }) {
  const { api, currency, refresh, me } = useSession();
  const [round, setRound] = useState<Round | null>(null);
  const [past, setPast] = useState<PastRound[]>([]);
  const [mine, setMine] = useState<MyBet[]>([]);
  const [chips, setChips] = useState<Chips>([]);
  const [chip, setChip] = useState(CHIPS[0]!);
  const [clock, setClock] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [connection, setConnection] = useState<'live' | 'connecting'>('connecting');
  const [seed, setSeed] = useState(newKey);
  const [error, setError] = useState<string>();
  const [message, setMessage] = useState<string>();
  const code = currency.currency;
  const fail = useCallback((e: unknown) => setError(messageOf(e)), []);
  const { look: checkSession, dialog } = useRealityCheck(fail);
  const config = round?.config ?? null;
  // A round is paid by the version that it was opened with. So they are loaded anew when a round has another one than the last.
  const loaded = useLoaded<TableRules>(() => api.get(`/v1/tables/${tableId}/rules${round ? `?roundId=${encodeURIComponent(round.roundId)}` : ''}`), [api, tableId, config]);
  /** Those of this round, or none: odds that are not paid are never shown. */
  const rules = loaded.data && (config === null || versionOf(loaded.data) === config) ? loaded.data : undefined;
  const { error: unknown, reload } = loaded;
  useEffect(() => { if (unknown !== undefined) void reload(); }, [round?.roundId]); // the next round is the next chance
  const [changed, setChanged] = useState(false);
  const known = useRef<string>(undefined);
  useEffect(() => {
    if (!rules || config === null) return;
    const seen = JSON.stringify([rules.rules, rules.limits]);
    if (known.current !== undefined && known.current !== seen) { setChips([]); setChanged(true); }
    known.current = seen;
  }, [rules, config]);

  const take = useCallback((v: RoundAnswer) => { setClock(Date.parse(v.serverTime) - Date.now()); setRound((old) => newer(old, roundOf(v))); }, []);
  const openSolo = useCallback(async () => { take(await openRound<RoundAnswer>(api, tableId)); }, [api, tableId, take]);
  const loadBets = useCallback(async () => { setMine((await api.get<{ items: MyBet[] }>('/v1/history?limit=50')).items); }, [api]);
  const load = useCallback(async () => {
    if (solo) await openSolo();
    else {
      const [{ round: r }, { results }] = await Promise.all([api.get<{ round: RoundAnswer | null }>(`/v1/tables/${tableId}/round`), api.get<{ results: PastRound[] }>(`/v1/tables/${tableId}/results`)]);
      if (r) take(r);
      setPast(results);
    }
    await Promise.all([loadBets(), refresh()]);
  }, [api, loadBets, openSolo, refresh, solo, tableId, take]);

  /** The result is there, and the cards have not told it yet: until then the balance says nothing either. */
  const untold = useRef(false);
  useEffect(() => {
    void load().catch(fail);
    // Several events come together when a round ends: one look at the server is enough for them.
    let soon: ReturnType<typeof setTimeout> | undefined;
    const later = () => { clearTimeout(soon); soon = setTimeout(() => void Promise.all([loadBets(), untold.current ? undefined : refresh()]).catch(fail), 150); };
    const live = new Live({
      channels: solo ? ['me'] : [`table:${tableId}`, 'me'], ticket: async () => (await api.post('/v1/realtime/ticket')).ticket,
      url: (t) => `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/v1/realtime?ticket=${encodeURIComponent(t)}`,
      onState: setConnection, onClock: setClock, onReload: () => void load().catch(fail),
      onEvent: ({ channel, event, payload: p }) => {
        setRound((r) => applyEvent(r, event, p));
        if (channel === 'me') return later();
        if (event === 'round.opened') setMessage(undefined);
        // A new shoe has a new scoreboard.
        if (event === 'round.resolved') setPast((l) => [...(dealOf(p.results) ? l.filter((x) => x.roundId !== p.roundId) : []), { roundId: p.roundId, results: p.results }]);
      },
    }).start();
    const tick = setInterval(() => setNow(Date.now()), 250);
    return () => { live.stop(); clearInterval(tick); clearTimeout(soon); };
  }, [api, fail, load, loadBets, refresh, solo, tableId]);
  useEffect(() => { setChips([]); }, [code]);

  const preparing = round?.shoe?.preparing === true;
  const left = secondsUntil(round?.closesAt, now, clock);
  const betting = round?.state === 'OPEN' && rules !== undefined && !preparing && left > 0 && me.status === 'active';
  const switches = useSwitches();
  /** Bets are closed by the clock a moment before the server says so. */
  const closed = !solo && !preparing && round?.state === 'OPEN' && left === 0;
  const seen = useMemo(() => (closed && round ? { ...round, state: 'LOCKED' as const } : round), [closed, round]);
  const { beat, moving, caughtUp } = useShow<Round, Beat>(seen, { start: START, follow: (s, r, o) => follow(s, r, { ...o, solo }), rest }, switches);

  /** The last card lies there: from now on the result can be told in other places too. */
  const told = caughtUp || beat.paying === true;

  const waits = over(round) && !told;
  useEffect(() => { untold.current = waits; if (!waits) void refresh().catch(fail); }, [waits, refresh, fail]);

  const own = useMemo(() => mine.filter((b) => b.roundId === round?.roundId && ['PENDING', 'ACCEPTED', 'SETTLED'].includes(b.state)), [mine, round?.roundId]);
  const money = (n: bigint) => moneyText(n, currency.exponent, code);
  const shown = (n: bigint) => (n === 0n ? null : short(n, currency.exponent));
  const unit = rules ? chipUnit(currency.exponent, rules.rules) : 0n;
  const areas = (rules ? offered(rules, code) : []).map((type): Area => {
    const bets = own.filter((b) => b.betType === type && b.currency === code);
    const placed = bets.reduce((a, b) => a + BigInt(b.amount), 0n);
    const paid = bets.reduce((a, b) => a + BigInt(b.payout ?? 0), 0n);
    const known = bets.length > 0 && bets.every((b) => b.payout !== null);
    return { type, pays: pays(type, rules!.rules), staged: shown(stakeOn(chips, type)), placed: shown(placed), end: !known ? null : paid > placed ? 'won' : paid === placed ? 'returned' : 'lost' };
  });

  const keyed = useKeyed();
  /** Sends what lies on the table. What is refused stays there, with the reason. */
  const send = async (roundId: string): Promise<number> => {
    setMessage(undefined);
    setChanged(false);
    let count = 0;
    const problems: string[] = [];
    for (const { type, amount } of betsOf(chips)) {
      try {
        const b = await keyed(`${roundId} ${type} ${amount}`, (betKey) => api.post(`/v1/rounds/${roundId}/bets`, { betKey, currency: code, amount: amount.toString(), selection: { type } }));
        if (b.realityCheckDue) void checkSession();
        count++;
        setChips((c) => c.filter((x) => x.spot !== type));
      } catch (e) {
        problems.push(`${BET_LABELS[type]}: ${messageOf(e)}`);
        if (e instanceof ApiError && (e.reason === 'betting_closed' || e.code === 'INSUFFICIENT_FUNDS')) break;
      }
    }
    await Promise.all([loadBets(), refresh()]);
    if (problems.length > 0) throw new ApiError(400, 'BETS', problems.join(' '));
    return count;
  };
  const place = useAction(async () => { const count = await send(round!.roundId); setMessage(`${count} bet${count === 1 ? '' : 's'} placed. Good luck!`); });
  const deal = useAction(async () => {
    const { roundId } = round!;
    await send(roundId);
    untold.current = true; // events can be faster than the answer
    try { take(await api.post<RoundAnswer>(`/v1/rounds/${roundId}/play`, { clientSeed: seed })); } catch (e) { untold.current = false; throw e; }
    await loadBets();
  });
  const again = useAction(async () => { forgetRound(tableId); setSeed(newKey()); await openSolo(); });

  const staked = own.reduce((a, b) => a + BigInt(b.amount), 0n);
  const settled = own.length > 0 && own.every((b) => b.payout !== null);
  const paid = own.reduce((a, b) => a + BigInt(b.payout ?? 0), 0n);
  const staged = totalOf(chips);
  const busy = place.busy || deal.busy;
  const status = !round ? 'Waiting for the next round' : round.state === 'VOIDED' ? 'The round was called off, stakes are returned' : preparing ? 'A new shoe is shuffled. Betting opens in a moment'
    : over(round) ? (told ? 'The round is over' : 'The cards are dealt') : betting || round.state === 'OPEN' ? (solo ? 'Place your bets' : left > 0 ? `Place your bets: ${left} s` : 'No more bets') : 'No more bets';
  // The cards tell it first.
  const outcome = !told || !over(round) || !settled ? null : paid > staked ? `You get ${money(paid)}` : paid === staked ? `Your stake comes back: ${money(paid)}` : paid > 0n ? `You get ${money(paid)} back` : 'No win this time';
  const results = past.filter((r) => told || r.roundId !== round?.roundId).flatMap((r) => dealOf(r.results) ?? []);
  const problem = error ?? loaded.error ?? place.error ?? deal.error ?? again.error;
  const commitment = round?.shoe?.commitment;
  return (
    <div className="table-page baccarat-page">
      <h1>Baccarat {solo && <span className="tag">just you</span>}</h1>
      <section className="card" aria-label="Round">
        <strong data-testid="round-state">{status}</strong>
        <p aria-live="polite" data-testid="outcome" className={outcome && paid > staked ? 'win' : 'hint'}>{outcome}</p>
        {connection === 'connecting' && <p className="hint">Connecting …</p>}
      </section>
      {problem && <Notice kind="error">{problem}</Notice>}
      <BaccaratTable beat={beat} moving={moving} caughtUp={caughtUp} areas={areas} onBet={betting && !busy ? (type) => setChips((c) => [...c, { spot: type, amount: chip * unit }]) : null} />
      {solo && over(round) ? <div className="actions after"><Button kind="primary" busy={again.busy} onClick={() => void again.go()}>Next round</Button></div> : (
        <section className="controls card" aria-label="Chips">
          <div className="chips" role="radiogroup" aria-label="Value of a chip">
            {CHIPS.map((c) => <label key={String(c)} className={`chip v${c}`}><input type="radio" name="chip" checked={chip === c} onChange={() => setChip(c)} /><span>{short(c * unit, currency.exponent)}</span></label>)}
          </div>
          <div className="actions">
            <Button disabled={chips.length === 0 || busy} onClick={() => setChips((c) => c.slice(0, -1))}>Undo</Button>
            <Button disabled={chips.length === 0 || busy} onClick={() => setChips([])}>Clear</Button>
            {solo ? <Button kind="primary" busy={deal.busy} disabled={!betting || staged + staked === 0n} onClick={() => void deal.go()}>{`Deal: ${money(staged + staked)}`}</Button>
              : <Button kind="primary" busy={place.busy} disabled={!betting || staged === 0n} onClick={() => void place.go()}>{staged === 0n ? 'Place bets' : `Place bets: ${money(staged)}`}</Button>}
          </div>
        </section>
      )}
      {changed && <Notice kind="warning">The bets, payouts or limits of this table have changed. Look at them before you go on.</Notice>}
      {message && <Notice kind="success">{message}</Notice>}
      <TableSwitches {...switches} />
      {!solo && <Scoreboard results={results} />}
      {rules && (
        <details className="card">
          <summary>Rules, limits and returns</summary>
          <p className="hint">Nobody decides anything in baccarat: two cards each, and a third one by fixed rules. Nearest to nine wins. On a tie, stakes on player and banker come back.</p>
          <div className="scroll"><table data-testid="returns"><thead><tr><th scope="col">Bet</th><th scope="col">Pays</th><th scope="col" className="number">Limits</th><th scope="col" className="number">Return to players</th></tr></thead>
            <tbody>{offered(rules, code).map((t) => { const l = rules.limits[code]![t]!; return <tr key={t}><td>{BET_LABELS[t]}</td><td>{pays(t, rules.rules)}</td><td className="number">{short(BigInt(l.min), currency.exponent)} to {short(BigInt(l.max), currency.exponent)}</td><td className="number">{returnText(rules, t)}</td></tr>; })}</tbody></table></div>
        </details>
      )}
      {!solo && round?.shoe && (
        <details className="card">
          <summary>How the cards of this shoe are bound</summary>
          <p className="hint">The whole shoe was shuffled before the first bet on it. This is its fingerprint (SHA-256). It stays the same until the shoe is finished; then the order is published, and everybody can compare.</p>
          <code data-testid="shoe-commitment">{commitment ?? 'The shoe is being shuffled.'}</code>
          <p className="hint">Cards used before this round: {round.shoe.start}</p>
        </details>
      )}
      {solo && round && (
        <details className="card">
          <summary>How to check that this round is fair</summary>
          <p className="hint">The server had chosen its seed before you chose yours. This is its fingerprint (SHA-256):</p>
          <code data-testid="commitment">{round.commitment}</code>
          {round.state === 'OPEN' ? <Field label="Your seed" value={seed} maxLength={128} onChange={(e) => setSeed(e.target.value.replace(/[^A-Za-z0-9_.:=+/-]/g, ''))} hint="Change it to whatever you like. Both seeds together decide the order of the shoe." />
            : <p className="hint">Your seed: <code data-testid="client-seed">{round.clientSeed}</code>{round.serverSeed && <><br />Seed of the server: <code data-testid="server-seed">{round.serverSeed}</code></>}</p>}
        </details>
      )}
      {dialog}
    </div>
  );
}

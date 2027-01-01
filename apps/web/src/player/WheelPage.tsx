import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, messageOf } from '../shared/api';
import { amountText, moneyText } from '../shared/money';
import { Button, Notice, useAction, useLoaded } from '../shared/ui';
import { betsOf, versionOf } from './baccaratModel';
import { secondsUntil } from './blackjackModel';
import { DealerFigure } from './DealerFigure';
import { Live } from './live';
import { useRealityCheck } from './RealityCheck';
import { useKeyed } from './requests';
import { stakeOn, totalOf, type Chips } from './roulette';
import { useSession } from './session';
import { Stack } from './TableParts';
import { TableSwitches, useShow, useSwitches } from './useTableShow';
import {
  KIND_LABELS, WHEEL_TITLE, applyWheelEvent, countsOf, isBonusKind, lowestReturnOf, newerRound, offeredKinds, paysText, resultText, returnOf, segmentsOf, wheelRoundOf, type Kind, type Result, type Round, type RoundAnswer, type WheelTableRules,
} from './wheelModel';
import { BonusStage, KindMark, TopSlot, Wheel } from './WheelScenes';
import { START, follow, rest, type Beat } from './wheelShow';
import './table.css';
import './wheel.css';

interface MyBet { betId: string; roundId: string; betType: string; amount: string; state: string; payout: string | null; fullPayout?: string; currency: string }
interface PastRound { roundId: string; results: Result }
const CHIPS = [1n, 5n, 25n, 100n];
const SHOWN = 20;
const over = (r: Round | null): boolean => r !== null && ['RESOLVED', 'SETTLING', 'SETTLED', 'VOIDED'].includes(r.state);
const short = (n: bigint, exponent: number): string => amountText(n, exponent).replace(/\.0+$/, '');
const sum = (list: readonly MyBet[], of: (b: MyBet) => string | null | undefined): bigint => list.reduce((a, b) => a + BigInt(of(b) ?? 0), 0n);

/** The money wheel: one wheel and one presenter for everybody at the table. */
export function WheelPage({ tableId }: { tableId: string }) {
  const { api, currency, refresh, me } = useSession();
  const [round, setRound] = useState<Round | null>(null);
  const [past, setPast] = useState<PastRound[]>([]);
  const [mine, setMine] = useState<MyBet[]>([]);
  const [chips, setChips] = useState<Chips>([]);
  const [chip, setChip] = useState(CHIPS[0]!);
  const [clock, setClock] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [connection, setConnection] = useState<'live' | 'connecting'>('connecting');
  const [error, setError] = useState<string>();
  const [message, setMessage] = useState<string>();
  const code = currency.currency;
  const fail = useCallback((e: unknown) => setError(messageOf(e)), []);
  const { look: checkSession, dialog } = useRealityCheck(fail);

  const config = round?.config ?? null;
  // A round is paid by the version that it was opened with. So they are loaded anew when a round has another one than the last.
  const loaded = useLoaded<WheelTableRules>(() => api.get(`/v1/tables/${tableId}/rules${round ? `?roundId=${encodeURIComponent(round.roundId)}` : ''}`), [api, tableId, config]);
  /** Those of this round, or none: odds that are not paid are never shown. */
  const rules = loaded.data && (config === null || versionOf(loaded.data) === config) ? loaded.data : undefined;
  const { error: unknown, reload } = loaded;
  useEffect(() => { if (unknown !== undefined) void reload(); }, [round?.roundId]); // the next round is the next chance
  const [changed, setChanged] = useState(false);
  const known = useRef<string>(undefined);
  useEffect(() => {
    if (!rules || config === null) return;
    const seen = JSON.stringify([rules.rules, rules.limits, rules.maxWin]);
    if (known.current !== undefined && known.current !== seen) { setChips([]); setChanged(true); }
    known.current = seen;
  }, [rules, config]);

  const take = useCallback((v: RoundAnswer) => { setClock(Date.parse(v.serverTime) - Date.now()); setRound((old) => newerRound(old, wheelRoundOf(v))); }, []);
  const loadBets = useCallback(async () => { setMine((await api.get<{ items: MyBet[] }>('/v1/history?limit=50')).items); }, [api]);
  /** The result is there, and the wheel has not shown it yet: until then the balance says nothing either. */
  const untold = useRef(false);
  const load = useCallback(async () => {
    const [{ round: r }, { results }] = await Promise.all([api.get<{ round: RoundAnswer | null }>(`/v1/tables/${tableId}/round`), api.get<{ results: PastRound[] }>(`/v1/tables/${tableId}/results`)]);
    if (r) take(r);
    setPast(results);
    await Promise.all([loadBets(), untold.current ? undefined : refresh()]);
  }, [api, loadBets, refresh, tableId, take]);

  useEffect(() => {
    void load().catch(fail);
    // Several events come together when a round ends: one look at the server is enough for them.
    let soon: ReturnType<typeof setTimeout> | undefined;
    const later = () => { clearTimeout(soon); soon = setTimeout(() => void Promise.all([loadBets(), untold.current ? undefined : refresh()]).catch(fail), 150); };
    const live = new Live({
      channels: [`table:${tableId}`, 'me'], ticket: async () => (await api.post('/v1/realtime/ticket')).ticket,
      url: (t) => `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/v1/realtime?ticket=${encodeURIComponent(t)}`,
      onState: setConnection, onClock: setClock, onReload: () => void load().catch(fail),
      onEvent: ({ channel, event, payload: p }) => {
        if (channel === 'me') return later();
        setRound((r) => applyWheelEvent(r, event, p));
        if (event === 'round.opened') setMessage(undefined);
        if (event === 'round.resolved') setPast((l) => [...l.filter((x) => x.roundId !== p.roundId), { roundId: p.roundId, results: p.results }]);
      },
    }).start();
    const tick = setInterval(() => setNow(Date.now()), 250);
    return () => { live.stop(); clearInterval(tick); clearTimeout(soon); };
  }, [api, fail, load, loadBets, refresh, tableId]);
  useEffect(() => { setChips([]); }, [code]);

  const left = secondsUntil(round?.closesAt, now, clock);
  const betting = round?.state === 'OPEN' && rules !== undefined && left > 0 && me.status === 'active';
  const switches = useSwitches();
  /** Bets are closed by the clock a moment before the server says so. */
  const closed = round?.state === 'OPEN' && left === 0;
  const seen = useMemo(() => (closed && round ? { ...round, state: 'LOCKED' as const } : round), [closed, round]);
  const { beat, moving, caughtUp } = useShow<Round, Beat>(seen, { start: START, follow: (s, r, { instant }) => follow(s, r, { instant, rules: rules?.rules ?? null }), rest }, switches);

  /** The result has been shown: from now on it can be told in other places too. */
  const told = beat.scene.result !== null || round?.state === 'VOIDED';
  const waits = over(round) && !told;
  // Set while rendering: an answer that comes between this and an effect must not tell it.
  untold.current = waits || round?.state === 'BONUS' || round?.state === 'DRAWING' || round?.state === 'LOCKED';
  useEffect(() => { if (told) void refresh().catch(fail); }, [told, refresh, fail]);

  const own = useMemo(() => mine.filter((b) => b.roundId === round?.roundId && ['PENDING', 'ACCEPTED', 'SETTLED'].includes(b.state)), [mine, round?.roundId]);
  const money = (n: bigint) => moneyText(n, currency.exponent, code);
  const unit = 10n ** BigInt(currency.exponent);
  const kinds = rules ? offeredKinds(rules, code) : [];
  const winner: Kind | null = beat.scene.wheel.stopped && beat.scene.wheel.index !== null && rules ? rules.rules.wheel[beat.scene.wheel.index]! : null;

  const keyed = useKeyed();
  /** What is refused stays on the board, with the reason. */
  const place = useAction(async () => {
    const { roundId } = round!;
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
        problems.push(`${KIND_LABELS[type as Kind]}: ${messageOf(e)}`);
        if (e instanceof ApiError && (e.reason === 'betting_closed' || e.code === 'INSUFFICIENT_FUNDS')) break;
      }
    }
    await Promise.all([loadBets(), refresh()]);
    if (problems.length > 0) throw new ApiError(400, 'BETS', problems.join(' '));
    setMessage(`${count} bet${count === 1 ? '' : 's'} placed. Good luck!`);
  });

  const staked = sum(own, (b) => b.amount);
  const settled = own.length > 0 && own.every((b) => b.payout !== null);
  const paid = sum(own, (b) => b.payout);
  const full = sum(own, (b) => b.fullPayout ?? b.payout);
  const staged = totalOf(chips);
  const status = !round ? 'Waiting for the next round' : round.state === 'VOIDED' ? 'The round was called off, stakes are returned' : round.state === 'OPEN' && left > 0 ? `Place your bets: ${left} s`
    : !over(round) ? (beat.scene.bonus ? 'The bonus is played' : 'No more bets') : told ? 'The round is over' : beat.scene.bonus ? 'The bonus is played' : 'The wheel turns';
  // The wheel tells it first.
  const outcome = !told || !over(round) || round?.state === 'VOIDED' || !settled ? null
    : full > paid ? `You get ${money(paid)}: the most that one player can win in a round. Without this limit it would have been ${money(full)}` : paid > staked ? `You get ${money(paid)}` : paid > 0n ? `You get ${money(paid)} back` : 'No win this time';
  const history = past.filter((r) => told || r.roundId !== round?.roundId);
  const counts = countsOf(history.map((r) => r.results));
  const problem = error ?? loaded.error ?? place.error;
  const most = rules?.maxWin?.[code];
  const lower = rules && kinds.some((k) => lowestReturnOf(rules, k, code) !== null);
  return (
    <div className="table-page wheel-page">
      <h1>{WHEEL_TITLE}</h1>
      <section className="card" aria-label="Round">
        <strong data-testid="round-state">{status}</strong>
        <p aria-live="polite" data-testid="outcome" className={outcome && paid > staked ? 'win' : 'hint'}>{outcome}</p>
        {connection === 'connecting' && <p className="hint">Connecting …</p>}
      </section>
      {problem && <Notice kind="error">{problem}</Notice>}
      <div className={`felt studio ${moving ? 'moving' : 'still'}`}>
        <section className="host" aria-label="Presenter" data-testid="dealer">
          <p className="bubble" role="status" aria-label="The presenter says" data-testid="dealer-says">{beat.say}</p>
          <DealerFigure pose={beat.pose} presenter />
        </section>
        <div className="stages">
        {rules && (
          <div className="wheel-stage">
            {rules.rules.topSlot && <TopSlot slot={beat.scene.topSlot} hit={winner !== null && typeof beat.scene.topSlot === 'object' && beat.scene.topSlot?.segment === winner} />}
            <Wheel segments={rules.rules.wheel} scene={beat.scene.wheel} ms={beat.ms} moving={moving} />
          </div>
        )}
        {rules && beat.scene.bonus && <BonusStage key={round?.roundId} scene={beat.scene.bonus} rules={rules.rules} ms={beat.ms} moving={moving} />}
        </div>
        <div className="wheel-areas" role="group" aria-label="Places for bets">
          {kinds.map((kind) => {
            const bets = own.filter((b) => b.betType === kind && b.currency === code);
            const placed = sum(bets, (b) => b.amount);
            const down = stakeOn(chips, kind);
            const pays = paysText(kind, rules!.rules);
            const won = told && bets.length > 0 && winner === kind;
            const lost = told && bets.length > 0 && winner !== null && winner !== kind;
            return (
              <button key={kind} type="button" className={`wheel-area ${kind} ${winner === kind ? 'won' : ''}`} data-spot={kind} disabled={!betting || place.busy} onClick={() => setChips((c) => [...c, { spot: kind, amount: chip * unit }])}
                aria-label={[`${KIND_LABELS[kind]}, pays ${pays}`, ...(down > 0n ? [`${short(down, currency.exponent)} to be placed`] : []), ...(placed > 0n ? [`${short(placed, currency.exponent)} placed`] : [])].join(', ')}>
                <span className="name">{KIND_LABELS[kind]}</span>
                <span className="odds">{pays}</span>
                <span className="amounts">{placed > 0n && !lost && <Stack kind={won ? 'won' : 'stake'} />}{placed > 0n && <span>{short(placed, currency.exponent)}</span>}{down > 0n && <span className="staged">+{short(down, currency.exponent)}</span>}</span>
              </button>
            );
          })}
        </div>
      </div>
      <section className="controls card" aria-label="Chips">
        <div className="chips" role="radiogroup" aria-label="Value of a chip">
          {CHIPS.map((c) => <label key={String(c)} className={`chip v${c}`}><input type="radio" name="chip" checked={chip === c} onChange={() => setChip(c)} /><span>{short(c * unit, currency.exponent)}</span></label>)}
        </div>
        <div className="actions">
          <Button disabled={chips.length === 0 || place.busy} onClick={() => setChips((c) => c.slice(0, -1))}>Undo</Button>
          <Button disabled={chips.length === 0 || place.busy} onClick={() => setChips([])}>Clear</Button>
          <Button kind="primary" busy={place.busy} disabled={!betting || staged === 0n} onClick={() => void place.go()}>{staged === 0n ? 'Place bets' : `Place bets: ${money(staged)}`}</Button>
        </div>
      </section>
      {changed && <Notice kind="warning">The bets, payouts or limits of this table have changed. Look at them before you go on.</Notice>}
      {message && <Notice kind="success">{message}</Notice>}
      <TableSwitches {...switches} />
      <section className="card" aria-label="Last results">
        <h2>Last results</h2>
        {history.length === 0 ? <p className="hint">None yet.</p> : (
          <ol className="strip" data-testid="strip" reversed>{history.slice(-SHOWN).reverse().map((r) => <li key={r.roundId} aria-label={resultText(r.results)}><KindMark kind={r.results.wheel.segment} />{(isBonusKind(r.results.wheel.segment) || r.results.topSlotHit) && <span>{r.results.multiplier}×</span>}</li>)}</ol>
        )}
        {rules && history.length > 0 && (
          <div className="scroll"><table data-testid="stats"><caption className="hint">{history.length === 1 ? 'The last round. It says' : `The last ${history.length} rounds. They say`} nothing about the next one.</caption>
            <thead><tr><th scope="col">Segment</th><th scope="col" className="number">Came</th><th scope="col" className="number">On average</th></tr></thead>
            <tbody>{kinds.map((k) => <tr key={k}><td>{KIND_LABELS[k]}</td><td className="number">{counts[k]}</td><td className="number">{((history.length * segmentsOf(rules.rules, k)) / rules.rules.wheel.length).toFixed(1)}</td></tr>)}</tbody></table></div>
        )}
      </section>
      {rules && (
        <details className="card">
          <summary>Rules, limits and returns</summary>
          <p className="hint">The wheel has {rules.rules.wheel.length} segments, and each is as likely as any other. A bet wins if the wheel stops at its kind: it pays what the table says to one, and the stake comes back.</p>
          <ul className="hint">
            {rules.rules.topSlot && <li>Top slot: after the last bet it names one kind, or none, and a multiplier. If the wheel stops at that kind, what it pays is multiplied.</li>}
            <li>Coin Flip: red and blue get a multiplier each. The coin says which one counts.</li>
            <li>Target Hunt: a multiplier lies behind each of {rules.rules.targetHunt.multipliers.reduce((a, m) => a + m.count, 0)} targets. One is drawn.</li>
            <li>Pachinko: the puck falls into one of {rules.rules.pachinko.slots.length} slots. At 2× everything doubles and it falls again, at most {rules.rules.pachinko.maxDrops} times; the last time the slots that double are closed.</li>
            <li>Grand Wheel: one of three flappers counts. At 2× or 3× everything is multiplied and the wheel turns again, at most {rules.rules.grandWheel.maxSpins} times; the last time it stops only at a multiplier.</li>
            <li><strong>Nothing that you choose in a bonus changes its result.</strong> All results are drawn by the server after the last bet, those of a bonus when the wheel has stopped, and they are the same for everybody.</li>
            <li>No bet pays more than {rules.rules.maxMultiplier.toLocaleString('en')} to 1.</li>
            {most !== undefined && <li data-testid="max-win">One player gets at most {money(BigInt(most))} from a round, stakes included. Whatever would be more is not paid.</li>}
          </ul>
          <div className="scroll"><table data-testid="returns"><thead><tr><th scope="col">Bet</th><th scope="col">Pays</th><th scope="col" className="number">Segments</th><th scope="col" className="number">Limits</th><th scope="col" className="number">Return to players</th>{lower && <th scope="col" className="number">At the highest stake</th>}</tr></thead>
            <tbody>{kinds.map((k) => { const l = rules.limits[code]![k]!; return <tr key={k}><td>{KIND_LABELS[k]}</td><td>{paysText(k, rules.rules)}</td><td className="number">{segmentsOf(rules.rules, k)}</td><td className="number">{short(BigInt(l.min), currency.exponent)} to {short(BigInt(l.max), currency.exponent)}</td><td className="number">{returnOf(rules, k)}</td>{lower && <td className="number">{lowestReturnOf(rules, k, code) ?? returnOf(rules, k)}</td>}</tr>; })}</tbody></table></div>
        </details>
      )}
      {dialog}
    </div>
  );
}

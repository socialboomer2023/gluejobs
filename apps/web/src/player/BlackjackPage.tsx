import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, messageOf, newKey } from '../shared/api';
import { moneyText } from '../shared/money';
import { Button, Field, Notice, useAction } from '../shared/ui';
import { Actions, HandTable } from './Blackjack';
import { applyEvent, deciding, newer, roundOf, secondsUntil, sums, totalText, type OwnSeat, type Round, type RoundAnswer } from './blackjackModel';
import { Live } from './live';
import { useSession } from './session';
import { sumOf } from './tableShow';
import { TableSwitches, useSwitches, useTableShow } from './useTableShow';
import './table.css';

interface OwnAnswer { round: RoundAnswer; seats: OwnSeat[] }
const CHIPS = [1n, 5n, 25n, 100n];
const over = (r: Round | null): boolean => r !== null && ['RESOLVED', 'SETTLING', 'SETTLED', 'VOIDED'].includes(r.state);

/** `solo`: a round for this player alone, whenever they like, provably fair. Otherwise a table with other people and its own rhythm. */
export function BlackjackPage({ tableId, solo }: { tableId: string; solo: boolean }) {
  const { api, currency, refresh, me } = useSession();
  const [round, setRound] = useState<Round | null>(null);
  const [own, setOwn] = useState<{ roundId: string; seats: OwnSeat[] }>({ roundId: '', seats: [] });
  const [clock, setClock] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [connection, setConnection] = useState<'live' | 'connecting'>('connecting');
  const [stake, setStake] = useState(0n);
  const [seed, setSeed] = useState(newKey);
  const [error, setError] = useState<string>();
  const code = currency.currency;
  const unit = 10n ** BigInt(currency.exponent);
  const current = useRef<Round | null>(null);
  current.current = round;

  const take = useCallback((v: RoundAnswer) => { setClock(Date.parse(v.serverTime) - Date.now()); setRound((old) => newer(old, roundOf(v))); }, []);
  const takeOwn = useCallback((v: OwnAnswer) => { take(v.round); setOwn({ roundId: v.round.roundId, seats: v.seats }); }, [take]);
  /** The own seats of a round. Most people at a table have none: that is no error. */
  const loadOwn = useCallback(async (roundId: string) => {
    try { takeOwn(await api.get<OwnAnswer>(`/v1/rounds/${roundId}/hand`)); } catch (e) { if (!(e instanceof ApiError) || e.status !== 404) throw e; }
  }, [api, takeOwn]);

  /** The key under which the next round of a single player was opened: a page that is loaded again finds the same one. */
  const slot = `gp-round-${tableId}`;
  const openSolo = useCallback(async () => {
    for (;;) {
      const roundKey = sessionStorage.getItem(slot) ?? newKey();
      sessionStorage.setItem(slot, roundKey);
      const r = await api.post<RoundAnswer>('/v1/instant-rounds', { roundKey, tableId });
      if (r.state !== 'VOIDED' && !(r.state === 'OPEN' && Date.parse(r.closesAt) < Date.parse(r.serverTime) + 30_000)) { take(r); return r; }
      sessionStorage.removeItem(slot);
    }
  }, [api, slot, tableId, take]);
  const load = useCallback(async () => {
    const r = solo ? await openSolo() : (await api.get<{ round: RoundAnswer | null }>(`/v1/tables/${tableId}/round`)).round;
    if (r) { take(r); await loadOwn(r.roundId); }
    await refresh();
  }, [api, loadOwn, openSolo, refresh, solo, tableId, take]);

  useEffect(() => {
    const fail = (e: unknown) => setError(messageOf(e));
    void load().catch(fail);
    if (me.status === 'active') void api.post('/v1/play-session').catch(fail);
    let soon: ReturnType<typeof setTimeout> | undefined;
    const later = () => { clearTimeout(soon); soon = setTimeout(() => { const r = current.current; void Promise.all([r ? loadOwn(r.roundId) : undefined, refresh()]).catch(fail); }, 120); };
    const live = new Live({
      channels: solo ? ['me'] : [`table:${tableId}`, 'me'], ticket: async () => (await api.post('/v1/realtime/ticket')).ticket,
      url: (t) => `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/v1/realtime?ticket=${encodeURIComponent(t)}`,
      onState: setConnection, onClock: setClock, onReload: () => void load().catch(fail),
      onEvent: (e) => { setRound((r) => applyEvent(r, e.event, e.payload)); if (e.event !== 'round.opened') later(); },
    }).start();
    const tick = setInterval(() => setNow(Date.now()), 250);
    // Who sits down is not announced: while bets are taken, the table is looked at now and then.
    const look = setInterval(() => { if (!solo && current.current?.state === 'OPEN') void api.get(`/v1/tables/${tableId}/round`).then((a) => { if (a.round) take(a.round); }, () => undefined); }, 2_500);
    return () => { live.stop(); clearInterval(tick); clearInterval(look); clearTimeout(soon); };
  }, [api, load, loadOwn, me.status, refresh, solo, tableId, take]);

  const seats = useMemo(() => (own.roundId === round?.roundId ? own.seats : []), [own, round?.roundId]);
  const betting = round?.state === 'OPEN' && secondsUntil(round.closesAt, now, clock) > 0 && me.status === 'active';
  const next = round?.state === 'PLAYING' ? deciding(seats) : undefined;
  const nextView = round?.hand?.seats.find((s) => s.seat === next?.seat);
  const { staked, paid } = sums(seats);

  const switches = useSwitches();
  /** Bets are closed by the clock a moment before the server says so. */
  const closed = !solo && round?.state === 'OPEN' && secondsUntil(round.closesAt, now, clock) === 0;
  const seen = useMemo(() => (closed && round ? { ...round, state: 'LOCKED' as const } : round), [closed, round]);
  const ownSeats = useMemo(() => (solo ? [0] : seats.map((s) => s.seat)), [seats, solo]);
  const { beat, moving, caughtUp } = useTableShow(seen, { solo, own: ownSeats, urgent: next !== undefined, still: switches.still, sound: switches.sound });
  const nextHand = nextView?.hands[nextView.active ?? 0];
  const about = nextHand && round?.hand ? `You have ${totalText(nextHand)}, the dealer shows ${sumOf(round.hand.dealer.cards).soft ? 'an ace' : round.hand.dealer.total}.` : undefined;

  /** A request keeps its key for as long as nobody knows what became of it, so that sending it again does nothing twice. */
  const keys = useRef(new Map<string, string>());
  const keyed = async <T,>(name: string, send: (key: string) => Promise<T>): Promise<T> => {
    const key = keys.current.get(name) ?? newKey();
    keys.current.set(name, key);
    try { const r = await send(key); keys.current.delete(name); return r; } catch (e) { if (!(e instanceof ApiError && e.retryable)) keys.current.delete(name); throw e; }
  };
  const bet = (roundId: string, seat: number) => keyed(`bet ${roundId} ${seat} ${stake}`, (betKey) => api.post(`/v1/rounds/${roundId}/bets`, { betKey, currency: code, amount: stake.toString(), selection: { seat } }));

  const sit = useAction(async (seat: number) => { await bet(round!.roundId, seat); await Promise.all([loadOwn(round!.roundId), refresh()]); });
  const deal = useAction(async () => {
    const { roundId } = round!;
    // The stake may lie there already, when only the answer was lost.
    if (seats.length === 0) await bet(roundId, 0);
    await api.post(`/v1/rounds/${roundId}/play`, { clientSeed: seed });
    await Promise.all([loadOwn(roundId), refresh()]);
  });
  const again = useAction(async () => { sessionStorage.removeItem(slot); setSeed(newKey()); await openSolo(); });
  const act = useAction(async (action: string) => {
    const { roundId, hand } = round!;
    const { seat, turn } = hand!.seats.find((s) => s.seat === next!.seat)!;
    try {
      takeOwn(await keyed(`${roundId} ${seat} ${turn} ${action}`, (actionId) => api.post<OwnAnswer>(`/v1/rounds/${roundId}/actions`, { seat, turn, action, actionId })));
    } catch (e) {
      await loadOwn(roundId); // the hand may have gone on
      if (!(e instanceof ApiError && e.reason === 'stale_turn')) throw e;
    }
    await refresh();
  });

  const left = secondsUntil(round?.closesAt, now, clock);
  const money = (n: bigint) => moneyText(n, currency.exponent, code);
  const status = !round ? 'Waiting for the next round' : round.state === 'VOIDED' ? 'Nobody has bet, or the round was called off' : over(round) ? (caughtUp ? 'The hand is over' : 'The dealer plays')
    : round.state === 'OPEN' ? (solo ? 'Place your bet' : left > 0 ? `Place your bets: ${left} s` : 'No more bets') : next ? 'Your turn' : round.state === 'PLAYING' && (caughtUp || round.hand?.version !== 0) ? 'Others are deciding' : 'Dealing';
  // The cards tell it first.
  const outcome = !caughtUp || !over(round) || paid === null ? null : paid > staked ? `You get ${money(paid)}` : paid === staked ? `Your stake comes back: ${money(paid)}` : paid > 0n ? `You get ${money(paid)} back` : 'No win this time';
  return (
    <div className="table-page blackjack">
      <h1>Blackjack {solo && <span className="tag">just you</span>}</h1>
      <section className="card" aria-label="Round">
        <strong data-testid="round-state">{status}</strong>
        <p aria-live="polite" data-testid="outcome" className={outcome && paid !== null && paid > staked ? 'win' : 'hint'}>{outcome}</p>
        {connection === 'connecting' && <p className="hint">Connecting …</p>}
      </section>
      {error && <Notice kind="error">{error}</Notice>}
      <HandTable seats={round?.seats ?? 1} hand={round?.hand ?? null} beat={beat} moving={moving} taken={round?.taken ?? []} own={seats} alone={solo} exponent={currency.exponent} left={(by) => secondsUntil(by, now, clock)} stake={money(stake)} onSit={!solo && betting && stake > 0n && !sit.busy ? (n) => void sit.go(n) : null} />
      {next && nextView && <Actions seat={next} several={seats.length > 1} about={about} exponent={currency.exponent} seconds={secondsUntil(nextView.decideBy, now, clock)} busy={act.busy} onAct={(a) => void act.go(a)} />}
      {(sit.error ?? deal.error ?? again.error ?? act.error) && <Notice kind="error">{sit.error ?? deal.error ?? again.error ?? act.error}</Notice>}
      {round?.state === 'OPEN' && (
        <section className="card stake" aria-label="Your stake">
          <div className="chips">{CHIPS.map((c) => <button key={String(c)} type="button" className={`chip v${c}`} aria-label={`Add ${money(c * unit)}`} onClick={() => setStake((s) => s + c * unit)}><span>{String(c)}</span></button>)}</div>
          <div className="actions">
            <Button disabled={stake === 0n} onClick={() => setStake(0n)}>Clear</Button>
            {solo ? <Button kind="primary" busy={deal.busy} disabled={!betting || (stake === 0n && seats.length === 0)} onClick={() => void deal.go()}>{`Deal: ${money(seats.length > 0 ? staked : stake)}`}</Button> : <p>Stake per seat: <strong data-testid="stake">{money(stake)}</strong></p>}
          </div>
        </section>
      )}
      {solo && over(round) && <Button kind="primary" busy={again.busy} onClick={() => void again.go()}>Next hand</Button>}
      <TableSwitches {...switches} />
      {solo && round && (
        <details className="card">
          <summary>How to check that this hand is fair</summary>
          <p className="hint">The server had chosen its seed before you chose yours. This is its fingerprint (SHA-256):</p>
          <code data-testid="commitment">{round.commitment}</code>
          {round.state === 'OPEN' ? <Field label="Your seed" value={seed} maxLength={128} onChange={(e) => setSeed(e.target.value.replace(/[^A-Za-z0-9_.:=+/-]/g, ''))} hint="Change it to whatever you like. Both seeds together decide the order of the shoe." />
            : <p className="hint">Your seed: <code>{seed}</code>{round.serverSeed && <><br />Seed of the server: <code data-testid="server-seed">{round.serverSeed}</code></>}</p>}
        </details>
      )}
    </div>
  );
}

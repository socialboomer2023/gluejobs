import { useState, type FormEvent } from 'react';
import { ApiError } from '../shared/api';
import { moneyText, parseAmount } from '../shared/money';
import { Button, Dialog, Field, Notice, Select, useAction, useLoaded, when } from '../shared/ui';
import { useSession } from './session';

interface Limit { currency: string; kind: string; period: string; amount: string | null; pending: { amount: string | null; applyAfter: string } | null }
interface PlaySession { id: string; startedAt: string; playedMs: number; realityCheckDue: boolean }
const KINDS = { deposit: 'Deposits', wager: 'Stakes', loss: 'Losses' } as const;
const PERIODS = { day: 'per day', week: 'per week', month: 'per month' } as const;
const span = (days: number): string => (days === 1 ? '24 hours' : days < 60 ? `${days} days` : days < 365 ? `${Math.round(days / 30)} months` : days === 365 ? '1 year' : `${Math.round(days / 365)} years`);
export const playedText = (ms: number): string => { const m = Math.floor(ms / 60_000); return m < 60 ? `${m} minute${m === 1 ? '' : 's'}` : `${Math.floor(m / 60)} h ${m % 60} min`; };

export function Safer({ onStatus }: { onStatus: () => Promise<void> }) {
  const { api, me, currency } = useSession();
  const limits = useLoaded<{ limits: Limit[] }>(() => api.get('/v1/limits'), [api]);
  const play = useLoaded<{ session: PlaySession | null }>(() => api.get('/v1/play-session'), [api]);
  const config = useLoaded<{ exclusionDays: number[] }>(() => api.get('/v1/config'), [api]);
  const [form, setForm] = useState({ kind: 'loss', period: 'day', amount: '' });
  const [saved, setSaved] = useState<string>();
  const [days, setDays] = useState<number>();
  const [asking, setAsking] = useState(false);

  const save = useAction(async (kind: string, period: string, typed: string | null) => {
    setSaved(undefined);
    const minor = typed === null ? null : parseAmount(typed, currency.exponent);
    if (typed !== null && minor === null) throw new ApiError(400, 'VALIDATION', 'Enter an amount such as 100.00');
    const r = await api.put('/v1/limits', { currency: currency.currency, kind, period, amount: minor?.toString() ?? null });
    setSaved(r.outcome === 'pending' ? `Saved. A higher limit, or none, only counts from ${when(r.pending.applyAfter)}. Until then the present one stays.` : 'Saved. It counts from now on.');
    await limits.reload();
  });
  const end = useAction(async (id: string) => { await api.post(`/v1/play-session/${id}/end`); await play.reload(); });
  const exclude = useAction(async () => { await api.post('/v1/self-exclusion', { days, confirm: true }); setAsking(false); await onStatus(); });
  const submit = (e: FormEvent) => { e.preventDefault(); void save.go(form.kind, form.period, form.amount); };
  const session = play.data?.session;

  return (
    <>
      <h1>Safer gambling</h1>
      <div className="columns">
        <section className="card">
          <h2>Your limits in {currency.currency}</h2>
          {limits.error && <Notice kind="error">{limits.error}</Notice>}
          <ul className="limits">
            {limits.data?.limits.filter((l) => l.currency === currency.currency).map((l) => (
              <li key={`${l.kind}${l.period}`}>
                <span><strong>{KINDS[l.kind as keyof typeof KINDS]} {PERIODS[l.period as keyof typeof PERIODS]}</strong>{l.amount === null ? 'none' : `at most ${moneyText(l.amount, currency.exponent, l.currency)}`}{l.pending && <em>{l.pending.amount === null ? 'none' : moneyText(l.pending.amount, currency.exponent, l.currency)} from {when(l.pending.applyAfter)}</em>}</span>
                {l.amount !== null && <Button busy={save.busy} onClick={() => void save.go(l.kind, l.period, null)}>Remove</Button>}
              </li>
            ))}
            {limits.data && !limits.data.limits.some((l) => l.currency === currency.currency) && <li className="hint">You have not set any.</li>}
          </ul>
          <form onSubmit={submit} aria-label="Set a limit">
            <div className="pair">
              <Select label="What" value={form.kind} onChange={(e) => setForm((f) => ({ ...f, kind: e.target.value }))}>{Object.entries(KINDS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select>
              <Select label="How long" value={form.period} onChange={(e) => setForm((f) => ({ ...f, period: e.target.value }))}>{Object.entries(PERIODS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select>
            </div>
            <Field label="At most" name="limit" inputMode="decimal" required value={form.amount} onChange={(e) => setForm((f) => ({ ...f, amount: e.target.value }))} hint="Lower limits count at once. Higher ones only after a time to think." />
            {save.error && <Notice kind="error">{save.error}</Notice>}
            {saved && <Notice kind="success">{saved}</Notice>}
            <Button kind="primary" type="submit" busy={save.busy}>Set limit</Button>
          </form>
        </section>
        <div>
          <section className="card">
            <h2>Time played</h2>
            {session ? <><p>You have been playing for <strong>{playedText(session.playedMs)}</strong>.</p><Button busy={end.busy} onClick={() => void end.go(session.id)}>End this session</Button></> : <p className="hint">You are not playing at the moment.</p>}
            {end.error && <Notice kind="error">{end.error}</Notice>}
          </section>
          <section className="card">
            <h2>Take a break</h2>
            {me.status === 'self_excluded' ? <p>You are excluded{me.selfExcludedUntil && <> until <strong>{when(me.selfExcludedUntil)}</strong></>}. You can make it longer, but nobody can make it shorter.</p> : <p>You can exclude yourself from playing and depositing. Nobody can lift that before the time is over, not even our support.</p>}
            <div className="choices" role="radiogroup" aria-label="How long">
              {config.data?.exclusionDays.map((d) => <label key={d}><input type="radio" name="days" checked={days === d} onChange={() => setDays(d)} /> {span(d)}</label>)}
            </div>
            <Button kind="danger" disabled={days === undefined} onClick={() => setAsking(true)}>Exclude me</Button>
          </section>
        </div>
      </div>
      {asking && (
        <Dialog title={`Exclude yourself for ${span(days!)}?`}>
          <p>From now on you cannot play or deposit. This cannot be undone before the time is over.</p>
          {exclude.error && <Notice kind="error">{exclude.error}</Notice>}
          <div className="actions"><Button onClick={() => setAsking(false)}>No, go back</Button><Button kind="danger" busy={exclude.busy} onClick={() => void exclude.go()}>Yes, exclude me</Button></div>
        </Dialog>
      )}
    </>
  );
}

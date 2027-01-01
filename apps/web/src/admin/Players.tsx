import { useState, type FormEvent } from 'react';
import { ApiError, newKey } from '../shared/api';
import { changeText, moneyText, parseAmount } from '../shared/money';
import { Button, Field, Notice, Select, useAction, useLoaded, when } from '../shared/ui';
import { State, exponentOf, useConsole, type MoneyRequest } from './console';
import { RequestCard } from './Requests';

export function Players() {
  const { api } = useConsole();
  const [q, setQ] = useState('');
  const [found, setFound] = useState<{ playerId: string; username: string | null; email: string | null }[]>();
  const search = useAction(async () => { const r = (await api.get(`/v1/players?q=${encodeURIComponent(q.trim())}`)).players; setFound(r); if (r.length === 1) location.hash = `#/player/${r[0].playerId}`; });
  return (
    <>
      <h1>Players</h1>
      <form className="search card" role="search" onSubmit={(e) => { e.preventDefault(); void search.go(); }}>
        <Field label="Player id, user name or e-mail address" name="q" required value={q} onChange={(e) => setQ(e.target.value)} />
        <Button kind="primary" type="submit" busy={search.busy}>Search</Button>
      </form>
      {search.error && <Notice kind="error">{search.error}</Notice>}
      {found?.length === 0 && <Notice>Nobody found.</Notice>}
      {!!found?.length && <div className="scroll card"><table><thead><tr><th scope="col">User name</th><th scope="col">E-mail</th><th scope="col">Player id</th></tr></thead><tbody>{found.map((p) => <tr key={p.playerId}><td><a href={`#/player/${p.playerId}`}>{p.username ?? '(no account)'}</a></td><td>{p.email}</td><td><code>{p.playerId}</code></td></tr>)}</tbody></table></div>}
    </>
  );
}

interface Detail {
  player: { id: string; status: string; selfExcludedUntil: string | null; jurisdiction: string; kycLevel: number };
  account: { username: string; email: string; createdAt: string; lastLoginAt: string | null } | null;
  balances: { currency: string; kind: string; exponent: number; cash: string; reserved: string }[] | null;
  limits: { currency: string; kind: string; period: string; amount: string | null }[] | null;
  entries: { id: string; kind: string; currency: string; createdAt: string; cash: string; reserved: string }[] | null;
  history: { betId: string; currency: string; amount: string; betType: string; state: string; payout: string | null; createdAt: string; results: { number?: number; winner?: string; player?: { total: number }; banker?: { total: number } } | null }[] | null;
  deposits: { depositId: string; currency: string; amount: string; state: string; reason: string | null; card: { brand: string; last4: string }; createdAt: string; refund: { state: string } | null }[] | null;
  requests: MoneyRequest[];
  unavailable: string[];
}

export function PlayerPage({ playerId }: { playerId: string }) {
  const { api, config, can } = useConsole();
  const { data: d, error, reload } = useLoaded<Detail>(() => api.get(`/v1/players/${playerId}`), [api, playerId]);
  if (error && !d) return <Notice kind="error">{error}</Notice>;
  if (!d) return <p role="status">Loading …</p>;
  const money = (minor: string, code: string) => moneyText(minor, exponentOf(config, code), code);
  return (
    <>
      <p><a href="#/">All players</a></p>
      <h1>{d.account?.username ?? 'Player'} <State of={d.player.status} /></h1>
      {error && <Notice kind="error">{error}</Notice>}
      {d.unavailable.length > 0 && <Notice kind="warning">Not available at the moment: {d.unavailable.join(', ')}.</Notice>}
      <div className="columns">
        <section className="card" aria-labelledby="account"><h2 id="account">Account</h2>
          <dl className="facts">
            <dt>Player id</dt><dd><code>{d.player.id}</code></dd><dt>E-mail</dt><dd>{d.account?.email ?? '–'}</dd><dt>Jurisdiction</dt><dd>{d.player.jurisdiction}</dd><dt>KYC level</dt><dd>{d.player.kycLevel}</dd>
            {d.account && <><dt>Registered</dt><dd>{when(d.account.createdAt)}</dd><dt>Last login</dt><dd>{d.account.lastLoginAt ? when(d.account.lastLoginAt) : '–'}</dd></>}
            {d.player.selfExcludedUntil && <><dt>Excluded until</dt><dd>{when(d.player.selfExcludedUntil)}</dd></>}
          </dl>
          {can('player.block') && <StatusForm playerId={d.player.id} status={d.player.status} onDone={reload} />}
        </section>
        <section className="card" aria-labelledby="balances"><h2 id="balances">Balances</h2>
          <table data-testid="balances"><thead><tr><th scope="col">Currency</th><th scope="col" className="number">Cash</th><th scope="col" className="number">In play</th></tr></thead><tbody>{d.balances?.map((b) => <tr key={b.currency}><td>{b.currency} <span className="hint">{b.kind}</span></td><td className="number" data-testid={`cash-${b.currency}`}>{money(b.cash, b.currency)}</td><td className="number">{money(b.reserved, b.currency)}</td></tr>)}</tbody></table>
          <h2>Limits</h2>
          {d.limits?.length ? <ul>{d.limits.map((l) => <li key={`${l.currency}${l.kind}${l.period}`}>{l.kind} per {l.period}: {l.amount === null ? 'none' : money(l.amount, l.currency)}</li>)}</ul> : <p className="hint">The player has set none.</p>}
        </section>
      </div>
      {can('adjustment.create') && <AdjustForm playerId={d.player.id} active={d.player.status === 'active'} onDone={reload} />}
      {d.requests.length > 0 && <section><h2>Requests</h2>{d.requests.slice(0, 5).map((r) => <RequestCard key={r.requestId} request={r} onChanged={reload} />)}</section>}
      <section className="card"><h2>Ledger</h2><div className="scroll"><table data-testid="entries"><thead><tr><th scope="col">When</th><th scope="col">Kind</th><th scope="col" className="number">Cash</th><th scope="col" className="number">Reserved</th></tr></thead><tbody>{d.entries?.map((e) => <tr key={e.id}><td>{when(e.createdAt)}</td><td>{e.kind}</td><td className="number">{changeText(e.cash, exponentOf(config, e.currency), e.currency)}</td><td className="number">{changeText(e.reserved, exponentOf(config, e.currency), e.currency)}</td></tr>)}</tbody></table></div></section>
      <div className="columns">
        <section className="card"><h2>Deposits</h2><div className="scroll"><table><tbody>{d.deposits?.map((x) => <tr key={x.depositId}><td>{when(x.createdAt)}</td><td>**** {x.card.last4}</td><td className="number">{money(x.amount, x.currency)}</td><td><State of={x.state} /></td><td>{x.state === 'CREDITED' && x.refund === null && can('refund.create') && <RefundButton playerId={d.player.id} depositId={x.depositId} onDone={reload} />}</td></tr>)}</tbody></table></div></section>
        <section className="card"><h2>Bets</h2><div className="scroll"><table><tbody>{d.history?.map((b) => <tr key={b.betId}><td>{when(b.createdAt)}</td><td>{b.betType}</td><td className="number">{money(b.amount, b.currency)}</td><td>{b.results?.winner ? `${b.results.winner}, player ${b.results.player?.total} banker ${b.results.banker?.total}` : b.results?.number ?? '–'}</td><td className="number">{b.payout === null ? '–' : money(b.payout, b.currency)}</td></tr>)}</tbody></table></div></section>
      </div>
    </>
  );
}

function AdjustForm({ playerId, active, onDone }: { playerId: string; active: boolean; onDone: () => Promise<void> }) {
  const { api, config } = useConsole();
  const offered = config.currencies.filter((c) => c.adjustments && c.active);
  const [f, set] = useState({ currency: offered[0]?.code ?? '', amount: '', direction: 'credit', reasonCode: config.reasons[0]!.code, note: '', overrideReason: '' });
  const [key, setKey] = useState(newKey);
  const [done, setDone] = useState<MoneyRequest>();
  const change = (k: keyof typeof f) => (e: { target: { value: string } }) => { set((s) => ({ ...s, [k]: e.target.value })); setKey(newKey()); setDone(undefined); };
  const c = offered.find((x) => x.code === f.currency);
  const send = useAction(async () => {
    const amount = parseAmount(f.amount, c!.exponent);
    if (amount === null) throw new ApiError(400, 'VALIDATION', 'Enter an amount such as 50.00');
    // The same key as long as the form has not changed: whatever happens to the answer, sending it twice is one request.
    setDone(await api.post(`/v1/players/${playerId}/adjustments`, { currency: f.currency, amount: amount.toString(), direction: f.direction, reasonCode: f.reasonCode, note: f.note, idempotencyKey: key, ...(f.overrideReason ? { overrideReason: f.overrideReason } : {}) }));
    set((s) => ({ ...s, amount: '', note: '', overrideReason: '' }));
    setKey(newKey());
    await onDone();
  });
  if (!c) return <Notice>Adjustments are not configured for any currency.</Notice>;
  return (
    <form className="card" aria-label="Add or remove money" onSubmit={(e: FormEvent) => { e.preventDefault(); void send.go(); }}>
      <h2>Add or remove money</h2>
      <p className="hint">It happens at once while everything you have added and removed today, together, is below {moneyText(c.adjustments!.autoApproveBelow, c.exponent, c.code)}. From there on it needs {config.allowSelfApproval ? 'an approval' : 'the approval of another operator'}. It is not a deposit: it counts towards no limit, and the player sees it as an adjustment.</p>
      <div className="columns">
        <div>
          <div className="pair">
            <Select label="Direction" name="direction" value={f.direction} onChange={change('direction')}><option value="credit">Add</option><option value="debit">Remove</option></Select>
            <Select label="Currency" name="currency" value={f.currency} onChange={change('currency')}>{offered.map((x) => <option key={x.code}>{x.code}</option>)}</Select>
          </div>
          <Field label="Amount" name="amount" inputMode="decimal" required value={f.amount} onChange={change('amount')} placeholder="50.00" />
        </div>
        <div>
          <Select label="Reason" name="reasonCode" value={f.reasonCode} onChange={change('reasonCode')}>{config.reasons.map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}</Select>
          <Field label="Note" name="note" required minLength={10} value={f.note} onChange={change('note')} hint="At least 10 characters. No personal data." />
        </div>
      </div>
      {!active && f.direction === 'credit' && <Field label="Reason for the exception" name="overrideReason" required minLength={10} value={f.overrideReason} onChange={change('overrideReason')} hint="This player is not active. A credit has to be justified." />}
      {send.error && <Notice kind="error">{send.error}</Notice>}
      {done && <Notice kind={done.state === 'EXECUTED' ? 'success' : done.state === 'FAILED' ? 'error' : 'info'}>{done.state === 'EXECUTED' ? 'Done. The balance has changed.' : done.state === 'FAILED' ? `Not possible: ${done.failure?.replaceAll('_', ' ')}.` : 'The request waits for approval, see below.'}</Notice>}
      <Button kind="primary" type="submit" busy={send.busy}>{f.direction === 'credit' ? 'Add money' : 'Remove money'}</Button>
    </form>
  );
}

function RefundButton({ playerId, depositId, onDone }: { playerId: string; depositId: string; onDone: () => Promise<void> }) {
  const { api } = useConsole();
  const [note, setNote] = useState<string>();
  const [key] = useState(newKey);
  const send = useAction(async () => { await api.post(`/v1/players/${playerId}/deposits/${depositId}/refund`, { note, idempotencyKey: key }); setNote(undefined); await onDone(); });
  if (note === undefined) return <button type="button" className="link" onClick={() => setNote('')}>Refund …</button>;
  return <form onSubmit={(e) => { e.preventDefault(); void send.go(); }}><Field label="Why" required minLength={10} value={note} onChange={(e) => setNote(e.target.value)} error={send.error} /><Button type="submit" busy={send.busy}>Ask for a refund</Button></form>;
}

function StatusForm({ playerId, status, onDone }: { playerId: string; status: string; onDone: () => Promise<void> }) {
  const { api } = useConsole();
  const [f, set] = useState({ status: 'blocked', reason: '' });
  const send = useAction(async () => { await api.put(`/v1/players/${playerId}/status`, f); set((s) => ({ ...s, reason: '' })); await onDone(); });
  return (
    <form aria-label="Change status" onSubmit={(e) => { e.preventDefault(); void send.go(); }}>
      <h2>Change status</h2>
      <Select label="New status" value={f.status} onChange={(e) => set((s) => ({ ...s, status: e.target.value }))}>{['active', 'suspended', 'blocked'].filter((s) => s !== status).map((s) => <option key={s}>{s}</option>)}</Select>
      <Field label="Reason" required minLength={10} value={f.reason} onChange={(e) => set((s) => ({ ...s, reason: e.target.value }))} hint="At least 10 characters. No personal data." error={send.error} />
      <Button type="submit" busy={send.busy}>Change status</Button>
    </form>
  );
}

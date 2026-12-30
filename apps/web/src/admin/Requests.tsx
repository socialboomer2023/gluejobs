import { useState } from 'react';
import { moneyText } from '../shared/money';
import { Button, Dialog, Field, Notice, Select, useAction, useLoaded, when } from '../shared/ui';
import { State, exponentOf, useConsole, type Activation, type MoneyRequest } from './console';

const PERMISSION = { adjustment: 'adjustment.approve', deposit_refund: 'refund.approve', admin_change: 'admin.approve' } as const;

export function Requests() {
  const { api } = useConsole();
  const [state, setState] = useState('PENDING');
  const { data, error, reload } = useLoaded<{ requests: MoneyRequest[] }>(() => api.get(`/v1/requests?limit=100${state ? `&state=${state}` : ''}`), [api, state]);
  return (
    <>
      <h1>Requests</h1>
      <div className="search"><Select label="State" value={state} onChange={(e) => setState(e.target.value)}><option value="PENDING">Waiting for a decision</option><option value="EXECUTED">Executed</option><option value="REJECTED">Rejected</option><option value="FAILED">Failed</option><option value="">All</option></Select><Button onClick={() => void reload()}>Look again</Button></div>
      {error && <Notice kind="error">{error}</Notice>}
      <div style={{ marginTop: '1rem' }}>
        {data?.requests.length === 0 && <Notice>There is nothing here.</Notice>}
        {data?.requests.map((r) => <RequestCard key={r.requestId} request={r} onChanged={reload} />)}
      </div>
    </>
  );
}

const what = (r: MoneyRequest, exponent: number): string => {
  if (r.kind === 'admin_change') return `Operator: ${r.adminChange!.type.replaceAll('_', ' ')} ${r.adminChange!.username ?? r.adminChange!.adminId ?? ''} ${r.adminChange!.roles?.join(', ') ?? ''}`;
  const money = moneyText(r.amount!, exponent, r.currency!);
  return r.kind === 'deposit_refund' ? `Refund a deposit of ${money}` : r.direction === 'credit' ? `Add ${money}` : `Remove ${money}`;
};

export function RequestCard({ request: r, onChanged }: { request: MoneyRequest; onChanged: () => Promise<void> }) {
  const { api, me, config, can } = useConsole();
  const [note, setNote] = useState('');
  const [credentials, setCredentials] = useState<Activation>();
  const own = r.createdBy.adminId === me.adminId;
  const decide = useAction(async (yes: boolean) => {
    if (yes) { const a = await api.post(`/v1/requests/${r.requestId}/approve`, note ? { note } : {}); if (a.credentials) { setCredentials(a.credentials); return; } } else await api.post(`/v1/requests/${r.requestId}/reject`, { note: note || (own ? 'taken back by its maker' : 'rejected') });
    await onChanged();
  });
  const mayApprove = can(PERMISSION[r.kind]) && (!own || config.allowSelfApproval);
  return (
    <article className="card request" data-testid="request" aria-label={what(r, exponentOf(config, r.currency ?? ''))}>
      <p><strong>{what(r, exponentOf(config, r.currency ?? ''))}</strong> <State of={r.state} /> {r.autoApproved && <span className="hint">below the limit for approval</span>} {r.selfApproved && <span className="hint">approved by its maker</span>}</p>
      <p>{r.reasonCode && <><strong>{config.reasons.find((x) => x.code === r.reasonCode)?.label ?? r.reasonCode}:</strong> </>}{r.note}{r.overrideReason && <><br /><strong>Exception:</strong> {r.overrideReason}</>}</p>
      <p className="hint">Asked by {r.createdBy.username}, {when(r.createdAt)}{r.decidedBy && !r.autoApproved && <> · decided by {r.decidedBy.username}{r.decisionNote && <>: {r.decisionNote}</>}</>}{r.failure && <> · {r.failure.replaceAll('_', ' ')}</>}{r.playerId && <> · <a href={`#/player/${r.playerId}`}>player</a></>}</p>
      {decide.error && <Notice kind="error">{decide.error}</Notice>}
      {r.state === 'PENDING' && (mayApprove || own) && (
        <div>
          <Field label="Note on the decision" value={note} onChange={(e) => setNote(e.target.value)} />
          <div className="actions">{mayApprove && <Button kind="primary" busy={decide.busy} onClick={() => void decide.go(true)}>Approve</Button>}<Button busy={decide.busy} onClick={() => void decide.go(false)}>{own ? 'Take back' : 'Reject'}</Button></div>
        </div>
      )}
      {r.state === 'PENDING' && own && !mayApprove && <p className="hint">Somebody else has to approve this.</p>}
      {credentials && <ShownOnce credentials={credentials} onClose={() => { setCredentials(undefined); void onChanged(); }} />}
    </article>
  );
}

export function ShownOnce({ credentials: c, onClose }: { credentials: Activation; onClose: () => void }) {
  return (
    <Dialog title={`Login of ${c.username}`}>
      <p>{c.part === 'whole' ? 'Hand this code over in person.' : c.part === 'first' ? 'Hand this first half of the code over in person. It is good for something only when another superadmin has approved the request and has handed over the second half.' : 'Hand this second half of the code over in person. The first half is with whoever asked for this.'} It is shown only now. The operator opens "First login" on the login page and chooses a password: nobody else learns it.</p>
      <dl className="facts"><dt>User name</dt><dd><code>{c.username}</code></dd><dt>{c.part === 'whole' ? 'Code' : c.part === 'first' ? 'First half' : 'Second half'}</dt><dd><code>{c.activationCode}</code></dd>{c.expiresAt && <><dt>Good until</dt><dd>{when(c.expiresAt)}</dd></>}</dl>
      <div className="actions"><Button kind="primary" onClick={onClose}>I have noted it</Button></div>
    </Dialog>
  );
}

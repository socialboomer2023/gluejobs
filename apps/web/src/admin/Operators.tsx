import { useState } from 'react';
import { newKey } from '../shared/api';
import { Button, Field, Notice, useAction, useLoaded, when } from '../shared/ui';
import { State, useConsole, type Activation, type MoneyRequest, type Operator } from './console';
import { ShownOnce } from './Requests';

interface Role { role: string; rank: number; permissions: string[] }

export function Operators() {
  const { api, me, can } = useConsole();
  const { data, error, reload } = useLoaded<{ admins: Operator[]; roles: Role[] }>(() => api.get('/v1/admins'), [api]);
  const [f, set] = useState({ username: '', roles: ['viewer'], note: '' });
  const [reason, setReason] = useState('');
  const [credentials, setCredentials] = useState<Activation>();
  const [waiting, setWaiting] = useState(false);
  const change = useAction(async (method: 'POST' | 'PUT', path: string, body: object) => {
    setWaiting(false);
    // Not repeated by itself: a code is in the first answer only.
    const r = await api.once<{ request: MoneyRequest | null; credentials: Activation | null }>(method, path, { ...body, idempotencyKey: newKey() });
    if (r.credentials) setCredentials(r.credentials);
    setWaiting(r.request !== null);
    await reload();
  });
  const act = (a: Operator, what: string) => void change.go('POST', `/v1/admins/${a.adminId}/${what}`, { note: reason });
  return (
    <>
      <h1>Operators</h1>
      {(error ?? change.error) && <Notice kind="error">{error ?? change.error}</Notice>}
      {waiting && <Notice>Another superadmin has to approve this under Requests: it concerns a superadmin, or somebody who moves money.</Notice>}
      <section className="card">
        {can('admin.manage') && <Field label="Reason for changes" value={reason} onChange={(e) => setReason(e.target.value)} hint="At least 10 characters. Needed for every button in the list." />}
        <div className="scroll"><table data-testid="operators">
          <thead><tr><th scope="col">Name</th><th scope="col">Roles</th><th scope="col">State</th><th scope="col">Second factor</th><th scope="col">Last login</th><th scope="col">Change</th></tr></thead>
          <tbody>{data?.admins.map((a) => <tr key={a.adminId}><td>{a.username}</td><td>{a.roles.join(', ')}</td><td><State of={a.status} />{a.awaitingActivation && <span className="hint"> has not set up their login yet</span>}</td><td>{a.twoFactor ? 'yes' : 'no'}</td><td>{a.lastLoginAt ? when(a.lastLoginAt) : 'never'}</td>
            <td>{can('admin.manage') && a.adminId !== me.adminId && <div className="actions"><Button disabled={reason.trim().length < 10} busy={change.busy} onClick={() => act(a, a.status === 'active' ? 'disable' : 'enable')}>{a.status === 'active' ? 'Disable' : 'Enable'}</Button><Button disabled={reason.trim().length < 10} busy={change.busy} onClick={() => act(a, 'reset-credentials')}>New login</Button></div>}</td></tr>)}</tbody>
        </table></div>
      </section>
      {can('admin.manage') && (
        <form className="card" aria-label="Add an operator" onSubmit={(e) => { e.preventDefault(); void change.go('POST', '/v1/admins', { username: f.username, roles: f.roles, note: f.note }); }}>
          <h2>Add an operator</h2>
          <Field label="User name" name="username" required value={f.username} onChange={(e) => set((s) => ({ ...s, username: e.target.value }))} />
          <fieldset className="field"><legend>Roles</legend>{data?.roles.map((r) => <label className="check" key={r.role} title={r.permissions.join(', ')}><input type="checkbox" checked={f.roles.includes(r.role)} onChange={(e) => set((s) => ({ ...s, roles: e.target.checked ? [...s.roles, r.role] : s.roles.filter((x) => x !== r.role) }))} /> <span><strong>{r.role}</strong> <span className="hint">{r.permissions.join(', ')}</span></span></label>)}</fieldset>
          <Field label="Why" name="note" required minLength={10} value={f.note} onChange={(e) => set((s) => ({ ...s, note: e.target.value }))} hint="At least 10 characters" />
          <Button kind="primary" type="submit" busy={change.busy} disabled={f.roles.length === 0}>Add</Button>
        </form>
      )}
      {credentials && <ShownOnce credentials={credentials} onClose={() => setCredentials(undefined)} />}
    </>
  );
}

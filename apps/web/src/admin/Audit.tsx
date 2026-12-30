import { useState } from 'react';
import { Button, Notice, useAction, useLoaded, when } from '../shared/ui';
import { useConsole } from './console';

interface Entry { seq: number; at: string; actorName: string; action: string; targetType: string | null; targetId: string | null; address: string | null; before: unknown; after: unknown; detail: Record<string, unknown> }

export function Audit() {
  const { api } = useConsole();
  const { data, error } = useLoaded<{ entries: Entry[]; next: number | null }>(() => api.get('/v1/audit?limit=50'), [api]);
  const [older, setOlder] = useState<{ entries: Entry[]; next: number | null }>();
  const [check, setCheck] = useState<{ ok: boolean; entries: number; brokenAt: number | null }>();
  const next = older ? older.next : data?.next;
  const more = useAction(async () => { const r = await api.get(`/v1/audit?limit=50&before=${next}`); setOlder((o) => ({ entries: [...(o?.entries ?? []), ...r.entries], next: r.next })); });
  const verify = useAction(async () => { setCheck(await api.get('/v1/audit/verify')); });
  const say = (e: Entry) => [e.before && `before ${JSON.stringify(e.before)}`, e.after && `after ${JSON.stringify(e.after)}`, Object.keys(e.detail).length > 0 && JSON.stringify(e.detail)].filter(Boolean).join('\n');
  return (
    <>
      <h1>Audit trail</h1>
      <div className="actions" style={{ marginBottom: '1rem' }}><Button busy={verify.busy} onClick={() => void verify.go()}>Check the chain</Button></div>
      {check && <Notice kind={check.ok ? 'success' : 'error'}>{check.ok ? `Unbroken: ${check.entries} entries.` : `Broken${check.brokenAt === null ? ' at its end' : ` at entry ${check.brokenAt}`}. Do not change anything and tell your security team.`}</Notice>}
      {(error ?? verify.error ?? more.error) && <Notice kind="error">{error ?? verify.error ?? more.error}</Notice>}
      <div className="scroll card"><table data-testid="audit">
        <thead><tr><th scope="col">#</th><th scope="col">When</th><th scope="col">Who</th><th scope="col">What</th><th scope="col">Details</th></tr></thead>
        <tbody>{[...(data?.entries ?? []), ...(older?.entries ?? [])].map((e) => <tr key={e.seq}><td>{e.seq}</td><td>{when(e.at)}</td><td>{e.actorName}<br /><span className="hint">{e.address}</span></td><td>{e.action.replaceAll('_', ' ')}<br /><span className="hint">{e.targetId}</span></td><td><pre>{say(e)}</pre></td></tr>)}</tbody>
      </table></div>
      {next && <Button busy={more.busy} onClick={() => void more.go()}>Show older entries</Button>}
    </>
  );
}

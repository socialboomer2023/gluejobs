import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { Api, ApiError } from '../shared/api';
import { Button, Field, Notice, useAction, useRoute } from '../shared/ui';
import { Audit } from './Audit';
import { ConsoleContext, type Config, type Console, type Me } from './console';
import { Operators } from './Operators';
import { PlayerPage, Players } from './Players';
import { Requests } from './Requests';

/** Often enough that a token (15 minutes) never runs out while somebody works, and only then. */
const RENEW_MS = 5 * 60_000;

export function App() {
  const [me, setMe] = useState<Me>();
  const [config, setConfig] = useState<Config>();
  const [notice, setNotice] = useState<string>();
  const route = useRoute();
  const api = useMemo(() => new Api({ base: '/admin-api', onLoggedOut: () => { setMe(undefined); setNotice('The session has ended. Log in again.'); } }), []);
  const enter = useCallback(async () => {
    const m = await api.get<Me>('/v1/me');
    if (!m.mustChangePassword) setConfig(await api.get<Config>('/v1/config'));
    setNotice(undefined);
    setMe(m);
  }, [api]);
  const leave = useCallback(async () => { await api.post('/v1/auth/logout').catch(() => undefined); api.token = null; setMe(undefined); setConfig(undefined); location.hash = ''; }, [api]);

  useEffect(() => {
    if (!me) return;
    let used = true;
    const work = () => { used = true; };
    for (const e of ['keydown', 'pointerdown']) addEventListener(e, work);
    // Renewed only if somebody has done something: an open page alone must not keep a session alive.
    const t = setInterval(() => { if (!used) return; used = false; void api.once<{ token: string }>('POST', '/v1/auth/renew', {}).then((r) => { api.token = r.token; }).catch(() => undefined); }, RENEW_MS);
    return () => { clearInterval(t); for (const e of ['keydown', 'pointerdown']) removeEventListener(e, work); };
  }, [me, api]);

  if (!me) return <Login api={api} onIn={enter} notice={notice} />;
  if (me.mustChangePassword || !config) return <main className="auth"><NewPassword api={api} first onDone={enter} /></main>;
  const can = (p: string) => me.permissions.includes(p);
  const console_: Console = { api, me, config, can };
  const pages = [['', 'Players', 'player.read'], ['requests', 'Requests', 'request.read'], ['audit', 'Audit trail', 'audit.read'], ['operators', 'Operators', 'admin.read'], ['account', 'My account', 'player.read']].filter(([, , p]) => can(p!));
  const player = /^player\/([0-9a-f-]{36})$/i.exec(route)?.[1];
  return (
    <ConsoleContext.Provider value={console_}>
      <header className="top">
        <span className="brand"><img src="/icon.svg" alt="" /> Admin console</span>
        <nav aria-label="Main">{pages.map(([p, label]) => <a key={p} href={`#/${p}`} aria-current={route === p || (p === '' && player) ? 'page' : undefined}>{label}</a>)}</nav>
        <div className="wallet"><span><strong>{me.username}</strong> <span className="hint">{me.roles.join(', ')}</span></span><Button onClick={() => void leave()}>Log out</Button></div>
      </header>
      {config.allowSelfApproval && <Notice kind="warning">Development mode: you may approve your own requests. Production refuses that.</Notice>}
      <main id="main">
        {player ? <PlayerPage key={player} playerId={player} /> : route === 'requests' ? <Requests /> : route === 'audit' ? <Audit /> : route === 'operators' ? <Operators /> : route === 'account' ? <><h1>My account</h1><NewPassword api={api} onDone={async () => undefined} /></> : <Players />}
      </main>
    </ConsoleContext.Provider>
  );
}

function Login({ api, onIn, notice }: { api: Api; onIn: () => Promise<void>; notice?: string | undefined }) {
  const [f, set] = useState({ username: '', password: '', code: '' });
  const [needsCode, setNeedsCode] = useState(false);
  const [first, setFirst] = useState(false);
  const [ready, setReady] = useState(false);
  const { busy, error, go } = useAction(async () => {
    try {
      api.token = (await api.once<{ token: string }>('POST', '/v1/auth/login', { username: f.username, password: f.password, ...(needsCode ? { code: f.code.replace(/\s/g, '') } : {}) })).token;
    } catch (e) {
      if (e instanceof ApiError && e.reason === 'code_required') { setNeedsCode(true); return; }
      throw e;
    }
    await onIn();
  });
  if (first) return <FirstLogin api={api} onDone={(username) => { set({ username, password: '', code: '' }); setNeedsCode(false); setFirst(false); setReady(true); }} onBack={() => setFirst(false)} />;
  const submit = (e: FormEvent) => { e.preventDefault(); void go(); };
  return (
    <main className="auth">
      <div className="brand big"><img src="/icon.svg" alt="" /> Admin console</div>
      <form className="card" onSubmit={submit}>
        <h1>Log in</h1>
        {notice && <Notice>{notice}</Notice>}
        {ready && <Notice kind="success">Your login is ready. Wait for the next code of your app if you use one.</Notice>}
        {error && <Notice kind="error">{error}</Notice>}
        <Field label="User name" name="username" autoComplete="username" required value={f.username} onChange={(e) => set((s) => ({ ...s, username: e.target.value }))} />
        <Field label="Password" name="password" type="password" autoComplete="current-password" required value={f.password} onChange={(e) => set((s) => ({ ...s, password: e.target.value }))} />
        {needsCode && <Field label="Code of your app" name="code" inputMode="numeric" autoComplete="one-time-code" autoFocus required value={f.code} onChange={(e) => set((s) => ({ ...s, code: e.target.value }))} hint="Six digits. Each code works once." />}
        <Button kind="primary" type="submit" busy={busy}>Log in</Button>
      </form>
      <p className="center"><button type="button" className="link" onClick={() => setFirst(true)}>First login? Set it up with your code</button></p>
      <p className="hint center">Every login is recorded.</p>
    </main>
  );
}

/** The operator sets up a login with the code that others have handed over. The password and the second factor are theirs alone. */
function FirstLogin({ api, onDone, onBack }: { api: Api; onDone: (username: string) => void; onBack: () => void }) {
  const [f, set] = useState({ username: '', code: '', next: '', again: '', totp: '' });
  const [known, setKnown] = useState<{ username: string; otpauthUri: string | null }>();
  const { busy, error, go } = useAction(async () => {
    if (!known) { setKnown(await api.once<{ username: string; otpauthUri: string | null }>('POST', '/v1/auth/activation', { username: f.username, code: f.code })); return; }
    if (f.next !== f.again) throw new ApiError(400, 'VALIDATION', 'The two passwords are not the same.');
    await api.once('POST', '/v1/auth/activation/complete', { username: f.username, code: f.code, password: f.next, ...(known.otpauthUri ? { totp: f.totp.replace(/\s/g, '') } : {}) });
    onDone(known.username);
  });
  const field = (k: keyof typeof f, label: string, more: object = {}) => <Field label={label} name={k} required value={f[k]} onChange={(e) => set((s) => ({ ...s, [k]: e.target.value }))} {...more} />;
  return (
    <main className="auth">
      <div className="brand big"><img src="/icon.svg" alt="" /> Admin console</div>
      <form className="card" onSubmit={(e) => { e.preventDefault(); void go(); }}>
        <h1>First login</h1>
        {error && <Notice kind="error">{error}</Notice>}
        {!known ? <>{field('username', 'User name', { autoComplete: 'username' })}{field('code', 'Code', { autoComplete: 'off', hint: 'If two people gave you a half each: the first half, then the second.' })}</> : (
          <>
            <p>Welcome, {known.username}.</p>
            {known.otpauthUri && <><p>Add this account to your app for one-time codes. Do not show it to anybody, also not to whoever gave you the code.</p><dl className="facts"><dt>Key</dt><dd><code data-testid="totp-key">{new URL(known.otpauthUri).searchParams.get('secret')}</code></dd><dt>Address</dt><dd><a href={known.otpauthUri}>open in an app on this device</a></dd></dl></>}
            {field('next', 'New password (at least 12 characters)', { type: 'password', autoComplete: 'new-password' })}{field('again', 'The same again', { type: 'password', autoComplete: 'new-password' })}
            {known.otpauthUri && field('totp', 'Code of your app', { inputMode: 'numeric', autoComplete: 'one-time-code' })}
          </>
        )}
        <Button kind="primary" type="submit" busy={busy}>{known ? 'Set up my login' : 'Continue'}</Button>
      </form>
      <p className="center"><button type="button" className="link" onClick={onBack}>Back to the login</button></p>
    </main>
  );
}

function NewPassword({ api, first = false, onDone }: { api: Api; first?: boolean; onDone: () => Promise<void> }) {
  const [f, set] = useState({ now: '', next: '', again: '' });
  const [done, setDone] = useState(false);
  const { busy, error, go } = useAction(async () => {
    setDone(false);
    if (f.next !== f.again) throw new ApiError(400, 'VALIDATION', 'The two new passwords are not the same.');
    await api.once('POST', '/v1/auth/password', { currentPassword: f.now, newPassword: f.next });
    set({ now: '', next: '', again: '' });
    setDone(true);
    await onDone();
  });
  const field = (k: keyof typeof f, label: string, complete: string) => <Field label={label} name={k} type="password" autoComplete={complete} required value={f[k]} onChange={(e) => set((s) => ({ ...s, [k]: e.target.value }))} />;
  return (
    <form className="card" onSubmit={(e) => { e.preventDefault(); void go(); }}>
      <h2>{first ? 'Choose a password of your own' : 'Change the password'}</h2>
      {first && <p>The present one was given to you by somebody else.</p>}
      {error && <Notice kind="error">{error}</Notice>}
      {done && <Notice kind="success">Changed. Your other sessions have ended.</Notice>}
      {field('now', 'Present password', 'current-password')}{field('next', 'New password (at least 12 characters)', 'new-password')}{field('again', 'The new one again', 'new-password')}
      <Button kind="primary" type="submit" busy={busy}>Change password</Button>
    </form>
  );
}

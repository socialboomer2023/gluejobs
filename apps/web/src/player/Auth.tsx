import { useState, type FormEvent } from 'react';
import type { Api } from '../shared/api';
import { Button, Field, Notice, useAction } from '../shared/ui';

export function Auth({ api, onIn, notice }: { api: Api; onIn: () => Promise<void>; notice?: string | undefined }) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [f, set] = useState({ username: '', email: '', password: '', adult: false });
  const { busy, error, go, clear } = useAction(async () => {
    const r = mode === 'login'
      ? await api.once('POST', '/v1/auth/login', { identifier: f.username, password: f.password })
      : await api.once('POST', '/v1/auth/register', { username: f.username, email: f.email, password: f.password, ageConfirmed: true });
    api.token = r.accessToken;
    await onIn();
  });
  const submit = (e: FormEvent) => { e.preventDefault(); void go(); };
  const change = (k: 'username' | 'email' | 'password') => (e: { target: { value: string } }) => set((s) => ({ ...s, [k]: e.target.value }));
  const login = mode === 'login';
  return (
    <main className="auth">
      <div className="brand big"><img src="/icon.svg" alt="" /> Roulette <span className="tag">demo</span></div>
      <form className="card" onSubmit={submit}>
        <h1>{login ? 'Log in' : 'Create an account'}</h1>
        {notice && <Notice>{notice}</Notice>}
        {error && <Notice kind="error">{error}</Notice>}
        <Field label={login ? 'User name or e-mail' : 'User name'} name="username" autoComplete="username" required value={f.username} onChange={change('username')} {...(login ? {} : { hint: '3 to 30 letters, digits, dots, dashes or underscores' })} />
        {!login && <Field label="E-mail" name="email" type="email" autoComplete="email" required value={f.email} onChange={change('email')} />}
        <Field label="Password" name="password" type="password" autoComplete={login ? 'current-password' : 'new-password'} required value={f.password} onChange={change('password')} {...(login ? {} : { minLength: 12, hint: 'At least 12 characters. A few words are easier to remember than signs.' })} />
        {!login && <label className="check"><input type="checkbox" name="adult" required checked={f.adult} onChange={(e) => set((s) => ({ ...s, adult: e.target.checked }))} /> I am old enough to gamble where I live</label>}
        <Button kind="primary" type="submit" busy={busy}>{login ? 'Log in' : 'Create account'}</Button>
        <p className="switch">{login ? 'New here?' : 'Have an account?'} <button type="button" className="link" onClick={() => { clear(); setMode(login ? 'register' : 'login'); }}>{login ? 'Create an account' : 'Log in'}</button></p>
      </form>
      <p className="hint center">A demonstration with money that is worth nothing.</p>
    </main>
  );
}

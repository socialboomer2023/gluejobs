// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { App } from './App';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

/** The API of the back office, as far as a login needs it. */
function server(routes: Record<string, (body: any) => [number, unknown]>) {
  const calls: { path: string; body: any; auth: string | undefined }[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const path = url.replace('/admin-api', '').split('?')[0]!;
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ path, body, auth: (init.headers as Record<string, string>).authorization });
    const [status, answer] = routes[path]?.(body) ?? [404, { error: { code: 'NOT_FOUND', message: 'x', detail: {} } }];
    return new Response(JSON.stringify(answer), { status });
  });
  return calls;
}
const me = { adminId: 'a', username: 'maria', status: 'active', roles: ['viewer'], mustChangePassword: false, twoFactor: true, createdAt: '', lastLoginAt: null, permissions: ['player.read'] };
const config = { currencies: [], reasons: [{ code: 'x', label: 'x' }], allowSelfApproval: false, twoFactor: 'required' };
const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

it('asks for the code of the app after the password, and shows only what the role allows', async () => {
  const calls = server({
    '/v1/auth/login': (b) => (b.code === '123456' ? [200, { token: 'TOKEN' }] : [401, { error: { code: 'UNAUTHENTICATED', message: 'enter the code', detail: { reason: 'code_required' } } }]), '/v1/me': () => [200, me], '/v1/config': () => [200, config],
  });
  render(<App />);
  fill('User name', 'maria');
  fill('Password', 'secret words here');
  fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
  await screen.findByLabelText('Code of your app');
  fill('Code of your app', '123 456');
  fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
  await screen.findByRole('heading', { name: 'Players' });
  expect(calls.at(-1)!.auth).toBe('Bearer TOKEN');
  expect(screen.queryByRole('link', { name: 'Operators' })).toBeNull();
  expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain('TOKEN');
});
it('whoever was given a password must choose another one first', async () => {
  let must = true;
  const calls = server({ '/v1/auth/login': () => [200, { token: 'T' }], '/v1/me': () => [200, { ...me, mustChangePassword: must }], '/v1/config': () => [200, config], '/v1/auth/password': () => { must = false; return [200, { ok: true }]; } });
  render(<App />);
  fill('User name', 'maria');
  fill('Password', 'given by somebody');
  fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
  await screen.findByRole('heading', { name: 'Choose a password of your own' });
  fill('Present password', 'given by somebody');
  fill('New password (at least 12 characters)', 'my own long password');
  fill('The new one again', 'something else');
  fireEvent.click(screen.getByRole('button', { name: 'Change password' }));
  await screen.findByText('The two new passwords are not the same.');
  expect(calls.some((c) => c.path === '/v1/auth/password')).toBe(false);
  fill('The new one again', 'my own long password');
  fireEvent.click(screen.getByRole('button', { name: 'Change password' }));
  await waitFor(() => expect(screen.getByRole('heading', { name: 'Players' })).toBeDefined());
});
it('the first login: the code first, then the operator chooses a password and adds the key to an app', async () => {
  const calls = server({ '/v1/auth/activation': () => [200, { username: 'maria', expiresAt: '', otpauthUri: 'otpauth://totp/x:maria?secret=THEKEY&issuer=x' }], '/v1/auth/activation/complete': (b) => (b.totp === '123456' ? [200, { ok: true }] : [400, { error: { code: 'VALIDATION', message: 'the code of the app is not right', detail: { reason: 'totp' } } }]) });
  render(<App />);
  fireEvent.click(screen.getByRole('button', { name: /First login/ }));
  fill('User name', 'Maria');
  fill('Code', 'AAAA-BBBB');
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
  expect((await screen.findByTestId('totp-key')).textContent).toBe('THEKEY');
  fill('New password (at least 12 characters)', 'my own long password');
  fill('The same again', 'my own wrong password');
  fill('Code of your app', '000 000');
  fireEvent.click(screen.getByRole('button', { name: 'Set up my login' }));
  await screen.findByText('The two passwords are not the same.');
  fill('The same again', 'my own long password');
  fireEvent.click(screen.getByRole('button', { name: 'Set up my login' }));
  await waitFor(() => expect(screen.getByRole('alert').textContent).not.toContain('same'));
  fill('Code of your app', '123 456');
  fireEvent.click(screen.getByRole('button', { name: 'Set up my login' }));
  await screen.findByText(/Your login is ready/);
  expect(calls.at(-1)!.body).toEqual({ username: 'Maria', code: 'AAAA-BBBB', password: 'my own long password', totp: '123456' });
  expect((screen.getByLabelText('User name') as HTMLInputElement).value).toBe('maria');
});

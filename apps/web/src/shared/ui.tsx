import { useCallback, useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes } from 'react';
import { messageOf } from './api';

export function Field({ label, hint, error, ...input }: { label: string; hint?: ReactNode; error?: string | undefined } & InputHTMLAttributes<HTMLInputElement>) {
  const id = useId();
  const more = hint || error ? `${id}-more` : undefined;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input id={id} aria-describedby={more} aria-invalid={error ? true : undefined} {...input} />
      {more && <p id={more} className={error ? 'error-text' : 'hint'}>{error ?? hint}</p>}
    </div>
  );
}
export function Select({ label, children, ...select }: { label: string; children: ReactNode } & SelectHTMLAttributes<HTMLSelectElement>) {
  const id = useId();
  return <div className="field"><label htmlFor={id}>{label}</label><select id={id} {...select}>{children}</select></div>;
}
export function Button({ kind = 'plain', busy = false, children, ...b }: { kind?: 'primary' | 'plain' | 'danger'; busy?: boolean } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" {...b} className={`button ${kind} ${b.className ?? ''}`} disabled={b.disabled || busy} aria-busy={busy || undefined}>{children}</button>;
}
/** Read out when it appears. */
export function Notice({ kind = 'info', children }: { kind?: 'info' | 'error' | 'success' | 'warning'; children: ReactNode }) {
  return <div className={`notice ${kind}`} role={kind === 'error' ? 'alert' : 'status'}>{children}</div>;
}

/** A question that has to be answered: the page behind it cannot be used meanwhile. */
export function Dialog({ title, children }: { title: string; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => { const d = ref.current; if (d && !d.open) d.showModal?.(); return () => d?.close?.(); }, []);
  return <dialog ref={ref} aria-labelledby={id} onCancel={(e) => e.preventDefault()}><h2 id={id}>{title}</h2>{children}</dialog>;
}

/** Something that is loaded, with the last good answer while it is loaded again. */
export function useLoaded<T>(load: () => Promise<T>, deps: readonly unknown[]): { data: T | undefined; error: string | undefined; reload: () => Promise<void> } {
  const [state, set] = useState<{ data?: T; error?: string }>({});
  const latest = useRef(0);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const reload = useCallback(async () => {
    const mine = ++latest.current;
    try { const data = await load(); if (mine === latest.current) set({ data }); } catch (e) { if (mine === latest.current) set((s) => ({ ...s, error: messageOf(e) })); }
  }, deps);
  useEffect(() => { void reload(); return () => { latest.current++; }; }, [reload]);
  return { data: state.data, error: state.error, reload };
}

/** An action behind a button: once at a time, with its error in words. */
export function useAction<A extends unknown[]>(run: (...a: A) => Promise<void>): { busy: boolean; error: string | undefined; go: (...a: A) => Promise<void>; clear: () => void } {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const active = useRef(false);
  const go = async (...a: A) => {
    if (active.current) return;
    active.current = true;
    setBusy(true);
    setError(undefined);
    try { await run(...a); } catch (e) { setError(messageOf(e)); } finally { active.current = false; setBusy(false); }
  };
  return { busy, error, go, clear: () => setError(undefined) };
}

/** The part of the address after `#/`. */
export function useRoute(): string {
  const read = () => location.hash.replace(/^#\/?/, '');
  const [route, set] = useState(read);
  useEffect(() => { const changed = () => { set(read()); scrollTo(0, 0); }; addEventListener('hashchange', changed); return () => removeEventListener('hashchange', changed); }, []);
  return route;
}

export const when = (iso: string): string => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' });

/** Postgres stores neither NUL (U+0000), in `text` and `jsonb`, nor half of a surrogate pair, in `jsonb`. Everything else it does. */
export const isStorableText = (v: string): boolean => !/[\u0000\p{Surrogate}]/u.test(v); // with the flag, `Surrogate` matches only a half that stands alone

/**
 * Whether every text in a plain value, keys included, can be stored. Without recursion, so that no depth can overflow the stack.
 * Bytes are not text.
 */
export function holdsOnlyStorableText(value: unknown): boolean {
  const open: unknown[] = [value];
  while (open.length > 0) {
    const v = open.pop();
    if (typeof v === 'string') { if (!isStorableText(v)) return false; continue; }
    if (Array.isArray(v)) { for (const x of v) open.push(x); continue; }
    if (typeof v !== 'object' || v === null || ArrayBuffer.isView(v)) continue;
    for (const [key, x] of Object.entries(v)) { if (!isStorableText(key)) return false; open.push(x); }
  }
  return true;
}

export const UNSTORABLE_TEXT = { message: 'text must not contain NUL or incomplete characters', detail: { reason: 'unstorable_text' } } as const;

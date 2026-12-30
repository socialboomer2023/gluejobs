/** Asks until the answer is true. A failure counts as "not yet". */
export async function until(test: () => Promise<boolean>, what: string, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await test().catch(() => false)) return;
    if (Date.now() > deadline) throw new Error(`waited too long for ${what}`);
    await new Promise((ok) => setTimeout(ok, 100));
  }
}

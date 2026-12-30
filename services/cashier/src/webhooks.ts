import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { ErrorCode, PlatformError, isStorableText } from '@gp/contracts';
import { withTx, type Pool } from '@gp/db';
import type { Deposits } from './deposits';

/** How old a notification may be. Together with the memory of event ids, that is what stops a recorded one from being sent again. */
export const WEBHOOK_TOLERANCE_MS = 5 * 60_000;
const SIGNATURE_RE = /^t=(\d{1,12}),v1=([0-9a-f]{64})$/;
const Event = z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/), type: z.string().max(100), chargeKey: z.string().max(200) });

const macOf = (secret: string, seconds: number | string, payload: string) => createHmac('sha256', secret).update(`${seconds}.${payload}`).digest();
export const signWebhook = (secret: string, payload: string, nowMs: number): string => { const t = Math.floor(nowMs / 1000); return `t=${t},v1=${macOf(secret, t, payload).toString('hex')}`; };

/** Notifications of a payment provider: signed over time and body, each event once. */
export class Webhooks {
  constructor(private readonly o: { pool: Pool; secret: string; provider: string; deposits: Deposits }) {}

  async receive(payload: string, signature: string): Promise<{ received: true; duplicate: boolean }> {
    const refused = () => new PlatformError(ErrorCode.UNAUTHENTICATED, 'the signature is not valid');
    const m = SIGNATURE_RE.exec(signature);
    if (!m || !timingSafeEqual(macOf(this.o.secret, m[1]!, payload), Buffer.from(m[2]!, 'hex'))) throw refused();
    const now = await this.o.deposits.clock.now(this.o.pool);
    if (Math.abs(now.getTime() - Number(m[1]) * 1000) > WEBHOOK_TOLERANCE_MS) throw refused();
    let raw: unknown;
    try { raw = JSON.parse(payload); } catch { raw = undefined; }
    const event = Event.safeParse(raw);
    if (!event.success || !isStorableText(payload)) throw new PlatformError(ErrorCode.VALIDATION, 'not a notification that is understood');
    return withTx(this.o.pool, async (c) => {
      const { rowCount } = await c.query('insert into webhook_events (provider, event_id, received_at) values ($1,$2,$3) on conflict do nothing', [this.o.provider, event.data.id, now]);
      // One about something else is taken note of and has no effect.
      if (rowCount) await this.o.deposits.wake(c, /^charge:(.+)$/.exec(event.data.chargeKey)?.[1] ?? '');
      return { received: true, duplicate: !rowCount };
    });
  }
}

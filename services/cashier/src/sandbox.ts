import { randomBytes, randomUUID } from 'node:crypto';
import { DbClock } from '@gp/auth-kit';
import { ErrorCode, PlatformError } from '@gp/contracts';
import type { Pool } from '@gp/db';
import { ConfigError, isDevelopment } from '@gp/service-kit';
import { readTestCard } from './cards';
import type { CardDetails, CardSummary, CardVault, ChargeRequest, ChargeStatus, PaymentProvider } from './provider';

export interface SandboxOptions {
  pool: Pool;
  paymentsMode: string;
  nodeEnv: string;
  clock?: DbClock;
  /** How long the card for `processing` takes. Default 5 000. */
  processingMs?: number;
}

/**
 * A payment provider for development, with a vault of its own. It moves no money and accepts only published test cards. It does not
 * start in production, whichever way that is said: by the configuration of the service or by the environment of the process.
 */
export class SandboxProvider implements PaymentProvider, CardVault {
  readonly name = 'sandbox';
  private readonly pool: Pool;
  private readonly clock: DbClock;
  private readonly processingMs: number;

  constructor(o: SandboxOptions) {
    if (o.paymentsMode !== 'sandbox') throw new ConfigError('the sandbox provider needs PAYMENTS_MODE=sandbox');
    if (!isDevelopment(o.nodeEnv) || !isDevelopment(process.env.NODE_ENV)) throw new ConfigError('the sandbox provider does not run in production');
    this.pool = o.pool;
    this.clock = o.clock ?? new DbClock();
    this.processingMs = o.processingMs ?? 5_000;
  }

  async tokenize(playerId: string, details: CardDetails): Promise<{ token: string; card: CardSummary }> {
    const now = await this.clock.now(this.pool);
    const { behaviour, card } = readTestCard(details, now);
    const token = `tok_${randomBytes(24).toString('base64url')}`;
    await this.pool.query('insert into sandbox_cards (token, player_id, brand, last4, exp_month, exp_year, behaviour, created_at) values ($1,$2,$3,$4,$5,$6,$7,$8)', [token, playerId, card.brand, card.last4, card.expMonth, card.expYear, behaviour, now]);
    return { token, card };
  }

  async card(playerId: string, token: string): Promise<CardSummary | null> {
    const { rows: [r] } = await this.pool.query('select * from sandbox_cards where token = $1 and player_id = $2', [token, playerId]);
    return r ? { brand: r.brand, last4: r.last4, expMonth: r.exp_month, expYear: r.exp_year } : null;
  }

  async charge(q: ChargeRequest): Promise<ChargeStatus> {
    const now = await this.clock.now(this.pool);
    const { rows: [card] } = await this.pool.query('select behaviour from sandbox_cards where token = $1 and player_id = $2', [q.token, q.playerId]);
    if (!card) return { status: 'declined', code: 'unknown_card' };
    const declined = card.behaviour === 'approve' || card.behaviour === 'processing' ? null : card.behaviour;
    const succeedsAt = declined ? null : new Date(now.getTime() + (card.behaviour === 'processing' ? this.processingMs : 0));
    await this.pool.query(
      'insert into sandbox_charges (charge_key, charge_ref, token, amount, currency, decline_code, succeeds_at, created_at) values ($1,$2,$3,$4,$5,$6,$7,$8) on conflict (charge_key) do nothing',
      [q.key, `ch_${randomUUID()}`, q.token, q.amount.toString(), q.currency, declined, succeedsAt, now],
    );
    const { rows: [r] } = await this.pool.query('select * from sandbox_charges where charge_key = $1', [q.key]);
    if (r.amount !== q.amount.toString() || r.currency !== q.currency || r.token !== q.token) throw new PlatformError(ErrorCode.IDEMPOTENCY_CONFLICT, 'the key of the charge was used for another one');
    return this.read(r, now);
  }

  async getStatus(key: string): Promise<ChargeStatus | { status: 'unknown' }> {
    const now = await this.clock.now(this.pool);
    const { rows: [r] } = await this.pool.query('select * from sandbox_charges where charge_key = $1', [key]);
    return r ? this.read(r, now) : { status: 'unknown' };
  }

  async refund({ key, chargeRef, amount }: { key: string; chargeRef: string; amount: bigint }): Promise<{ status: 'succeeded' | 'refused' }> {
    const now = await this.clock.now(this.pool);
    // One refund per charge, whatever its key, and never more than was charged.
    await this.pool.query('insert into sandbox_refunds (refund_key, charge_ref, amount, created_at) select $1, charge_ref, $3, $4 from sandbox_charges where charge_ref = $2 and amount = $3 on conflict do nothing', [key, chargeRef, amount.toString(), now]);
    const { rows: [r] } = await this.pool.query('select refund_key from sandbox_refunds where charge_ref = $1', [chargeRef]);
    return { status: r?.refund_key === key ? 'succeeded' : 'refused' };
  }

  private read(r: { charge_ref: string; decline_code: string | null; succeeds_at: Date | null }, now: Date): ChargeStatus {
    if (r.decline_code) return { status: 'declined', code: r.decline_code };
    return r.succeeds_at! <= now ? { status: 'succeeded', ref: r.charge_ref } : { status: 'pending' };
  }
}

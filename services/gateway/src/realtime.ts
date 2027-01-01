import type { Handlers, Tx } from '@gp/consumer';
import { playerIdsOf, type EventEnvelope, type EventName } from '@gp/contracts';
import type { Pool } from '@gp/db';
import { hashToken, randomToken } from '@gp/auth-kit';
import { Accounts, type Identity } from './accounts';

/** Never change it: under this name the events are remembered that have been processed. */
export const REALTIME_GROUP = 'gateway-realtime';
export const REALTIME_TOPICS = ['rgs.round', 'rgs.bet', 'cashier.deposit', 'ledger.entry', 'player'];
export const REALTIME_IGNORED: EventName[] = ['player.created@1', 'player.kyc_level_set@1'];

/** After this, an event is removed, and one that arrives that late is not shown any more. A client that was away longer starts anew. */
export const RETENTION_MS = 60 * 60_000;
export const TICKET_TTL_MS = 30_000;

export const tableChannel = (tableId: string): string => `table:${tableId}`;
export const playerChannel = (playerId: string): string => `player:${playerId}`;

/** Several channels in one transaction must be taken in sorted order, or two transactions could wait for each other. */
export async function append(tx: Tx, channel: string, type: string, payload: object): Promise<void> {
  const { rows: [c] } = await tx.query('insert into realtime_channels as c (channel, last_seq) values ($1, 1) on conflict (channel) do update set last_seq = c.last_seq + 1 returning last_seq', [channel]);
  await tx.query('insert into realtime_events (channel, seq, type, payload) values ($1,$2,$3,$4::jsonb)', [channel, c.last_seq, type, JSON.stringify(payload)]);
}

/** With the version of the configuration: whoever shows odds and limits has to know when they are others. */
const opened = (p: { sequence: number; openedAt: string; closesAt: string; configKey: string; configVersion: number }) => ({ sequence: p.sequence, openedAt: p.openedAt, closesAt: p.closesAt, configKey: p.configKey, configVersion: p.configVersion });

/** `appended`: tells the sockets of this instance to look at once. Others find it at their next look. */
export function realtimeHandlers(appended: () => void): Handlers {
  const tell = async (event: EventEnvelope, tx: Tx, channel: string, type: string, payload: object) => {
    if (Date.now() - Date.parse(event.occurredAt) > RETENTION_MS) return;
    await append(tx, channel, type, payload);
    appended(); // a little before the commit; the regular look comes right after it
  };
  return {
    'rgs.round.opened@2': (e, tx) => round(e, tx, 'round.opened', opened(e.payload)),
    'rgs.round.opened@3': (e, tx) => round(e, tx, 'round.opened', { ...opened(e.payload), shoe: e.payload.shoe }),
    'rgs.round.locked@2': (e, tx) => round(e, tx, 'round.locked', { lockedAt: e.payload.lockedAt }),
    /** What the first draws have shown. What follows from `bonusAt` on is not known to anybody yet. */
    'rgs.round.bonus@1': (e, tx) => round(e, tx, 'round.bonus', { results: e.payload.results, bonusAt: e.payload.bonusAt }),
    'rgs.round.resolved@2': (e, tx) => round(e, tx, 'round.resolved', { results: e.payload.results, resolvedAt: e.payload.resolvedAt }),
    'rgs.round.settled@2': (e, tx) => round(e, tx, 'round.settled', { settledAt: e.payload.settledAt }),
    'rgs.round.voided@2': (e, tx) => round(e, tx, 'round.voided', { reason: e.payload.reason }),
    // From engines of before version 2, which did not say whose round it is. Remove them when no topic holds such events any more.
    'rgs.round.opened@1': async (e, tx) => { if (e.payload.mode === 'live') await tell(e, tx, tableChannel(e.payload.tableId), 'round.opened', { roundId: e.payload.roundId, ...opened(e.payload) }); },
    'rgs.round.locked@1': (e, tx) => tell(e, tx, tableChannel(e.payload.tableId), 'round.locked', { roundId: e.payload.roundId, lockedAt: e.payload.lockedAt }),
    'rgs.round.resolved@1': (e, tx) => tell(e, tx, tableChannel(e.payload.tableId), 'round.resolved', { roundId: e.payload.roundId, results: e.payload.results, resolvedAt: e.payload.resolvedAt }),
    'rgs.round.settled@1': (e, tx) => tell(e, tx, tableChannel(e.payload.tableId), 'round.settled', { roundId: e.payload.roundId, settledAt: e.payload.settledAt }),
    'rgs.round.voided@1': (e, tx) => tell(e, tx, tableChannel(e.payload.tableId), 'round.voided', { roundId: e.payload.roundId, reason: e.payload.reason }),
    'rgs.hand.dealt@1': (e, tx) => round(e, tx, 'hand.dealt', { hand: e.payload.view }),
    'rgs.hand.action@1': (e, tx) => round(e, tx, 'hand.action', { seat: e.payload.seat, action: e.payload.action, automatic: e.payload.automatic, hand: e.payload.view }),
    'rgs.bet.placed@1': (e, tx) => bet(e, tx, 'bet.placed', {}),
    'rgs.bet.settled@1': (e, tx) => bet(e, tx, 'bet.settled', { payout: e.payload.payout }),
    'rgs.bet.voided@1': (e, tx) => bet(e, tx, 'bet.voided', {}),
    'cashier.deposit.state_changed@1': (e, tx) => tell(e, tx, playerChannel(e.payload.playerId), 'deposit.changed', { depositId: e.payload.depositId, currency: e.payload.currency, amount: e.payload.amount, state: e.payload.to, reason: e.payload.reason }),
    /** Says that a balance has changed and by how much. How high it is now, the wallet says. */
    'ledger.entry.posted@1': async (e, tx) => {
      for (const playerId of playerIdsOf(e.payload.postings).sort()) {
        const change = (sub: string) => e.payload.postings.filter((p) => p.accountId === `player:${playerId}:${sub}`).reduce((n, p) => n + BigInt(p.amount), 0n).toString();
        await tell(e, tx, playerChannel(playerId), 'balance.changed', { currency: e.payload.currency, kind: e.payload.kind, cash: change('cash'), reserved: change('reserved') });
      }
    },
    'player.status_changed@1': async (e, tx) => {
      const { playerId, to } = e.payload;
      if (to === 'blocked' || to === 'suspended') await Accounts.endAll(tx, playerId, 'account_closed');
      await tell(e, tx, playerChannel(playerId), 'player.status', { status: to, selfExcludedUntil: e.payload.selfExcludedUntil });
    },
  };

  /** At a table everybody watches. A round for one player is that player's business: that there is one, its cards and its result go only to them. */
  function round(e: EventEnvelope<{ playerId: string | null; roundId: string; tableId: string }>, tx: Tx, type: string, more: object) {
    const { playerId, roundId, tableId } = e.payload;
    return playerId === null ? tell(e, tx, tableChannel(tableId), type, { roundId, ...more }) : tell(e, tx, playerChannel(playerId), type, { roundId, tableId, ...more });
  }
  function bet(e: EventEnvelope<{ playerId: string; betId: string; roundId: string; tableId: string; currency: string; betType: string; amount: string }>, tx: Tx, type: string, more: object) {
    const { playerId, betId, roundId, tableId, currency, betType, amount } = e.payload;
    return tell(e, tx, playerChannel(playerId), type, { betId, roundId, tableId, currency, betType, amount, ...more });
  }
}

export interface StoredEvent { seq: number; type: string; payload: unknown }

/** The tables behind the sockets. */
export class RealtimeStore {
  constructor(private readonly pool: Pool, private readonly accounts: Accounts) {}

  async issueTicket(me: Identity): Promise<{ ticket: string; expiresInMs: number }> {
    const ticket = randomToken();
    const now = await this.accounts.clock.now(this.pool);
    await this.pool.query('insert into realtime_tickets (ticket_hash, session_id, expires_at) values ($1,$2,$3)', [hashToken(ticket), me.sessionId, new Date(now.getTime() + TICKET_TTL_MS)]);
    return { ticket, expiresInMs: TICKET_TTL_MS };
  }
  /** Uses a ticket up, whatever the answer is. */
  async redeem(ticket: string): Promise<Identity | null> {
    const { rows: [t] } = await this.pool.query('delete from realtime_tickets where ticket_hash = $1 returning session_id, expires_at', [hashToken(ticket)]);
    if (!t || t.expires_at <= (await this.accounts.clock.now(this.pool))) return null;
    return (await this.accounts.alive([t.session_id]))[0] ?? null;
  }
  alive(sessionIds: string[]): Promise<Identity[]> { return this.accounts.alive(sessionIds); }

  async heads(channels: string[]): Promise<Map<string, number>> {
    const { rows } = await this.pool.query('select channel, last_seq from realtime_channels where channel = any($1)', [channels]);
    return new Map(rows.map((r) => [r.channel as string, Number(r.last_seq)]));
  }
  async after(channel: string, seq: number, limit: number): Promise<StoredEvent[]> {
    const { rows } = await this.pool.query('select seq, type, payload from realtime_events where channel = $1 and seq > $2 order by seq limit $3', [channel, seq, limit]);
    return rows.map((r) => ({ seq: Number(r.seq), type: r.type, payload: r.payload }));
  }
  async prune(): Promise<void> {
    await this.pool.query(`delete from realtime_events where created_at < clock_timestamp() - $1 * interval '1 ms'`, [RETENTION_MS]);
    await this.pool.query('delete from realtime_tickets where expires_at < clock_timestamp()');
  }
}

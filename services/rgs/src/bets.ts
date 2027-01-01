import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Pool, PoolClient } from '@gp/db';
import { ErrorCode, PLAYER_ID_RE, PlatformError, WALLET_ID_RE } from '@gp/contracts';
import { worstCase, type JsonObject } from '@gp/game-sdk';
import { fingerprint } from '@gp/idempotency';
import { isCurrencyCode } from '@gp/money';
import { enqueueEvent } from '@gp/outbox';
import type { BetWallet, WalletBet } from '@gp/wallet-client';
import { appendRoundEvent } from './chain';
import type { Configs } from './configs';
import { parseInput, refuse, type Guard } from './errors';
import { bettingClosed, isOpen, lockRow, pinned, roundRef, type RoundRow, type RoundState } from './rounds';
import { readTime, transaction, type Clock } from './store';

export type BetState = 'PENDING' | 'ACCEPTED' | 'REJECTED' | 'CANCELLING' | 'CANCELLED' | 'SETTLED' | 'VOIDED';
export interface Refusal { code: ErrorCode; message: string; detail: Record<string, unknown> }

/** A row of `bets`. */
export interface BetRow {
  seq: string;
  bet_id: string;
  round_id: string;
  player_id: string;
  bet_key: string;
  request_hash: string;
  currency: string;
  amount: string;
  bet_type: string;
  position: string;
  selection: JsonObject;
  max_payout: string;
  state: BetState;
  attempts: number;
  last_attempt_at: Date;
  refusal: Refusal | null;
  payout: string | null;
  /** Null: the payout was not cut. */
  full_payout: string | null;
  created_at: Date;
  accepted_at: Date | null;
  closed_at: Date | null;
  close_attempts: number;
  /** A stake that follows this bet. */
  parent_bet_id: string | null;
  /** Null in games without seats. */
  seat: number | null;
  /** What the bet adds to the exposure of the round. Null: `max_payout`. */
  exposure: string | null;
}

export interface PlaceBet {
  roundId: string;
  playerId: string;
  /** Chosen by the client, unique for this player and round. A retry with the same key and content is the same bet. */
  betKey: string;
  currency: string;
  amount: bigint;
  /** What is bet on, as the game defines it. */
  selection: unknown;
}

export interface Bet {
  betId: string;
  betKey: string;
  roundId: string;
  playerId: string;
  currency: string;
  amount: bigint;
  betType: string;
  selection: JsonObject;
  /** Only ACCEPTED, SETTLED and VOIDED bets took part in the round. The stake of every other bet was not taken, or is on its way back. */
  state: BetState;
  /** Stake included. Known from the result on; paid when the state is SETTLED. */
  payout: bigint | null;
  /** Only where the most that one player can win in a round has cut the payout: what it would have been. */
  fullPayout?: bigint;
  refusal: Refusal | null;
  createdAt: Date;
  acceptedAt: Date | null;
  closedAt: Date | null;
  /** In games with seats. */
  seat?: number;
  /** The bet that this one follows, such as the first stake for that of a double. */
  parentBetId?: string | null;
}
export type PlacedBetResult = Bet & { /** The bet had been accepted before. */ replayed: boolean; realityCheckDue: boolean };

export interface HistoryItem extends Omit<Bet, 'playerId'> {
  tableId: string;
  gameId: string;
  roundState: RoundState;
  results: JsonObject | null;
}

export const toBet = (r: BetRow): Bet => ({
  betId: r.bet_id, betKey: r.bet_key, roundId: r.round_id, playerId: r.player_id, currency: r.currency, amount: BigInt(r.amount), betType: r.bet_type, selection: r.selection, state: r.state,
  payout: r.payout === null ? null : BigInt(r.payout), refusal: r.refusal, createdAt: r.created_at, acceptedAt: r.accepted_at, closedAt: r.closed_at,
  ...(r.full_payout === null ? {} : { fullPayout: BigInt(r.full_payout) }),
  ...(r.seat === null ? {} : { seat: r.seat, parentBetId: r.parent_bet_id }),
});

export const emitBet = (c: PoolClient, type: 'placed' | 'settled' | 'voided', round: RoundRow, bet: BetRow, more: object) => enqueueEvent(c, {
  type: `rgs.bet.${type}`, version: 1, key: bet.bet_id, producer: 'rgs',
  payload: { betId: bet.bet_id, ...roundRef(round), ...pinned(round), playerId: bet.player_id, currency: bet.currency, betType: bet.bet_type, amount: bet.amount, ...more },
});

/** What the history of the round says about an accepted bet. */
export const acceptedFacts = (b: BetRow) => ({
  betId: b.bet_id, playerId: b.player_id, currency: b.currency, amount: b.amount, betType: b.bet_type, selection: b.selection, maxPayout: b.max_payout,
  ...(b.seat === null ? {} : { seat: b.seat, parentBetId: b.parent_bet_id, exposure: b.exposure }),
});

const INT64_MAX = 9_223_372_036_854_775_807n;
const playerId = z.string().regex(PLAYER_ID_RE);
const id = z.string().regex(WALLET_ID_RE);
const PlaceSchema = z
  .object({ roundId: id, playerId, betKey: id, currency: z.string().refine(isCurrencyCode, 'invalid currency'), amount: z.bigint().positive().max(INT64_MAX), selection: z.unknown() })
  .strict();
const HistorySchema = z.object({ playerId, limit: z.number().int().min(1).max(100).default(50), cursor: z.string().regex(/^[1-9]\d{0,17}$/).optional() }).strict();

/** The wallet understood and said no. Everything else leaves open what has happened. */
const REFUSALS: ReadonlySet<ErrorCode> = new Set([
  ErrorCode.RULE_VIOLATION, ErrorCode.INSUFFICIENT_FUNDS, ErrorCode.CURRENCY_INACTIVE, ErrorCode.VALIDATION, ErrorCode.NOT_FOUND, ErrorCode.IDEMPOTENCY_CONFLICT, ErrorCode.INVALID_STATE,
]);
export const violation = (rule: string, message: string, detail: Record<string, unknown> = {}): never => refuse(ErrorCode.RULE_VIOLATION, message, { rule, ...detail });
export const rethrow = (r: Refusal): never => refuse(r.code, r.message, r.detail);

export interface BetsDeps {
  pool: Pool;
  configs: Configs;
  wallet: BetWallet;
  guard: Guard;
  now: Clock;
  reservationTtlMs: number;
}

export type Verdict = { reserved: WalletBet } | { refusal: Refusal };

/**
 * Placing a bet: store it as PENDING under the round lock, where its worst case is added to the exposure; ask the wallet, which asks
 * the rules; accept it, again under the round lock, if the round is still open. Only then it takes part, and only then the caller is
 * told so. Whatever fails in between leaves a PENDING bet: a retry with the same key goes on with it, and the lock of the round ends it.
 */
export class Bets {
  constructor(private readonly o: BetsDeps) {}

  async place(input: PlaceBet): Promise<PlacedBetResult> {
    const q = parseInput(PlaceSchema, input) as PlaceBet;
    const { bet, round, replayed } = await this.store(q);
    if (replayed) return { ...toBet(bet), replayed, realityCheckDue: false };
    const verdict = await this.askWallet(bet, round);
    const outcome = await this.conclude(bet.bet_id, bet.round_id, verdict);
    await this.returnIfLate(outcome, verdict);
    if (outcome.state === 'REJECTED' || outcome.state === 'CANCELLING' || outcome.state === 'CANCELLED') return rethrow(outcome.refusal!);
    return { ...toBet(outcome), replayed: false, realityCheckDue: 'reserved' in verdict && verdict.reserved.realityCheckDue };
  }

  /** Has the stake reserved, which asks the rules. Throws when nobody can tell what has happened. */
  async askWallet(bet: BetRow, round: RoundRow): Promise<Verdict> {
    try {
      const reserved = await this.o.wallet.reserve({ betId: bet.bet_id, roundId: bet.round_id, playerId: bet.player_id, currency: bet.currency, amount: BigInt(bet.amount), game: round.game_id, ttlMs: this.o.reservationTtlMs });
      // Closed already: this attempt was slow, and the bet has been cancelled meanwhile.
      return reserved.state === 'RESERVED' ? { reserved } : { refusal: { code: ErrorCode.INVALID_STATE, message: 'betting is closed', detail: bettingClosed(round) } };
    } catch (e) {
      if (!(e instanceof PlatformError) || !REFUSALS.has(e.code)) throw e;
      return { refusal: { code: e.code, message: e.message, detail: e.detail } };
    }
  }

  /**
   * An attempt that took longer than anybody was ready to wait: the bet had been given up as unknown to the wallet. Nobody will look for
   * the stake again. If returning it fails, the wallet does so when the reservation expires.
   */
  async returnIfLate(bet: BetRow, verdict: Verdict): Promise<void> {
    if (bet.state === 'CANCELLED' && 'reserved' in verdict) await this.returnNow(bet);
  }
  /** Returns a stake that is known to be reserved and that nobody wants any more. If that fails, somebody else will do it later. */
  async returnNow(bet: BetRow): Promise<void> {
    try { await this.o.wallet.refund(bet.bet_id); } catch (e) { this.o.guard.report('returnLateStake', e, { roundId: bet.round_id, betId: bet.bet_id }); }
  }

  /** The bet to ask the wallet for, or one that was accepted before. Throws for a bet that is or was refused. */
  private async store(q: PlaceBet): Promise<{ bet: BetRow; round: RoundRow; replayed: boolean }> {
    const unknown = () => refuse(ErrorCode.NOT_FOUND, 'unknown round', { roundId: q.roundId });
    const { rows: [seen] } = await this.o.pool.query('select config_key, config_version, player_id from rounds where round_id = $1', [q.roundId]);
    if (!seen || (seen.player_id !== null && seen.player_id !== q.playerId)) return unknown();
    const { game, config } = await this.o.configs.load(this.o.pool, seen.config_key, seen.config_version);
    const checked = game.validateBet({ selection: q.selection, amount: q.amount }, config.game);
    if (!checked.ok) return refuse(ErrorCode.VALIDATION, 'not a legal bet', { reason: checked.reason });
    const { betType, position, selection } = checked;
    const requestHash = fingerprint({ currency: q.currency, amount: q.amount, selection });
    const placed = { betId: '-', betType, amount: q.amount, selection };
    const maxPayout = worstCase(game, config, placed, q.currency);
    // With what may follow it: a double is never refused because the round has become too expensive.
    const exposure = game.kind === 'interactive' ? game.liability(placed, config.game) : null;
    const seat = game.kind === 'interactive' ? game.seatOf(placed) : null;

    return transaction(this.o.pool, async (c) => {
      const round = (await lockRow(c, q.roundId)) ?? unknown();
      const now = await readTime(c, this.o.now);
      const { rows: [known] } = (await c.query('select * from bets where round_id = $1 and player_id = $2 and bet_key = $3', [q.roundId, q.playerId, q.betKey])) as { rows: BetRow[] };
      if (known) {
        if (known.request_hash !== requestHash) refuse(ErrorCode.IDEMPOTENCY_CONFLICT, 'betKey reused with different parameters', { betKey: q.betKey });
        if (known.refusal) rethrow(known.refusal);
        if (known.state !== 'PENDING') return { bet: known, round, replayed: true };
        if (!isOpen(round, now)) refuse(ErrorCode.INVALID_STATE, 'betting is closed', bettingClosed(round));
        const { rows: [bet] } = await c.query('update bets set attempts = attempts + 1, last_attempt_at = $2 where bet_id = $1 returning *', [known.bet_id, now]);
        return { bet, round, replayed: false };
      }
      if (!isOpen(round, now)) refuse(ErrorCode.INVALID_STATE, 'betting is closed', bettingClosed(round));

      const limits = config.limits(q.currency, betType);
      const cap = config.exposureCap(q.currency);
      if (!limits || cap === null) return violation('bet_not_offered', 'this bet is not offered in this currency');
      if (q.amount < limits.min) violation('bet_min', 'the stake is below the minimum', { min: limits.min.toString() });
      const { rows: [mine] } = await c.query(
        `select count(*) as n, coalesce(sum(amount) filter (where position = $3 and currency = $4 and state in ('PENDING', 'ACCEPTED')), 0)::text as staked from bets where round_id = $1 and player_id = $2`,
        [q.roundId, q.playerId, position, q.currency],
      );
      if (BigInt(mine.staked) + q.amount > limits.max) violation('bet_max', 'the stakes on this position exceed the maximum', { max: limits.max.toString() });
      if (game.kind === 'interactive') {
        const { rows: seats } = await c.query(`select seat, player_id from bets where round_id = $1 and parent_bet_id is null and state in ('PENDING', 'ACCEPTED')`, [q.roundId]);
        if (seats.some((s) => s.seat === seat)) violation('seat_taken', 'there is a stake on this seat already');
        const most = game.seatsPerPlayer(config.game);
        if (seats.filter((s) => s.player_id === q.playerId).length >= most) violation('max_seats_per_player', 'no more seats for this player', { max: most });
      }
      // Every attempt of the player counts, also those that were refused, or one player could fill the table `bets`. The limit of the
      // round counts only bets that take part or still may: otherwise players without money could keep all others out.
      if (Number(mine.n) >= config.maxBetsPerPlayer) violation('max_bets_per_player', 'too many bets of this player', { max: config.maxBetsPerPlayer });
      if (round.bets_count >= config.maxBetsPerRound) violation('max_bets_per_round', 'too many bets in this round', { max: config.maxBetsPerRound });
      const { rows: [recorded] } = await c.query('select liability from round_exposure where round_id = $1 and currency = $2', [q.roundId, q.currency]);
      const liability = BigInt(recorded?.liability ?? 0) + (exposure ?? maxPayout);
      if (liability > cap) violation('exposure_limit', 'the round cannot take a bet of this size');

      await c.query('insert into round_exposure (round_id, currency, liability) values ($1,$2,$3) on conflict (round_id, currency) do update set liability = excluded.liability', [q.roundId, q.currency, liability.toString()]);
      await c.query('update rounds set bets_count = bets_count + 1 where round_id = $1', [q.roundId]);
      const { rows: [bet] } = await c.query(
        `insert into bets (bet_id, round_id, player_id, bet_key, request_hash, currency, amount, bet_type, position, selection, max_payout, state, last_attempt_at, created_at, seat, exposure)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,'PENDING',$12,$12,$13,$14) returning *`,
        [randomUUID(), q.roundId, q.playerId, q.betKey, requestHash, q.currency, q.amount.toString(), betType, position, JSON.stringify(selection), maxPayout.toString(), now, seat, exposure?.toString() ?? null],
      );
      return { bet, round, replayed: false };
    });
  }

  /** Turns the wallet's answer into the fate of the bet, unless another attempt or the lock of the round has decided it. */
  private conclude(betId: string, roundId: string, verdict: Verdict): Promise<BetRow> {
    return transaction(this.o.pool, async (c) => {
      const round = (await lockRow(c, roundId))!;
      const now = await readTime(c, this.o.now);
      const { rows: [bet] } = (await c.query('select * from bets where bet_id = $1 for update', [betId])) as { rows: BetRow[] };
      if (bet!.state !== 'PENDING') return bet!;
      if ('reserved' in verdict && isOpen(round, now)) {
        const { rows: [accepted] } = await c.query(`update bets set state = 'ACCEPTED', accepted_at = $2 where bet_id = $1 returning *`, [betId, now]);
        await appendRoundEvent(c, roundId, 'bet_accepted', acceptedFacts(bet!), now);
        await emitBet(c, 'placed', round, accepted, { acceptedAt: now.toISOString() });
        return accepted;
      }
      const refusal: Refusal = 'refusal' in verdict ? verdict.refusal : { code: ErrorCode.INVALID_STATE, message: 'betting is closed', detail: bettingClosed(round) };
      // The refusal of the only attempt that was ever made is the whole truth. Otherwise an earlier one may have reserved the stake,
      // or may still do so.
      const final = 'refusal' in verdict && bet!.attempts === 1;
      const { rows: [refused] } = await c.query(
        `update bets set state = $2, refusal = $3::jsonb, closed_at = $4, due_at = $5 where bet_id = $1 returning *`,
        [betId, final ? 'REJECTED' : 'CANCELLING', JSON.stringify(refusal), final ? now : null, final ? null : now],
      );
      await c.query('update round_exposure set liability = liability - $3 where round_id = $1 and currency = $2', [roundId, bet!.currency, bet!.exposure ?? bet!.max_payout]); // after the bet: the database compares them
      await c.query('update rounds set bets_count = bets_count - 1, due_at = case when $3 then due_at else least(due_at, $2) end where round_id = $1', [roundId, now, final]);
      return refused;
    });
  }

  // ---- reading ----

  /** A bet, for its own player only. */
  async get(betId: string, player: string): Promise<Bet> {
    const { rows: [r] } = await this.o.pool.query('select * from bets where bet_id = $1 and player_id = $2', [parseInput(id, betId), parseInput(playerId, player)]);
    return r ? toBet(r) : refuse(ErrorCode.NOT_FOUND, 'unknown bet', { betId });
  }

  /** The bets of a player, newest first. `next` is the cursor of the following page, null on the last. */
  async history(input: { playerId: string; limit?: number; cursor?: string }): Promise<{ items: HistoryItem[]; next: string | null }> {
    const q = parseInput(HistorySchema, input);
    const { rows } = await this.o.pool.query(
      `select b.*, r.table_id, r.game_id, r.state as round_state, r.outcome from bets b join rounds r using (round_id)
       where b.player_id = $1 and ($2::bigint is null or b.seq < $2) order by b.seq desc limit $3`,
      [q.playerId, q.cursor ?? null, q.limit + 1],
    );
    const page = rows.slice(0, q.limit);
    const items = page.map((r) => {
      const { playerId: _own, ...bet } = toBet(r);
      return { ...bet, tableId: r.table_id, gameId: r.game_id, roundState: r.round_state, results: r.outcome?.results ?? null };
    });
    return { items, next: rows.length > q.limit ? page.at(-1)!.seq : null };
  }
}

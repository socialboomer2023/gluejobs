import { z } from 'zod';
import { withTx, type Pool, type PoolClient } from '@gp/db';
import { ACTION_RE, ErrorCode, PLAYER_ID_RE, WALLET_ID_RE } from '@gp/contracts';
import { foldPlay, type LegalAction } from '@gp/game-sdk';
import { fingerprint } from '@gp/idempotency';
import { enqueueEvent } from '@gp/outbox';
import { acceptedFacts, emitBet, rethrow, violation, type BetRow, type Bets, type BetState, type Refusal, type Verdict } from './bets';
import { appendRoundEvent } from './chain';
import type { Configs } from './configs';
import { parseInput, refuse, unavailable, type Guard } from './errors';
import { actionHashOf, clocksOf, handViewOf, loadPlay, placedBetOf, type ActionRow, type LoadedPlay, type SeatClock } from './play';
import { goesOnWithShoe, lockRow, roundRef, type RoundRow, type Rounds, type RoundView } from './rounds';
import { readTime, transaction, type Clock } from './store';

const id = z.string().regex(WALLET_ID_RE);
const playerId = z.string().regex(PLAYER_ID_RE);
const ActSchema = z.object({ roundId: id, playerId, seat: z.number().int().min(0).max(100), turn: z.number().int().min(0).max(1_000), action: z.string().regex(ACTION_RE), actionId: id }).strict();
export interface ActInput {
  roundId: string;
  playerId: string;
  seat: number;
  /** How many actions of the seat the client has seen. Anything else is refused, so that nobody acts on a hand that has changed. */
  turn: number;
  action: string;
  /** Chosen by the client, unique for this seat and round. A retry with the same id and content is the same action. */
  actionId: string;
}

/** What a player knows of the own seats, beyond what everybody sees. */
export interface OwnSeat {
  seat: number;
  currency: string;
  /** The first one, and what has been added. */
  stakes: { betId: string; betType: string; amount: bigint; state: BetState; payout: bigint | null }[];
  /** Empty: nothing to decide. */
  legal: { action: string; hand: number; stake: bigint | null }[];
}
export interface OwnHand { round: RoundView; seats: OwnSeat[] }

/** Stakes that a seat may ask for in a round, refused ones included. */
const MAX_ATTEMPTS = 20;
/** The key of a stake that belongs to an action. No client can choose one that looks like it. */
const stakeKey = (seat: number, actionId: string): string => `#${seat}#${actionId}`;
const wrong = (reason: string, message: string, detail: object = {}): never => refuse(ErrorCode.INVALID_STATE, message, { reason, ...detail });

export interface HandsDeps { pool: Pool; configs: Configs; bets: Bets; rounds: Rounds; guard: Guard; now: Clock }

/**
 * Deals, takes the decisions of the players, and decides for those whose time is over. Every change is made under the lock of the round,
 * after the state has been worked out from the log. An action with a stake goes the way of a bet: stored as PENDING, asked of the wallet and
 * so of the rules, and accepted together with the action if that is still possible.
 */
export class Hands {
  constructor(private readonly o: HandsDeps) {}

  // ---- dealing ----

  /** The first cards of a round whose shoe is there. Does nothing when that has happened. */
  deal(roundId: string): Promise<void> {
    return transaction(this.o.pool, async (c) => {
      const before = (await lockRow(c, roundId))!;
      if (before.state !== 'DEALING') return;
      const now = await readTime(c, this.o.now);
      const p = await loadPlay(c, this.o.configs, before);
      const commitment = p.game.commitment(p.input.draws);
      if (goesOnWithShoe(before) && commitment !== before.shoe_commitment) throw unavailable('the shoe is not the one that was committed to', 'shoe_damaged', false);
      const over = p.play.waiting.length === 0;
      const due = over ? now : new Date(now.getTime() + before.decision_ms!);
      const { rows: [round] } = (await c.query(
        `update rounds set state = $2, dealt_at = $3::timestamptz, shoe_commitment = $4, played_at = case when $2 = 'DEALER' then $3::timestamptz end, due_at = $5, attempts = 0 where round_id = $1 returning *`,
        [roundId, over ? 'DEALER' : 'PLAYING', now, commitment, due],
      )) as { rows: RoundRow[] };
      await appendRoundEvent(c, roundId, 'dealt', { commitment, start: before.shoe_start!, stateHash: p.play.hash }, now);
      if (over) await this.played(c, round!, now);
      await enqueueEvent(c, { type: 'rgs.hand.dealt', version: 1, key: roundId, producer: 'rgs', payload: { ...roundRef(round!), playerId: round!.player_id, view: handViewOf(round!, p), dealtAt: now.toISOString() } });
    });
  }

  private async played(c: PoolClient, round: RoundRow, now: Date): Promise<void> { await appendRoundEvent(c, round.round_id, 'played', { actions: round.actions_count, actionsHash: round.actions_hash }, now); }

  // ---- decisions ----

  /** Returns the hand after the action. A refusal leaves it as it was. */
  async act(input: ActInput): Promise<void> {
    const q = parseInput(ActSchema, input) as ActInput;
    const asked = await this.submit(q);
    if (asked === null) return;
    const verdict = await this.o.bets.askWallet(asked.bet, asked.round);
    const outcome = await this.conclude(asked.bet.bet_id, asked.round.round_id, verdict);
    if (!outcome.refusal) return;
    // The workers return it only after the hand. Until then the player could miss it for the next decision.
    if ('reserved' in verdict) await this.o.bets.returnNow(outcome);
    rethrow(outcome.refusal);
  }

  /** Null: done, now or by an earlier attempt. Otherwise the stake to ask the wallet for. */
  private submit(q: ActInput): Promise<{ bet: BetRow; round: RoundRow } | null> {
    return transaction(this.o.pool, async (c) => {
      const round = await lockRow(c, q.roundId);
      const { rows: [first] } = (await c.query('select * from bets where round_id = $1 and seat = $2 and player_id = $3 and parent_bet_id is null and accepted_at is not null', [q.roundId, q.seat, q.playerId])) as { rows: BetRow[] };
      if (!round || !first) return refuse(ErrorCode.NOT_FOUND, 'you have no such seat in this round', { roundId: q.roundId, seat: q.seat });
      const print = fingerprint({ action: q.action, turn: q.turn });
      const conflict = () => refuse(ErrorCode.IDEMPOTENCY_CONFLICT, 'actionId reused for another action', { actionId: q.actionId });
      const { rows: [done] } = (await c.query('select * from round_actions where round_id = $1 and seat = $2 and action_id = $3', [q.roundId, q.seat, q.actionId])) as { rows: ActionRow[] };
      if (done) return done.action === q.action && done.turn === q.turn ? null : conflict();
      const { rows: [known] } = (await c.query('select * from bets where round_id = $1 and player_id = $2 and bet_key = $3', [q.roundId, q.playerId, stakeKey(q.seat, q.actionId)])) as { rows: BetRow[] };
      if (known && known.request_hash !== print) conflict();
      if (known?.refusal) rethrow(known.refusal);

      if (round.state !== 'PLAYING') wrong('hand_over', 'there is nothing to decide in this round', { state: round.state });
      const now = await readTime(c, this.o.now);
      const p = await loadPlay(c, this.o.configs, round);
      const clock = clocksOf(round, p).get(q.seat)!;
      // Before everything else: whoever is told that an action is not legal should know that the hand is another one.
      if (clock.turn !== q.turn) wrong('stale_turn', 'the hand has changed', { turn: clock.turn });
      if (!p.play.waiting.includes(q.seat)) wrong('nothing_to_decide', 'this seat has nothing to decide');
      if (clock.away || now >= (known ? this.until(round, clock, known) : clock.deadline)) wrong('decision_time_over', 'the time to decide is over');
      const legal = p.game.legalActions(p.play.context, p.play.state, q.seat);
      const chosen = legal.find((a) => a.action === q.action) ?? wrong('illegal_action', 'this is not possible with this hand', { legal: legal.map((a) => a.action) });

      if (chosen.stake === null) {
        await this.giveUp(c, round, q.seat, now, { code: ErrorCode.INVALID_STATE, message: 'another action was chosen', detail: { reason: 'superseded' } });
        await this.append(c, round, p, { seat: q.seat, turn: clock.turn, chosen, actionId: q.actionId, bet: null, requestedAt: now }, now);
        return null;
      }
      const bet = known ? (await c.query('update bets set attempts = attempts + 1, last_attempt_at = $2 where bet_id = $1 returning *', [known.bet_id, now])).rows[0] : await this.store(c, round, p, first, q, chosen, print, now);
      return { bet, round };
    });
  }

  private async store(c: PoolClient, round: RoundRow, p: LoadedPlay, first: BetRow, q: ActInput, chosen: LegalAction, print: string, now: Date): Promise<BetRow> {
    await this.giveUp(c, round, q.seat, now, { code: ErrorCode.INVALID_STATE, message: 'another action was chosen', detail: { reason: 'superseded' } });
    const earlier = Number((await c.query('select count(*) as n from bets where parent_bet_id = $1', [first.bet_id])).rows[0].n);
    if (earlier >= MAX_ATTEMPTS) violation('too_many_attempts', 'too many stakes were asked for at this seat', { max: MAX_ATTEMPTS });
    const { betType, amount } = chosen.stake!;
    const selection = { seat: q.seat, hand: chosen.hand, turn: q.turn };
    const most = p.game.maxExposure([{ betId: '-', betType, amount, selection }], p.input.config.game);
    const { rows: [bet] } = await c.query(
      `insert into bets (bet_id, round_id, player_id, bet_key, request_hash, currency, amount, bet_type, position, selection, max_payout, state, last_attempt_at, created_at, seat, parent_bet_id, exposure)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,'PENDING',$12,$12,$13,$14,0) returning *`,
      [`${first.bet_id}:${earlier + 1}`, round.round_id, q.playerId, stakeKey(q.seat, q.actionId), print, first.currency, amount.toString(), betType, `${first.position}:${betType}`, JSON.stringify(selection), most.toString(), now, q.seat, first.bet_id],
    );
    await this.schedule(c, round, p);
    return bet;
  }

  /** Turns the wallet's answer into the fate of the stake and of the action, unless something else has decided it. */
  private conclude(betId: string, roundId: string, verdict: Verdict): Promise<BetRow> {
    return transaction(this.o.pool, async (c) => {
      const round = (await lockRow(c, roundId))!;
      const now = await readTime(c, this.o.now);
      const { rows: [bet] } = (await c.query('select * from bets where bet_id = $1 for update', [betId])) as { rows: BetRow[] };
      if (bet!.state !== 'PENDING') return bet!;
      const p = await loadPlay(c, this.o.configs, round);
      const seat = bet!.seat!;
      const clock = clocksOf(round, p).get(seat)!;
      if ('reserved' in verdict && now < this.until(round, clock, bet!)) {
        // Whatever the seat had done since would have given this stake up: it is still what was asked for.
        const chosen = p.game.legalActions(p.play.context, p.play.state, seat).find((a) => a.stake?.betType === bet!.bet_type)!;
        const { rows: [accepted] } = (await c.query(`update bets set state = 'ACCEPTED', accepted_at = $2 where bet_id = $1 returning *`, [betId, now])) as { rows: BetRow[] };
        await appendRoundEvent(c, roundId, 'bet_accepted', acceptedFacts(accepted!), now);
        await emitBet(c, 'placed', round, accepted!, { acceptedAt: now.toISOString() });
        await this.append(c, (await lockRow(c, roundId))!, p, { seat, turn: clock.turn, chosen, actionId: bet!.bet_key.slice(stakeKey(seat, '').length), bet: accepted!, requestedAt: bet!.created_at }, now);
        return accepted!;
      }
      const refusal: Refusal = 'refusal' in verdict ? verdict.refusal : { code: ErrorCode.INVALID_STATE, message: 'the time to decide is over', detail: { reason: 'decision_time_over' } };
      // As for bets: only the refusal of the only attempt is the whole truth.
      const final = 'refusal' in verdict && bet!.attempts === 1;
      const { rows: [refused] } = await c.query(`update bets set state = $2, refusal = $3::jsonb, closed_at = $4, due_at = $5 where bet_id = $1 returning *`, [betId, final ? 'REJECTED' : 'CANCELLING', JSON.stringify(refusal), final ? now : null, final ? null : now]);
      await this.schedule(c, round, p);
      return refused;
    });
  }

  /** Decides for every seat whose time is over. True: the round has moved on. */
  tick(roundId: string): Promise<boolean> {
    return transaction(this.o.pool, async (c) => {
      let round = (await lockRow(c, roundId))!;
      if (round.state !== 'PLAYING') return true;
      const now = await readTime(c, this.o.now);
      let p = await loadPlay(c, this.o.configs, round);
      for (;;) {
        const clocks = clocksOf(round, p);
        const pending = await this.pending(c, roundId);
        const seat = p.play.waiting.find((s) => clocks.get(s)!.away || now >= this.until(round, clocks.get(s)!, pending.get(s)));
        if (seat === undefined) break;
        await this.giveUp(c, round, seat, now, { code: ErrorCode.INVALID_STATE, message: 'the time to decide is over', detail: { reason: 'decision_time_over' } });
        const action = p.game.autoAction(p.play.context, p.play.state, seat);
        const chosen = p.game.legalActions(p.play.context, p.play.state, seat).find((a) => a.action === action)!;
        ({ round, p } = await this.append(c, round, p, { seat, turn: clocks.get(seat)!.turn, chosen, actionId: null, bet: null, requestedAt: now }, now));
        if (round.state !== 'PLAYING') return true;
      }
      await this.schedule(c, round, p);
      return false;
    });
  }

  // ---- parts, all under the lock of the round ----

  /** The end of the time of a seat. A stake that was asked for in time gets a little longer, for the answer of the wallet. */
  private until(round: RoundRow, clock: SeatClock, pending: Pick<BetRow, 'created_at'> | undefined): Date {
    return pending ? new Date(Math.max(clock.deadline.getTime(), pending.created_at.getTime() + round.stake_wait_ms!)) : clock.deadline;
  }
  private async pending(c: PoolClient, roundId: string): Promise<Map<number, BetRow>> {
    const { rows } = (await c.query(`select * from bets where round_id = $1 and parent_bet_id is not null and state = 'PENDING'`, [roundId])) as { rows: BetRow[] };
    return new Map(rows.map((b) => [b.seat!, b]));
  }
  /** A stake that nobody has an answer for is given up. Whether it was reserved is found out, and it is returned, after the hand. */
  private async giveUp(c: PoolClient, round: RoundRow, seat: number, now: Date, refusal: Refusal): Promise<void> {
    await c.query(`update bets set state = 'CANCELLING', refusal = $3::jsonb, due_at = $4 where round_id = $1 and seat = $2 and parent_bet_id is not null and state = 'PENDING'`, [round.round_id, seat, JSON.stringify(refusal), now]);
  }
  /** Has a worker look at the round when the time of the first seat is over. */
  private async schedule(c: PoolClient, round: RoundRow, p: LoadedPlay): Promise<void> {
    const pending = await this.pending(c, round.round_id);
    const clocks = clocksOf(round, p);
    const ends = p.play.waiting.map((s) => this.until(round, clocks.get(s)!, pending.get(s)).getTime());
    await c.query(`update rounds set due_at = $2, attempts = 0 where round_id = $1 and state = 'PLAYING'`, [round.round_id, new Date(Math.min(...ends))]);
  }

  private async append(c: PoolClient, round: RoundRow, p: LoadedPlay, a: { seat: number; turn: number; chosen: LegalAction; actionId: string | null; bet: BetRow | null; requestedAt: Date }, now: Date): Promise<{ round: RoundRow; p: LoadedPlay }> {
    const { seat, turn, chosen: { action, hand } } = a;
    const input = { ...p.input, extras: a.bet ? [...p.input.extras, placedBetOf(a.bet)] : p.input.extras, actions: [...p.input.actions, { seat, action, betId: a.bet?.bet_id ?? null }] };
    const play = foldPlay(p.game, input);
    const seq = round.actions_count + 1;
    const said = {
      round_id: round.round_id, seq, seat, turn, hand, action, action_id: a.actionId ?? `#${seq}`, automatic: a.actionId === null, bet_id: a.bet?.bet_id ?? null, requested_at: a.requestedAt, at: now, state_hash: play.hash, prev_hash: round.actions_hash,
    };
    const row: ActionRow = { ...said, hash: actionHashOf(said) };
    await c.query(
      'insert into round_actions (round_id, seq, seat, turn, hand, action, action_id, automatic, bet_id, requested_at, at, state_hash, prev_hash, hash) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)',
      [row.round_id, seq, seat, turn, hand, action, row.action_id, row.automatic, row.bet_id, row.requested_at, now, row.state_hash, row.prev_hash, row.hash],
    );
    const over = play.waiting.length === 0;
    const { rows: [moved] } = (await c.query(
      `update rounds set actions_count = $2, actions_hash = $3, state = $4, played_at = case when $4 = 'DEALER' then $5::timestamptz end, due_at = $5::timestamptz, attempts = 0 where round_id = $1 returning *`,
      [round.round_id, seq, row.hash, over ? 'DEALER' : 'PLAYING', now],
    )) as { rows: RoundRow[] };
    const next: LoadedPlay = { ...p, input, play, bets: a.bet ? [...p.bets, a.bet] : p.bets, actions: [...p.actions, row] };
    if (over) await this.played(c, moved!, now); else await this.schedule(c, moved!, next);
    await enqueueEvent(c, {
      type: 'rgs.hand.action', version: 1, key: round.round_id, producer: 'rgs',
      payload: { ...roundRef(round), playerId: round.player_id, seat, hand, action, automatic: row.automatic, view: handViewOf(moved!, next), actedAt: now.toISOString() },
    });
    return { round: (await lockRow(c, round.round_id))!, p: next };
  }

  // ---- reading ----

  /** The round, and what the player may do at the own seats, all from one moment. */
  async own(roundId: string, player: string): Promise<OwnHand> {
    parseInput(id, roundId); parseInput(playerId, player);
    return withTx(this.o.pool, async (c) => {
      await c.query('set transaction isolation level repeatable read, read only');
      const { rows: [round] } = (await c.query('select * from rounds where round_id = $1', [roundId])) as { rows: RoundRow[] };
      const { rows: bets } = (await c.query('select * from bets where round_id = $1 and player_id = $2 and accepted_at is not null and seat is not null order by seq', [roundId, player])) as { rows: BetRow[] };
      if (!round || bets.length === 0) return refuse(ErrorCode.NOT_FOUND, 'you have no seat in this round', { roundId });
      const p = round.state === 'PLAYING' ? await loadPlay(c, this.o.configs, round) : null;
      const seats = bets.filter((b) => b.parent_bet_id === null).map(({ seat, currency }): OwnSeat => ({
        seat: seat!, currency,
        stakes: bets.filter((b) => b.seat === seat).map((b) => ({ betId: b.bet_id, betType: b.bet_type, amount: BigInt(b.amount), state: b.state, payout: b.payout === null ? null : BigInt(b.payout) })),
        legal: p?.play.waiting.includes(seat!) ? p.game.legalActions(p.play.context, p.play.state, seat!).map((a) => ({ action: a.action, hand: a.hand, stake: a.stake?.amount ?? null })) : [],
      }));
      return { round: await this.o.rounds.view(c, round), seats };
    });
  }
}

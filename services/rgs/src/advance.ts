import type { Pool, PoolClient } from '@gp/db';
import { ErrorCode, PlatformError, validateDrawValue, type DrawResult, type RoundRelease } from '@gp/contracts';
import { resolveChecked, resolvePlay, resolveShoe, secondStage, showTime, type GameConfig, type GameDefinition, type JsonObject, type Outcome, type PlannedDraw } from '@gp/game-sdk';
import { fingerprint } from '@gp/idempotency';
import type { Queryable } from '@gp/outbox';
import { VirtualProvider } from '@gp/rng-client';
import { sha256Hex } from '@gp/fair';
import type { BetWallet, ReserveBet } from '@gp/wallet-client';
import { emitBet, type BetRow } from './bets';
import type { DrawBreaker } from './breaker';
import { appendRoundEvent } from './chain';
import type { Configs, LoadedConfig } from './configs';
import { toRgsError, unavailable, type Guard } from './errors';
import type { Hands } from './hands';
import { loadPlay, paidBetOf, plainDraws, storedDraws, type StoredDraw } from './play';
import { ROUND_STATES, emitRound, finishShoe, goesOnWithShoe, isOpen, lockRound, lockRow, pinned, preparesShoe, voidRound, type RngPort, type RoundRow, type RoundState } from './rounds';
import { readTime, transaction, type Clock } from './store';

/** For metrics. Names and labels never hold player data. */
export interface Metric {
  /** `table_paused`: 1 when a table has stopped because its rounds could not be drawn, 0 when it goes on. */
  name: 'round_state' | 'bets_per_round' | 'draw_latency_ms' | 'settlement_lag_ms' | 'table_paused';
  value: number;
  labels: { tableId: string; gameId: string; state?: RoundState };
}

export interface AdvancerDeps {
  pool: Pool;
  configs: Configs;
  rng: RngPort;
  wallet: BetWallet;
  guard: Guard;
  breaker: DrawBreaker;
  hands: Hands;
  now: Clock;
  metric: (m: Metric) => void;
  reservationTtlMs: number;
  /** Longest time for which a request to the wallet can still take effect after it was sent. */
  cancelGraceMs: number;
  /** How long a claimed round is left to its worker. */
  leaseMs: number;
  retry: { baseMs: number; maxMs: number };
  /** Calls to the wallet at the same time, over all rounds of this instance. */
  closeConcurrency: number;
}

/** What a stored draw looks like to a game. */
/**
 * Work that waits for the RNG service, work that waits for nobody but our own database, and work that waits for the wallet. A worker for
 * each, so that none holds up the others: the time of a player who does not decide ends also when a payment hangs.
 */
export const PHASE_NAMES = ['draw', 'play', 'close'] as const;
export type Phase = (typeof PHASE_NAMES)[number];
const PHASES: Record<Phase, readonly RoundState[]> = { draw: ['LOCKED', 'DRAWING', 'BONUS', 'DEALING'], play: ['PLAYING', 'DEALER'], close: ['OPEN', 'RESOLVED', 'SETTLING', 'SETTLED', 'VOIDED'] };
const CLOSE_BATCH = 200;
const ROUNDS_AT_ONCE = 4;
/** A contradiction between wallet and engine does not go away by itself; asking for it often helps nobody. */
const CONTRADICTION_RETRY_MS = 5 * 60_000;

/** The codes that say "not now". Everything else that the wallet says is about the bet. */
const isOutage = (e: PlatformError): boolean => e.code === ErrorCode.WALLET_UNAVAILABLE || e.code === ErrorCode.LEDGER_UNAVAILABLE || e.code === ErrorCode.RULES_UNAVAILABLE || e.code === ErrorCode.RGS_UNAVAILABLE;

export const outcomeHashOf = (outcome: { results: JsonObject; display: JsonObject }): string => fingerprint({ results: outcome.results, display: outcome.display });
/** Covers who is paid what, in the order in which the bets were stored. */
export const payoutsHashOf = (payouts: readonly { betId: string; payout: bigint }[]): string => fingerprint(payouts.map((p) => [p.betId, p.payout]));

class Limiter {
  private free: number;
  private readonly waiting: (() => void)[] = [];
  constructor(n: number) { this.free = n; }
  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.free > 0) this.free--; else await new Promise<void>((ok) => { this.waiting.push(ok); });
    try { return await fn(); } finally { const next = this.waiting.shift(); if (next) next(); else this.free++; }
  }
}

/**
 * Moves rounds on. `advance` looks at what is stored, does the next step, and repeats that until nothing is left to do or something
 * has to be waited for. Every step is one transaction, or a call to another service that may be repeated followed by one transaction.
 * So it makes no difference whether a round is continued by the same worker, by another one at the same time, or after a crash.
 */
export class Advancer {
  private readonly closing: Limiter;
  private readonly providers: Record<'standard' | 'fair', VirtualProvider>;

  constructor(private readonly o: AdvancerDeps) {
    this.closing = new Limiter(o.closeConcurrency);
    this.providers = { standard: new VirtualProvider(o.rng, 'standard'), fair: new VirtualProvider(o.rng, 'fair') };
  }

  // ---- work queue ----

  /**
   * Ends the betting of every round whose time is over, and nothing else: no call to another service, so that nothing but the database
   * can delay it. Does not wait for a lease either, which a worker may have that returns a stake. Returns how many rounds it has ended.
   */
  async lockDue(signal?: AbortSignal): Promise<number> {
    const now = await readTime(this.o.pool, this.o.now);
    const { rows } = (await this.o.pool.query(`select * from rounds where state = 'OPEN' and finished_at is null and closes_at <= $1 order by closes_at limit 200`, [now])) as { rows: RoundRow[] };
    let ended = 0;
    for (const round of rows) {
      if (signal?.aborted) break;
      try { if (await this.end(round)) ended++; } catch (e) { this.o.guard.report('lock', e, { roundId: round.round_id }); }
    }
    return ended;
  }

  /**
   * Claims due rounds and advances them. Returns how many were claimed. With a phase, only rounds in one of its states are claimed, and
   * they are left to the next phase when they have reached it: what one service delays does not hold up the work that waits for another.
   */
  async runDue(limit = 20, signal?: AbortSignal, phase?: Phase): Promise<number> {
    const states = phase ? PHASES[phase] : ROUND_STATES;
    const now = await readTime(this.o.pool, this.o.now);
    const { rows } = await this.o.pool.query(
      `update rounds set due_at = $2 where round_id in (select round_id from rounds where due_at <= $1 and state = any($4) order by due_at limit $3 for update skip locked) returning round_id`,
      [now, new Date(now.getTime() + this.o.leaseMs), limit, states],
    );
    const queue = rows.map((r) => r.round_id as string);
    const work = async () => {
      for (let id = queue.shift(); id !== undefined && !signal?.aborted; id = queue.shift()) {
        // The lease brings the round back if this fails.
        try { await this.advance(id, signal, phase); } catch (e) { this.o.guard.report('advance', e, { roundId: id }); }
      }
    };
    await Promise.all(Array.from({ length: ROUNDS_AT_ONCE }, work));
    return rows.length;
  }

  /** Does everything that can be done for the round now, or in the phase, and returns the state it is left in. Throws only when our own database fails. */
  async advance(roundId: string, signal?: AbortSignal, phase?: Phase): Promise<RoundState> {
    for (;;) {
      const { rows: [round] } = (await this.o.pool.query('select * from rounds where round_id = $1', [roundId])) as { rows: RoundRow[] };
      if (!round) throw new PlatformError(ErrorCode.NOT_FOUND, 'unknown round', { roundId });
      if (signal?.aborted) return round.state; // the lease brings it back
      if (phase && !PHASES[phase].includes(round.state)) {
        await this.o.pool.query('update rounds set due_at = $2 where round_id = $1 and state = $3 and due_at is not null', [roundId, await readTime(this.o.pool, this.o.now), round.state]);
        return round.state;
      }
      if (!(await this.step(round))) return round.state;
    }
  }

  /** One step. True: the state has changed, look again. */
  private async step(round: RoundRow): Promise<boolean> {
    switch (round.state) {
      case 'OPEN': return this.endBetting(round);
      case 'LOCKED': return round.decision_ms === null ? this.transition(round, 'DRAWING', 'drawing') : this.dealOrVoid(round);
      case 'DRAWING': return this.drawAndResolve(round);
      case 'BONUS': return this.drawBonus(round);
      case 'DEALING': return this.drawAndDeal(round);
      case 'PLAYING': return this.trying('tick', round, () => this.o.hands.tick(round.round_id));
      case 'DEALER': return this.trying('resolve', round, async () => { await this.resolveHands(round); return true; });
      case 'RESOLVED': return this.transition(round, 'SETTLING', 'settling');
      case 'SETTLING': case 'SETTLED': case 'VOIDED': return this.finish(round);
    }
  }

  /** Runs `change` under the row lock if the round is still in the state that the caller has seen. */
  private async inState(round: RoundRow, change: (c: PoolClient, locked: RoundRow, now: Date) => Promise<void>): Promise<void> {
    await transaction(this.o.pool, async (c) => {
      const locked = await lockRow(c, round.round_id);
      if (locked?.state === round.state) await change(c, locked, await readTime(c, this.o.now));
    });
  }

  private metric(name: Metric['name'], value: number, round: RoundRow, state?: RoundState): void {
    this.o.metric({ name, value, labels: { tableId: round.table_id, gameId: round.game_id, ...(state ? { state } : {}) } });
  }

  private async transition(round: RoundRow, to: 'DRAWING' | 'SETTLING', event: string): Promise<true> {
    await this.inState(round, async (c, _locked, now) => {
      await c.query('update rounds set state = $2, attempts = 0 where round_id = $1', [round.round_id, to]);
      await appendRoundEvent(c, round.round_id, event, {}, now);
    });
    this.metric('round_state', 1, round, to);
    return true;
  }

  /** Stops working on a round for now and says when to look again. */
  private async rest(round: RoundRow, failed: boolean): Promise<false> {
    await transaction(this.o.pool, async (c) => {
      const locked = (await lockRow(c, round.round_id))!;
      const now = await readTime(c, this.o.now);
      let due: Date | null;
      let attempts = 0;
      if (failed) {
        attempts = locked.attempts + 1;
        due = this.after(now, locked.attempts);
      } else {
        // By the state found under the lock, not by the one that the worker has seen: whatever has happened since, nothing is slept over.
        const { rows: [open] } = await c.query('select min(due_at) as next from bets where round_id = $1 and closed_at is null', [round.round_id]);
        const next: Date | null = open.next;
        if (locked.state === 'OPEN') due = next && next < locked.closes_at ? next : locked.closes_at;
        else if (locked.state === 'BONUS') due = locked.stage_due_at;
        else if (locked.finished_at === null) due = next ?? now;
        else due = this.needsReveal(locked) ? now : null;
      }
      await c.query('update rounds set due_at = $2, attempts = $3 where round_id = $1', [round.round_id, due, attempts]);
    });
    return false;
  }

  private after(now: Date, failures: number): Date { return new Date(now.getTime() + Math.min(this.o.retry.maxMs, this.o.retry.baseMs * 2 ** Math.min(failures, 20))); }

  // ---- betting, drawing, resolving ----

  private async endBetting(round: RoundRow): Promise<boolean> {
    const outage = await this.closeBets(round);
    return (await this.end(round)) || this.rest(round, outage);
  }

  /** Ends the betting if its time is over. */
  private async end(round: RoundRow): Promise<boolean> {
    let ended = false;
    await this.inState(round, async (c, locked, now) => {
      if (isOpen(locked, now)) return;
      // The player of an instant round ends the betting by playing. One who never came back gets the stake back.
      if (locked.mode === 'instant') await voidRound(c, locked, now, 'not_played'); else await lockRound(c, locked, now);
      ended = true;
    });
    if (!ended) return false;
    this.metric('round_state', 1, round, round.mode === 'instant' ? 'VOIDED' : 'LOCKED');
    return true;
  }

  /** What needs only our own database, on a round that has its draws. If it fails, this build cannot do it, and it is never voided for that. */
  private async trying(operation: string, round: RoundRow, work: () => Promise<boolean>): Promise<boolean> {
    try { return await work(); } catch (e) {
      this.o.guard.report(operation, e, { roundId: round.round_id });
      return this.rest(round, true);
    }
  }

  /** Nobody has bet: nothing is dealt, and a shoe stays where it is. */
  private async dealOrVoid(round: RoundRow): Promise<true> {
    let to: RoundState = 'DEALING';
    await this.inState(round, async (c, locked, now) => {
      if (!(await c.query(`select 1 from bets where round_id = $1 and state = 'ACCEPTED' limit 1`, [round.round_id])).rowCount) { to = 'VOIDED'; return voidRound(c, locked, now, 'no_bets'); }
      await c.query(`update rounds set state = 'DEALING', attempts = 0 where round_id = $1`, [round.round_id]);
      await appendRoundEvent(c, round.round_id, 'dealing', {}, now);
    });
    this.metric('round_state', 1, round, to);
    return true;
  }

  private async drawAndDeal(round: RoundRow): Promise<boolean> {
    if (!goesOnWithShoe(round)) {
      const draws = await this.drawnFor(round);
      if (!Array.isArray(draws)) return draws === 'again';
    }
    return this.trying('deal', round, async () => { await this.o.hands.deal(round.round_id); this.metric('round_state', 1, round, 'PLAYING'); return true; });
  }

  private async resolveHands(round: RoundRow): Promise<void> {
    let count = 0;
    await this.inState(round, async (c, locked, now) => {
      const p = await loadPlay(c, this.o.configs, locked);
      const r = resolvePlay(p.game, p.input);
      await this.storeResult(c, round, r, { shoeEnd: r.end, shoeFinished: r.finished }, now);
      if (r.finished) await finishShoe(c, round.shoe_round_id!, now);
      count = p.bets.length;
    });
    this.metric('round_state', 1, round, 'RESOLVED');
    this.metric('bets_per_round', count, round);
  }

  /** The result and what every bet gets, in one step, for ever. The database refuses RESOLVED unless every accepted bet has got its payout. */
  private async storeResult(c: PoolClient, round: RoundRow, { results, display, payouts }: Outcome, shoe: { shoeEnd: number; shoeFinished: boolean; /** Of a shoe that this round has prepared. */ shoeCommitment?: string } | null, now: Date, showMs = 0): Promise<void> {
    await c.query('update bets set payout = x.payout, full_payout = x.full_payout from unnest($2::text[], $3::bigint[], $4::bigint[]) as x(bet_id, payout, full_payout) where bets.bet_id = x.bet_id and bets.round_id = $1',
      [round.round_id, payouts.map((p) => p.betId), payouts.map((p) => p.payout.toString()), payouts.map((p) => p.full?.toString() ?? null)]);
    const outcomeHash = outcomeHashOf({ results, display });
    await c.query(`update rounds set state = 'RESOLVED', outcome = $2::jsonb, outcome_hash = $3, resolved_at = $4, shoe_end = $5, shoe_commitment = coalesce($6, shoe_commitment), show_ms = $7, attempts = 0 where round_id = $1`, [round.round_id, JSON.stringify({ results, display }), outcomeHash, now, shoe?.shoeEnd ?? null, shoe?.shoeCommitment ?? null, showMs]);
    await appendRoundEvent(c, round.round_id, 'resolved', { results, outcomeHash, bets: payouts.length, payoutsHash: payoutsHashOf(payouts), ...(showMs > 0 ? { showMs } : {}), ...shoe }, now);
    await emitRound(c, 'resolved', round, { ...pinned(round), results, outcomeHash, resolvedAt: now.toISOString() });
  }

  private async drawAndResolve(round: RoundRow): Promise<boolean> {
    let draws: StoredDraw[] = [];
    if (!goesOnWithShoe(round)) {
      const drawn = await this.drawnFor(round);
      if (!Array.isArray(drawn)) return drawn === 'again';
      draws = drawn;
    }
    try {
      await (round.shoe_round_id === null ? this.decide(round, draws) : this.resolveWithShoe(round));
    } catch (e) { return this.undecided(round, e); }
    return true;
  }
  private undecided(round: RoundRow, e: unknown): Promise<false> {
    this.o.guard.report('resolve', toRgsError(e), { roundId: round.round_id });
    return this.rest(round, true); // never voided: there is a result, only this build cannot tell what it means
  }

  // ---- rounds with a second stage ----

  /** With the first draws: the result, or what they have led to. */
  private async decide(round: RoundRow, drawn: StoredDraw[]): Promise<void> {
    const conf = await this.o.configs.load(this.o.pool, round.config_key, round.config_version);
    // Another worker may have got as far as the bonus: what this one does then changes nothing.
    const draws = conf.game.kind === 'shared-round' && conf.game.bonus ? (await this.untouchedDraws(round.round_id)).slice(0, round.draw_plan.length) : drawn;
    const stage = secondStage(conf.game, round.round_id, conf.config as GameConfig, round.draw_plan, plainDraws(draws));
    if (stage === null) return this.resolve(round, conf, draws);
    await this.inState(round, async (c, _locked, now) => {
      const { results, display, plan, waitMs } = stage;
      const dueAt = new Date(now.getTime() + waitMs);
      await c.query(`update rounds set state = 'BONUS', stage = $2::jsonb, stage_plan = $3::jsonb, stage_due_at = $4, due_at = $4, attempts = 0 where round_id = $1`, [round.round_id, JSON.stringify({ results, display }), JSON.stringify(plan), dueAt]);
      await appendRoundEvent(c, round.round_id, 'bonus', { results, display, plan: plan as unknown as JsonObject[], drawsFrom: dueAt.toISOString() }, now);
      await emitRound(c, 'bonus', round, { ...pinned(round), results, announcedAt: now.toISOString(), bonusAt: dueAt.toISOString() }, 1);
    });
    this.metric('round_state', 1, round, 'BONUS');
  }

  /**
   * The further draws, when everybody has seen the first result, and with them the end. The first result is public, and some have won by it: so
   * this is tried for ever and never given up by the engine. See StuckRounds for the way out.
   */
  private async drawBonus(round: RoundRow): Promise<boolean> {
    if ((await readTime(this.o.pool, this.o.now)) < round.stage_due_at!) return this.rest(round, false);
    const plan = round.stage_plan!;
    let draws: StoredDraw[];
    let conf: LoadedConfig;
    try {
      conf = await this.o.configs.load(this.o.pool, round.config_key, round.config_version);
      draws = await this.untouchedDraws(round.round_id);
    } catch (e) { return this.undecided(round, e); }
    if (draws.length === round.draw_plan.length) {
      try {
        const results = await this.providers[round.draw_mode].getResults(round.round_id, plan.map((p) => p.spec));
        this.assertPlanned(round, results, plan);
        await this.storeBonus(round, results);
        draws = await storedDraws(this.o.pool, round.round_id);
        this.compareDraws(round, draws.slice(round.draw_plan.length), results);
      } catch (e) {
        this.o.guard.report('drawBonus', e, { roundId: round.round_id });
        const late = (await readTime(this.o.pool, this.o.now)).getTime() - round.stage_due_at!.getTime() - round.draw_deadline_ms;
        if (late >= 0) this.o.guard.report('bonusOverdue', unavailable('the bonus of this round could not be drawn before its deadline; the stakes stay reserved and the table waits', 'bonus_overdue', false), { roundId: round.round_id, tableId: round.table_id });
        return this.rest(round, true);
      }
      if (draws.length === round.draw_plan.length) return true; // called off meanwhile
    }
    try { await this.resolve(round, conf, draws); } catch (e) { return this.undecided(round, e); }
    return true;
  }

  private async storeBonus(round: RoundRow, results: DrawResult[]): Promise<void> {
    await this.inState(round, async (c, _locked, now) => {
      if (Number((await c.query('select count(*) as n from round_draws where round_id = $1', [round.round_id])).rows[0].n) > round.draw_plan.length) return; // another worker was faster, and got the same
      await this.insertDraws(c, round, results, round.draw_plan.length, now);
      await appendRoundEvent(c, round.round_id, 'bonus_drawn', { draws: results.map(recordOf) }, now);
    });
  }

  /**
   * The stored draws of a round with a second stage. Between its stages they lie in the database, where they decide which bets have won. So before
   * anything is built on them they are compared with what the history of the round says that they were. All of it is read in one statement: another
   * worker can be moving the round on, and two looks at different moments would differ although nobody has changed anything.
   */
  private async untouchedDraws(roundId: string): Promise<StoredDraw[]> {
    const { rows: [r] } = await this.o.pool.query(
      `select r.stage, r.stage_plan, r.stage_due_at,
         (select coalesce(jsonb_agg(jsonb_build_object('purpose', purpose, 'drawSeq', draw_seq, 'value', value, 'drawId', draw_id) order by idx), '[]') from round_draws d where d.round_id = r.round_id) as draws,
         (select coalesce(jsonb_agg(jsonb_build_object('type', type, 'data', data) order by seq), '[]') from round_events e where e.round_id = r.round_id and type in ('drawn', 'bonus', 'bonus_drawn')) as events
       from rounds r where round_id = $1`, [roundId],
    );
    const events = r.events as { type: string; data: JsonObject }[];
    const recorded = events.filter((e) => e.type !== 'bonus').flatMap((e) => e.data.draws as JsonObject[]).map(({ logSeq: _l, ...d }) => d);
    const announced = events.find((e) => e.type === 'bonus')?.data ?? null;
    const staged = r.stage === null ? null : { ...r.stage, plan: r.stage_plan, drawsFrom: r.stage_due_at.toISOString() };
    if (fingerprint({ draws: recorded, staged: announced }) !== fingerprint({ draws: r.draws, staged })) throw unavailable('the stored draws are not those that the history of the round has', 'draws_damaged', false);
    return r.draws;
  }

  // ---- drawing ----

  /** The draws of the round, asked for if they are not there yet. `again`: the round has moved on. `later`: it will be tried again. */
  private async drawnFor(round: RoundRow): Promise<StoredDraw[] | 'again' | 'later'> {
    let draws = await storedDraws(this.o.pool, round.round_id);
    if (draws.length === 0) {
      try {
        const release = await this.requestDraws(round);
        if (release === null) return 'again';
        if (round.draw_mode === 'fair') await this.o.rng.setClientSeed(round.round_id, round.client_seed!);
        const results = await this.providers[round.draw_mode].getResults(round.round_id, round.draw_plan.map((p) => p.spec));
        this.assertPlanned(round, results);
        draws = await this.storeDraws(round, results, release);
      } catch (e) {
        // Also when storing has failed: whether it did is looked at again, under the lock, before anything is given up.
        this.o.guard.report('draw', e, { roundId: round.round_id });
        return (await this.giveUpIfLate(round)) ? 'again' : 'later';
      }
      if (draws.length === 0) return 'again'; // no longer being drawn
    }
    return draws;
  }

  /**
   * Before the first request for the draws of a round nobody may have made one: betting was open, and whoever asked knew what to bet on.
   * That there are none is checked and recorded before this engine asks, so that a draw found later is known to be its own. Then the RNG
   * service is told that the round may be drawn. Null: the round is not to be drawn, because it was drawn before or has ended meanwhile.
   */
  private async requestDraws(round: RoundRow): Promise<RoundRelease | null> {
    if (round.draw_requested_at === null) {
      const early = await this.o.rng.listDraws(round.round_id);
      let verdict = 'over' as 'draw' | 'predrawn' | 'over';
      await this.inState(round, async (c, locked, now) => {
        verdict = 'draw';
        if (locked.draw_requested_at !== null) return; // another worker was faster, and what was found is what it has asked for
        if (early.length > 0) { verdict = 'predrawn'; return voidRound(c, locked, now, 'predrawn'); }
        await c.query('update rounds set draw_requested_at = $2 where round_id = $1', [round.round_id, now]);
        await appendRoundEvent(c, round.round_id, 'draw_requested', {}, now);
      });
      if (verdict === 'predrawn') {
        this.o.guard.report('predrawn', unavailable(`the RNG service had ${early.length} draws for the round before it was asked for one`, 'predrawn', false), { roundId: round.round_id });
        this.metric('round_state', 1, round, 'VOIDED');
      }
      if (verdict !== 'draw') return null;
    }
    return this.o.rng.release(round.round_id);
  }

  /** The RNG client has checked each draw; this makes sure that they are the ones that were registered when the round was opened. */
  private assertPlanned(round: RoundRow, results: DrawResult[], plan: readonly PlannedDraw[] = round.draw_plan): void {
    const fits = results.length === plan.length && plan.every((p, i) => {
      const r = results[i]!;
      return r.roundId === round.round_id && r.purpose === p.spec.purpose && r.drawSeq === p.drawSeq && r.mode === round.draw_mode && validateDrawValue(p.spec, r.value);
    });
    if (!fits) throw unavailable('the draws do not follow the plan of the round', 'draws_not_planned', true);
  }

  /** After a failed attempt: voids the round if its deadline has passed, otherwise tries again later. */
  private async giveUpIfLate(round: RoundRow): Promise<boolean> {
    let voided = false;
    let paused = false;
    await this.inState(round, async (c, locked, now) => {
      if (now < locked.draw_deadline_at!) return;
      if ((await c.query('select 1 from round_draws where round_id = $1 limit 1', [round.round_id])).rowCount) return; // another worker had more luck
      await voidRound(c, locked, now, 'draw_timeout');
      paused = await this.o.breaker.failed(c, locked, now);
      voided = true;
    });
    if (paused) this.o.breaker.alarm(round);
    if (!voided) return this.rest(round, true);
    this.metric('round_state', 1, round, 'VOIDED');
    return true;
  }

  /** Stores the draws, in a transaction of their own, before anything is computed from them. Returns what is stored, whoever stored it. */
  private async storeDraws(round: RoundRow, results: DrawResult[], release: RoundRelease): Promise<StoredDraw[]> {
    let latency: number | undefined;
    let resumed = false;
    await this.inState(round, async (c, locked, now) => {
      if ((await c.query('select 1 from round_draws where round_id = $1 limit 1', [round.round_id])).rowCount) return;
      await this.insertDraws(c, round, results, 0, now);
      await appendRoundEvent(c, round.round_id, 'drawn', { draws: results.map(recordOf), release: { ...release } }, now);
      resumed = await this.o.breaker.succeeded(c, round.table_id, now);
      latency = now.getTime() - locked.locked_at!.getTime();
    });
    if (resumed) this.o.breaker.resumed(round.table_id, round.game_id);
    if (latency !== undefined) this.metric('draw_latency_ms', latency, round);
    const stored = await storedDraws(this.o.pool, round.round_id);
    this.compareDraws(round, stored, results);
    return stored;
  }

  private compareDraws(round: RoundRow, stored: readonly StoredDraw[], results: readonly DrawResult[]): void {
    if (stored.length > 0 && stored.some((s, i) => s.drawId !== results[i]?.drawId || fingerprint(s.value) !== fingerprint(results[i]!.value))) {
      this.o.guard.report('drawMismatch', unavailable('the RNG service has given different draws for one round; the first ones count', 'draw_mismatch', false), { roundId: round.round_id });
    }
  }

  private async insertDraws(c: PoolClient, round: RoundRow, results: readonly DrawResult[], from: number, now: Date): Promise<void> {
    for (const [i, d] of results.entries()) {
      await c.query('insert into round_draws (round_id, idx, purpose, draw_seq, mode, draw_id, log_seq, value, created_at) values ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9)', [round.round_id, from + i, d.purpose, d.drawSeq, d.mode, d.drawId, d.seq, JSON.stringify(d.value), now]);
    }
  }

  private async resolve(round: RoundRow, { game, config }: LoadedConfig, draws: StoredDraw[]): Promise<void> {
    let count = 0;
    await this.inState(round, async (c, _locked, now) => {
      const { rows: bets } = (await c.query(`select * from bets where round_id = $1 and state = 'ACCEPTED' order by seq`, [round.round_id])) as { rows: BetRow[] };
      const outcome = resolveChecked(game, { roundId: round.round_id, config: config as GameConfig, bets: bets.map(paidBetOf) }, round.draw_plan, plainDraws(draws));
      await this.storeResult(c, round, outcome, null, now, showTime(game, config as GameConfig, outcome.results));
      count = bets.length;
    });
    this.metric('round_state', 1, round, 'RESOLVED');
    this.metric('bets_per_round', count, round);
  }

  /** A round that prepares a shoe, or one that is dealt from it. Needs nothing but our own database. */
  private async resolveWithShoe(round: RoundRow): Promise<void> {
    const { game, config } = await this.o.configs.load(this.o.pool, round.config_key, round.config_version);
    let count = 0;
    await this.inState(round, async (c, locked, now) => {
      const { rows: bets } = (await c.query(`select * from bets where round_id = $1 and state = 'ACCEPTED' order by seq`, [round.round_id])) as { rows: BetRow[] };
      const { rows: [shoe] } = await c.query('select draw_plan from rounds where round_id = $1', [locked.shoe_round_id]);
      const draws = plainDraws(await storedDraws(c, locked.shoe_round_id!));
      const preparing = preparesShoe(locked);
      const r = resolveShoe(game, { roundId: round.round_id, config: config as GameConfig, bets: bets.map(paidBetOf), start: preparing ? null : locked.shoe_start! }, shoe.draw_plan, draws);
      const commitment = (game as GameDefinition).shoe!.commitment(draws);
      if (!preparing && commitment !== locked.shoe_commitment) throw unavailable('the shoe is not the one that was committed to', 'shoe_damaged', false);
      await this.storeResult(c, round, r, { shoeEnd: r.end, shoeFinished: r.finished, ...(preparing ? { shoeCommitment: commitment } : {}) }, now);
      if (r.finished) await finishShoe(c, locked.shoe_round_id!, now);
      count = bets.length;
    });
    this.metric('round_state', 1, round, 'RESOLVED');
    this.metric('bets_per_round', count, round);
  }

  // ---- closing ----

  /** Closes the bets, then the round, and publishes the server seed of a fair round. */
  private async finish(round: RoundRow): Promise<boolean> {
    let outage = false;
    if (round.finished_at === null) {
      outage = await this.closeBets(round);
      let lag: number | undefined;
      await this.inState(round, async (c, locked, now) => {
        if (locked.finished_at !== null || (await c.query('select 1 from bets where round_id = $1 and closed_at is null limit 1', [round.round_id])).rowCount) return;
        const { rows: totals } = await c.query(
          `select currency, count(*)::int as bets, sum(amount)::text as wagered, coalesce(sum(payout), 0)::text as paid from bets where round_id = $1 and state = 'SETTLED' group by currency order by currency`, [round.round_id],
        );
        const settled = locked.state === 'SETTLING';
        await c.query('update rounds set state = $2, finished_at = $3, attempts = 0 where round_id = $1', [round.round_id, settled ? 'SETTLED' : 'VOIDED', now]);
        await appendRoundEvent(c, round.round_id, settled ? 'settled' : 'refunded', { totals }, now);
        if (settled) await emitRound(c, 'settled', round, { settledAt: now.toISOString(), totals });
        lag = settled ? now.getTime() - locked.resolved_at!.getTime() : undefined;
      });
      if (lag !== undefined) { this.metric('settlement_lag_ms', lag, round); this.metric('round_state', 1, round, 'SETTLED'); }
    }
    let unrevealed = false;
    if (this.needsReveal(round)) {
      try { await this.reveal(round); } catch (e) { unrevealed = true; this.o.guard.report('reveal', e, { roundId: round.round_id }); }
    }
    const { rows: [now] } = (await this.o.pool.query('select state, finished_at from rounds where round_id = $1', [round.round_id])) as { rows: RoundRow[] };
    if (now!.state !== round.state) return true; // SETTLING has become SETTLED
    return this.rest(round, outage || unrevealed);
  }

  private needsReveal(round: RoundRow): boolean { return round.draw_mode === 'fair' && round.server_seed === null && round.state !== 'OPEN'; }

  private async reveal(round: RoundRow): Promise<void> {
    await this.o.rng.close(round.round_id);
    const { serverSeed, clientSeed } = await this.o.rng.reveal(round.round_id);
    // A voided round may have been given up before the RNG service got the client seed.
    if (sha256Hex(Buffer.from(serverSeed, 'hex')) !== round.commitment || (clientSeed !== round.client_seed && !(clientSeed === null && round.state === 'VOIDED'))) {
      throw unavailable('the revealed seeds are not those of the round', 'seed_mismatch', false);
    }
    await transaction(this.o.pool, async (c) => {
      const locked = await lockRow(c, round.round_id);
      if (locked!.server_seed !== null) return;
      const now = await readTime(c, this.o.now);
      await c.query('update rounds set server_seed = $2 where round_id = $1', [round.round_id, serverSeed]);
      await appendRoundEvent(c, round.round_id, 'revealed', { serverSeed }, now);
    });
  }

  /**
   * Closes every open bet that is due, a few at a time. True: the wallet is away, there is no point in going on. A bet that fails for
   * reasons of its own is put off and does not hold up the others.
   */
  private async closeBets(round: RoundRow): Promise<boolean> {
    // While there is no result, only bets that were not accepted can be closed.
    const states = round.state === 'OPEN' ? ['CANCELLING'] : ['CANCELLING', 'ACCEPTED'];
    for (;;) {
      const now = await readTime(this.o.pool, this.o.now);
      const { rows } = (await this.o.pool.query('select * from bets where round_id = $1 and closed_at is null and state = any($2) and (due_at is null or due_at <= $3) order by seq limit $4', [round.round_id, states, now, CLOSE_BATCH])) as { rows: BetRow[] };
      if (rows.length === 0) return false;
      let outage = false;
      const attempts = await Promise.allSettled(rows.map((bet) => this.closing.run(async () => { if (!outage && (await this.closeBet(round, bet))) outage = true; })));
      const failed = attempts.find((a) => a.status === 'rejected');
      if (failed) throw (failed as PromiseRejectedResult).reason;
      if (outage) return true;
    }
  }

  /** True: the wallet is away. */
  private async closeBet(round: RoundRow, bet: BetRow): Promise<boolean> {
    let to: 'SETTLED' | 'VOIDED' | 'CANCELLED' | 'wait';
    try {
      if (bet.state === 'CANCELLING') to = await this.cancel(round, bet);
      else if (round.state === 'VOIDED') to = await this.refund(bet);
      else { await this.o.wallet.settle(bet.bet_id, BigInt(bet.payout!)); to = 'SETTLED'; }
    } catch (raw) {
      const e = toRgsError(raw);
      this.o.guard.report('closeBet', e, { roundId: round.round_id, betId: bet.bet_id });
      if (isOutage(e)) return true;
      await this.postpone(bet, CONTRADICTION_RETRY_MS, e.code);
      return false;
    }
    if (to === 'wait') return false;
    await this.recordClosed(round.round_id, bet.bet_id, to);
    return false;
  }

  /** Returns the stake of an accepted bet of a voided round. If the wallet has done so by itself, all the better. */
  private async refund(bet: BetRow): Promise<'VOIDED'> {
    try { await this.o.wallet.refund(bet.bet_id); } catch (e) { if (!stateOf(e, 'EXPIRED')) throw e; }
    return 'VOIDED';
  }

  /** Makes sure that nothing is reserved for a bet that was never accepted, although it is unknown what its requests have done. */
  private async cancel(round: RoundRow, bet: BetRow): Promise<'CANCELLED' | 'wait'> {
    const refund = async (): Promise<'CANCELLED' | 'pending' | 'unknown'> => {
      try {
        await this.o.wallet.refund(bet.bet_id);
        return 'CANCELLED';
      } catch (e) {
        // EXPIRED: the wallet has returned the stake, or has given the reservation up and goes on looking for it by itself.
        if (stateOf(e, 'REJECTED') || stateOf(e, 'EXPIRED')) return 'CANCELLED';
        if (stateOf(e, 'PENDING')) return 'pending';
        if (e instanceof PlatformError && e.code === ErrorCode.NOT_FOUND) return 'unknown';
        throw e;
      }
    };
    let result = await refund();
    if (result === 'pending') {
      // The wallet does not know either whether the ledger has the reservation. Repeating it decides that, one way or the other.
      const again: ReserveBet = { betId: bet.bet_id, roundId: bet.round_id, playerId: bet.player_id, currency: bet.currency, amount: BigInt(bet.amount), game: round.game_id, ttlMs: this.o.reservationTtlMs };
      try { await this.o.wallet.reserve(again); } catch (e) { if (!(e instanceof PlatformError) || isOutage(e)) throw e; }
      result = await refund();
      if (result === 'pending') { await this.postpone(bet, this.o.retry.maxMs, 'WALLET_PENDING'); return 'wait'; }
    }
    if (result === 'CANCELLED') return result;
    // The wallet does not know the bet. A request may still be on its way.
    const settledAt = bet.last_attempt_at.getTime() + this.o.cancelGraceMs;
    const now = await readTime(this.o.pool, this.o.now);
    if (now.getTime() >= settledAt) return 'CANCELLED';
    await this.o.pool.query('update bets set due_at = $2 where bet_id = $1 and closed_at is null', [bet.bet_id, new Date(settledAt)]);
    return 'wait';
  }

  private async postpone(bet: BetRow, maxMs: number, code: string): Promise<void> {
    const now = await readTime(this.o.pool, this.o.now);
    const wait = Math.min(maxMs, this.o.retry.baseMs * 2 ** Math.min(bet.close_attempts, 20));
    await this.o.pool.query('update bets set due_at = $2, close_attempts = close_attempts + 1, last_error = $3 where bet_id = $1 and closed_at is null', [bet.bet_id, new Date(now.getTime() + wait), code]);
  }

  private async recordClosed(roundId: string, betId: string, to: 'SETTLED' | 'VOIDED' | 'CANCELLED'): Promise<void> {
    await transaction(this.o.pool, async (c) => {
      const round = (await lockRow(c, roundId))!;
      const now = await readTime(c, this.o.now);
      const { rows: [bet] } = (await c.query('update bets set state = $2, closed_at = $3, due_at = null, last_error = null where bet_id = $1 and closed_at is null returning *', [betId, to, now])) as { rows: BetRow[] };
      if (!bet) return; // another worker was faster
      await appendRoundEvent(c, roundId, `bet_${to.toLowerCase()}`, { betId, ...(to === 'SETTLED' ? { payout: bet.payout } : {}) }, now);
      if (to === 'SETTLED') await emitBet(c, 'settled', round, bet, { payout: bet.payout, settledAt: now.toISOString() });
      if (to === 'VOIDED') await emitBet(c, 'voided', round, bet, { voidedAt: now.toISOString() });
    });
  }
}

/** As the history of the round has it. */
const recordOf = (d: DrawResult) => ({ purpose: d.purpose, drawSeq: d.drawSeq, drawId: d.drawId, logSeq: d.seq, value: d.value });
const stateOf = (e: unknown, state: string): boolean => e instanceof PlatformError && e.code === ErrorCode.INVALID_STATE && e.detail.state === state;

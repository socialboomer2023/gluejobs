import { createHash } from 'node:crypto';
import { until } from '@gp/broker/testing';
import { consumerMigrations } from '@gp/consumer';
import { createTestDatabase, type TestDatabase } from '@gp/db';
import { ErrorCode, PlatformError, type DrawRequest, type DrawResult, type DrawValue, type LedgerEntry, type LoggedDraw } from '@gp/contracts';
import { baccarat } from '@gp/game-baccarat';
import { scriptedBaccarat } from '@gp/game-baccarat/testing';
import { blackjack, cardOf } from '@gp/game-blackjack';
import { scriptedBlackjack, stack } from '@gp/game-blackjack/testing';
import { BONUS_GAMES, EXAMPLE_WHEEL, KINDS, isBonus, moneyWheel, type Kind, type Wheel } from '@gp/game-money-wheel';
import { scriptedWheel } from '@gp/game-money-wheel/testing';
import { europeanRoulette } from '@gp/game-roulette';
import { GameRegistry } from '@gp/game-sdk';
import { COIN_CONFIG, coinFlip } from '@gp/game-sdk/testing';
import { outboxMigrations } from '@gp/outbox';
import { evaluateSpec, fairByteSource, sha256Hex } from '@gp/fair';
import type { BetWallet, ReserveBet, WalletBet } from '@gp/wallet-client';
import { RgsService, rgsMigrations, type FailureInfo, type RgsServiceOptions, type RngPort } from '../src/index';

export const down = (code: ErrorCode) => new PlatformError(code, 'away', { retryable: true });

/** Where a remote call fails: `before` it has any effect, or `after`, so that only the answer is lost. */
export type FaultPoint = 'before' | 'after';
class Faults {
  private readonly queued: { op: string; at: FaultPoint; error: Error }[] = [];
  /** The next call of `op` fails there. */
  failNext(op: string, at: FaultPoint, error: Error): void { this.queued.push({ op, at, error }); }
  /** Every call of these operations fails before it has any effect, until cleared. */
  down = new Set<string>();
  /** Called at each point of each call, to interleave other work or to end the process. */
  on: ((op: string, at: FaultPoint) => unknown) | undefined;
  async point(op: string, at: FaultPoint, error: Error): Promise<void> {
    await this.on?.(op, at);
    const i = this.queued.findIndex((f) => f.op === op && f.at === at);
    if (i >= 0) throw this.queued.splice(i, 1)[0]!.error;
    if (at === 'before' && this.down.has(op)) throw error;
  }
}

interface Held extends Omit<WalletBet, 'state' | 'realityCheckDue'> { state: 'PENDING' | 'REJECTED' | 'EXPIRED' | WalletBet['state'] }

/** Behaves like the wallet over its ledger: reservations, one closing per bet, and accounts that always add up to zero. */
export class FakeWallet implements BetWallet {
  readonly faults = new Faults();
  readonly bets = new Map<string, Held>();
  readonly accounts = new Map<string, bigint>();
  readonly entries = new Map<string, LedgerEntry>();
  /** Every movement that was made, never more than one reservation and one closing per bet. */
  readonly movements: string[] = [];
  readonly calls: string[] = [];
  readonly requests: ReserveBet[] = [];
  /** The verdict of the rules. */
  rules: (bet: ReserveBet) => PlatformError | null = () => null;
  realityCheckDue = false;

  fund(playerId: string, amount: bigint, currency = 'USD'): void { this.move(`deposit:${playerId}`, 'deposit', null, currency, [['external:deposits', -amount], [`player:${playerId}:cash`, amount]]); }
  balance(account: string, currency = 'USD'): bigint { return this.accounts.get(`${currency}/${account}`) ?? 0n; }
  /** The sum of all accounts of all currencies: always zero. */
  total(): bigint { return [...this.accounts.values()].reduce((a, b) => a + b, 0n); }
  /** The sum of all stakes that are reserved. */
  reserved(): bigint { return [...this.accounts].filter(([k]) => k.endsWith(':reserved')).reduce((a, [, v]) => a + v, 0n); }

  /** What the ledger answers. */
  readonly ledger = { find: async (client: string, key: string): Promise<LedgerEntry | null> => { await this.faults.point('find', 'before', down(ErrorCode.LEDGER_UNAVAILABLE)); return client === 'wallet' ? this.entries.get(key) ?? null : null; } };

  private move(key: string, kind: string, ref: string | null, currency: string, postings: [string, bigint][]): void {
    if (this.entries.has(key)) { if (key.startsWith('deposit:')) key += `:${this.entries.size}`; else throw new Error(`second movement ${key}`); }
    for (const [account, amount] of postings) this.accounts.set(`${currency}/${account}`, this.balance(account, currency) + amount);
    this.movements.push(key);
    this.entries.set(key, { id: sha256Hex(key), seq: this.entries.size + 1, client: 'wallet', idempotencyKey: key, kind, ref, currency, postings: postings.map(([accountId, amount]) => ({ accountId, amount })), prevHash: '0'.repeat(64), hash: '0'.repeat(64), createdAt: new Date() });
  }

  private async call<T>(op: string, fn: () => T): Promise<T> {
    this.calls.push(op);
    await this.faults.point(op, 'before', down(ErrorCode.WALLET_UNAVAILABLE));
    let result: { ok: T } | { error: unknown };
    try { result = { ok: fn() }; } catch (error) { result = { error }; }
    await this.faults.point(op, 'after', down(ErrorCode.WALLET_UNAVAILABLE));
    if ('error' in result) throw result.error;
    return result.ok;
  }
  private answer({ state, ...b }: Held, realityCheckDue = false): WalletBet {
    if (state === 'PENDING' || state === 'REJECTED' || state === 'EXPIRED') throw new PlatformError(ErrorCode.INVALID_STATE, 'not reserved', { state });
    return { ...b, state, realityCheckDue };
  }
  private held(betId: string): Held {
    const b = this.bets.get(betId);
    if (!b) throw new PlatformError(ErrorCode.NOT_FOUND, `unknown bet ${betId}`);
    return b;
  }

  reserve(bet: ReserveBet): Promise<WalletBet> {
    this.requests.push(bet);
    return this.call('reserve', () => {
      const known = this.bets.get(bet.betId);
      if (known && known.state !== 'PENDING') {
        if (known.state === 'REJECTED') throw new PlatformError(ErrorCode.INSUFFICIENT_FUNDS, 'rejected before');
        return this.answer(known);
      }
      const denied = this.rules(bet);
      if (denied) { if (known) known.state = 'REJECTED'; throw denied; }
      const { game: _game, ttlMs: _ttl, ...rest } = bet;
      const held: Held = known ?? { ...rest, state: 'PENDING', payout: null };
      this.bets.set(bet.betId, held);
      if (this.balance(`player:${bet.playerId}:cash`, bet.currency) < bet.amount) { held.state = 'REJECTED'; throw new PlatformError(ErrorCode.INSUFFICIENT_FUNDS, 'insufficient funds'); }
      this.move(`reserve:${bet.betId}`, 'reserve', bet.roundId, bet.currency, [[`player:${bet.playerId}:cash`, -bet.amount], [`player:${bet.playerId}:reserved`, bet.amount]]);
      held.state = 'RESERVED';
      return this.answer(held, this.realityCheckDue);
    });
  }
  settle(betId: string, payout: bigint): Promise<WalletBet> {
    return this.call('settle', () => {
      const b = this.held(betId);
      if (b.state === 'SETTLED' && b.payout !== payout) throw new PlatformError(ErrorCode.IDEMPOTENCY_CONFLICT, 'bet already settled with a different payout');
      if (b.state !== 'SETTLED') {
        if (b.state !== 'RESERVED') throw new PlatformError(ErrorCode.INVALID_STATE, `cannot settle a ${b.state} bet`, { state: b.state });
        const win: [string, bigint][] = payout > 0n ? [['house:payouts', -payout], [`player:${b.playerId}:cash`, payout]] : [];
        this.move(`close:${betId}`, 'settle', b.roundId, b.currency, [[`player:${b.playerId}:reserved`, -b.amount], ['house:wagers', b.amount], ...win]);
        Object.assign(b, { state: 'SETTLED', payout });
      }
      return this.answer(b);
    });
  }
  refund(betId: string): Promise<WalletBet> { return this.call('refund', () => { const b = this.held(betId); if (b.state !== 'REFUNDED') this.giveBack(b, 'refund', 'REFUNDED'); return this.answer(b); }); }
  /** What the wallet's reaper does when a reservation outlives its time. */
  expire(betId: string): void { this.giveBack(this.held(betId), 'expire', 'EXPIRED'); }
  private giveBack(b: Held, kind: string, to: 'REFUNDED' | 'EXPIRED'): void {
    if (b.state !== 'RESERVED') throw new PlatformError(ErrorCode.INVALID_STATE, `cannot refund a ${b.state} bet`, { state: b.state });
    this.move(`close:${b.betId}`, kind, b.roundId, b.currency, [[`player:${b.playerId}:reserved`, -b.amount], [`player:${b.playerId}:cash`, b.amount]]);
    b.state = to;
  }
}

let drawCount = 0;

/** Behaves like the RNG service: draws are logged and replayed, fair rounds follow the protocol. Predictable. */
export class FakeRng implements RngPort {
  readonly faults = new Faults();
  readonly log: LoggedDraw[] = [];
  readonly rounds = new Map<string, { seed: Buffer; clientSeed: string | null; state: 'COMMITTED' | 'CLOSED' | 'REVEALED' }>();
  readonly calls: string[] = [];
  /** Rounds that wait for their release, or have had it. */
  readonly gates = new Map<string, { held: boolean; afterSeq?: number; releasedAt?: string }>();
  /** Its clock. The tests that move the clock of an engine move this one with it, as on synchronised machines. */
  now: () => Date = () => new Date();
  /** Values to draw next, instead of made-up ones. */
  next: DrawValue[] = [];

  private async call<T>(op: string, fn: () => T): Promise<T> {
    this.calls.push(op);
    await this.faults.point(op, 'before', down(ErrorCode.RNG_UNAVAILABLE));
    const result = fn();
    await this.faults.point(op, 'after', down(ErrorCode.RNG_UNAVAILABLE));
    return result;
  }
  private round(id: string) { const r = this.rounds.get(id); if (!r) throw new PlatformError(ErrorCode.NOT_FOUND, 'unknown round', { roundId: id }); return r; }

  draw({ roundId, drawSeq, spec, mode = 'standard' }: DrawRequest): Promise<DrawResult> {
    return this.call('draw', () => {
      let d = this.log.find((x) => x.roundId === roundId && x.purpose === spec.purpose && x.drawSeq === drawSeq);
      if (!d) {
        const gate = this.gates.get(roundId);
        if (gate?.held && gate.afterSeq === undefined) throw new PlatformError(ErrorCode.INVALID_STATE, 'not released', { reason: 'round_not_released', roundId });
        let value = this.next.shift();
        if (mode === 'fair') {
          const r = this.round(roundId);
          if (r.state !== 'COMMITTED' || r.clientSeed === null) throw new PlatformError(ErrorCode.INVALID_STATE, 'not ready for fair draws', { roundId });
          value = evaluateSpec(spec, fairByteSource(r.seed, r.clientSeed, roundId, spec.purpose, drawSeq));
        }
        value ??= evaluateSpec(spec, fairByteSource(createHash('sha256').update('standard').digest(), 'x', roundId, spec.purpose, drawSeq));
        const seq = ++drawCount;
        d = { drawId: `draw-${seq}`, roundId, drawSeq, purpose: spec.purpose, mode, value, seq, spec, hash: sha256Hex(`${seq}`), createdAt: this.now().toISOString() };
        this.log.push(d);
      }
      const { spec: _s, hash: _h, createdAt: _c, ...result } = d;
      return result;
    });
  }
  hold(roundId: string) {
    return this.call('hold', () => {
      if (this.gates.get(roundId)?.afterSeq !== undefined || this.log.some((d) => d.roundId === roundId)) throw new PlatformError(ErrorCode.INVALID_STATE, 'too late', { roundId });
      this.gates.set(roundId, { held: true });
      return { roundId, held: true as const };
    });
  }
  release(roundId: string) {
    return this.call('release', () => {
      const gate = this.gates.get(roundId) ?? { held: false };
      gate.afterSeq ??= drawCount;
      gate.releasedAt ??= this.now().toISOString();
      this.gates.set(roundId, gate);
      return { roundId, held: gate.held, afterSeq: gate.afterSeq, releasedAt: gate.releasedAt };
    });
  }
  commit(roundId: string) {
    return this.call('commit', () => {
      const r = this.rounds.get(roundId) ?? { seed: createHash('sha256').update(`seed ${roundId}`).digest(), clientSeed: null, state: 'COMMITTED' as const };
      this.rounds.set(roundId, r);
      return { commitment: sha256Hex(r.seed) };
    });
  }
  setClientSeed(roundId: string, clientSeed: string) {
    return this.call('setClientSeed', () => {
      const r = this.round(roundId);
      if (r.state !== 'COMMITTED') throw new PlatformError(ErrorCode.INVALID_STATE, 'round is closed', { roundId });
      if (r.clientSeed !== null && r.clientSeed !== clientSeed) throw new PlatformError(ErrorCode.IDEMPOTENCY_CONFLICT, 'round already has a different client seed', { roundId });
      r.clientSeed = clientSeed;
      return { clientSeed };
    });
  }
  close(roundId: string) { return this.call('close', () => { const r = this.round(roundId); if (r.state === 'COMMITTED') r.state = 'CLOSED'; return { state: r.state as 'CLOSED' | 'REVEALED' }; }); }
  reveal(roundId: string) {
    return this.call('reveal', () => {
      const r = this.round(roundId);
      if (r.state === 'COMMITTED') throw new PlatformError(ErrorCode.INVALID_STATE, 'round is open', { roundId });
      r.state = 'REVEALED';
      return { serverSeed: r.seed.toString('hex'), commitment: sha256Hex(r.seed), clientSeed: r.clientSeed };
    });
  }
  listDraws(roundId: string) { return this.call('listDraws', () => this.log.filter((d) => d.roundId === roundId)); }
}

export const ROULETTE_CONFIG = {
  currencies: { USD: { exposureCap: '1000000', limits: { default: { min: '1', max: '10000' }, straight: { min: '1', max: '1000' } } }, EUR: { exposureCap: '3600', limits: { default: { min: '10', max: '100' } } } },
  game: {},
};

/** Few splits, so that the RTP is worked out quickly. */
export const BLACKJACK_RULES = { decks: 2, seats: 3, maxHands: 3, maxSeatsPerPlayer: 3 };
export const blackjackConfig = (game: object = {}, over: object = {}) => ({
  rtpBounds: { minBps: 9000, maxBps: 9995 }, currencies: { USD: { exposureCap: '1000000', limits: { default: { min: '10', max: '10000' } } } }, game: { ...BLACKJACK_RULES, ...game }, ...over,
});

export const baccaratConfig = (game: object = {}, over: object = {}) => ({ currencies: { USD: { exposureCap: '1000000', limits: { default: { min: '20', max: '10000' } } } }, game: { cutCard: 402, ...game }, ...over });

/** A wheel whose bets cost little, so that many fit under the cap. `maxWin` is 1 000 000, a stake at most 10 000. */
export const wheelConfig = (game: object = {}, over: object = {}, usd: object = {}) => ({ currencies: { USD: { exposureCap: '100000000', maxWin: '1000000', limits: { default: { min: '10', max: '1000' } }, ...usd } }, game: { ...EXAMPLE_WHEEL, ...game }, ...over });
/** The draws of a round in the order of its plan: where the wheel stops, what the top slot says, and the further draws. */
export function wheelDraws(segment: Kind, o: { topSlot?: Kind | null; times?: number; bonus?: DrawValue[]; wheel?: Wheel } = {}): DrawValue[] {
  const w = o.wheel ?? EXAMPLE_WHEEL;
  const slot = w.topSlot ? [o.topSlot ? KINDS.indexOf(o.topSlot) : KINDS.length, w.topSlot.multipliers.findIndex((m) => m.value === (o.times ?? 2))] : [];
  return [...slot, w.wheel.indexOf(segment), ...(isBonus(segment) ? BONUS_GAMES[segment].plan(w).map((spec, i) => o.bonus?.[i] ?? (spec.kind === 'shuffle' ? [...Array(spec.n).keys()] : 0)) : [])];
}

/** An engine with a database of its own, a wallet and an RNG that can fail, and a clock that is moved by hand. */
export class Kit {
  /** Added to the time of the database. */
  skewMs = 0;
  readonly now = (t: Date) => new Date(t.getTime() + this.skewMs);
  readonly wallet = new FakeWallet();
  readonly rng = new FakeRng();
  readonly failures: FailureInfo[] = [];
  readonly games = new GameRegistry([europeanRoulette, coinFlip, blackjack, scriptedBlackjack, baccarat, scriptedBaccarat, moneyWheel, scriptedWheel], { allowTestGames: true });
  readonly service: RgsService;
  private seq = 0;

  private constructor(readonly db: TestDatabase) { this.service = this.engine(); this.rng.now = () => new Date(Date.now() + this.skewMs); }

  static async create(label: string): Promise<Kit> {
    const kit = new Kit(await createTestDatabase(label, [outboxMigrations, consumerMigrations, rgsMigrations]));
    const { configs, tables } = kit.service;
    await configs.create({ configKey: 'roulette', version: 1, gameId: 'european-roulette', gameVersion: '1.0.0', config: ROULETTE_CONFIG, createdBy: 'test' });
    await configs.create({ configKey: 'coin', version: 1, gameId: 'coin-flip', gameVersion: '1.0.0', config: COIN_CONFIG, createdBy: 'test' });
    await tables.create({ tableId: 'solo', configKey: 'roulette', mode: 'instant', bettingWindowMs: 600_000, drawDeadlineMs: 60_000, actor: 'test' });
    return kit;
  }
  /** Another instance on the same database and the same services. */
  engine(o: Partial<RgsServiceOptions> = {}): RgsService {
    return new RgsService({ pool: this.db.pool, games: this.games, rng: this.rng, wallet: this.wallet, ledger: this.wallet.ledger, now: this.now, onFailure: (f) => this.failures.push(f), ...o });
  }
  stop(): Promise<void> { return this.db.drop(); }
  id(prefix: string): string { return `${prefix}-${++this.seq}`; }

  /** A live table of its own with an open round. */
  async liveRound(configKey = 'roulette', service = this.service): Promise<{ tableId: string; roundId: string }> {
    const tableId = this.id('table');
    await service.tables.create({ tableId, configKey, mode: 'live', bettingWindowMs: 20_000, cadenceMs: 30_000, drawDeadlineMs: 60_000, actor: 'test' });
    // A runtime of the same test may be opening the round at this moment; then ours leaves it to that one.
    await until(async () => { await service.rounds.openDue(); return (await service.rounds.current(tableId)) !== null; }, 'the round to be opened');
    return { tableId, roundId: (await service.rounds.current(tableId))!.roundId };
  }
  /** A configuration of blackjack, within bounds of the platform that allow it. Returns its key. */
  async blackjack(game: object = {}, over: object = {}, gameId = 'blackjack'): Promise<string> {
    const { configs } = this.service;
    if ((await configs.platform.list()).length === 1) await configs.setPlatformRtp({ version: 2, rtpFloorBps: 8500, rtpCeilingBps: 9995, loosen: true, createdBy: 'test', reason: 'blackjack returns more' });
    const configKey = this.id('bj');
    await configs.create({ configKey, version: 1, gameId, gameVersion: '1.0.0', config: blackjackConfig(game, over), createdBy: 'test' });
    return configKey;
  }
  /** A live table with an open round. */
  async handRound(configKey: string, o: { decisionMs?: number; resultPauseMs?: number } = {}): Promise<{ tableId: string; roundId: string }> {
    const tableId = this.id('table');
    await this.service.tables.create({ tableId, configKey, mode: 'live', bettingWindowMs: 20_000, cadenceMs: 20_000, drawDeadlineMs: 60_000, decisionMs: 15_000, ...o, actor: 'test' });
    return { tableId, roundId: await this.nextRound(tableId) };
  }
  async nextRound(tableId: string): Promise<string> {
    await this.service.rounds.openDue();
    const r = (await this.service.rounds.current(tableId))!;
    if (r.state !== 'OPEN') throw new Error(`the newest round of ${tableId} is ${r.state}`);
    return r.roundId;
  }
  /**
   * The next shoe: each column gets the given cards, the last one is the dealer's. A rank alone means any suit. Everything else lies below.
   */
  shoe(columns: string[], decks = BLACKJACK_RULES.decks): void {
    const wanted = columns.map((c) => c.split(' ').filter(Boolean));
    const used = new Set<number>();
    const pick = (fits: (card: string) => boolean): number => { for (let n = 0; n < decks * 52; n++) if (!used.has(n) && fits(cardOf(n))) { used.add(n); return n; } throw new Error('no such card left'); };
    const rows = Math.max(...wanted.map((w) => w.length));
    const cells = Array.from({ length: rows * columns.length }, (_, i) => wanted[i % columns.length]![Math.floor(i / columns.length)]);
    const top = new Array<number>(cells.length);
    cells.forEach((w, i) => { if (w) top[i] = pick((c) => (w.length === 1 ? c[0] === w : c === w)); });
    cells.forEach((w, i) => { if (!w) top[i] = pick((c) => c[0] === '2' || c[0] === '3'); });
    const order = stack([...Array(decks * 52).keys()], top.map(cardOf));
    this.rng.next = [order, '5a'.repeat(32)];
  }

  /** A configuration of baccarat, for a live table unless `cutCard` is null. Returns its key. */
  async baccarat(game: object = {}, over: object = {}, gameId = 'baccarat'): Promise<string> {
    const configKey = this.id('bac');
    await this.service.configs.create({ configKey, version: 1, gameId, gameVersion: '1.0.0', config: baccaratConfig(game, over), createdBy: 'test' });
    return configKey;
  }
  /** A live table of baccarat, whose first round is about to prepare a shoe. */
  async shoeTable(configKey: string, o: { resultPauseMs?: number } = {}): Promise<{ tableId: string; shoeId: string }> {
    const tableId = this.id('table');
    await this.service.tables.create({ tableId, configKey, mode: 'live', bettingWindowMs: 20_000, cadenceMs: 25_000, drawDeadlineMs: 60_000, ...o, actor: 'test' });
    return { tableId, shoeId: await this.nextRound(tableId) };
  }
  /** The next shoe of eight decks: these cards on top, the first of which says how many are burned. A rank alone means any suit. */
  cards(top: string, decks = 8): number[] {
    const left = Array.from({ length: decks * 52 }, (_, i) => i);
    const first = top.split(' ').filter(Boolean).map((c) => { const i = left.findIndex((n) => (c.length === 1 ? cardOf(n)[0] === c : cardOf(n) === c)); if (i < 0) throw new Error(`no ${c} left`); return left.splice(i, 1)[0]!; });
    const order = [...first, ...left];
    this.rng.next = [order, '5a'.repeat(32)];
    return order;
  }
  async wheel(game: object = {}, over: object = {}, usd: object = {}, gameId = 'money-wheel'): Promise<string> {
    const configKey = this.id('wheel');
    await this.service.configs.create({ configKey, version: 1, gameId, gameVersion: '1.0.0', config: wheelConfig(game, over, usd), createdBy: 'test' });
    return configKey;
  }
  /** A live table with a wheel, and its first round. */
  async wheelTable(configKey: string, o: { resultPauseMs?: number; drawDeadlineMs?: number } = {}): Promise<{ tableId: string; roundId: string }> {
    const tableId = this.id('table');
    await this.service.tables.create({ tableId, configKey, mode: 'live', bettingWindowMs: 20_000, cadenceMs: 25_000, drawDeadlineMs: 60_000, ...o, actor: 'test' });
    return { tableId, roundId: await this.nextRound(tableId) };
  }
  /** Ends the betting of a live round and plays it to its end. */
  async finish(roundId: string, service = this.service): Promise<any> {
    this.skewMs += 20_000;
    const state = await service.advancer.advance(roundId);
    if (state !== 'SETTLED') throw new Error(`the round is ${state}: ${JSON.stringify(this.failures.at(-1))}`);
    return this.round(roundId);
  }

  player(cash = 100_000n): string { const p = this.id('player'); this.wallet.fund(p, cash); return p; }
  async query(sql: string, params: unknown[] = []): Promise<any[]> { return (await this.db.pool.query(sql, params)).rows; }
  async bet(betId: string): Promise<any> { return (await this.query('select * from bets where bet_id = $1', [betId]))[0]; }
  async round(roundId: string): Promise<any> { return (await this.query('select * from rounds where round_id = $1', [roundId]))[0]; }
  async liability(roundId: string, currency = 'USD'): Promise<bigint> { return BigInt((await this.query('select liability from round_exposure where round_id = $1 and currency = $2', [roundId, currency]))[0]?.liability ?? 0); }
  async events(roundId: string): Promise<string[]> { return (await this.query('select type from round_events where round_id = $1 order by seq', [roundId])).map((r) => r.type); }
  async outbox(roundId: string): Promise<any[]> { return this.query(`select topic, payload, partition_key from outbox where payload->>'roundId' = $1 order by id`, [roundId]); }
}

export const straight = (n: number) => ({ type: 'straight', numbers: [n] });
export const RED = { type: 'red' };

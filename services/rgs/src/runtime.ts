import { notify, sleep, withTimeout, type Broker } from '@gp/broker';
import { consume, type Consumer, type ConsumerHooks, type ConsumerStatus } from '@gp/consumer';
import { PHASE_NAMES } from './advance';
import { toRgsError } from './errors';
import type { RoundState } from './rounds';
import { RTP_GROUP, RTP_IGNORED, RTP_TOPICS, rtpHandlers } from './rtp';
import { RgsService, type RgsServiceOptions } from './service';

/** Runs `work` again and again with a pause between runs, until stopped. A run that fails is reported and does not end the loop. */
class Loop {
  private readonly abort = new AbortController();
  private running: Promise<void> | undefined;
  private startedAt: number | null = null;
  constructor(private readonly intervalMs: number, private readonly work: (signal: AbortSignal) => Promise<unknown>, private readonly onError: (e: unknown) => unknown) {}

  start(): void { this.running ??= this.run(); }
  /** Starts no other run, tells the one at work, and resolves when it has ended. */
  async stop(): Promise<void> { this.abort.abort(); await this.running; }
  /** How long the run at work has taken so far, in ms. */
  busyFor(): number { return this.startedAt === null ? 0 : performance.now() - this.startedAt; }

  private async run(): Promise<void> {
    const { signal } = this.abort;
    while (!signal.aborted) {
      this.startedAt = performance.now();
      try { await this.work(signal); } catch (e) { notify(this.onError, e); }
      this.startedAt = null;
      await sleep(this.intervalMs, signal);
    }
  }
}

/** Stopped tables are looked for less often than everything else. */
const PROBE_POLLS = 10;

export interface RuntimeOptions extends Omit<RgsServiceOptions, 'workersReady'> {
  /** For the running RTP. The events themselves are published by an OutboxRelay on the same database. */
  broker: Broker;
  /**
   * Pause between two looks at what is due. Default 100. Rounds are opened, locked, drawn, played and paid by a loop each, so that a slow
   * wallet delays neither locking nor drawing nor the end of a player's time, and a slow RNG service only what waits for it.
   */
  pollMs?: number;
  /** A run of a worker longer than this makes the instance not ready. Default 60 000. */
  maxStallMs?: number;
  /** Longest wait in `stop` for the calls in hand. What is cut short is continued by another instance. Default 20 000. */
  stopGraceMs?: number;
  consumerHooks?: ConsumerHooks;
  /** Called one after the other at the end of `stop`, for example `[() => broker.close(), () => pool.end()]`. */
  closeAfterStop?: (() => Promise<unknown>)[];
  /** Longest wait for each of them. Default 15 000. */
  closeTimeoutMs?: number;
}

export interface RuntimeStatus {
  ready: boolean;
  reasons: string[];
  /** Rounds with work left, by state. */
  unfinishedRounds: Partial<Record<RoundState, number>>;
  /** How long the oldest due round has been waiting. A value that grows means that the workers do not keep up or stand still. */
  dueLagMs: number;
  /** Bets that cannot be closed because the wallet says something else. Each needs an operator. */
  contradictions: number;
  /** Tables that have stopped by themselves because their rounds could not be drawn. */
  pausedTables: number;
  /** Rounds whose bonus could not be drawn within the deadline. Their tables stand still, and their stakes are reserved. */
  overdueBonuses: number;
  rtpConsumer: ConsumerStatus;
}

/** One instance of the engine: the operations, the workers that move rounds on, and the consumer of the running RTP. Run as many as needed. */
export class RgsRuntime {
  readonly service: RgsService;
  private readonly loops: Loop[];
  private consumer: Consumer | undefined;
  private starting: Promise<void> | undefined;
  private stopping: Promise<void> | undefined;
  private running = false;

  constructor(private readonly o: RuntimeOptions) {
    this.service = new RgsService({ ...o, workersReady: () => this.blocked() });
    const { rounds, advancer, breaker, guard } = this.service;
    const pollMs = o.pollMs ?? 100;
    this.loops = [
      new Loop(pollMs, (signal) => rounds.openDue(signal), (e) => guard.report('openDue', e)),
      new Loop(pollMs, (signal) => advancer.lockDue(signal), (e) => guard.report('lockDue', e)),
      ...PHASE_NAMES.map((phase) => new Loop(pollMs, async (signal) => { while ((await advancer.runDue(undefined, signal, phase)) > 0 && !signal.aborted); }, (e) => guard.report('runDue', e))),
      new Loop(pollMs * PROBE_POLLS, (signal) => breaker.probeDue(signal), (e) => guard.report('probeDue', e)),
    ];
  }

  private blocked(): string | null {
    if (!this.running) return 'not_running';
    return this.loops.some((l) => l.busyFor() > (this.o.maxStallMs ?? 60_000)) ? 'worker_stalled' : null;
  }

  ready(): Promise<{ ready: boolean; reasons: string[] }> { return this.service.ready(); }

  /** Joins the consumer group and starts the workers. When it fails, nothing is left running. An instance starts once. */
  start(): Promise<void> {
    if (this.starting || this.stopping) return Promise.reject(new Error('a runtime starts only once'));
    return (this.starting = (async () => {
      this.consumer = await consume({ pool: this.o.pool, broker: this.o.broker, group: RTP_GROUP, topics: RTP_TOPICS, handlers: rtpHandlers, ignore: RTP_IGNORED, hooks: this.o.consumerHooks ?? {} });
      if (this.stopping) return;
      this.running = true;
      for (const l of this.loops) l.start();
    })());
  }

  async status(): Promise<RuntimeStatus> {
    if (!this.consumer) throw new Error('the runtime has not been started');
    try {
      return { ...(await this.ready()), ...(await this.service.workload()), rtpConsumer: this.consumer.status() };
    } catch (e) { throw toRgsError(e); }
  }

  /**
   * Starts nothing new, waits for the step in hand, leaves the group, and then calls `closeAfterStop`. Close the HTTP app first, so
   * that requests in hand still find the pool. Idempotent, and bounded: a round that is cut short goes on in another instance.
   */
  stop(): Promise<void> {
    this.running = false;
    return (this.stopping ??= (async () => {
      const bounded = async (work: Promise<unknown>, ms: number, what: string) => {
        try { await withTimeout(work, ms, () => new Error(`${what} took too long`)); } catch (e) { this.service.guard.report('stop', e); }
      };
      await this.starting?.catch(() => undefined);
      await bounded(Promise.all([...this.loops.map((l) => l.stop()), this.consumer?.stop()]), this.o.stopGraceMs ?? 20_000, 'finishing the work in hand');
      for (const close of this.o.closeAfterStop ?? []) await bounded((async () => close())(), this.o.closeTimeoutMs ?? 15_000, 'closing');
    })());
  }
}

import { notify, sleep } from '@gp/broker';

/** Runs `work` again and again with a pause between runs, until stopped. A run that fails is reported and does not end the loop. */
export class Loop {
  private readonly abort = new AbortController();
  private running: Promise<void> | undefined;
  constructor(private readonly intervalMs: number, private readonly work: (signal: AbortSignal) => Promise<unknown>, private readonly onError: (e: unknown) => unknown) {}

  start(): this { this.running ??= this.run(); return this; }
  /** Starts no other run, tells the one at work, and resolves when it has ended. */
  async stop(): Promise<void> { this.abort.abort(); await this.running; }

  private async run(): Promise<void> {
    const { signal } = this.abort;
    while (!signal.aborted) {
      try { await this.work(signal); } catch (e) { notify(this.onError, e); }
      await sleep(this.intervalMs, signal);
    }
  }
}

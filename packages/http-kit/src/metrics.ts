/**
 * Counters, gauges and histograms in the text format of Prometheus. Without a dependency, and small on purpose.
 *
 * Labels are for things of which there are few: routes, outcomes, states. Never ids, names, addresses, amounts or anything that a caller
 * chooses. As a last defence each metric has room for `maxSeries` combinations; what comes after that is counted together under `other`.
 */
export type Labels = Readonly<Record<string, string | number>>;
type Kind = 'counter' | 'gauge' | 'histogram';

const NAME_RE = /^[a-z][a-z0-9_]*$/;
/** Most combinations of labels per metric. */
export const MAX_SERIES = 500;
export const LATENCY_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];
/** Longest wait for a value that has to be asked for when somebody reads the metrics. */
const COLLECT_MS = 2_000;

const escape = (v: string): string => v.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/"/g, '\\"');

class Metric<V> {
  protected readonly series = new Map<string, V>();
  constructor(readonly kind: Kind, readonly name: string, readonly help: string, readonly labels: readonly string[], private readonly maxSeries: number) {}
  protected at(labels: Labels, make: () => V): V {
    const given = Object.keys(labels);
    if (given.length !== this.labels.length || !this.labels.every((l) => l in labels)) throw new Error(`${this.name} has the labels ${this.labels.join(', ')}`);
    const key = (value: (l: string) => string) => this.labels.map((l) => `${l}="${escape(value(l))}"`).join(',');
    let k = key((l) => String(labels[l]));
    if (!this.series.has(k) && this.series.size >= this.maxSeries) k = key(() => 'other');
    let v = this.series.get(k);
    if (v === undefined) { v = make(); this.series.set(k, v); }
    return v;
  }
  protected line(suffix: string, labels: string, value: number): string { return `${this.name}${suffix}${labels ? `{${labels}}` : ''} ${value}`; }
  lines(): string[] { return []; }
}

export class Counter extends Metric<{ n: number }> {
  inc(labels: Labels = {}, by = 1): void { if (by < 0) throw new Error('a counter only goes up'); this.at(labels, () => ({ n: 0 })).n += by; }
  override lines(): string[] { return [...this.series].map(([k, v]) => this.line('', k, v.n)); }
}
export class Gauge extends Metric<{ n: number }> {
  set(labels: Labels, value: number): void { this.at(labels, () => ({ n: 0 })).n = value; }
  add(labels: Labels, by: number): void { this.at(labels, () => ({ n: 0 })).n += by; }
  override lines(): string[] { return [...this.series].map(([k, v]) => this.line('', k, v.n)); }
}
export class Histogram extends Metric<{ counts: number[]; sum: number; n: number }> {
  constructor(name: string, help: string, labels: readonly string[], maxSeries: number, private readonly buckets: readonly number[]) { super('histogram', name, help, labels, maxSeries); }
  observe(labels: Labels, value: number): void {
    const v = this.at(labels, () => ({ counts: this.buckets.map(() => 0), sum: 0, n: 0 }));
    this.buckets.forEach((b, i) => { if (value <= b) v.counts[i]!++; });
    v.sum += value;
    v.n++;
  }
  override lines(): string[] {
    return [...this.series].flatMap(([k, v]) => [
      ...this.buckets.map((b, i) => this.line('_bucket', `${k ? `${k},` : ''}le="${b}"`, v.counts[i]!)), this.line('_bucket', `${k ? `${k},` : ''}le="+Inf"`, v.n), this.line('_sum', k, v.sum), this.line('_count', k, v.n),
    ]);
  }
}

export class Metrics {
  private readonly all = new Map<string, Metric<any>>();
  private readonly collectors: (() => unknown)[] = [];
  constructor(private readonly maxSeries = MAX_SERIES) {}

  private known<M extends Metric<any>>(kind: Kind, name: string, labels: readonly string[], make: () => M): M {
    if (!NAME_RE.test(name) || !labels.every((l) => NAME_RE.test(l) && l !== 'le')) throw new Error(`not a name for a metric: ${name}`);
    const there = this.all.get(name);
    if (there && (there.kind !== kind || there.labels.join() !== labels.join())) throw new Error(`${name} exists as something else`);
    if (there) return there as M;
    const m = make();
    this.all.set(name, m);
    return m;
  }
  /** The same again for a name that exists. */
  counter(name: string, help: string, labels: readonly string[] = []): Counter { return this.known('counter', name, labels, () => new Counter('counter', name, help, labels, this.maxSeries)); }
  gauge(name: string, help: string, labels: readonly string[] = []): Gauge { return this.known('gauge', name, labels, () => new Gauge('gauge', name, help, labels, this.maxSeries)); }
  histogram(name: string, help: string, labels: readonly string[] = [], buckets: readonly number[] = LATENCY_BUCKETS): Histogram { return this.known('histogram', name, labels, () => new Histogram(name, help, labels, this.maxSeries, buckets)); }

  /** Called before each reading, for gauges whose value has to be asked for. When it fails, the last value stays. */
  collect(fn: () => unknown): void { this.collectors.push(fn); }

  async render(): Promise<string> {
    const failed = this.gauge('gp_metrics_collect_failures', 'Values that could not be asked for at this reading');
    failed.set({}, 0);
    await Promise.all(this.collectors.map(async (fn) => {
      let timer: NodeJS.Timeout | undefined;
      try { await Promise.race([(async () => fn())(), new Promise((_, no) => { timer = setTimeout(() => no(new Error('slow')), COLLECT_MS); })]); } catch { failed.add({}, 1); } finally { clearTimeout(timer); }
    }));
    return [...this.all.values()].flatMap((m) => [`# HELP ${m.name} ${m.help.replace(/\\/g, '\\\\').replace(/\n/g, '\\n')}`, `# TYPE ${m.name} ${m.kind}`, ...m.lines()]).join('\n') + '\n';
  }
}
export const METRICS_CONTENT_TYPE = 'text/plain; version=0.0.4; charset=utf-8';

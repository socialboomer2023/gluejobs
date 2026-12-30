import type { Pool, PoolClient } from '@gp/db';

export class ProcessDied extends Error { override name = 'ProcessDied'; }

/**
 * Ends an engine at its n-th boundary, counted from 0: before and after every commit, every statement that writes outside a
 * transaction, and every call to another service. From then on nothing that belongs to the engine works any more: that is all the rest
 * of the world can see of a process that was killed. The engine itself knows nothing of this.
 */
export class Crash {
  private seen = 0;
  dead = false;
  readonly trace: string[] = [];
  constructor(private readonly at: number) {}

  private alive(): void { if (this.dead) throw new ProcessDied('dead'); }
  private boundary(what: string): void {
    this.alive();
    this.trace.push(what);
    if (this.seen++ === this.at) { this.dead = true; throw new ProcessDied(`died ${what}`); }
  }
  private async around<T>(what: string, run: () => Promise<T>): Promise<T> {
    this.boundary(`before ${what}`);
    const result = await run();
    this.boundary(`after ${what}`);
    return result;
  }

  pool(inner: Pool): Pool {
    const writes = (q: unknown) => typeof q === 'string' && /^\s*(insert|update|delete)/i.test(q);
    const client = (c: PoolClient): PoolClient => new Proxy(c, {
      get: (target, key) => {
        if (key === 'query') {
          return (async (text: string, params?: unknown[]) => {
            if (text === 'COMMIT') return this.around('commit', () => target.query(text));
            // The connection of a dead process is closed by its end, and the database rolls back.
            if (text === 'ROLLBACK') return target.query(text);
            this.alive();
            return target.query(text, params);
          }) as never;
        }
        const v = Reflect.get(target, key, target) as unknown;
        return typeof v === 'function' ? v.bind(target) : v;
      },
    });
    return new Proxy(inner, {
      get: (target, key) => {
        if (key === 'connect') return async () => { this.alive(); return client(await target.connect()); };
        if (key === 'query') return async (text: string, params?: unknown[]) => { this.alive(); return writes(text) ? this.around('write', () => target.query(text, params)) : target.query(text, params); };
        const v = Reflect.get(target, key, target) as unknown;
        return typeof v === 'function' ? v.bind(target) : v;
      },
    });
  }

  /** A client of another service, as seen from the process. */
  remote<T extends object>(name: string, inner: T): T {
    return new Proxy(inner, {
      get: (target, key) => {
        const v = Reflect.get(target, key, target) as unknown;
        return typeof v === 'function' ? (...args: unknown[]) => this.around(`${name}.${String(key)}`, () => v.apply(target, args)) : v;
      },
    });
  }
}

import { describe, expect, it } from 'vitest';
import { PlayerActivityJsonSchema, activityDeltas, activityToJson } from './activity';

const zero = { staked: 0n, refunded: 0n, paidOut: 0n, deposited: 0n };

describe('activityDeltas', () => {
  const entry = (kind: string, ...postings: [string, bigint][]) => ({ kind, postings: postings.map(([accountId, amount]) => ({ accountId, amount: amount.toString() })) });
  it('counts each kind of entry by the credit that defines it', () => {
    const of = (e: ReturnType<typeof entry>) => Object.fromEntries(activityDeltas(e));
    expect(of(entry('reserve', ['player:a:cash', -5n], ['player:a:reserved', 5n]))).toEqual({ a: { ...zero, staked: 5n } });
    expect(of(entry('refund', ['player:a:reserved', -5n], ['player:a:cash', 5n]))).toEqual({ a: { ...zero, refunded: 5n } });
    expect(of(entry('expire', ['player:a:reserved', -5n], ['player:a:cash', 5n]))).toEqual({ a: { ...zero, refunded: 5n } });
    expect(of(entry('deposit', ['external:deposits', -5n], ['player:a:cash', 5n]))).toEqual({ a: { ...zero, deposited: 5n } });
    expect(of(entry('settle', ['player:a:reserved', -5n], ['house:wagers', 5n], ['house:payouts', -9n], ['player:a:cash', 9n]))).toEqual({ a: { ...zero, paidOut: 9n } });
    expect(of(entry('settle', ['player:a:reserved', -5n], ['house:wagers', 5n]))).toEqual({ a: zero });
    expect(of(entry('reserve', ['player:a:cash', 5n], ['player:a:reserved', -5n])), 'debits do not count').toEqual({ a: zero });
    expect(of(entry('bonus', ['house:bonus_liability', -5n], ['player:a:bonus', 5n]))).toEqual({ a: zero });
    expect(of(entry('settle', ['player:a:cash', -5n], ['player:b:cash', 5n]))).toEqual({ a: zero, b: { ...zero, paidOut: 5n } });
    expect(of(entry('sweep', ['house:wagers', -5n], ['house:payouts', 5n]))).toEqual({});
  });
});

describe('PlayerActivityJsonSchema', () => {
  const day = (d: number) => new Date(Date.UTC(2026, 0, d));
  const good = () => activityToJson({
    playerId: 'p', currency: 'USD', from: day(1), to: day(9), staked: 10n ** 20n, refunded: 0n, paidOut: 3n, deposited: 1n,
    entries: 3, byKind: [{ kind: 'reserve', entries: 2 }, { kind: 'settle', entries: 1 }], firstAt: day(1), lastAt: day(8),
  }) as any;
  const ok = (v: unknown) => PlayerActivityJsonSchema.safeParse(v).success;

  it('restores what activityToJson wrote', () => {
    expect(PlayerActivityJsonSchema.parse(JSON.parse(JSON.stringify(good())))).toMatchObject({ staked: 10n ** 20n, firstAt: day(1), entries: 3 });
  });

  it('refuses malformed and self-contradicting answers', () => {
    const cases: [string, (a: any) => void][] = [
      ['number amount', (a) => { a.staked = 5; }], ['negative amount', (a) => { a.staked = '-5'; }], ['decimal', (a) => { a.staked = '1.0'; }], ['empty', (a) => { a.staked = ''; }],
      ['missing amount', (a) => { delete a.paidOut; }], ['extra field', (a) => { a.x = 1; }], ['counts differ', (a) => { a.entries = 4; }],
      ['duplicate kind', (a) => { a.byKind[1].kind = 'reserve'; }], ['zero count', (a) => { a.byKind[1].entries = 0; a.entries = 2; }],
      ['no first time', (a) => { a.firstAt = null; }], ['times reversed', (a) => { a.firstAt = day(5).toISOString(); a.lastAt = day(4).toISOString(); }],
      ['before the window', (a) => { a.firstAt = '2025-12-31T23:59:59.999Z'; }], ['at the exclusive end', (a) => { a.lastAt = a.to; }],
      ['amounts without entries', (a) => { a.entries = 0; a.byKind = []; a.firstAt = a.lastAt = null; }],
    ];
    for (const [name, mutate] of cases) { const a = good(); mutate(a); expect(ok(a), name).toBe(false); }
    for (const v of [null, [], 'x', {}]) expect(ok(v)).toBe(false);
  });
});

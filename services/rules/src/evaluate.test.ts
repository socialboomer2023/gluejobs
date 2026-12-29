import { describe, expect, it } from 'vitest';
import { BET_RULES, DEPOSIT_RULES, LIMIT_KINDS, PERIOD_KINDS, type LimitKind, type PeriodKind } from '@gp/contracts';
import { mergeRules, type Rules } from './config';
import { evaluateBet, evaluateDeposit, type BetFacts, type LimitTable, type Outcome } from './evaluate';
import { GLOBAL_RULES } from './testing';

const NOW = new Date('2026-06-10T12:00:00Z');
const none: LimitTable = {};
const zero = { day: 0n, week: 0n, month: 0n };

type Overrides = Partial<Omit<BetFacts, 'rules' | 'player'>> & { rules?: Rules; player?: Partial<BetFacts['player']> };
const facts = ({ rules = {}, player = {}, ...o }: Overrides = {}): BetFacts => ({
  now: NOW, amount: 100n, currencyKind: 'real', playedMs: 0,
  rules: mergeRules([GLOBAL_RULES, rules]),
  player: { status: 'active', selfExcludedUntil: null, jurisdiction: 'MT', kycLevel: 2, ...player },
  playerLimits: none, open: 0n,
  used: { deposit: zero, wager: zero, loss: zero },
  ...o,
});
const bet = (o?: Overrides) => { const r = evaluateBet(facts(o)); return r.allowed ? 'allow' : r.rule; };
const deposit = (o?: Overrides) => { const r = evaluateDeposit(facts(o)); return r.allowed ? 'allow' : r.rule; };
const both = (o: Overrides, expected: string) => { expect(bet(o)).toBe(expected); expect(deposit(o)).toBe(expected); };
const at = (ms: number) => new Date(NOW.getTime() + ms);

describe('each rule', () => {
  it('nothing against it: allowed', () => { both({}, 'allow'); });

  it('player_status', () => {
    both({ player: { status: 'blocked' } }, 'player_status');
    both({ player: { status: 'suspended' } }, 'player_status');
    both({ player: { status: 'dormant' as never } }, 'player_status'); // a status this version does not know
  });

  it('self_exclusion: by status, also after the marker has passed, and by marker, whatever the status', () => {
    both({ player: { status: 'self_excluded', selfExcludedUntil: at(1) } }, 'self_exclusion');
    both({ player: { status: 'self_excluded', selfExcludedUntil: at(-1) } }, 'self_exclusion');
    both({ player: { status: 'self_excluded' } }, 'self_exclusion');
    both({ player: { selfExcludedUntil: at(1) } }, 'self_exclusion');
    both({ player: { selfExcludedUntil: at(0) } }, 'allow');
  });

  it('jurisdiction_allowed', () => { both({ rules: { jurisdictionAllowed: false } }, 'jurisdiction_allowed'); });

  it('kyc_level: separate levels for bets and deposits, and an exemption for play money', () => {
    expect([bet({ rules: { kycMinLevel: { bet: 2 } } }), bet({ rules: { kycMinLevel: { bet: 3 } } }), deposit({ rules: { kycMinLevel: { bet: 3 } } })]).toEqual(['allow', 'kyc_level', 'allow']);
    expect([deposit({ rules: { kycMinLevel: { deposit: 3 } } }), bet({ rules: { kycMinLevel: { deposit: 3 } } })]).toEqual(['kyc_level', 'allow']);
    const rules: Rules = { kycMinLevel: { bet: 5, deposit: 5 }, currencyKinds: { virtual: { exemptFromKyc: true } } };
    both({ rules, currencyKind: 'virtual' }, 'allow');
    both({ rules, currencyKind: 'real' }, 'kyc_level');
  });

  it('currency_kind_policy: per kind, separately for bets and deposits', () => {
    const rules: Rules = { currencyKinds: { sweeps: { depositAllowed: false }, virtual: { betAllowed: false } } };
    expect([bet({ rules, currencyKind: 'sweeps' }), deposit({ rules, currencyKind: 'sweeps' })]).toEqual(['allow', 'currency_kind_policy']);
    expect([bet({ rules, currencyKind: 'virtual' }), deposit({ rules, currencyKind: 'virtual' })]).toEqual(['currency_kind_policy', 'allow']);
    both({ rules, currencyKind: 'real' }, 'allow');
  });

  it('bet_min and bet_max include their boundary and do not apply to deposits', () => {
    const rules: Rules = { betMin: '10', betMax: '100' };
    expect([9n, 10n, 100n, 101n].map((amount) => bet({ rules, amount }))).toEqual(['bet_min', 'allow', 'allow', 'bet_max']);
    expect(deposit({ rules, amount: 101n })).toBe('allow');
  });

  it('session_limit from the moment the time is used up; not for deposits', () => {
    const rules: Rules = { session: { maxDurationMs: 1000 } };
    expect([999, 1000, 1001].map((playedMs) => bet({ rules, playedMs }))).toEqual(['allow', 'session_limit', 'session_limit']);
    expect(deposit({ rules, playedMs: 5000 })).toBe('allow');
    expect(bet({ playedMs: 1e12 })).toBe('allow');
  });

  const check = (kind: LimitKind, o: Overrides) => (kind === 'deposit' ? deposit(o) : bet(o));
  const name = (kind: LimitKind) => `${kind}_limit`;

  describe.each(LIMIT_KINDS.flatMap((k) => PERIOD_KINDS.map((p) => [k, p] as [LimitKind, PeriodKind])))('%s limit per %s', (kind, period) => {
    const used = (n: bigint) => ({ deposit: zero, wager: zero, loss: zero, [kind]: { ...zero, [period]: n } });
    const operator: Rules = { limits: { [kind]: { [period]: '1000' } } };
    it('counts what is used, what is open and the new amount; exactly the limit is allowed', () => {
      expect(check(kind, { rules: operator, used: used(800n), open: 100n })).toBe('allow');
      expect(check(kind, { rules: operator, used: used(801n), open: 100n })).toBe(name(kind));
      expect(check(kind, { rules: operator, used: used(800n), open: 101n })).toBe(name(kind));
      expect(check(kind, { rules: operator, used: used(800n), open: 100n, amount: 101n })).toBe(name(kind));
    });
    it('the smaller of the limits of player and operator counts', () => {
      const own = (n: bigint): LimitTable => ({ [kind]: { [period]: n } });
      expect(check(kind, { playerLimits: own(100n) })).toBe('allow');
      expect(check(kind, { playerLimits: own(99n) })).toBe(name(kind));
      expect(check(kind, { rules: operator, playerLimits: own(99n) })).toBe(name(kind));
      expect(check(kind, { rules: { limits: { [kind]: { [period]: '99' } } }, playerLimits: own(5000n) })).toBe(name(kind));
      expect(check(kind, { playerLimits: own(0n), amount: 1n })).toBe(name(kind));
    });
    it('an exemption from the limits of the operator does not lift those of the player', () => {
      const rules: Rules = { limits: { [kind]: { [period]: '1' } }, currencyKinds: { virtual: { exemptFromOperatorLimits: true } } };
      expect(check(kind, { rules, currencyKind: 'virtual' })).toBe('allow');
      expect(check(kind, { rules, currencyKind: 'real' })).toBe(name(kind));
      expect(check(kind, { rules, currencyKind: 'virtual', playerLimits: { [kind]: { [period]: 99n } } })).toBe(name(kind));
    });
    it('says which period is used up', () => {
      const o = facts({ playerLimits: { [kind]: { [period]: 1n } } });
      const r = kind === 'deposit' ? evaluateDeposit(o) : evaluateBet(o);
      expect(r).toMatchObject({ allowed: false, reason: `${kind} limit for the ${period} reached` });
    });
  });

  describe('net loss of a period: stakes - returned stakes - payouts, not below zero', () => {
    const own: LimitTable = { loss: { day: 10n } };
    const lost = (day: bigint) => ({ deposit: zero, wager: zero, loss: { ...zero, day } });
    it('a player who has won 1000 can still not lose more than the limit at once', () => {
      expect(bet({ playerLimits: own, used: lost(-1000n), amount: 10n })).toBe('allow');
      expect(bet({ playerLimits: own, used: lost(-1000n), amount: 11n })).toBe('loss_limit');
      expect(bet({ playerLimits: own, used: lost(-1000n), open: 5n, amount: 6n })).toBe('loss_limit');
      expect(bet({ playerLimits: own, used: lost(4n), amount: 6n })).toBe('allow');
      expect(bet({ playerLimits: own, used: lost(4n), amount: 7n })).toBe('loss_limit');
    });
    it('each period has its own floor', () => {
      const used = { deposit: zero, wager: zero, loss: { day: -500n, week: 95n, month: -1n } };
      expect(bet({ playerLimits: { loss: { day: 100n, week: 100n } }, used, amount: 5n })).toBe('allow');
      expect(bet({ playerLimits: { loss: { day: 100n, week: 100n } }, used, amount: 6n })).toBe('loss_limit');
    });
    it('with lossFloorAtZero: false, winnings of the period can be lost again in one bet', () => {
      const rules: Rules = { lossFloorAtZero: false };
      expect(bet({ rules, playerLimits: own, used: lost(-1000n), amount: 1010n })).toBe('allow');
      expect(bet({ rules, playerLimits: own, used: lost(-1000n), amount: 1011n })).toBe('loss_limit');
    });
    it('only losses have a floor: nothing else can be negative', () => {
      expect(bet({ playerLimits: { wager: { day: 10n } }, used: { deposit: zero, wager: { ...zero, day: 10n }, loss: { ...zero, day: -1000n } }, amount: 1n })).toBe('wager_limit');
    });
  });
});

describe('order', () => {
  /** One reason for each rule to fail; they can be combined freely. */
  const failing: Record<string, (f: BetFacts) => void> = {
    player_status: (f) => { f.player.status = 'blocked'; },
    self_exclusion: (f) => { f.player.selfExcludedUntil = at(1); },
    jurisdiction_allowed: (f) => { f.rules.jurisdictionAllowed = false; },
    kyc_level: (f) => { f.rules.kycMinLevel = { bet: 5, deposit: 5 }; },
    currency_kind_policy: (f) => { f.rules.currencyKinds.real = { betAllowed: false, depositAllowed: false }; },
    bet_min: (f) => { f.rules.betMin = '101'; },
    bet_max: (f) => { f.rules.betMax = '99'; },
    session_limit: (f) => { f.rules.session.maxDurationMs = 1; f.playedMs = 1; },
    wager_limit: (f) => { f.playerLimits = { ...f.playerLimits, wager: { month: 1n } }; },
    loss_limit: (f) => { f.playerLimits = { ...f.playerLimits, loss: { day: 1n } }; },
    deposit_limit: (f) => { f.playerLimits = { ...f.playerLimits, deposit: { day: 1n } }; },
  };
  const run = (evaluate: (f: BetFacts) => Outcome, rules: readonly string[]) => {
    const f = facts();
    for (const r of rules) failing[r]!(f);
    const o = evaluate(f);
    return o.allowed ? 'allow' : o.rule;
  };
  it.each<[string, (f: BetFacts) => Outcome, readonly string[]]>([['bet', evaluateBet, BET_RULES], ['deposit', evaluateDeposit, DEPOSIT_RULES]])('%s: of any two failing rules the earlier one is reported', (_name, evaluate, order) => {
    for (const [i, first] of order.entries()) {
      expect(run(evaluate, [first])).toBe(first);
      for (const second of order.slice(i + 1)) expect(run(evaluate, [second, first]), `${first} before ${second}`).toBe(first);
    }
    expect(run(evaluate, order)).toBe(order[0]);
  });
});

# Money Wheel Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task by task. Steps use checkbox (`- [ ]`) syntax for tracking.

> **STATUS: EXECUTED. The repository is authoritative.** Differences from the first text: the way out of a stuck round is `/stuck`, for a round that is damaged before its bonus too, and draws of the bonus in the log of the RNG service do not keep two people from using it, for a damaged round would have no end then; tasks 3 and 4 are one commit.

**Goal:** A money wheel with a presenter: one wheel of 54 segments for everybody at a live table, a top slot that can multiply one kind of bet, and four bonus rounds. On the existing engine, with the same money, secrecy, verification and crash safety as roulette, blackjack and baccarat, which do not change.

**Architecture:** `packages/game-money-wheel` is a `shared-round` game: one outcome decides all bets. New in the platform are two general things. A round may have a **second stage**: what its first draws show decides whether further draws are made, and which (`GameDefinition.bonus`, state `BONUS`). And a configuration may have a **maximum win** per player, round and currency (`currencies.*.maxWin`). Gateway and web show what the engine has announced.

**Tech Stack:** TypeScript, PostgreSQL 16, zod, vitest, fast-check, React. No new dependency.

## Name, artwork and licence: a decision of the owner before production

Money wheels with a slot above them and bonus games exist from several providers. The best known is a product and a trademark of a third party. This repository holds an implementation of the general mechanics, with the engine id `money-wheel`, own names, own drawings, own tables of multipliers and own texts. Nothing was copied: no artwork, sound, text or table of any provider.

- The demo table is labelled `Crazy Time (demo)`, **only as the working title that the owner uses**. It is one constant in `apps/web/src/player/wheelModel.ts` and is not in the engine, in events or in configurations.
- Before production the owner decides the public name, has name, drawings and mechanics checked by a lawyer (trademark, design, copyright, possible patents), or takes a licence for the original. Nothing here replaces that.

| Mechanic in the task | Here | Bet type |
|---|---|---|
| numbers 1, 2, 5, 10 | 1, 2, 5, 10 | `number_1`, `number_2`, `number_5`, `number_10` |
| Coin Flip | Coin Flip | `coin_flip` |
| Cash Hunt | Target Hunt | `target_hunt` |
| Pachinko | Pachinko | `pachinko` |
| Crazy Time | Grand Wheel | `grand_wheel` |

## Global Constraints

- Everything of the plans for engine, blackjack and baccarat holds: fail closed, payouts only by the server, no HTTP call in a transaction, idempotent writes, bigint money, database time, append-only history, games without I/O, no `Math.random`.
- Nothing is drawn while bets are taken. Nothing that is drawn is in a response, event, log line, metric or page before its place in the order of the round. In the page, what has not been shown yet has no value in the DOM.
- Layout, payouts, multipliers, weights, limits, caps, times and RTP bounds are data. Values in the repository are placeholders. Nothing here claims certification. No operator's or regulator's document was consulted; the practice of live game shows is described from general knowledge.
- Never two files in one folder whose names differ only by case.

## Decisions with their failure analysis

**1. A live table only.** The game is a show for many: one wheel, one result. A provably-fair table for one player is **not built and is refused** (`live_only`). It is not cheap: a fair round is determined by its seeds at once, so the second stage would be either a pretence or a second way through engine and verifier; page, protocol document, seeds, smoke and browser tests would double. Whoever wants proof has the draw log, the public plan and the verifier, as at the live roulette table.

**2. What a round draws.** After the lock, in this order and never in another:
  1. `top_slot_segment` (weighted: one of the eight bets, or none) and `top_slot_multiplier` (weighted), if the configuration has a top slot,
  2. `wheel` (one of the segments, uniform),
  3. only if the wheel has stopped at a bonus, in the second stage, the draws of that bonus:
     - Coin Flip: `coin_red`, `coin_blue` (weighted multipliers), `coin_side`
     - Target Hunt: `hunt_grid` (shuffle of all cells), `hunt_target`
     - Pachinko: `pachinko_slots` (shuffle), then `pachinko_drop` as often as there can be drops
     - Grand Wheel: `grand_flapper`, then `grand_spin` as often as there can be spins

**3. When the top slot is drawn: after betting has ended, and it is shown before the wheel stops.** It is public by design, but not earlier. If it were known while bets are taken, a player could bet on exactly the kind that it multiplies: 1 with a multiplier of 50 returns 21/54 × 51, which is 1983 %. So it belongs to the draws behind the lock, `drawn_before_lock` covers it, and the page shows it first and then lets the wheel stop.

**4. The bonus is a stage of its own, drawn when the wheel has stopped for everybody.** Alternatives: draw everything at once and use what is needed (simple, but then a bonus exists that nobody is told about, and results exist that will never count), or a round of its own (then stakes would have to move between rounds). **Chosen:** the first draws are stored; the game says whether there is a second stage, with which plan, and after how long. The round goes from `DRAWING` to `BONUS`, tells the table the result so far, waits until the wheel has stopped on the screens (`spinMs`), and draws. Until then the result of the bonus exists nowhere, so nobody, also not with a view into the databases, can know it while the wheel turns.

```
OPEN → LOCKED → DRAWING → RESOLVED → SETTLING → SETTLED          (spinning is DRAWING; a number ends here)
                     ↘ BONUS ↗                                    (the wheel has stopped at a bonus)
```

**5. Doubles come to an end in the plan.** Pachinko and Grand Wheel go on after a double or triple. A plan has to be finite and fixed. So `maxDrops` and `maxSpins` are configuration; the **last** possible one is drawn only among places that pay. All drops are drawn in one plan; those after the one that pays are never used, are in the log, and decide nothing. The returns below count this exactly.

**6. Nobody decides anything in a bonus.** In Target Hunt a player may point at a target, in Grand Wheel cheer for a flapper. **The choice never leaves the browser**: there is no route for it, a bet with such a field is refused, and one result counts for all. So it cannot change the distribution, and not even the result. The page says that in these words. Picks that give each player another multiplier would need a log of decisions, clocks and defaults, and would change no expectation, for the cells are shuffled. Tests: refused fields, equal results for all bets on a kind, and the page with and without a pick.

**7. What a bet pays.** `N` to 1 and the stake back. `N` is the number, or the multiplier of the bonus, times the multiplier of the top slot if that had stopped at the same kind. A bet on a bonus wins whenever the wheel stops there. All multipliers are whole numbers, so nothing is ever rounded. `N` is at most `maxMultiplier` (20 000 in the demo): a long chain of doubles times the top slot would exceed every bank. This limit is part of the rules and of the returns.

**8. Maximum win, and maximum of a table.** Two different things:
  - **Per player, round and currency: `maxWin`**, stakes included. If the bets of one player would get more together, the payouts are cut so that their sum is exactly `maxWin`: bet after bet in the order in which they were stored, each gets what is left. What a bet would have got is stored next to what it gets (`full_payout`), the verifier works out both, and the page shows both. The limit is on the page before the bet. Common practice of large live providers.
  - **Per table and currency: `exposureCap`**, as in every game: a bet whose worst case does not fit any more is refused *before* its stake is taken. Payouts are **never** cut because others have won too: then the return of a bet would depend on strangers and could not be published. Worst case of a bet: `min(stake × (most + 1), maxWin)`. Bets on different kinds are added although only one can win: on the safe side, as in roulette and baccarat.
  - `maxWin` is in the envelope of every configuration but accepted only for games that say what a stake returns with it (`cappedReturn`), which needs that one kind of bet wins per round. It must not exceed the `exposureCap`, and must be at least twice the highest stake, so that no winner gets less than an even-money win.

**9. Returns.** Exact fractions over all draws: weights of the top slot × segments × the distribution of each bonus, chains of doubles included. With `maxWin` the return falls with the stake, and is lowest at the highest stake on a kind. The engine checks that lowest return against the floor of configuration and platform too, with the field `lowest` that came with baccarat. The page shows both numbers. Proof: an oracle in the tests that walks through every single combination of draws, in another way and without code of the game, and simulations.

**10. Times are configuration.** `show: { spinMs, bonusMs: { per bonus }, repeatMs }`. `spinMs` is waited for before the bonus is drawn. After the result the engine stores `show_ms`, how long it takes to be shown: `spinMs` for a number, `bonusMs` plus `repeatMs` for each further drop or spin for a bonus. The next round opens after that *and* the pause of the table. Payments are made at once and do not wait for the show; the page holds balance and history back until the result has been seen, as in baccarat.

**11. No stake outlives its round.** From the blackjack review: after `reservationTtlMs` the wallet returns stakes and a win can no longer be paid. Here the worst case is `bettingWindowMs + drawDeadlineMs + spinMs + drawDeadlineMs` and a day for paying. A table for which that is longer is refused, when it is created, changed, and when a round opens (`round_outlives_stakes`).

**12. What can go wrong between wheel and bonus.**

| What | What happens |
|---|---|
| Crash at any point | The next worker sees the state and the stored draws. Draws are idempotent by round, purpose and number, so a bonus is drawn once |
| RNG service away before the first draws | As everywhere: tried until the deadline, then `draw_timeout`, all stakes back |
| RNG service away before the bonus draws | **Never voided by the engine**: the result of the wheel is public, and those who bet on the bonus have won. Tried again for ever. After `drawDeadlineMs` it is reported as `bonusOverdue` and counted in the status; the table opens no other round |
| It never comes back, or stored draws or configuration are damaged | Two people call the round off: decision 13 |
| First draws changed in the database | Before every further step the engine compares them with the history of the round and refuses to go on (`draws_damaged`) |

**13. The way out of a bonus that cannot be finished** (lesson of the baccarat review). `POST /v1/rounds/:id/stuck` by one person closes the table, `/confirm` by another voids the round with the reason `cannot_finish`; all stakes go back. Each time **the engine first tries to finish the round itself** and refuses if that works, or if the deadline has not passed (`too_early`): otherwise this would be a way to choose between results. A build that does not have the game cannot tell and refuses. Database triggers ask for two names too. The verifier always reports such a round (`voided_after_draw`). Whoever had bet on the bonus gets the stake, not a guess of the win; a payment beyond that is a decision of the operator through the back office.

**14. Events and views.** `rgs.round.bonus@1`: the result so far, and when the bonus will be drawn. `rgs.round.resolved@2` carries the whole result. Rounds have no player, so everything goes to the channel of the table. `RoundView.bonus` has the same facts while the round is there. `draws` stays empty until there is a result. A gateway that does not know the new event stops with it, so the gateway is deployed first.

**15. Verifier.** As for roulette, and: the second plan follows from the first draws; each stage was drawn as planned and in the order of the plan, the second after the first and not before its time; a round without bonus has no bonus draws; the time for the show; the cut payouts. New codes: `bonus`, `voided_after_draw`.

**16. Commitment.** A live round has standard draws: there is no seed to commit to, and a hash of a result that does not exist yet is impossible. What binds are the plan, public before the first bet; the hold, which makes an earlier draw impossible or visible; the hash chain of the draw log; and `outcomeHash`, which is sent with the result before any page shows it.

**17. A wheel for tests.** `money-wheel-scripted` replaces draws by values of its configuration. `testOnly`, loaded only with `ALLOW_TEST_GAMES`.

**18. The page.** Wheel, slot and bonus scenes are own SVG, moved by CSS. A pure function turns the announced results into scenes with a time each: `closed → slot → wheel → (bonus intro → bonus steps) → result`. The page renders only what the scene has reached. `Skip animation`, `prefers-reduced-motion` and a hidden tab go to the last scene that the server has announced. The presenter is the dealer of the card tables with poses of their own. Sounds are off unless switched on.

## Configuration

| Field | Values | Demo |
|---|---|---|
| `wheel` | 8 to 120 segments in the order of the wheel; every kind at least once | 54: 21 × 1, 13 × 2, 7 × 5, 4 × 10, 4 × coin, 2 × hunt, 2 × pachinko, 1 × grand |
| `topSlot` | null, or `{ segments: weight per kind, none: weight, multipliers: [{ value, weight }] }` | see below |
| `coinFlip` | `{ multipliers: [{ value, weight }] }` | 2 to 100 |
| `targetHunt` | `{ multipliers: [{ value, count }] }`, at most 200 cells | 48 cells, 5 to 250 |
| `pachinko` | `{ slots: [value or "double"], maxDrops }` | 16 slots, 6 drops |
| `grandWheel` | `{ segments: [value, "double" or "triple"], maxSpins }` | 64 segments, 6 spins |
| `maxMultiplier` | 1 to 1 000 000 | 20 000 |
| `show` | `{ spinMs, bonusMs, repeatMs }`, each at most 120 s | 9 s, 12 to 16 s, 6 s |

Returns of the demo configuration, exact, worked out with a separate program in Python before the game was written:

| Bet | Chance | Return | as a fraction |
|---|---|---|---|
| 1 | 21/54 | 96.024 % | 43211/45000 |
| 2 | 13/54 | 95.943 % | 431743/450000 |
| 5 | 7/54 | 96.024 % | 43211/45000 |
| 10 | 4/54 | 95.963 % | 2591/2700 |
| Coin Flip | 4/54 | 95.198 % | 25703557/27000000 |
| Target Hunt | 2/54 | 95.398 % | 4121207/4320000 |
| Pachinko | 2/54 | 95.521 % | 264095543/276480000 |
| Grand Wheel | 1/54 | 94.869 % | 346181242667/364904448000 |

The widely quoted returns of the best known product are of the same order (94 to 96 %). These are not copied from it: they follow from the tables here.

## Interfaces

```ts
interface SecondStage<C> {
  /** Null: the first draws decide the round. Otherwise what can be told now, the further draws, and how long to wait before them. */
  after(round: { roundId: string; config: C }, draws: readonly PlanDraw[]): { results: JsonObject; display: JsonObject; plan: DrawSpec[]; waitMs: number } | null;
  /** The longest of these waits. */
  maxWaitMs(config: C): number;
}
interface GameDefinition<C, S> { /* as before */
  bonus?: SecondStage<C>;                                      // `resolve` gets the draws of both stages
  showMs?(results: JsonObject, config: C): number;             // how long the result takes to be shown
  cappedReturn?(betType: string, stake: bigint, cap: bigint, config: C): { returned: bigint; staked: bigint };
}
```

Envelope: `currencies.USD.maxWin`, optional. Results: `{ topSlot: { segment, multiplier } | null, wheel: { index, segment }, topSlotHit, bonus: … | null, multiplier, limited }`; before the bonus the first three. A bet: `selection: { type: 'coin_flip' }`.

## Files

```
packages/contracts/src/{rgs,events}.ts                     rgs.round.bonus@1, void reason cannot_finish
packages/game-sdk/src/{definition,config,checks}.ts        second stage, maxWin
packages/game-money-wheel/src/{rules,bonus,odds,game,testing,index}.ts, test/oracle.ts
services/rgs/migrations/009_bonus_rounds.sql
services/rgs/src/{rounds,advance,bets,tables,calloff,damage,stuck,verify,app,service,games,configs}.ts
services/gateway/src/realtime.ts, packages/service-kit/src/access.ts
apps/web/src/player/{wheelModel,wheelShow}.ts, {WheelPage,WheelBoard,WheelScenes}.tsx, wheel.css
tools/dev-stack/src/{demo-data,seed-data,smoke-test}.ts
docs/runbooks/money-wheel-operations.md, README.md, docs/guides/local-windows.md
```

## Tasks

Every task: failing test, implementation, whole suite of the package, commit.

- [x] **1. Contracts and game SDK.** Event, second stage, maximum win, lowest return. Tests with small games: every way to break the contract; cutting over several bets, players and currencies.
- [x] **2. The game.** Rules, bonuses, odds, scripted wheel. Tests: every segment × top slot × bonus result × bet against an oracle of its own; exact fractions; cap; 500 000 rounds, slow 5 million and more with the real generator.
- [x] **3. Engine.** Migration with guards, state `BONUS`, maximum win, times, life of reservations, two people. Tests: each trigger, life cycle, outages at every point.
- [x] **4. Verifier.** Sound rounds of each kind, one tampering per stored fact, reordered draws, draws before the lock, rewritten chains.
- [x] **5. Gateway.** Event, rules with `maxWin`, search for undrawn and untold values in everything that leaves.
- [x] **6. Dev stack.** Demo table, smoke test, end to end with real services.
- [x] **7. Web.** Model, scenes, page, 390 px, reduced motion, aria, DOM without values that were not shown.
- [x] **8. Crashes, concurrency, fairness, Kafka, browser.**
- [x] **9. Runbook, guides, README, mutants, stability, report.**

## Self-review

- Coverage: wheel, slot, bonuses → 2 to 7, task 2; caps → 7, 8, tasks 1 to 3; returns → 9, task 2; states and crashes → 4, 12, tasks 3, 8; way out → 13, task 3; secrecy → 3, 4, 14, 18, tasks 5, 7; verifier → 15, task 4; name and licence → first section, runbook.
- Deviations from the task: no table for one player (1); other names for two bonuses (first section); the cap of a table refuses bets and never cuts a win (8); no commitment to a result before it is drawn, because there is nothing to commit to (16).

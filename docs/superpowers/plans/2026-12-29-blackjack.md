# Blackjack Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task by task. Steps use checkbox (`- [ ]`) syntax for tracking.

> **STATUS: EXECUTED. The repository is authoritative.** Differences from the text below: Tasks 3 and 4 are one commit; the dev stack (10) came before the web pages (9); a stake that comes back after the player has chosen something else is returned at once.

**Goal:** Blackjack as a live table for up to seven seats and as a provably-fair game for one player, on the existing engine. Players decide between cards, the server alone knows the shoe, every extra stake goes through wallet and rules like a bet, every hand can be played again from its log, and a crash at any moment loses neither a card nor a cent. European roulette does not change.

**Architecture:** `packages/game-sdk` gets a second kind of game, `interactive`: pure functions over a state that is worked out from the draws and an append-only log of actions. `packages/game-blackjack` implements it and computes the RTP of a rule set. `services/rgs` keeps the log, takes the stakes, applies decision times, and resolves, settles and verifies as before. Gateway and web show what the state allows to be seen.

**Tech Stack:** TypeScript, PostgreSQL 16, zod, vitest, fast-check, React. No new dependency.

## Global Constraints

- Everything of the game engine plan holds: fail closed, payouts only by the server, no HTTP call in a transaction, idempotent writes, bigint money, database time, append-only history, games without I/O.
- A card that has not been dealt, and the hole card before the rules turn it over, is in no response, event, log line or metric.
- The state of a hand is never stored as truth and never taken from a client. It is the fold of the log over the initial deal.
- Which card a seat gets depends on the shoe and on that seat's own decisions, and on nothing else.
- Every extra stake is a reservation of its own with its own ledger keys, asked of the wallet and so of the rules.
- Rules of the table, limits, times and RTP bounds are data. Nothing here claims certification, and no operator's or regulator's document was consulted: the defaults are common practice from general knowledge, and placeholders.

## Decisions with their failure analysis

**1. A second kind of game, not a second engine.** `GameDefinition` keeps `kind: 'shared-round'`. `InteractiveGame` has `kind: 'interactive'` and shares `configSchema`, `validateBet`, `plan`, `maxExposure` and `rtpModel`, so that configurations, limits, RTP bounds, bets, exposure, draws, settlement, RTP totals and history work as they are. New are `begin`, `waiting`, `legalActions`, `apply`, `autoAction`, `publicView`, `resolve`.

**2. States.** `OPEN → LOCKED → DEALING → PLAYING → DEALER → RESOLVED → SETTLING → SETTLED`, `VOIDED` from `OPEN`, `LOCKED` and `DEALING` while nothing is drawn. `DEALING` is for these games what `DRAWING` is for roulette: the same code asks for the draws, with the same hold, release and deadline. The draws are stored in a transaction of their own, as for roulette, and dealt in the next one: if dealing fails, the round is stuck with its shoe and raises an alarm. `DEALER` is entered in the transaction of the last decision. The dealer's play is a function of the shoe, so nothing about it is stored separately.

**3. Extra stakes are bets.** Double, split and insurance are rows of `bets` with `parent_bet_id`, id `<betId>:<n>`, reservation `reserve:<betId>:<n>` and closing `close:<betId>:<n>`. So wallet, rules, reaper, settlement, void, RTP consumer, history and the ledger check of the verifier treat them like every bet. Each stake lies on one hand and is paid by the result of that hand.

**4. An action with a stake takes three steps,** like a bet: store the stake as `PENDING` under the round lock after checking that the action is legal and in time; ask the wallet; accept the stake **and** append the action in one transaction, if both are still possible. Refused by wallet or rules: the stake is `REJECTED`, the hand is as it was, the player can do something else. No answer: the player can repeat it with the same `actionId`, or choose another action, which gives the unanswered stake up (`CANCELLING`: the engine makes sure that it is returned). A repeated request asks wallet and rules again, as for bets. So a self-exclusion or a limit set between deal and double refuses the double.

**5. Decision times.** Each seat has its own clock: `decision_ms` from the deal, from the end of the insurance question, or from its own last action, by the time of the database. An action is accepted before that instant or not at all. One exception, or a double in the last second would depend on the wallet's speed: a stake that was asked for in time may be accepted up to `STAKE_WAIT_MS` (5 s) after it was asked for. When the time is over, a worker appends the automatic action (stand; no insurance), marked as such, and gives up a stake that is still pending. For a seat that has let its time run out all its remaining hands stand at once; it may answer again only when a new question is put. Both numbers are pinned in the round.

**6. `turn`.** An action names how many actions of the seat the client has seen. Two clicks on "hit" with different ids, or a click that meets an automatic stand, are refused as `stale_turn` instead of acting on a hand the player has not seen.

**7. Which card comes next: a column per seat.** Alternatives:
  - *Order of the log*: the next card of the shoe goes to whoever acts next. Fair, because nobody knows the card, and like a real table. But seats decide in parallel here, and network speed would decide who gets which card and which cards the dealer gets. Whoever can read the database could hand good cards to a friend by choosing the moment, without a trace. And every dispute would be about milliseconds.
  - *Seats one after the other*, as at a real table: order is fixed, but seven players wait for each other, and the cards of the dealer still depend on the decisions of the others.
  - **Chosen: columns.** The shoe is dealt in rows of `seats + 1` cards. Card `k` of seat `s` is `shoe[start + k*(seats+1) + s]`, and the last column is the dealer's. The first two rows are the usual way to deal: each seat, dealer, each seat, dealer. Cards of empty seats and unused cells are burned. So a seat's cards depend on the shoe and its own decisions, the dealer's on the shoe alone. No timing, no other player, not even an empty chair changes them, and any interleaving of the same decisions gives the same round, which is tested. All orders of a shuffled shoe are equally likely, so the odds are those of a normal deal.
  - *Cost*: more cards per round (at 7 seats, 8 for each row). *Remaining dependence*: with a cut card the position where the next round begins depends on how many rows were used. That position is fixed before the next round opens.

**8. A column can run out.** Every round starts with at least `MIN_ROWS` = 26 rows, checked when a configuration is created (1 deck: 1 seat; 2 decks: 3; from 4 decks: 7). A seat with four hands needs more than 26 cards only in theory. If it happens, `hit`, `double` and `split` are no longer legal for want of a card, and a hand that must get a card stands. This is part of the published rules. The dealer needs at most 17 cards.

**9. The shoe.** One `shuffle` of `52 * decks` and 32 random `bytes`, planned before the round opens, held by the RNG service until betting is over, both in its log. `shuffle: 'every-round'` (default, and always for single-player tables) uses a shoe for one round, as RNG blackjack usually does. `shuffle: 'cut-card'` goes on with a shoe until a round ends at or after the cut card.
  - The round that draws a shoe has what roulette has: while bets are taken, the cards do not exist.
  - Later rounds of the same shoe cannot have that. They have a commitment: `SHA-256` over salt and order is in the `opened` event of the round and shown to everybody **before** betting opens. With the first cards of the first round it is shown before anybody decides.
  - The salt is needed: at the end of a one-deck shoe a few cards are unknown, and without a salt their order could be found by trying.
  - Order and salt are published when the shoe is finished, and then anybody can check commitment and deal.
  - *Remaining risk of `cut-card`*: whoever reads the database of the engine or the RNG service knows the coming cards while bets are taken. With `every-round` that person knows them only while hands are played. This is why `every-round` is the default. The runbook says who may have access.
  - A shoe is finished by the cut card, by another configuration version, and by nothing else. Dropping one early would be choosing between draws; the verifier reports it (`shoe`).

**10. No void once the cards are determined.** An operator can void before a shoe is drawn. A round that goes on with a drawn shoe cannot be voided by anybody, for its cards exist. Nor can a round in play: an abandoned hand is played to its end by automatic actions, for which only our own database is needed. So "stuck" has one answer, not two, and nobody chooses between results. New reason `no_bets`: a live round of an interactive game without accepted bets is voided at the lock, without a draw. Otherwise empty tables would fill the draw log with shoes. Nobody decides this, and a cut-card shoe stays where it was.

**11. Exposure.** When a seat is taken, the most that it can ever cost is added to the exposure of the round: all splits, all doubles, insurance. So the cap can refuse a bet, but never a double in the middle of a hand. Extra stakes add nothing.

**12. No rounding.** Main stakes must be a multiple of the unit in which everything comes out even: 2 for 3:2, surrender and insurance, 5 for 6:5, 10 for both. Others are refused (`stake_unit`). A rounding rule would be one more thing to dispute, and would lower the RTP of small stakes.

**13. Seats.** A bet names a seat. A seat has one stake and one player in a round, by a unique index. One player may hold several, up to `maxSeatsPerPlayer`. Others see that a seat is taken and its cards, not who sits there nor the stake.

**14. What is shown when.** All cards of players are open. Of the dealer the first card is shown; the second when no decision is left, or when the dealer has looked and has blackjack. When the dealer looks and has none, only that is told. Views are built from fields that are listed one by one; events have a strict schema with only these fields, and the producer checks it. The hash of the state covers the deal, with a small number of possible hole cards, so hashes of the state never leave the audit route. The audit bundle withholds the order of a shoe in use.

**15. Events.** `rgs.hand.dealt@1` and `rgs.hand.action@1` with the complete public view, on the topic `rgs.round` with the round as key, because their order relative to `locked` and `resolved` matters. There is no `rgs.hand.completed`: `rgs.round.resolved` carries the final view and is its equal. A view has a version, so that repeated and late ones are recognised. For single-player rounds the events name the player, and the gateway shows them only to that player.

**16. RTP.** The model is worked out from the rules, without the code that plays: every dealer hand by enumeration of the finite shoe, the player's best decision for every hand by expected value, with the odds of the remaining cards. Splits with re-splitting are exact too: the joint odds of further pairs come from exchangeability, and hands after a split follow a strategy that looks only at the own hand and the dealer's card. So the number is the RTP of the best player who does not count and does not look at other hands: the highest that the platform's ceiling has to be compared with. The same number by three ways: against a walk through all decks of small shoes with the real game code, against two million hands with the real generator, and against each other when the rules change (a rule better for players must not lower it). `insurance` is an entry of its own. For information there is the return of a player who never decides.

**17. What a regulator's laboratory would still do.** See the runbook. This plan produces evidence, not a certificate.

**18. A shoe for tests.** `blackjack-scripted` puts given cards on top. It is `testOnly` like `coin-flip`: a registry refuses it unless `NODE_ENV` is `test` or `development` and `ALLOW_TEST_GAMES` is set, the service refuses the setting elsewhere, and its code is loaded only then.

## Rules as configuration

| Field | Values | Default |
|---|---|---|
| `decks` | 1, 2, 4, 6, 8 | 6 |
| `seats` | 1 to 7, with 26 rows | 7 |
| `shuffle` | `every-round`, `cut-card` | `every-round` |
| `cutCard` | cards before the cut card; only with `cut-card`; leaves 26 rows | none |
| `dealerHitsSoft17` | yes, no | no |
| `blackjackPays` | `3:2`, `6:5`, `1:1` | `3:2` |
| `dealerPeek` | yes; no: no hole card | yes |
| `lostToDealerBlackjack` | `original-only`, `all` | `original-only` |
| `double` | `any`, `9-11`, `10-11` (hard, two cards) | `any` |
| `doubleAfterSplit` | yes, no | yes |
| `maxHands` | 1 (no split) to 4 | 4 |
| `resplitAces`, `hitSplitAces` | yes, no | no |
| `surrender` | `none`, `late` | `none` |
| `insurance` | yes, no | yes |
| `fiveCardCharlie` | yes, no | no |
| `maxSeatsPerPlayer` | 1 to 7 | 1 |

Refused combinations: `lostToDealerBlackjack: all` with `dealerPeek` (it could never matter); `surrender: late` without `dealerPeek` (it is late because the dealer has looked); `cut-card` on a single-player table; `resplitAces` with `maxHands` below 3.
Fixed: cards of the same value may be split, ten and king too. 21 after a split is no blackjack. A hand of 21 stands by itself. Equal totals push. Insurance is exactly half the stake and pays 2:1. "Even money" is insurance on a blackjack, which gives the same. With `original-only`, a dealer's blackjack takes the first stake and returns every double and split, also of hands that were bust. A five-card charlie wins 1:1 against everything except a dealer's blackjack.

## Files

```
packages/contracts/src/{events,rgs,hand}.ts     states, no_bets, HandView, rgs.hand.*
packages/game-sdk/src/{definition,checks,registry,config}.ts   InteractiveGame, foldPlay, resolvePlay
packages/game-blackjack/src/{cards,rules,hand,game,rtp,scripted,index}.ts
services/rgs/migrations/006_interactive.sql     states, shoe, round_actions, extra stakes, guards
services/rgs/src/{play,hands}.ts                state from the log, clocks, views; dealing, actions, automatic actions
services/rgs/src/{rounds,bets,advance,verify,service,runtime,app,tables,process}.ts
services/gateway/src/{app,realtime}.ts          actions, hand, events
apps/web/src/player/{blackjack.ts,BlackjackPage.tsx,cards.tsx}
tools/dev-stack/src/{demo-data,seed-data,smoke-test}.ts
docs/runbooks/blackjack-operations.md, docs/fairness/provably-fair-v1.md
```

## Interfaces

```ts
interface InteractiveGame<C, S, T> {
  kind: 'interactive'; /* id, version, rulesVersion, testOnly, configSchema, validateBet, plan, maxExposure, rtpModel as before */
  liability(bet: PlacedBet<S>, config: C): bigint;                       // most that the bet can cost with everything that may follow
  seatOf(bet: PlacedBet<S>): number;  seats(config: C): number;  seatsPerPlayer(config: C): number;  singlePlayer(config: C): string | null;
  begin(ctx: PlayContext<C>, bets: PlacedBet<S>[]): T;
  waiting(ctx, state: T): number[];                                       // seats that have to decide; none: the round can be resolved
  legalActions(ctx, state: T, seat: number): LegalAction[];               // { action, stake: { betType, amount } | null }
  apply(ctx, state: T, seat: number, action: string, betId?: string): T;
  autoAction(ctx, state: T, seat: number): string;
  publicView(ctx, state: T): HandView;
  resolve(ctx, state: T): Resolution;                                     // Outcome plus { end, finished } of the shoe
  commitment(draws: PlanDraw[]): string;
}
interface PlayContext<C> { roundId: string; config: C; draws: readonly PlanDraw[]; start: number }
foldPlay(game, input): Play        // folds the log, refuses anything illegal
resolvePlay(game, input): Resolution
```

HTTP: engine `POST /v1/rounds/:roundId/actions` `{ playerId, seat, turn, action, actionId }`, `GET /v1/players/:playerId/rounds/:roundId/hand`. Gateway: the same without `playerId`, `GET /v1/rounds/:roundId/hand`. Actions: `hit`, `stand`, `double`, `split`, `surrender`, `insurance`, `no_insurance`.

## Tasks

Every task: failing test, implementation, whole suite of the package, commit.

- [x] **1. Contracts.** `HandViewSchema`, `rgs.hand.dealt@1`, `rgs.hand.action@1`, void reason `no_bets`. Tests: examples, an unknown field is refused (a hidden card cannot slip through), keys.
- [x] **2. Game SDK.** `InteractiveGame`, `foldPlay`, `resolvePlay`, registry and configuration for both kinds. Tests with a small interactive game: every way to break the contract; roulette untouched.
- [x] **3. Blackjack.** Cards, rules, state, dealer, payouts. Tests: totals against an independent count over all multisets, dealer play against an oracle over all short shoes for every rule, matrix of legal actions, each flow, payouts up to 2^63-1, no card twice, order of decisions does not matter.
- [x] **4. RTP.** Analysis, strategy, `rtpModel`. Tests: all decks of small shoes, direction of each rule, 200 000 hands; slow: two million with the real generator.
- [x] **5. Schema, tables, seats, opening.** Migration with guards; tables with `decisionMs`, `resultPauseMs`; one stake per seat; liability; shoe carried on. Tests: each trigger, refused tables, seats under concurrency, cut card.
- [x] **6. Dealing, actions, automatic actions, resolution.** Tests: lifecycles of both modes, every action, idempotency, refusals, outages, late answers, deadlines, limits between deal and double.
- [x] **7. Verifier.** Tests: sound rounds of each kind, one tampering per stored field.
- [x] **8. HTTP, gateway, realtime.** Tests: ownership, strict bodies, views; search for hidden cards in everything that leaves.
- [x] **9. Web.** Page, view logic, 390 px, accessible cards.
- [x] **10. Dev stack.** Demo tables, bounds, smoke test, browser test with `blackjack-scripted`.
- [x] **11. Crashes, concurrency, real services, statistics, Kafka.**
- [x] **12. Runbook, fairness document, README, mutants, stability, report.**

## Self-review

- Coverage: A → 2, 5, 6; B → 3, 4; C → decisions 7 to 9, tasks 3, 5; D → 3, 4, 6; E → 7 to 10, 12; F → in each task and 11, 12.
- Deviations from the brief: cards by column instead of by log order (decision 7); `rgs.hand.completed` folded into `rgs.round.resolved` (15); no rounding mode (12); a drawn or playing round is finished and never voided, so there is no "void" setting for stuck rounds (10); the commitment of a new shoe exists only after the lock, because the shoe does not exist before (9); a decline of insurance is an action of its own, `no_insurance`.

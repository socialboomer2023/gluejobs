# Game Engine (RGS) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task by task. Steps use checkbox (`- [ ]`) syntax for tracking.

> **STATUS: EXECUTED. The repository is authoritative.** Differences from the text below: `services/rgs/src/games.ts` lists the games of the build and creates a verifier on its own; `GameRegistry` has no `latest` (a configuration always names its version); tables are changed with one `update` (`PATCH /v1/tables/:tableId`) instead of `setStatus`; a draw that arrives but cannot be stored counts as a failed attempt, so that the deadline holds for it too; `play` answers with the unfinished round after `playWaitMs`; `/ready` ignores a table that waits for its first configuration.

**Goal:** Games run in rounds that a crash cannot corrupt: a bet is either accepted with its stake reserved or not accepted and its stake returned, a round is drawn at most once, every accepted bet is closed exactly once with a payout computed by the server, and any round can be re-derived later from its pinned configuration and its draws. European Roulette runs as a live table (standard draws) and as a single-player provably-fair game. Adding a game means adding a definition and data, no engine code.

**Architecture:** `packages/game-sdk` defines a game as pure functions. `packages/game-roulette` implements one. `services/rgs` owns a database, keeps the state machine of the rounds, and is the only part with I/O: it asks the wallet (which asks the rules service) for stakes and payouts, the RNG service for draws, and writes events to its outbox. All progress after the bets is made by one function, `advance(roundId)`, which reads the persisted state and performs the next step, so recovery after a crash is the normal path.

**Tech Stack:** TypeScript (npm workspaces), PostgreSQL 16, zod, fastify through `@gp/http-kit`, vitest, fast-check, `@gp/outbox`, `@gp/consumer`, `@gp/broker`, `@gp/rng-client`.

## Global Constraints

- Fail closed. Without a clear answer from wallet, rules, RNG or our own database, no bet is accepted and no result exists. Typed errors: `RGS_UNAVAILABLE`, `WALLET_UNAVAILABLE` (both new, 503), and the existing `RULES_UNAVAILABLE`, `LEDGER_UNAVAILABLE`, `RNG_UNAVAILABLE`, with `detail.retryable`.
- The payout is computed by the server from stored bets, stored draws and the pinned configuration. No request carries a payout.
- No HTTP call inside a database transaction. No operation needs a second connection while it holds one.
- Every write is idempotent: rounds by (table, sequence) or (player, round key), bets by (round, player, bet key), draws by (round, purpose, drawSeq), closing by bet id.
- Outcome, draws, configuration version and payouts cannot change once written; history is append-only. Triggers enforce it.
- The draw plan is fixed when the round is opened, before any bet and before the client seed. A plan never sees bets.
- Money is `bigint` minor units in code, a canonical decimal string on the wire and in JSON. No floats, no `Math.random`.
- Time is that of the database (`clock_timestamp()`), read after the lock has been taken.
- Paytables, limits, exposure caps, currencies, RTP bounds, tables and timings are data. Licence values are never in code. Nothing here claims certification.
- Every pool has a client-side query timeout; the engine refuses one without. Every loop has a graceful, bounded stop.
- Logs, hooks, metrics and errors carry ids, codes and clipped messages, never selections, seeds, payloads or player data.
- Tests wait for conditions and move the clock; they do not sleep for fixed times. Failure injection wraps the pool and the clients from outside: production code has no fail points.
- Existing behaviour of other services does not change. Additions to them are listed under Tasks 1 and 2. No existing test is weakened.

## Scope notes

1. Authentication (who may place a bet for a player, configure, void) belongs to the gateway plan. The API is internal.
2. Not included: process entry points, WebSockets, jackpots, seat-based games and games with several decisions per round, tournaments, a manual credit for a winning bet that can no longer be paid.
3. One stake, one selection: a bet has one amount on one position. A client that places five chips places five bets.
4. Exposure is limited per round and currency. There is no limit across tables and no conversion.
5. A payout is at most the sum the game declared for the bet when it was accepted. Jackpots will need another path.

## Design decisions with their failure analysis

**1. Games are pure and versioned.** A `GameDefinition` has an id, a version, a rules version, a zod schema for its part of the configuration, and five functions: `validateBet`, `plan`, `resolve`, `maxExposure`, `rtpModel`. The engine checks what a game returns (each bet paid exactly once, not negative, not above the declared maximum) and refuses to resolve otherwise. A configuration names the game version it was made for; the round pins both, so a new build next to an old one is a configuration change, and old rounds are replayed by the code that ran them.

**2. A bet row is written before the stake is reserved, not after.** The brief says "wallet reserve, then a durable bet row". If the engine died in between, a stake would be reserved that nothing in the engine knows, until the wallet's reaper returns it. So the bet is stored as `PENDING` first (which also reserves its share of the exposure), then the wallet is asked, then it becomes `ACCEPTED`. Only `ACCEPTED` bets take part in a round, and only then is the player told so. The order the brief protects is kept: no accepted bet without a reservation.

**3. The rules are asked by the wallet, not a second time by the engine.** `reserve` already refuses without a verdict of the rules service. A second question from the engine would use the same bet id and return the same verdict, and would create an authorization for a stake that may never be posted.

**4. The lock boundary.** Placing a bet takes the row lock of the round twice: to store it, and to accept it. Both check that the round is `OPEN` and that the database time is before the deadline. The transaction that locks the round takes the same lock and turns every `PENDING` bet into `CANCELLING`. So a bet is accepted before the lock or not at all; one whose reservation came too late is refused and its stake returned.

**5. Refusals and doubt.** A refusal of the wallet is final if it answered the only attempt that was ever made (`REJECTED`). If there was another attempt, or no answer, an earlier request may still land. Such a bet goes to `CANCELLING`: the engine asks the wallet to refund it until the wallet confirms that nothing is reserved. "Unknown bet" is believed only after a grace period longer than a request can live. If the wallet itself is still in doubt (`PENDING`), the engine repeats the reservation to force a decision, and refunds it. An attempt that comes back with a reservation after its bet was given up returns the stake itself *(added during implementation)*.

**6. Exposure.** The liability of a round is the sum of the worst case of each live bet, per currency, kept in `round_exposure` and changed under the round lock. The worst case of one bet is computed by evaluating all outcomes. The sum is at or above the true worst case of the round, because bets that cannot win together are added: it can refuse too early, never too late. The brief asks for this sum. Bets count from `PENDING` on; a rejected bet gives its share back.

**7. One draw per round, by three independent means.** The RNG service returns the stored draw for the same (round, purpose, drawSeq). `round_draws` has the round and index as primary key and refuses update and delete. The draws are stored under the round lock, only in `DRAWING` and only once; whoever comes second uses what is stored. Draws are committed in a transaction of their own before the game evaluates them: if evaluation fails, the round is stuck with its draws and raises an alarm. A round with stored draws can never be voided; the database refuses it.

**8. Void.** A round that cannot be drawn by its deadline gets one last attempt and is then voided, and all stakes are returned. An operator can void only before drawing begins. *Remaining risk:* the RNG may have logged a draw whose answer never arrived. The verifier reports a voided round with logged draws, so that a pattern becomes visible.

**9. Settlement.** Payouts are stored with the outcome in one transaction. Then each bet is closed through the wallet, whose ledger key `close:<betId>` allows one closing for ever. The round is `SETTLED` when no bet is open, checked under the lock and again by a trigger. If the wallet contradicts the engine (closed otherwise, expired, unknown), the bet stays open and is reported again and again; the other bets are settled. The reservation time must therefore exceed the longest outage that settlement is to survive: 7 days by default.

**10. Who does the work.** Each round has a `due_at`. A worker claims due rounds by moving `due_at` into the future (`for update skip locked`), which is a lease: if the worker dies, the round is due again. The lease only avoids double work; correctness rests on the row locks and unique keys. Any number of instances may run.

**11. Fair rounds.** `open`: the engine generates the round id, has the RNG service commit to a server seed, and only then stores the round with commitment and draw plan; both are shown to the player. `play`: stores the client seed with the lock transaction. Then client seed to the RNG, draw, resolve, settle. Close and reveal are a separate step that does not hold up payments. A round nobody plays before its deadline is voided. If the engine dies after the commitment and before the round is stored, an unused commitment remains in the RNG service, which is harmless.

**12. A complete draw list.** `docs/fairness/provably-fair-v1.md` asks an auditor to treat extra draws as a failure, but the RNG service cannot list the draws of a round. This plan adds `GET /v1/rounds/:roundId/draws`. The verifier compares it with the registered plan.

**13. Audit chain.** `round_events` has a hash chain per round, over canonical JSON, including every accepted and closed bet. The end of the chain is stored on the round. Like the other chains it has no secret: it shows mistakes and simple edits, not a rewrite by an owner of the database.

**14. RTP.** A configuration is refused when the exact theoretical RTP of any bet type, a fraction of integers from full enumeration, lies outside its own bounds (default 85 % to 99 %, stored in the configuration). Running totals come from `rgs.bet.settled` events through the idempotent consumer, and can be compared with the bets.

**15. Events.** Topic `rgs.round`, keyed by round. Topic `rgs.bet`, keyed by **player**: consumers of bets (limits, bonuses, history) need the order of one player's bets across rounds; those who need the round have its id in the payload. There is no order between the two topics.

**16. Instants of a live table.** The next round opens `cadenceMs` after the previous one opened, and not before the previous one is resolved or voided. So while the RNG is down a table shows one waiting round instead of collecting bets for more.

## State machines

```
round:  OPEN ──> LOCKED ──> DRAWING ──> RESOLVED ──> SETTLING ──> SETTLED
          └────────┴──────────┴──> VOIDED   (from DRAWING only while no draw is stored)

bet:    PENDING ──> ACCEPTED ──> SETTLED | VOIDED
          ├───────> REJECTED
          └───────> CANCELLING ──> CANCELLED      (never accepted; the stake is back)
```

## File structure

```
packages/contracts/src/{errors,events,rng}.ts     RGS_UNAVAILABLE, WALLET_UNAVAILABLE; rgs.* events; LoggedDraw
packages/wallet-client/src/index.ts               HttpWalletClient: reserve, settle, refund; fails closed
packages/rng-client/src/index.ts                  listDraws
packages/game-sdk/src/{definition,config,registry,checks,coin-flip}.ts
packages/game-roulette/src/{layout,index}.ts
services/rng/src/{draws,app}.ts                   GET /v1/rounds/:roundId/draws
services/rgs/migrations/001_rgs.sql
services/rgs/src/chain.ts                         round_events: append, verify
services/rgs/src/{configs,tables}.ts              versioned configurations, tables, operator actions
services/rgs/src/{store,errors,migrations}.ts
services/rgs/src/bets.ts                          placement
services/rgs/src/rounds.ts                        opening, playing, voiding, reading
services/rgs/src/advance.ts                       lock, draw, resolve, close, reveal
services/rgs/src/{verify,verify-cli}.ts           replay bundle, verifyRound, bulk verification
services/rgs/src/rtp.ts                           consumer, totals, comparison
services/rgs/src/{service,runtime,app,index}.ts
services/rgs/scripts/verify-rounds.ts
services/rgs/test/                                kit (fakes, crash pool), crash, concurrency, e2e, statistics, Kafka
docs/runbooks/rgs-operations.md
```

## Running the tests

```bash
export TEST_DATABASE_ADMIN_URL=postgres://postgres@localhost:5433/postgres
npx vitest run services/rgs packages/game-sdk packages/game-roulette packages/wallet-client
KAFKA_BROKERS=localhost:9092 npx vitest run --config vitest.kafka.config.ts services/rgs
```

---

### Task 1: Contracts

**Files:** Modify `packages/contracts/src/{errors,events}.ts` and their tests; the topic list in `events.test.ts`.

**Interfaces (produces):**
- `ErrorCode.RGS_UNAVAILABLE`, `ErrorCode.WALLET_UNAVAILABLE` → 503.
- Topic `rgs.round`, key `roundId`: `rgs.round.opened@1`, `.locked@1`, `.resolved@1`, `.settled@1`, `.voided@1`.
- Topic `rgs.bet`, key `playerId`: `rgs.bet.placed@1`, `.settled@1`, `.voided@1`.

- [ ] **Step 1:** Failing tests: status of the two codes; a valid example of each event; missing and unknown fields refused (the existing table test does this for each registered event); partition keys.
- [ ] **Step 2:** Implement; typecheck. Commit `feat(contracts): game engine events and unavailability codes`.

### Task 2: List of the draws of a round

**Files:** Modify `packages/contracts/src/rng.ts`, `services/rng/src/{draws,app}.ts`, `packages/rng-client/src/index.ts` and tests.

**Interfaces:** `LoggedDraw = DrawResult & { spec: DrawSpec; hash: string }`; `DrawService.listDraws(roundId): Promise<LoggedDraw[]>`, by log position, at most 1000 (more is refused, not cut off); `GET /v1/rounds/:roundId/draws` → `{ draws }`; `HttpRngClient.listDraws(roundId)`.

- [ ] **Step 1:** Failing tests: empty list for a round without draws, all draws of a round and of no other, order, fair and standard, a tampered value is an error, malformed answers and draws of another round are `RNG_UNAVAILABLE`.
- [ ] **Step 2:** Implement. Commit `feat(rng): list the logged draws of a round`.

### Task 3: Wallet client

**Files:** Create `packages/wallet-client/{package.json,src/index.ts,src/wallet-client.test.ts}`.

**Interfaces:**
```ts
interface BetWallet {
  reserve(r: { betId; roundId; playerId; currency; amount: bigint; game: string; ttlMs: number }): Promise<WalletBet>;
  settle(betId: string, payout: bigint): Promise<WalletBet>;
  refund(betId: string): Promise<WalletBet>;
}
interface WalletBet { betId; roundId; playerId; currency; amount: bigint; state; payout: bigint | null; realityCheckDue: boolean }
```

- [ ] **Step 1:** Failing tests: success of each call; refusals pass through with their code and `detail.state`; connection refused, timeout, 5xx, not JSON, oversized, another bet, another amount, another payout, wrong state for the call, and a 404 that does not name the bet are `WALLET_UNAVAILABLE`; typed 503 of the wallet keep their code.
- [ ] **Step 2:** Implement. Commit `feat(wallet-client): fail-closed HTTP client`.

### Task 4: Game SDK

**Files:** Create `packages/game-sdk/`.

**Interfaces:**
```ts
interface GameDefinition<C, S> {
  id; version; rulesVersion; kind: 'shared-round';
  configSchema: ZodType<C>;                                     // the game's part of the configuration
  validateBet(bet: { selection: unknown; amount: bigint }, config: C):
    | { ok: true; betType: string; position: string; selection: S } | { ok: false; reason: string };
  plan(round: { roundId: string }, config: C): DrawSpec[];       // no bets, by type
  resolve(round: { roundId: string; config: C; bets: PlacedBet<S>[] }, draws: PlanDraw[]): Outcome;
  maxExposure(bets: PlacedBet<S>[], config: C): bigint;
  rtpModel(config: C): { betType: string; returned: bigint; staked: bigint }[];
}
interface Outcome { results: JsonObject; display: JsonObject; payouts: { betId: string; payout: bigint }[] }
parseGameConfig(game, raw): GameConfig<C>        // limits, exposure caps, RTP bounds, game part
checkRtp(game, config): RtpReport                // per bet type, exact fraction, inside the bounds or not
resolveChecked(game, input, draws): Outcome      // refuses draws outside the plan and payouts outside the rules
class GameRegistry { get(id, version); latest(id) }
```
`coinFlip` lives in `src/coin-flip.ts`, exported only as `@gp/game-sdk/testing`, and the registry refuses a definition marked `testOnly` unless `allowTestGames` is set and `NODE_ENV` is `test` or `development`.

- [ ] **Step 1:** Failing tests: configuration schema (unknown keys, floats, minimum above maximum, missing currency), RTP bounds at the boundary, every way a broken game can answer, registry, coin-flip.
- [ ] **Step 2:** Implement. Commit `feat(game-sdk): pure game definitions with checked results`.

### Task 5: European Roulette

**Files:** Create `packages/game-roulette/`.

**Interfaces:** `europeanRoulette: GameDefinition<RouletteConfig, RouletteSelection>`; `DEFAULT_PAYOUTS`; `coveredNumbers(selection)`; `allSelections()`.

- [ ] **Step 1:** Failing tests, exhaustive: every subset of 0..36 of size 1, 2, 3, 4 and 6 is accepted if and only if an independent list (built from arithmetic, not from the layout) has it: 37, 60, 14, 23, 11; every selection against every pocket with an independent payout formula; RTP of all 157 selections exactly 36/37; `maxExposure` against brute force on random sets; amounts beyond 2^53; canonical positions do not depend on order.
- [ ] **Step 2:** Implement from the layout (row, column, neighbourhood). Commit `feat(game-roulette): european roulette as a pure game`.

### Task 6: Schema and audit chain

**Files:** Create `services/rgs/{package.json,migrations/001_rgs.sql,src/migrations.ts,src/chain.ts}` and tests.

**Interfaces:** `appendRoundEvent(c, roundId, type, data, at)`; `verifyChain(events, head): problems`.

- [ ] **Step 1:** Failing tests: each trigger (configurations, draws, events, operator actions append-only, no truncate; identity columns, outcome and payout frozen; illegal state edges; void with draws; settled with open bets; bet into a round that is not open); chain detects an edited, removed, swapped and cut-off entry.
- [ ] **Step 2:** Implement. Commit `feat(rgs): schema with immutable outcomes and a hash chain per round`.

### Task 7: Configurations and tables

**Files:** Create `src/{configs,tables,store,errors}.ts` and tests.

**Interfaces:** `Configs.create({ configKey, version, gameId, gameVersion, config, effectiveFrom?, createdBy })`, `.resolve(db, configKey, now)`, `.load(db, configKey, version)`; `Tables.create(...)`, `.setStatus(...)`, `.list()`; `Guard`, `toRgsError(e)`.

- [ ] **Step 1:** Failing tests: versions contiguous, retry, conflict, two writers, effective date in the past refused, future version not used before its time, RTP out of bounds refused with the report, unknown game version refused; tables with bad timings refused.
- [ ] **Step 2:** Implement. Commit `feat(rgs): versioned game configurations with RTP checks, tables as data`.

### Task 8: Rounds and bets

**Files:** Create `src/{rounds,bets}.ts`, `test/kit.ts` and tests.

**Interfaces:** `Rounds.openDue()`, `.openInstant({ playerId, roundKey, tableId })`, `.play({ roundId, playerId, clientSeed })`, `.void({ roundId, actor, reason })`, `.get`, `.current(tableId)`; `Bets.place({ roundId, playerId, betKey, currency, amount, selection })`, `.get(betId, playerId)`, `.history(playerId, cursor, limit)`.

- [ ] **Step 1:** Failing tests: one round per table from two schedulers; the cadence; replay and conflict of a bet key; each limit; exposure at the cap and one above; wallet, rules and ledger away; refusals at first and second attempt; deadline between store and accept; other player's round and bet; history pages.
- [ ] **Step 2:** Implement. Commit `feat(rgs): round opening and bet placement`.

### Task 9: Progress of a round

**Files:** Create `src/advance.ts` and tests.

**Interfaces:** `Advancer.advance(roundId)`, `.runDue(limit)`.

- [ ] **Step 1:** Failing tests: live and fair round from open to settled; draw refused, late, malformed; deadline; draws stored and never voided; different answers of a broken RNG to two workers; wallet away while settling; contradiction of the wallet; cancelling in each state of the wallet; reveal checked against the commitment.
- [ ] **Step 2:** Implement. Commit `feat(rgs): draw, resolve, settle, void and reveal, resumable at every step`.

### Task 10: Verification

**Files:** Create `src/{verify,verify-cli}.ts`, `scripts/verify-rounds.ts` and tests.

**Interfaces:** `Verifier.bundle(roundId)`, `.verifyRound(roundId): { ok, state, problems, unchecked }`, `.verifyAll({ from, to, onRound })`; `runVerifyCli(argv, deps)`.

- [ ] **Step 1:** Failing tests: a clean round of each mode; for each stored fact, one edit that is reported under its own code (outcome, payout, draw, configuration, chain, bet, ledger entry, missing entry, extra draw, voided with draws); an unreachable service is "unchecked", never "ok".
- [ ] **Step 2:** Implement. Commit `feat(rgs): replay bundle and round verification`.

### Task 11: RTP totals

**Files:** Create `src/rtp.ts` and tests.

**Interfaces:** `rtpHandlers`, `RTP_GROUP`, `RTP_TOPICS`, `readRtp(db, filter)`, `compareRtp(db)`.

- [ ] **Step 1:** Failing tests: duplicates counted once, per table, configuration and currency, sums beyond 2^63, comparison finds an edit.
- [ ] **Step 2:** Implement. Commit `feat(rgs): running RTP from settled bets`.

### Task 12: Runtime and HTTP

**Files:** Create `src/{service,runtime,app,index}.ts` and tests.

**Interfaces:** `RgsRuntime.start/stop/status`, `buildRgsApp(service, opts)`. Routes: `GET /v1/tables`, `POST /v1/tables`, `POST /v1/tables/:tableId/status`, `GET /v1/tables/:tableId/round`, `POST /v1/game-configs`, `GET /v1/game-configs/:configKey`, `POST /v1/instant-rounds`, `GET /v1/rounds/:roundId`, `POST /v1/rounds/:roundId/bets`, `POST /v1/rounds/:roundId/play`, `POST /v1/rounds/:roundId/void`, `GET /v1/players/:playerId/bets/:betId`, `GET /v1/players/:playerId/history`, `GET /v1/audit/rounds/:roundId`, `POST /v1/audit/rounds/:roundId/verify`, `GET /v1/rtp`, `GET /health`, `GET /ready`.

- [ ] **Step 1:** Failing tests: strict bodies, 64 KiB, typed errors, `Retry-After`, readiness, hooks that throw, stop while a call hangs, nothing private in logs.
- [ ] **Step 2:** Implement. Commit `feat(rgs): runtime and HTTP API`.

### Task 13: Crashes, concurrency, whole platform

**Files:** Create `services/rgs/test/{crash,concurrency,failures,e2e,statistics}.test.ts`.

- [ ] **Step 1:** Crash test: one scenario, repeated with the engine dying before and after each commit and each remote call, for as long as there is another boundary; then a new engine finishes. Random version with fast-check. Invariants: one set of draws, each bet closed once, nothing reserved, the ledger sums to zero and equals the payouts stored. Concurrency: 200 bets at the lock, 200 against the cap, two instances. Frozen connection. Real ledger, wallet, rules, RNG, player over HTTP. At least 10 000 rounds with the real generator: uniform pockets, RTP within bounds.
- [ ] **Step 2:** Commit `test(rgs): crashes at every boundary, concurrency, end to end`.

### Task 14: Documentation and verification

- [ ] Runbook, README, section 9 and 14 of the design spec. Commit `docs: game engine runbook`.
- [ ] Real Kafka with `SIGKILL`. Commit `test(rgs): RTP over real kafka with SIGKILLs`.
- [ ] At least 25 mutants; each survivor gets a test. New files ten times, full suite three times and once with four busy loops, typecheck. Report in `.superpowers/sdd/rgs-report.md`.

## Self-review

- **Coverage of the brief:** SDK and pure games (4, 5), state machine (6, 8, 9), placement and exposure (8), draws of both modes (2, 9), settlement (9), history and audit (6, 8, 10), RTP (4, 11), events (1), roulette and a second game (4, 5), API (12), runbook (14), tests (all, 13, 14).
- **Deviations from the brief:** bet row before the reservation (decision 2); rules asked through the wallet (3); an additive endpoint in the RNG service (12); `CANCELLING`/`CANCELLED` for bets that were never accepted (5); limits per bet type live in the engine's part of the configuration and not in each game, so that no game can forget them.
- **Placeholders:** none. **Types:** names above are used unchanged between tasks.

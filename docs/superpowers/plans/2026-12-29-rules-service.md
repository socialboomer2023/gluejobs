# Rules Service Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task by task. Steps use checkbox (`- [ ]`) syntax for tracking.

> **STATUS: EXECUTED, corrected after an independent review (replays, floor, net loss, time, reconciliation; the passages say so). The repository is authoritative.** Differences from the text below: `applied_entries` finds the stake of a refund in either order of arrival; checks are also refused for a player with an open dead letter of a player event; `openForService` also looks for players that only the ledger knows; `services/rules/src/rebuild-cli.ts` holds the command; `toRulesError` turns unknown defects into `RULES_UNAVAILABLE` with `retryable: false`; a waiting raise is in `pending_limit_changes`; the exact shape of `closeAfterStop` and its time limit were added to `RulesRuntime`.

**Goal:** No bet and no deposit is accepted unless the rules service has allowed it: player status, self-exclusion, jurisdiction, KYC, bet size, session time, and deposit, wager and loss limits per day, week and month. Every decision and every change of a limit is recorded with the configuration version behind it, and the counters behind the limits agree with the ledger.

**Architecture:** `services/rules` owns a database. Two idempotent consumers fill it from the `ledger.entry` and `player` topics. A check is one transaction, serialised per player and currency by a row lock, that reads eligibility, configuration, limits, counters and open authorizations, evaluates the rules in a fixed order, and stores verdict and audit row together. An allowed amount counts as an open authorization until its ledger event has been counted, so events in flight cannot open a gap. The wallet asks through `packages/rules-client` and refuses when there is no valid answer.

**Tech Stack:** TypeScript (npm workspaces), PostgreSQL 16, zod, fastify through `@gp/http-kit`, vitest, fast-check, `@gp/consumer`, `@gp/outbox`, `@gp/broker`.

## Global Constraints

- Fail closed. No answer, a malformed answer, a missing configuration, an unknown player, stale player data or a service that is rebuilding means no bet and no deposit, as a typed `RULES_UNAVAILABLE` (503) with `detail.retryable`.
- The ledger is authoritative. Counters are derived, compared with the ledger, and never edited.
- A denial is final for its bet id or deposit id. An allowance is valid only while its authorization is open, and every replay of an allowance that has not been posted re-checks all rules. *(Corrected after review; the plan first said that every verdict is final.)*
- Lowering a limit applies at once. Raising or removing one applies after the cooling-off period. No request shortens the period.
- `rule_configs`, `limit_changes`, `decisions` and `reconciliation_findings` are append-only, enforced by triggers.
- No licence value in code. What a licence decides (allowed jurisdictions, KYC levels, session times) must be in the global configuration, which is refused when incomplete. Code defaults exist only for the authorization time (5 minutes) and the cooling-off period (24 hours).
- Money is `bigint` minor units in code, a canonical decimal string on the wire, `numeric` where sums are stored.
- Every pool has a client-side query timeout. No operation needs a second connection while it holds one. Every loop has a graceful, bounded stop.
- Logs, hooks and errors carry ids, rule names, codes and clipped error messages, never payloads or free text.
- Tests wait for conditions, never for a fixed time, and set the clock instead of sleeping.
- Existing behaviour of the other services changes only as listed under Task 1 and Task 10. No existing test is weakened.

## Scope notes

1. Authentication of callers (who may write a configuration or change a limit) belongs to the gateway plan. The service enforces the protective invariants whoever calls.
2. Process entry points, schedulers and archiving of old audit rows are not included. The service is a library with an HTTP app and a runtime (`RulesRuntime`) that an entry point composes.
3. Limits are per currency. There is no conversion and no limit across currencies.
4. Fixed UTC offsets only. A jurisdiction that changes its clocks needs a new configuration version at each change; daylight-saving rules are out of scope.
5. The player service can set a KYC level only at registration. The event added here carries that level; an operation that changes it later must emit the same event.

## Design decisions with their failure analysis

**Counters are kept in 15-minute buckets, not in one row per period.** The brief asked for rows keyed by period kind and start. Where a day begins depends on the player's jurisdiction, which arrives on another topic (`player`), and topics have no order between them. During a rebuild ledger events overtake `player.created`, and a period row would need a guess or a dead letter. Buckets need nothing but the ledger's `createdAt`; every fixed offset in use is a multiple of 15 minutes, so a day, week or month is a sum of whole buckets, and a changed offset needs no rebuild. A month has at most 2 976 buckets, read by primary key.

**A returned stake is taken off the period in which it was staked.** `refunded` (counted when the refund happened) exists to be compared with the ledger. `returned` is booked on the bucket of the original stake and is what limits use: `wagered = staked - returned`, `net_loss = wagered - paid_out`, both generated columns. Otherwise yesterday's stake refunded today would raise today's allowance. A refund whose stake is unknown is not taken off anything: the player is limited too early, never too late. Winnings count when they are paid, as in the ledger. The net loss of a period is floored at zero when it is compared with a limit (`lossFloorAtZero`, default true; *added after review*), so that past winnings do not add to what one bet can risk.

**An authorization ends by evidence, not by time alone.** If five minutes were enough, a stopped relay or consumer would release every open stake before it is counted, and limits would stop working without a sign. So when the time is up, a sweeper asks the ledger for `reserve:<betId>`. No entry: the authorization is released as `expired`. An entry: it keeps counting until the event arrives. Ledger unreachable: it keeps counting. A crashed caller therefore stops counting after the time-out, and lag of the ledger topic can only make limits stricter.

**Replays** *(corrected after review)*. The first version returned a stored allowance unchanged and re-opened its authorization, and the wallet posted `PENDING` bets without asking again. Allowed bets that never reached the ledger could so be collected, expire, and all be placed later, past limits and self-exclusion. Now a replay re-checks all rules while the authorization is open, with its own amount counted once *(after a second review; the first correction left limits, amounts and session time out)*, is a new decision after `maxAuthorizationAgeMs`, and is evaluated like a new question once it has expired. A denial at a replay is final too, and is found in `decisions` (`attempt`), because the authorization row keeps the first verdict. After such a denial an open authorization goes on counting until the sweeper has asked the ledger, because an earlier post may be on its way. The wallet looks for the ledger entry of a `PENDING` bet and asks again when there is none.

*Remaining race:* a post that is in flight across the whole time-out. The caller got its permission and posted; the sweeper finds no entry when the time is up, others take the room, and then the post lands. The event is still counted, and the total exceeds the limit by the stakes that were in flight, not by one. The wallet posts directly after the answer, so this takes a post that hangs longer than `authorizationTtlMs`. The time-out must therefore exceed the longest ledger post: waiting for a connection (5 s) plus its roughly 17 statements, each at its timeout of 10 s: about three minutes in theory, milliseconds in practice, against five minutes.

**Lock order.** `player_state (player, currency)` first, then the session row. Checks, ledger events, limit changes and the applier of raises all take the first; only checks take the second after it. An entry of several players locks them in sorted order. Nobody waits for the first while holding the second.

**Stale player data.** Lag of the `player` topic is dangerous: a self-exclusion on its way is not enforced. `Freshness` samples the lag of that consumer group; if it has not been zero for `maxEventLagMs` (default 60 s), or the broker does not answer for that long, checks are refused. It cannot see events that wait in the player service's outbox: the relay alert covers that (runbook).

**Late and repeated player events.** Each kind of data stores the outbox number of the event it came from; an older event that is replayed later changes nothing. The time of the event is stored too, and if number and time contradict each other by more than a minute, the event is dead-lettered instead of skipped: after a restore the numbers can begin again *(added after review)*. The time alone cannot give the order, because it is the start of a transaction that may have waited for a lock. A status event for a player without `player.created` is stored rather than dead-lettered: the player stays refused as long as the jurisdiction is unknown, and the exclusion is already there when it becomes known.

**Sessions.** One active session per player, enforced by a unique index, so starting again returns the running one. A bet without a session starts one. A session that begins sooner than `minBreakMs` after the last activity continues the time already played; otherwise ending and starting again would reset the limit. A refused bet does not count as activity for `session_limit`, so the player can take the break.

**Time** *(corrected after review)*. Everything goes by `clock_timestamp()` of the rules database, read after the wait for the lock. The clock of an instance decides nothing but the age of the last lag sample, which is monotonic.

**Unknown player, unknown KYC level.** `RULES_UNAVAILABLE`, retryable, nothing stored. A verdict would stick to the bet id although the registration event may arrive a second later.

**Configuration.** Scopes from general to specific: global, country, jurisdiction, currency, currency within a jurisdiction (`DE:EUR`), game, player. The most specific one that sets a field wins, field by field; `null` means "no limit". Jurisdiction permission, offset, cooling-off and authorization time exist only in global and jurisdiction scopes, session times also per player, period limits not per game. Everything else of a jurisdiction can be loosened by a narrower scope, so what a licence demands goes into `floor` (global and jurisdiction only): it is applied after the merge as minimum or maximum, and the strictest of several counts *(added after review)*. The writer names the version it creates: a retry returns the stored version, two writers cannot both succeed. `effectiveFrom` must not be in the past. Rows are immutable, so parsed rules are cached by row id and a cache can never be stale; which rows apply is read from the database in every check.

**Serving flag.** It is in the database, so all instances follow it, and it starts as false: an installation without history must not evaluate limits against empty counters. `openForService` sets it after lag 0, no open dead letters, and a comparison of every player with the ledger, in every column that a limit uses (`returned` is recomputed from the counted entries). A rebuild clears it first. A generation number stops an `openForService` that began before a rebuild from ending it. The counters are read in the same statement as the flag, so a check sees either the flag cleared or the counters present.

**Retry-safety of every write.** Checks: by id, with a fingerprint. Limits: setting the present value again, or asking for the raise that is already pending, changes nothing and does not restart the period. Sessions: the active one is returned. Acknowledgement: idempotent. Configuration: by version.

## File structure

```
packages/contracts/src/rules.ts            rule names, RulesClient, check bodies and answers, limit kinds
packages/contracts/src/{errors,events}.ts  RULES_UNAVAILABLE; rules.limit_changed@1, player.kyc_level_set@1
packages/rules-client/src/index.ts         HttpRulesClient
services/rules/migrations/001_rules.sql
services/rules/src/periods.ts              day, week and month boundaries; buckets
services/rules/src/config.ts               schemas per scope, merge, ConfigStore
services/rules/src/evaluate.ts             the rules and their order (pure)
services/rules/src/sessions.ts             session arithmetic (pure) and storage
services/rules/src/checks.ts               the check transaction, expiry sweeper
services/rules/src/handlers.ts             event handlers for counters and eligibility
services/rules/src/limits.ts               limit changes, applier
services/rules/src/reconcile.ts            comparison with the ledger
services/rules/src/rebuild.ts              rebuildCounters, openForService
services/rules/src/runtime.ts              consumers, loops, freshness, stop
services/rules/src/service.ts, app.ts      composition, typed failures, HTTP
services/rules/scripts/rebuild-counters.ts
services/rules/test/                       world (real ledger, wallet, player), end to end, property, Kafka
services/wallet/src/{rules,wallet,app,testing}.ts
docs/runbooks/rules-operations.md
```

## Running the tests

```bash
export TEST_DATABASE_ADMIN_URL=postgres://postgres@localhost:5433/postgres
npx vitest run services/rules packages/rules-client services/wallet
KAFKA_BROKERS=localhost:9092 KAFKA_CONTROL=$PWD/infra/kafka/local-broker.sh npm run test:kafka
```

---

### Task 1: Contracts

**Files:** Create `packages/contracts/src/rules.ts`, `rules.test.ts`. Modify `errors.ts`, `events.ts`, `index.ts`, their tests; `services/player/src/player.ts` and its test; the ignore lists in `packages/consumer` tests (a new event on the `player` topic must be handled or ignored).

**Interfaces (produces):**
- `ErrorCode.RULES_UNAVAILABLE` → 503.
- `BET_RULES`, `DEPOSIT_RULES`: names in evaluation order. `LIMIT_KINDS = deposit | wager | loss`, `PERIOD_KINDS = day | week | month`.
- `RulesClient { checkBet(BetCheck): Promise<RulesVerdict>; checkDeposit(DepositCheck): Promise<RulesVerdict> }`.
- `CheckBetBody`, `CheckDepositBody` (strict); `CheckAnswerSchema { id, kind, verdict, rule, reason, configVersion, realityCheckDue, replayed }`, where a denial has a rule of its kind and an allowance has none.
- `rules.limit_changed@1` on topic `rules.limit`, keyed by player. `player.kyc_level_set@1` on topic `player`, emitted after `player.created` when a player is registered above level 0.

- [ ] **Step 1:** Failing tests: status table, valid and broken example of each event, unknown keys and contradictory answers refused, the player service emits the level.
- [ ] **Step 2:** Implement; tests and typecheck pass. Commit `feat(contracts): rules checks, limit events and RULES_UNAVAILABLE`.

### Task 2: Periods

**Files:** Create `services/rules/{package.json,src/periods.ts,src/periods.test.ts}`.

**Interfaces:** `periodStart(kind, at, offsetMinutes): Date`, `periodEnd(kind, at, offsetMinutes): Date`, `bucketStart(at): Date`, `BUCKET_MS`.

- [ ] **Step 1:** Failing table: one millisecond around midnight; Monday and Sunday; ISO weeks across years; ends of 28-, 29-, 30- and 31-day months; 29 February; offsets +330, -210, +840, -720. Property: `start <= at < end`, `end` is the start of the next period, boundaries are bucket boundaries.
- [ ] **Step 2:** Implement. Commit `feat(rules): period boundaries`.

### Task 3: Schema

**Files:** Create `services/rules/migrations/001_rules.sql`, `src/migrations.ts`, `src/schema.test.ts`.

- [ ] **Step 1:** Failing tests: update, delete and truncate refused on the four append-only tables; the verdict of an authorization cannot change; no second active session; the service starts closed.
- [ ] **Step 2:** Implement. Commit `feat(rules): schema with append-only audit tables`.

### Task 4: Configuration

**Files:** Create `src/config.ts`, `src/config.test.ts`.

**Interfaces:** `parseRules(scope, unknown)`, `mergeRules(layers): EffectiveRules`, `scopeKeysFor({ jurisdiction, currency, game, playerId })`, `ConfigStore.create(input, now)`, `ConfigStore.resolve(db, keys, now): { rules, version }`.

- [ ] **Step 1:** Failing tests: precedence of every pair of scopes; per-field merge with `null`; fields refused outside their scopes; incomplete global configuration; future version not active before and active from its instant; past date refused; retry, conflict and gap of versions; two concurrent writers; the version text names every layer.
- [ ] **Step 2:** Implement. Commit `feat(rules): layered, versioned configuration`.

### Task 5: Evaluation

**Files:** Create `src/evaluate.ts`, `src/evaluate.test.ts`.

**Interfaces:** `evaluateBet(facts): Outcome`, `evaluateDeposit(facts): Outcome`; `Outcome = { allowed: true } | { allowed: false; rule; reason }`.

- [ ] **Step 1:** Failing tests: each rule at, below and above its boundary; for every pair of rules the earlier one is reported; the smaller of player and operator limit counts; open authorizations count.
- [ ] **Step 2:** Implement. Commit `feat(rules): rule evaluation in a fixed order`.

### Task 6: Checks and authorizations

**Files:** Create `src/checks.ts`, `src/sessions.ts`, `src/errors.ts` and tests.

**Interfaces:** `Checks.checkBet(body)`, `Checks.checkDeposit(body)`, `Checks.sweepExpired(limit)`; `Sessions.start(playerId)`, `.acknowledge(id)`, `.end(id)`, `.current(playerId)`; `toRulesError(e)`.

- [ ] **Step 1:** Failing tests: verdict stored and replayed after the facts changed; different payload → `IDEMPOTENCY_CONFLICT`; the same id from two callers at once; **50 concurrent bets through two instances admit exactly N**; the same for deposits; expiry with and without a ledger entry and with the ledger away; re-opening on retry; unknown player, no configuration, not serving, stale data; database away, connection killed, connection frozen, silently aborted transaction; session limit, break, idle end, reality check.
- [ ] **Step 2:** Implement. Commit `feat(rules): idempotent bet and deposit checks with open authorizations`.

### Task 7: Counters and eligibility from events

**Files:** Create `src/handlers.ts`, `src/handlers.test.ts`.

**Interfaces:** `counterHandlers`, `eligibilityHandlers` (`Handlers` of `@gp/consumer`), `COUNTERS_GROUP`, `ELIGIBILITY_GROUP`.

- [ ] **Step 1:** Failing tests: every entry kind; refund in a later period; unknown stake; entry with two players; one ledger entry under two event ids; release of authorizations; late event of an expired one; stale status event; status before registration.
- [ ] **Step 2:** Implement. Commit `feat(rules): counters and eligibility from events`.

### Task 8: Limits

**Files:** Create `src/limits.ts`, `src/limits.test.ts`.

**Interfaces:** `Limits.set(input)`, `.get(playerId)`, `.cancelPending(input)`, `.applyDueLimitChanges()`.

- [ ] **Step 1:** Failing tests: state machine of lower, raise, remove, cancel, repeat, raise replaced by another raise; not before the period ends, from its end on; two appliers; operator maximum; history row and event for each change; a lowered limit binds the next bet.
- [ ] **Step 2:** Implement. Commit `feat(rules): player limits with cooling-off`.

### Task 9: Reconciliation, rebuild, runtime, HTTP

**Files:** Create `src/{reconcile,rebuild,runtime,service,app,index}.ts`, `scripts/rebuild-counters.ts` and tests.

**Interfaces:** `Reconciler.reconcilePlayer(playerId, currency, period)`, `rebuildCounters(deps)`, `openForService(deps)`, `RulesRuntime.start/stop/status`, `RulesService`, `buildRulesApp(service, opts)`.

- [ ] **Step 1:** Failing tests: drift found and not corrected; in-flight entries are not reported as drift; closed during a rebuild and opened only after reconciliation; a stopped loop does not start again; hooks that throw change nothing; strict bodies, 64 KiB, typed errors, `Retry-After`, `/ready`; no free text in logs.
- [ ] **Step 2:** Implement. Commits `feat(rules): reconciliation and counter rebuild`, `feat(rules): runtime and HTTP API`.

### Task 10: Client and wallet

**Files:** Create `packages/rules-client/`, `services/wallet/src/testing.ts`. Modify `services/wallet/src/{rules,wallet,app,index,testkit}.ts` and tests.

- [ ] **Step 1:** Failing tests. Client: refused connection, timeout, 4xx, 5xx, not JSON, oversized, wrong id or kind, contradictory answer → `RULES_UNAVAILABLE`; conflict and validation pass through. Wallet: deposit asks before posting and not on a replay; denial and outage leave no money movement; a malformed verdict is an outage; the allow-all stub is refused in production.
- [ ] **Step 2:** Implement. Commits `feat(rules-client): fail-closed HTTP client`, `feat(wallet): ask the rules service for bets and deposits`.

### Task 11: End to end and properties

**Files:** Create `services/rules/test/{world,e2e.test,property.test}.ts`, `rules.kafka.test.ts`, `crash-child.ts`.

- [ ] **Step 1:** Over HTTP with the real wallet, ledger and player service: deposit limit, loss limit, self-exclusion, cooling-off, session limit, rules down, same verdict on retry, a wallet that crashed after the verdict, duplicates, broker outage, restart. Property: at least 200 random histories, every period equal to the ledger. Kafka: `SIGKILL` of the consumer and the broker.
- [ ] **Step 2:** Commit `test(rules): end to end with ledger, wallet and player`.

### Task 12: Documentation and verification

- [ ] `docs/runbooks/rules-operations.md`, README, section 13 of the rules and RNG spec. Commit `docs: rules operations runbook`.
- [ ] At least 20 mutants; each survivor gets a test. New test files ten times, full suite three times and once with four busy loops, typecheck, Kafka suite, no leftovers. Report in `.superpowers/sdd/rules-report.md`.

## Self-review

- **Coverage of the brief:** layout (2, 9, 10), schema (3), configuration (4), bet check (5, 6), deposit check (5, 6), counters (7), limits (8), sessions (6), reconciliation and rebuild (9), wallet (10), operations (9, 12), tests (all, 11, 12).
- **Deviations from the brief:** 15-minute buckets instead of period rows; authorizations expire only after the ledger has been asked; a status event of an unknown player is stored instead of dead-lettered; an unknown player is an outage, not a verdict; `currency` scope within a jurisdiction; an additional player event for the KYC level; `game` is passed through the wallet, because game limits could not apply otherwise.
- **Not solved here:** events stuck in the player service's outbox are invisible to the rules service; limits across currencies; daylight saving; growth of the audit tables.

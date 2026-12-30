# Rules and RNG Services: Design Spec

Date: 2026-12-29
Status: Draft for review
Builds on: `2026-12-29-gaming-platform-design.md` (sections 7 and 8) and the implemented ledger, wallet and player services.

## 1. Purpose and scope

Add the two services every game depends on and that regulators scrutinise:

- **rules**: decides whether a bet is allowed (limits, responsible gaming, eligibility), keeps the counters those decisions need, and holds the layered, versioned configuration.
- **rng**: the only source of randomness for outcomes, with an auditable draw log, optional provably-fair commitments, and a `ResultProvider` interface.

Also in scope because rules is the first event consumer: a Kafka-compatible message broker in docker-compose and an outbox relay that publishes each service's outbox to it.

Out of scope: licence- and jurisdiction-specific values (they arrive later as configuration data), cloud key management (the seed source is an interface; the first implementation uses OS entropy), third-party RNG certification, the game engine, gateways, KYC providers.

## 2. Approach

Follows the pattern large platforms use: an event-driven limits service for the hot path, with the ledger as the authoritative record that counters are reconciled against. Counters are never the source of truth.

Decisions:

| Topic | Decision |
|---|---|
| Counters | Event-driven. Rules consumes ledger and player events from the broker and keeps counters per player and currency |
| Lag protection | The bet check counts confirmed counters plus open authorizations, so rapid bets cannot slip past a limit while events are in flight |
| Truth | A read-only ledger activity endpoint; a reconciliation job compares and alerts. It never auto-corrects |
| Broker | Redpanda (Kafka API) in docker-compose. Application code uses a small `Broker` interface so the cloud choice stays open |
| Failure mode | The wallet fails closed: if rules is unreachable, no bet is accepted |
| RNG seed | CSPRNG seeded from OS entropy behind a `SeedSource` interface; a KMS-backed source is added once the cloud is chosen |

## 3. Changes to existing services

1. **Ledger event payload.** `ledger.entry.posted` currently carries `{id, seq, kind, ref, currency, postings}`. Add `client`, `idempotencyKey` and `createdAt` (ISO). Counters key on the entry id; authorization release matches on `idempotencyKey` (`reserve:<betId>`).
2. **Ledger activity endpoint.** `GET /v1/players/:playerId/activity?currency=&from=&to=` returns, from postings only, per time window: total reserved (stakes), total paid out, number of entries, and the first and last entry times. Computed from `postings` (existing index `postings_account_idx` on `(account_id, currency)`) joined to `journal_entries` for the time bound; a `(currency, created_at)` index on `journal_entries` is added if the query plan needs it. Read-only, validated like the other ledger routes (currency, player id, ISO bounds, a maximum window).
3. **Wallet.** `BetCheck` gains `betId`. A new `HttpRulesClient` (in `packages/rules-client`) implements `RulesClient`: network failure, timeout, malformed response or any 5xx becomes `LEDGER_UNAVAILABLE`-style fail-closed refusal (`RULES_UNAVAILABLE` is added to the error codes, HTTP 503). A deny verdict becomes `RULE_VIOLATION` with the rule name, as today.
4. **Player events.** `player.status_changed` already carries status and `selfExcludedUntil`; rules consumes it to maintain a local eligibility view.

## 4. Message transport

- `packages/broker`: `Broker` interface (`publish`, `subscribe(group, topics, handler)`), a Kafka implementation over Redpanda, and an in-memory implementation for tests.
- `packages/outbox-relay`: a loop that calls `drain` with a `Publisher` backed by the broker, with backoff and metrics hooks. One relay per service database.
- Delivery is at-least-once. Consumers are idempotent: every consumed message is recorded by `(topic, message id)` in the consumer's own `processed_events` table in the same transaction as its effect.
- Topics: `ledger.entry.posted`, `player.status_changed`, `wallet.reservation.*` (consumed later by the engine). Messages are keyed by player or entry id to keep per-key ordering.

## 5. Rules service

### 5.1 Data model (own database)

- `rule_configs`: `id`, `scope` (`global`, `jurisdiction`, `currency`, `game`, `player`), `scope_key`, `rules` (jsonb, validated against a schema), `version`, `effective_from`, `created_by`, `created_at`. Append-only; a new version never edits an old one.
- `limit_requests`: pending raises of a limit with `apply_after` (cooling-off); lowering applies immediately.
- `player_counters`: per `(player_id, currency, period_kind, period_start)`: `wagered`, `paid_out`, `net_loss`, `deposited`, updated by events. Periods: day, week, month (UTC, boundaries configurable per jurisdiction later).
- `player_eligibility`: `status`, `self_excluded_until`, `kyc_level`, `jurisdiction`, updated from player events.
- `authorizations`: `bet_id` (unique), `player_id`, `currency`, `amount`, `config_version`, `verdict`, `expires_at`, `released_at`.
- `session_activity`: last-seen and start time per player session, for session limits and reality checks.
- `processed_events` (see section 4).

### 5.2 Bet check (hot path)

`POST /v1/checks/bet` with `{betId, playerId, currency, currencyKind, roundId, amount, game?}`.

1. Idempotent by `betId`: **a denial is final; an allow is valid only while its authorization is open, and every replay of an allow that is not yet posted re-checks all rules.** In detail, for an existing authorization:
   - Denied, now or at any replay: the denial is returned, for good.
   - Allowed and posted (its ledger event has been counted): the allow is returned; no money depends on it any more.
   - Allowed and open: all rules are evaluated again as of now, with its own amount counted once. If they pass, the allow stands and its time begins anew; if one fails, the answer is a denial. After `maxAuthorizationAgeMs` (30 minutes by default) an allowance is a new decision instead of the stored one.
   - Allowed and expired: the amount no longer counts, so everything is evaluated like a new bet. If allowed, the authorization is open again; if denied, that is final.
   - Each of these decisions adds an audit row (`decisions.attempt`). The authorization row keeps the first verdict.
2. Resolve effective config (most specific scope wins) as of now; record its version.
3. Evaluate rules in a fixed order; the first failing rule is returned with its name:
   `player_status` → `self_exclusion` → `jurisdiction_allowed` → `kyc_level` → `bet_min` / `bet_max` → `session_limit` → `wager_limit` → `loss_limit`.
4. Limit rules use `confirmed counters + open authorizations (not released, not expired) + this bet`.
5. On allow, insert the authorization in the same transaction as the evaluation (row lock per player and currency makes concurrent checks safe). On deny, store the deny verdict too.

An authorization is released when the matching `reserve:<betId>` ledger event is consumed, and expires after a TTL (default 5 minutes) so a bet that never reached the ledger stops counting. The TTL must exceed the longest time a ledger post can take: a post that is still in flight when the authorization expires can land without counting beforehand, which is the residual risk.

The wallet asks again whenever it is about to post: a retry of a `PENDING` bet first looks for its ledger entry, adopts it if it is there, and otherwise needs a new permission. A denial makes the bet `REJECTED`. Deposits follow the same rules.

### 5.3 Counters from events

- `ledger.entry.posted` with kind `reserve` adds the stake to `wagered` for its period and releases the authorization; kind `settle` adds payout and updates `net_loss`; kind `refund` or `expire` reverses the stake; kind `deposit` adds to `deposited`. All keyed by the ledger entry id; replays do nothing.
- The period is taken from the entry's `createdAt`, so late events land in the correct period.
- A malformed or unknown event goes to a dead-letter table with its payload and error and does not block the stream; an alert metric counts it.

### 5.4 Limits management

- `PUT /v1/players/:playerId/limits` sets a player limit. A lower value takes effect at once. A higher value creates a `limit_requests` row that applies after the configured cooling-off (default 24h, configurable). A player can always lower or remove a deposit/loss/wager exposure limit, never silently raise one.
- Operators create new `rule_configs` versions through `POST /v1/configs`; the service validates the schema and refuses a version whose `effective_from` is in the past.
- Authorization of who may call these endpoints belongs to the gateway plan; the service enforces the protective invariants regardless of caller.

### 5.5 Reconciliation

A job recomputes a player's counters for a period from the ledger activity endpoint and compares with `player_counters`. It writes a `reconciliation_findings` row on drift and emits a metric; it never edits counters. A separate `rebuild` command recomputes counters from the ledger for a player or everyone (used after an incident, run deliberately).

### 5.6 Reality checks and sessions

Session start and activity are recorded when a bet check is made. If the effective config has a reality-check interval and the interval has elapsed since the last acknowledgement, the check response carries `realityCheckDue: true` (allowed, but the client must show the message). Acknowledgement is `POST /v1/sessions/:id/reality-check`. A hard session time limit denies with rule `session_limit`.

## 6. RNG service

### 6.1 Generator

- `SeedSource` interface: `getSeed(): Uint8Array` (32 bytes). `OsEntropySeedSource` uses `crypto.randomBytes`. A KMS source is added when the cloud is known.
- `Drbg`: HMAC-DRBG (SHA-256) per NIST SP 800-90A, with reseed after a fixed number of requests or on demand. No use of `Math.random` anywhere (a lint rule enforces this across the repo).
- Draws: `int(min, max)` by rejection sampling (no modulo bias), `shuffle(n)` by Fisher–Yates, `pick(weights)` for weighted outcomes (wheel segments), `bytes(n)`. Games call by *purpose* strings; the service never sees bet data.

### 6.2 API and audit log

- `POST /v1/draws` with `{roundId, purpose, kind, params}` returns the values and a draw id. Idempotent per `(roundId, purpose, sequence)`: a retry returns the same values and never re-draws.
- Every draw is appended to `draw_log`: `seq`, `round_id`, `purpose`, `request`, `result`, `prev_hash`, `hash` (hash-chained like the ledger), `created_at`. The seed and DRBG state are never logged; the log stores a commitment (hash) to each reseed event.
- The table is append-only (triggers refuse update, delete and truncate); an `audit` function re-verifies the chain and the idempotent replay table, anchored to a head row, in one snapshot.

### 6.3 Provably fair mode

> Refined during implementation: section 11 has the exact lifecycle (the client seed is supplied after the commitment) and the message encoding.

Per game, optional. Before a round: `commit(roundId)` creates a server seed, stores it encrypted with only its SHA-256 commitment published. After the round: `reveal(roundId)` publishes the seed. Draws in this mode are `HMAC(serverSeed, clientSeed || roundId || nonce)` mapped with the same unbiased methods, so a player can verify them. A round cannot be revealed before it is closed.

### 6.4 ResultProvider

`ResultProvider.getOutcome(round)` has `VirtualProvider` (uses the RNG) now and a `LiveStudioProvider` stub that throws "not configured". Everything downstream (settlement, history) is identical for both. The interface lives in `packages/contracts` so the game engine can depend on it.

### 6.5 Statistical and simulation tests

A reusable harness runs chi-square uniformity, runs (serial correlation) and shuffle-position tests over large samples with fixed seeds in CI, and a simulation helper computes long-run RTP for a game math model. These support later third-party certification; they do not replace it.

## 7. Error handling

- New error codes: `RULES_UNAVAILABLE` (503), `RNG_UNAVAILABLE` (503). Existing `RULE_VIOLATION` (403) carries `detail.rule` and `detail.configVersion`.
- Fail closed everywhere: rules unreachable or timing out → bet refused; RNG unreachable → round not started (no fallback randomness).
- The relay and consumers log structured errors; poison messages are dead-lettered, never retried forever.

## 8. Testing

- Unit tests for rule evaluation (table-driven, every rule and every ordering), config resolution (scope precedence, versions, effective dates), period boundaries (UTC edges), the limit-raise cooling-off, the DRBG against NIST test vectors, rejection sampling and shuffle bias.
- Property tests: counters from replayed event streams equal counters from the ledger activity query; duplicate and reordered events leave counters unchanged.
- Integration tests with a real Postgres, the in-memory broker, and the real ledger and wallet: end-to-end bet → check → reserve → event → counter, including a burst of concurrent bets against a loss limit (no over-limit bet is admitted), rules down → wallet refuses, a retried check follows 5.2: denials are final, allowances are re-checked.
- Failure injection: consumer crash after effect but before ack (idempotent redelivery), broker down (outbox accumulates, then drains), relay restarts.
- One Redpanda smoke test (skipped when the broker is not running) proving the Kafka adapter against the real broker.

## 9. Build order

1. Ledger event payload and activity endpoint; `BetCheck.betId`.
2. `broker` and `outbox-relay` packages; Redpanda in docker-compose.
3. Rules service: schema, config resolution, bet check, counters consumer, limits, sessions, reconciliation.
4. `rules-client` and wallet integration (replace the allow-all stub in composition).
5. RNG service: DRBG, draws, log and audit, provably-fair mode, `ResultProvider`, statistical harness.

## 10. Deferred until provided

Jurisdiction rule values and reporting formats, certification body requirements, KMS and cloud broker choice, actor authentication and authorisation for configuration and limit endpoints.

## 11. Refinements made while implementing the RNG service

Recorded in `docs/superpowers/plans/2026-12-29-rng-service.md` (status banner) and verified in `docs/validation/rng-validation-report.md`:

- The fair-draw message is an injective, versioned encoding (`gp-rng-fair-v1`); the public protocol is `docs/fairness/provably-fair-v1.md`.
- Lifecycle of a provably-fair round (corrects and completes 6.3): `commit(roundId)` creates and seals the server seed and returns only its commitment → the commitment is shown to the player → `setClientSeed(roundId, clientSeed)` stores the player's seed, once → fair draws → `close(roundId)` → `reveal(roundId)`. The server is bound to its seed before the client seed exists, so it cannot search for a favourable one; the client seed is final before the first draw. Fair draws are refused until it is set. `reveal` returns a null client seed for a round that never had one (and so no fair draws).
- The engine health-checks every seed and fails closed; a retryable failure to record a reseed commitment puts the generator into a `pendingRecord` state (no output until the same event is recorded) instead of failing for good; permanent failures (seed source, health check, seed reuse) still latch.
- Reseed commitments go through a dedicated pool, are hash-chained with a stored head, and carry a random event id; draws reference the reseed event they were drawn under.
- `rounds` is immutable in the database (frozen columns, a client seed that is set once while the round is open, forward-only state transitions); fair draws take the round row `for share`, so none can be logged after close or reveal; round commitment and client seed are bound into the draw hash.
- Every infrastructure failure maps to `RNG_UNAVAILABLE` with `detail.retryable`; HTTP answers 503 with `Retry-After` when retryable.
- The client validates every returned value and mode against the requested spec.
- Validation evidence: NIST CAVP HMAC_DRBG vectors as distributed by the `hmac-drbg` npm package (MIT), exhaustive uniformity proofs for the sampler, a NIST SP 800-22 battery (8 of the 15 tests) validated against published examples, and runs of `dieharder`, `ent` and `rngtest` on engine output. The battery detects gross defects, not small deviations (report, section 3.4). This is engineering evidence, not certification.
- Not implemented, next plan: protection against someone who can write to the database. Today a holder of the service role's own `INSERT`/`UPDATE` rights can append a correctly hashed standard draw that has not been made yet; the service then returns it and the audit is clean (`docs/runbooks/rng-operations.md`, "What a database writer can and cannot do"). Planned: a keyed MAC per log entry, with a key held outside the database, checked on replay and in the audit; and publication of round commitments and head hashes to an external append-only store.
- Not implemented: the service does not enforce contiguous `drawSeq` per purpose or a registered draw plan, so after the client seed is set an operator can evaluate other `purpose`/`drawSeq`/spec labels and present the favourable one; the game rules must fix them in advance (`docs/fairness/provably-fair-v1.md`, section 6). Planned: register the draw plan at commit time, or return the round's complete draw list at reveal and have the verifier check it.
- Not implemented (deferred): KMS-backed seed sources, third-party certification, the other 7 SP 800-22 tests, SP 800-90B assessment of the operating-system entropy source.

## 12. Refinements made while implementing the transport

Recorded in `docs/superpowers/plans/2026-12-29-transport-prerequisites.md`; operations in `docs/runbooks/transport-operations.md`. These refine sections 3 and 4:

- One topic per aggregate (`ledger.entry`, `wallet.reservation`, `player`) instead of one per event type, because Kafka keeps order only within a topic.
- Event ids are `<producer>:<outbox id>`, and consumers de-duplicate on `(consumer, event id)` with a fingerprint of the content, so a reused id is noticed instead of being skipped.
- Ledger events carry `playerId` and are keyed by it when exactly one player is involved, otherwise by the entry id. Wallet and player events are keyed by the player.
- The activity endpoint also returns refunds, deposits and counts by kind. The index on `(currency, created_at)` was needed and added.
- Consumers dead-letter faulty events but never because of an outage: then the partition waits.

## 13. Refinements made while implementing the rules service

Recorded with their reasons in `docs/superpowers/plans/2026-12-29-rules-service.md`; operations in `docs/runbooks/rules-operations.md`. These refine sections 3 and 5:

- Deposits are checked like bets (`POST /v1/checks/deposit`), before the wallet posts them.
- Counters are kept in 15-minute buckets instead of one row per period, so that they do not depend on the jurisdiction's offset or on the order between topics.
- A returned stake is taken off the period of the stake. For the comparison with the ledger, refunds are counted by their own time as well.
- An authorization expires only when the ledger confirms after the time-out that nothing was posted. A stopped relay or consumer can therefore not release stakes that are not counted yet.
- Checks are refused while the consumer of player events is behind for more than a minute, and for a player with an event in the dead letters.
- A new or rebuilt installation refuses checks until its counters have been compared with the ledger.
- Replayed allowances are re-checked (5.2, corrected after review: the first version returned every stored verdict unchanged, which let recorded permissions pass limits and self-exclusions).
- The most specific scope wins, which can loosen what a jurisdiction prescribes. `floor` in global and jurisdiction configurations is applied after the merge and cannot be loosened by narrower scopes.
- The net loss of a period is `max(0, stakes - returned stakes - payouts)`.
- A pending raise is a row of `pending_limit_changes`; `limit_changes` is the append-only history.
- Play time continues across sessions unless there was a real break.
- `scope_key` of a currency can name a jurisdiction (`DE:EUR`). Fields that must not be loosened by narrower scopes can only be set in wide ones.
- The KYC level reaches the service by a new event, `player.kyc_level_set`, for level 0 too. Until it has arrived the level is unknown, which is no denial.
- All times are those of the database, not of an instance.

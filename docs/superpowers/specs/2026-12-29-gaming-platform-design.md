# Multiplayer Gaming Platform: Design Spec

Date: 2026-12-29
Status: Draft for review

## 1. Purpose and scope

A multiplayer gaming platform hosting ten games, built on industry-standard iGaming architecture (PAM, wallet, ledger, RGS). Licence, jurisdiction and cloud details are deliberately deferred; the design keeps them behind configuration and interfaces.

### Games (in build order)
1. Roulette (reference game)
2. Baccarat
3. Blackjack
4. Craps
5. Crazy Time
6. Monopoly Live
7. Bingo
8. Multiplayer Slot Tournaments
9. Texas Hold'em Poker
10. Teen Patti

### Decisions made
| Topic | Decision |
|---|---|
| Money model | Multi-currency. Each currency has a `kind`: `real`, `sweeps`, `virtual`. Behaviour is config-driven |
| Language | TypeScript / Node, monorepo |
| Datastore | PostgreSQL, append-only hash-chained ledger |
| Dealing | Virtual dealer with server-side RNG, behind a `ResultProvider` interface (live studio feed pluggable later) |
| Client | Responsive web app, WebSockets for realtime |
| Architecture | Microservices from day one, under the consistency rules in section 3 |
| Cloud / licence | Not yet chosen. Stay cloud-neutral (docker-compose locally) |

### Out of scope for the first cycles
Cashier/PSP, KYC/AML providers, bonus and jackpot engines, back-office UI and regulatory reporting are defined as interfaces and event schemas only. Native mobile apps are out of scope. Third-party RNG and game certification is a later licence step.

## 2. Repository layout

```
/services   ledger, wallet, player, rules, rng, game-engine, tables-gateway, api-gateway
/packages   contracts, money, idempotency, outbox, testing
/games      one module per game, loaded by game-engine
/infra      docker-compose (Postgres, Kafka-compatible broker), later cloud config
/docs       specs, plans, rule and RTP documents
```

## 3. Cross-cutting rules

1. The `ledger` service is the only writer of ledger tables.
2. Every money call carries an idempotency key; replays return the original result.
3. Reserve, settle and refund form a state machine, with a reaper that recovers stuck reservations.
4. Each service uses the transactional outbox pattern for events.
5. Each service owns its own schema or database; no cross-service joins.
6. Service boundaries are typed contracts in `packages/contracts`.
7. Money is `bigint` minor units plus a currency code. No floating point anywhere.
8. Randomness comes only from the RNG service; a lint rule bans `Math.random`.
9. The money path fails closed: if wallet, rules or ledger is unreachable, bets are refused.

## 4. Service map (industry mapping)

| Industry component | Service | Notes |
|---|---|---|
| PAM: accounts, sessions, KYC state | `player` | System of record for the player |
| Seamless wallet | `wallet` | Games never hold funds; they call reserve, settle, refund per round |
| Ledger | `ledger` | Immutable double-entry book of record |
| Responsible gaming and limits | `rules` | Enforced before any bet is accepted |
| RNG | `rng` | Only source of randomness |
| RGS | `game-engine` | Round lifecycle, game plug-ins, history and replay |
| Realtime gateway | `tables-gateway` | WebSockets, lobbies, seats, chat |
| API gateway | `api-gateway` | Auth, REST, rate limiting |

## 5. Ledger service

- Double-entry and append-only. A `journal_entry` has two or more `postings` (account, currency, signed amount). Postings sum to zero per currency, enforced in the service and by a database constraint trigger.
- The database role has no `UPDATE` or `DELETE` on ledger tables.
- Hash chain: each entry stores `prev_hash` and `hash` (SHA-256 over contents plus previous hash), per partition. A verifier job detects tampering.
- Chart of accounts, per currency:
  - `player:{id}:cash`, `player:{id}:bonus`, `player:{id}:reserved`
  - `house:wagers`, `house:payouts`, `house:rake`
  - `house:jackpot:{id}`, `house:bonus_liability`
  - `pot:{round_id}`
  - `external:deposits`, `external:withdrawals`
- Idempotency key is unique per `(client, key)`.
- Balances are derived. The `balances` table is a rebuildable cache (audited against postings). Reconciliation and audit exist as functions; schedulers are a later plan.
- A scheduled reconciliation job compares wallet balances with ledger postings per currency and alerts on any mismatch. It never auto-corrects.

## 6. Wallet service

Operations, all idempotent and tied to `round_id`:

| Operation | Effect |
|---|---|
| `reserve(player, currency, amount, round_id)` | Moves funds `cash` to `reserved`. Refused if rules reject the bet or funds are short |
| `settle(round_id, outcome)` | Releases `reserved` to `house:wagers` and credits any win from `house:payouts` in one balanced entry |
| `refund(round_id)` | Returns `reserved` to `cash` for voided or failed rounds |
| `transfer(...)` | Tournaments and pots, e.g. poker rake |

Reservation state machine: `RESERVED -> SETTLED | REFUNDED | EXPIRED` (the implemented machine has extra internal states and an unconfirmed-recovery path; see section 14). The reaper refunds reservations whose rounds never settle after a timeout and logs each one.

Currency `kind` controls whether cash-out is allowed, which limits apply and whether the `bonus` sub-account is used. The ledger treats all currencies identically and never mixes currencies in one balance check.

Pots (poker, Teen Patti): stakes are reserved into `pot:{round_id}`. Settle pays winners and moves rake to `house:rake` in one balanced entry.

## 7. Rules service

- Pre-bet check: `rules.check(player, currency, game, amount)` is called inside `reserve`. A refusal names the failing rule.
- Config layers, most specific wins: global, jurisdiction, currency, game, player. Config is versioned and effective-dated; each decision records the config version.
- Rule types: bet limits (min, max, round exposure); responsible gaming (deposit, loss and wager limits per day, week and month; session limits; reality checks; cool-off; self-exclusion); eligibility (KYC level, age, jurisdiction allow-list, cash-out only where `cashout: true`); player status (blocked, suspended, under review).
- Lowering a limit takes effect immediately; raising one takes effect after a cooling-off delay.
- Counters are built from ledger events so they cannot drift from the books.

## 8. RNG service

- CSPRNG (HMAC-DRBG or ChaCha20) seeded from OS entropy. All draws come from it.
- Unbiased: rejection sampling for ranges, Fisher-Yates for shuffles. Games request draws by purpose.
- Every draw is logged with `round_id`, purpose, result and sequence number, in an append-only hash-chained log. The seed is never logged, only a commitment to it.
- Outcome generation never sees bet data.
- Optional provably-fair mode per game: server-seed hash committed before the round, seed revealed after.
- `ResultProvider.getOutcome(round)` has `VirtualProvider` (RNG) now and a `LiveStudioProvider` stub for later. Everything downstream is identical.
- Statistical suites (chi-square and similar) and long-run RTP simulation run in CI. These support, but do not replace, third-party certification.

## 9. Game engine (RGS)

Round lifecycle for every game: `CREATED -> BETTING_OPEN -> BETTING_CLOSED -> RESOLVING -> SETTLING -> COMPLETED`, or `VOIDED` from any state before `SETTLING`. Each round has `round_id`, game version, config snapshot and an event log. Each stake is a `bet` with a `bet_id` tied to a wallet reservation. State is persisted after every transition so crashes resume or void cleanly.

Game plug-in interface (pure, deterministic):

```
GameModule {
  id, version, schemaHash
  validateBet(bet, roundState, config) -> ok | reason
  resolve(roundState, rngDraws) -> outcome
  payout(bet, outcome, config) -> amount
  playerView(roundState, playerId) -> visible state
}
```

Games never touch the wallet, the database or the RNG directly.

| Model | Games | Behaviour |
|---|---|---|
| Shared-round, house-banked | Roulette, Baccarat, Craps, Crazy Time, Monopoly Live | Timed betting window, one shared outcome settles all players |
| Seat-based vs dealer | Blackjack | Per-seat decisions against a house-played dealer, turn timers |
| Player-vs-player pot | Texas Hold'em, Teen Patti | Betting rounds, side pots, rake, fold and timeout rules |
| Pooled prize / tournament | Bingo, Slot Tournaments | Ticket purchase, shared draw or per-player spins, leaderboard, prize pool distribution |

Controls:
- Game version and `schemaHash` are stored with every round, so past rounds can be replayed on the exact logic they ran on, and certified builds can be pinned per jurisdiction.
- Paytables, RTP and bet ranges are data, validated at startup. An RTP simulator checks each configuration against its stated theoretical RTP before deployment.
- Round history plus the RNG draw log reconstruct any round for disputes and audits.
- Sessions tie player, game and device, and handle reconnect, resumption and idle timeout.
- Disconnect policy per game (e.g. auto-stand in Blackjack, auto-fold in poker). A voided round refunds in full.
- One engine actor owns each round or table; state is persisted so instances can fail over.

## 10. Gateways and client

API gateway: JWT access tokens with rotating refresh tokens and session binding, rate limiting, request validation against contracts, idempotency enforcement on money endpoints. Player-facing money endpoints are read-only; bets and settlements flow through the tables gateway into the engine.

Tables gateway: authenticated WebSocket per session, channel subscriptions per table or round. Server-authoritative: clients send intents, the server decides. Envelope `{ type, seq, roundId, ts, payload }` with per-channel `seq`; reconnect sends last `seq` and receives a replay or snapshot. Each player receives only their `playerView`. The server clock is authoritative; late bets are rejected. Gateways are stateless with broker fan-out and sticky routing to table owners. Chat is rate-limited, filtered, moderated and stored for audit.

Web client: responsive TypeScript app rendering server state only. First deliverable is lobby, wallet view and a Roulette table. Responsible-gaming tools (limits, reality check, self-exclusion) are visible from the start, with accessibility basics.

## 11. Errors, testing, observability

Errors are typed codes from the contracts package with a user-safe message and internal detail. The money path fails closed. Retries are safe via idempotency keys. Timeouts trigger per-game refund-or-resume policies. Circuit breakers and health checks protect each service; the reaper and reconciliation jobs alert on anything unresolved.

Testing:
- Unit tests for `money`, ledger invariants and each game module.
- Property tests: postings sum to zero per currency, balances never go negative, idempotent replays are identical.
- Contract tests between services and integration tests against Postgres and the broker in docker-compose.
- Failure injection: kill services mid-round and verify refund, resume and reconciliation.
- Statistical and RTP simulation in CI.
- Load tests on the tables gateway.

Observability: structured logs carrying `round_id` and `player_id`, metrics and traces across services, and an immutable audit trail of admin actions.

## 12. Build order

1. Foundations: monorepo, `money`, `contracts`, `idempotency`, `outbox`, docker-compose
2. `ledger`, `wallet`, `player`
3. `rules`, `rng`
4. `game-engine` framework with `ResultProvider`, and Roulette as reference game
5. `api-gateway`, `tables-gateway`, thin web client
6. Remaining games: Baccarat, Blackjack, Craps, Crazy Time, Monopoly Live, Bingo, Slot Tournaments, Texas Hold'em, Teen Patti
7. Tournaments and leaderboards, bonus and jackpot engines, cashier and KYC integrations, back-office and regulatory reporting

Each step gets its own plan and implementation cycle. The first plan covers steps 1 and 2.

## 13. Deferred until provided

Licence and jurisdiction (rule values, certification bodies, reporting formats), cloud provider (managed Postgres, broker, deployment, secrets, KMS for RNG seeds), KYC/AML and payment providers.

## 14. Refinements made while planning the financial core

Recorded in `docs/superpowers/plans/2026-12-29-foundations-ledger-wallet-player.md`:

- Ledger entries are single-currency and each currency has its own hash chain. Mixed-currency entries are refused by the service and by a database trigger.
- Reservations have two internal states in addition to those in section 6: `PENDING` (created, ledger write not yet confirmed) and `REJECTED` (insufficient funds). They make a crash between wallet and ledger recoverable without losing or duplicating money.
- The first plan builds deposit, reserve, settle and refund. `transfer` (pots and rake) comes with the poker plan and withdrawals with the cashier plan.
- The message broker is added with the first consumer; until then the outbox publishes through a `Publisher` interface.
- Service-to-service authentication is not part of the first plan; services are internal-network only until the cloud details are known.
- Each bet is closed in the ledger under one key, `close:<betId>`, whose `kind` is `settle`, `refund` or `expire`. The ledger fingerprints the kind and postings, so a second, different closing operation is rejected with `IDEMPOTENCY_CONFLICT`; the wallet then adopts the state the ledger recorded. This makes a lost response after an applied close recoverable without double movement.
- A reservation whose ledger post never confirmed is given up as `EXPIRED` or `REJECTED` but stays in a recovery queue (`reserve_unconfirmed_until`) so a late-landing reserve is detected and returned. `wallet.reservation.expired` can therefore be emitted twice for one bet (`stakeReturned` false, then true); consumers must be idempotent per bet.
- The round engine must settle or refund a bet before its reservation TTL; an expired reservation is returned to cash and can no longer be settled.
- Self-exclusion has a `self_excluded_until` marker with a configurable minimum period. The marker, not the status, governs: no move to `active` is possible before it passes, and moves to `blocked` or `suspended` keep it. Authorisation of who may change status belongs to the gateway/rules plan.
- Internal calls are authenticated with signed service tokens and a list of routes per caller since the gateway plan; the network still needs TLS.

## 15. Refinements made while building the game engine

Recorded in `docs/superpowers/plans/2026-12-29-game-engine.md`; they replace the wording of section 9 where they differ:

- The service is `services/rgs`; games are packages (`packages/game-<name>`) on `packages/game-sdk`, not a `/games` directory.
- Round states: `OPEN -> LOCKED -> DRAWING -> RESOLVED -> SETTLING -> SETTLED`, or `VOIDED` while no draw is stored. A round whose result exists is never voided.
- `resolve` returns the payouts together with the outcome, and a game declares its draws (`plan`), its worst case (`maxExposure`) and its exact theoretical RTP (`rtpModel`). `payout` and `playerView` are not separate functions; `playerView` comes with the first game that has hidden information. The version of the game takes the place of `schemaHash`.
- There is no actor that owns a round. The state is in the database, workers claim due rounds for a limited time, and row locks and unique keys keep them correct when two work on the same one.
- A bet is stored before the wallet is asked and accepted after it has reserved the stake. The rules are asked by the wallet.

## 16. Refinements made while building gateway, cashier, back office and web

Recorded in `docs/superpowers/plans/2026-12-29-gateway-cashier-backoffice-web.md`; they replace the wording of section 10 where they differ:

- One service, `services/gateway`, does the work of `api-gateway` and `tables-gateway`. Players place bets over HTTP, not over the socket: a request with a key can be repeated safely. The socket only tells.
- Channels are numbered per channel in the database of the gateway, and every instance sends from there. No sticky routing is needed.
- `services/cashier` takes deposits through a `PaymentProvider`. Only a sandbox exists. Withdrawals are not built.
- `services/backoffice` is a realm of its own: operators, roles as data, requests that a second person approves, a hash-chained audit trail. Manual credits and debits are ledger entries of the kind `adjustment` against `house:adjustments`, and count towards no limit.
- Chat is not built.

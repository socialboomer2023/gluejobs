# gluejobs

A gaming platform with European Roulette, Blackjack, Baccarat and a money wheel: accounts, wallet, ledger, limits, random numbers, game engine, cashier, back office and web pages. Under development; money in it is worth nothing.

## Run it locally

You need Node.js 22 and either Docker or PostgreSQL 16.

```
npm install
npm run dev:up
```

Then open http://localhost:5173/ as a player and http://localhost:5173/admin/ as an operator. Passwords are random and in `.gp-dev/dev-credentials.txt` in your user folder. `npm run dev:smoke` in a second terminal checks that everything works, Ctrl+C stops it.

- **[On Windows, step by step](docs/guides/local-windows.md)**: installation, test cards, creating an admin, adding money to a player, troubleshooting
- [On Linux and macOS](docs/guides/local-linux-mac.md)

## Layout

Monorepo of small services; see `docs/superpowers/specs/` for the design and `docs/superpowers/plans/` for implementation plans.

Services:

- `ledger` (append-only hash-chained double-entry book of record, internal HTTP API)
- `wallet` (seamless wallet: deposit, reserve, settle, refund, reaper, reconciliation; one `close:<betId>` ledger key per bet)
- `player` (accounts, audited status changes, self-exclusion cool-off marker)
- `rules` (permission for every bet and deposit: player status, self-exclusion, jurisdiction, KYC, limits, sessions; versioned configuration, append-only audit trail; internal HTTP API)
- `rgs` (game engine: rounds, bets, draws, results, settlement, round history and verification; games are pure plug-ins of `packages/game-sdk`; internal HTTP API)
- `cashier` (deposits by card as a state machine that survives crashes; only a sandbox provider with test cards)
- `gateway` (the only API for players: accounts, sessions, live connection)
- `backoffice` (operators, roles, manual credits and debits that take two people, audit trail)
- `rng` (random number generation: HMAC-DRBG, unbiased draws, hash-chained draw log, provably-fair rounds; internal HTTP API)

Shared packages for events: `contracts` (versioned event schemas), `outbox`, `outbox-relay`, `broker` (Kafka and in-memory), `consumer`; see [Event transport](#event-transport).

Design: docs/superpowers/specs/2026-12-29-gaming-platform-design.md; plan: docs/superpowers/plans/2026-12-29-foundations-ledger-wallet-player.md

`apps/web` holds the player site and the admin console, `tools/dev-stack` starts everything on one machine. Runbooks: [gateway](docs/runbooks/gateway-operations.md), [cashier](docs/runbooks/cashier-operations.md), [back office](docs/runbooks/backoffice-operations.md); plan: `docs/superpowers/plans/2026-12-29-gateway-cashier-backoffice-web.md`.

## Security status

Players reach only `gateway`, operators only `backoffice`. All other services answer only to each other: every call carries a token signed by the calling service, and each service has a list of who may use which route. Nobody independent has reviewed any of this, and nothing is certified.

## Before production

- **Payments:** a real provider with its own form for cards, chargebacks, comparison of its lists with the ledger, withdrawals. Today production takes no deposits at all.
- **Players:** checks of identity, age, address and sanctions; e-mail verification and password reset; location; a second factor.
- **Money wheel:** its public name, a lawyer's look at name, drawings and mechanics, or a licence. `Crazy Time (demo)` is a working title and the name of somebody else's product.
- **Licence:** jurisdictions, limits, RTP bounds, exclusion periods, tax and reports. Everything in the repository is a placeholder.
- **Network:** TLS in front, TLS or a mesh between the services, a WAF and protection against denial of service. Rate limits hold per instance.
- **Secrets:** a manager for them, and changing keys without interruption (today a service has one key at a time).
- **Databases:** a restricted role per service, backups that have been restored once, an archive.
- **Evidence:** the heads of the hash chains in a store that nobody here can change.
- **Operation:** a collector for the metrics that every service has, alarms, tracing, load tests, containers and deployment. The web pages need a server that sends the security headers of the build.
- **Independent eyes:** a security review, a penetration test, the regulator's laboratory for games and random numbers.

## Changes to shared packages made with the RNG service

These also apply to `ledger`, `wallet` and `player`:

- `HEAD` on a `GET` route answers a typed 404 instead of running the handler.
- A path parameter of more than 200 characters answers a typed 414 (the limit was Fastify's default of 100).
- Malformed URLs (bad percent-encoding) answer a typed 400.
- A 503 with `detail.retryable: true` carries `Retry-After: 1`.
- A `PlatformError` with a 5xx status is logged at level `error`, with the message of its cause, when the app has a logger.
- A validation error lists at most 20 issues; `detail.truncated` and `detail.issueCount` say when there were more.
- Pooled database connections use TCP keepalive.
- `app.close()` cuts connections that are still open after 20 seconds (`closeGraceMs` of `createApp`; 0: no limit), in all services. A client connection that never sends a request otherwise holds up a shutdown for a minute or more. Connections of clients that keep them open are closed as soon as the request in hand is answered.

The body limit of 64 KiB and empty JSON bodies apply to `rng`, `rules` and `rgs` only; the others keep Fastify's 1 MiB and refuse an empty JSON body.

## Known follow-ups

- Cancel path for `PENDING` bets (`refundRound` skips them).
- Player id case normalisation, and a wallet check that the player exists.
- Schedulers for the reconciliation of the rules service and for the audits. The entry points run the relays, the consumers, and the reaper and reconciliation of the wallet.
- Transport: a scheduler for pruning `outbox` and `processed_events` (statements in the runbook); publishing in batches if one event per round trip becomes the limit.
- `settleRound`: detect duplicate and omitted bets.
- Reaper: verify the contents of the reserve entry it finds, not only that it exists.
- Restricted database role for each service.
- **Upgrade to zod 4.6.6 or later** ([GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5), the one advisory that `npm audit` still reports): validating an array far above its limit costs memory and time. It is a runtime dependency and the upgrade is a major one for every service, so it is a task of its own. Until then: the services that people outside can reach (gateway, back office), and rules, game engine, cashier and RNG, take bodies of at most 64 KiB, with which the independent review measured 62 ms for the worst request; the known places have a length check of their own before the validation. Ledger, wallet and player service take up to 1 MiB, from our own services only.
- Pagination for reconciliation and audit, and an external anchor for the ledger chain heads.
- Self-exclusion limits per jurisdiction: `minSelfExclusionMs` (24 hours) and `maxSelfExclusionMs` (100 years) are one setting for all players.
- RNG (next plan): a keyed MAC for every draw and reseed log entry, with a key held outside the database, checked on replay and in the audit; publication of round commitments and chain heads to an external append-only store.
- RNG: rotation of the seal key, with a key id stored with each round.
- RNG: a script or migration that creates the restricted database role of the service (rights listed in its runbook), and separate roles for operators and auditors.
- RNG: include the state changes of a round (client seed, close, reveal) in a hash chain.
- RNG: the service does not enforce contiguous `drawSeq` or a registered draw plan (`docs/fairness/provably-fair-v1.md`, section 6). The game engine registers its plan in its own database before the client seed exists, and its verifier compares the plan with the complete list of logged draws; the RNG service itself still accepts any label.
- Game engine: a manual credit for a winning bet whose reservation expired; jackpots; games with several decisions per round; exposure limits across tables; publication of round hashes to an external store.
- RNG: record when the client seed was set (`client_seed_at`, done) and put round state changes in a hash chain (listed above), so the order commit → client seed is not only a recorded time.
- RNG: the 7 remaining SP 800-22 tests; compare the published example values in the validation report, which are from memory, with the NIST PDF.
- Rules: notice events that are stuck in the outbox of the player service, so that a self-exclusion cannot wait there unnoticed; until then the alert on the relay lag matters ([runbook](docs/runbooks/rules-operations.md#self-exclusion)).
- Rules: a bound on how long a wallet may hold a permission before it posts, so that a wallet that stands still between answer and post cannot use an old one.
- Rules: archiving of `authorizations`, `decisions` and `applied_entries`; a hash chain over the audit trail.
- Player: an operation to change the KYC level after registration, which must emit `player.kyc_level_set`.
- Wallet `deposit`/`reserve`: a `CURRENCY_INACTIVE` answer to a retry after an earlier ambiguous `LEDGER_UNAVAILABLE` is not final (the first attempt may still land); retry with the same key/ids once the currency is active, or query the ledger entry.

Licences: `qrcode-terminal` 0.12.0, the only package that the back office brings for its command line, is under the Apache License 2.0 according to its own `package.json` and `LICENSE`; the QR code generator in it names the MIT licence.

## Running the tests

```bash
npm install
npm run db:up        # PostgreSQL 16 in docker, or set TEST_DATABASE_ADMIN_URL to an existing server
npm test             # all tests; each test file creates and drops its own database
npm run test:slow    # statistical battery of the rng service, about 15 minutes; green for the default seeds, finds gross defects only (see its validation report)
npm run typecheck
npm run test:e2e     # both web sites in a browser; the first time: npx playwright install chromium
KAFKA_BROKERS=localhost:9092 npm run test:kafka   # transport against a real broker, see infra/kafka/README.md
```

Without Docker, point `TEST_DATABASE_ADMIN_URL` at any PostgreSQL 16 server whose user can create databases, for example `TEST_DATABASE_ADMIN_URL=postgres://postgres@localhost:5433/postgres npm test`.

## Event transport

Services write events to an outbox in the same transaction as the state change. A relay per database publishes them in order to a Kafka-compatible broker, and delivery to consumers is at-least-once. A consumer applies each event exactly once in effect, whatever crashes in between, but only for what its handler writes through the transaction it is given (`tx`): calls to other services and writes through other connections can repeat. An event that ends in `dead_letters` has no effect until it is replayed. The ledger stays the source of truth: `GET /v1/players/:playerId/activity` answers from the postings what a consumer's counters must add up to.

- Plan and design decisions: `docs/superpowers/plans/2026-12-29-transport-prerequisites.md`
- [Operations](docs/runbooks/transport-operations.md): event contracts, versioning, alerts, dead letters, replay, ordering limits
- [Broker setup](infra/kafka/README.md)
- [Decision: Kafka client](docs/decisions/0001-kafka-client.md)

## Rules service

`rules` decides whether a bet or a deposit is allowed. The wallet asks it before every new bet and deposit, through `packages/rules-client`, and refuses when there is no valid answer (`RULES_UNAVAILABLE`, 503). A denial is final for its bet or deposit id. An allowance is valid only while its authorization is open; until the money has moved, a repeated request is checked again against all rules. Limits per day, week and month are checked against counters built from ledger events plus the amounts still on their way, serialised per player and currency, so concurrent bets cannot exceed them together. The exception is a post to the ledger that hangs for longer than the authorization time-out (5 minutes by default): its amount has stopped counting when it lands ([details](docs/runbooks/rules-operations.md#incidents)). What a licence demands goes into the `floor` of a global or jurisdiction configuration, which no narrower scope can loosen. Lowering a limit applies at once, raising one after a cooling-off period.

- Design: section 5 of `docs/superpowers/specs/2026-12-29-rules-and-rng-design.md`; plan and failure analysis: `docs/superpowers/plans/2026-12-29-rules-service.md`
- [Operations](docs/runbooks/rules-operations.md): first start, configuration, limits, self-exclusion, reconciliation, rebuild, incidents
- A new installation refuses everything until it has a configuration and `rebuild-counters.ts open` has compared its counters with the ledger.

## Game engine

`rgs` runs rounds as a persisted state machine that any instance can continue after a crash: open, lock, draw, resolve, settle, or void with all stakes returned. A bet counts only when its stake is reserved and the round was still open at that moment. Payouts are computed by the server from the stored bets, the stored draws and a versioned configuration, a round is drawn at most once, and every round can be worked out again and compared with the draw log and the ledger. European Roulette, Blackjack and Baccarat run as live tables with standard draws and as provably-fair games for one player, the money wheel as a live table.

- Plan and failure analysis: `docs/superpowers/plans/2026-12-29-game-engine.md`
- [Operations](docs/runbooks/rgs-operations.md): round lifecycle, stuck rounds, voiding, verification, configurations and RTP checks, incidents
- In games with decisions, such as Blackjack, the state of a hand is worked out from the shoe and an append-only log of actions; every double, split and insurance is a stake of its own through wallet and rules; and which card a seat gets depends on nobody else. Plan: `docs/superpowers/plans/2026-12-29-blackjack.md`, [operations](docs/runbooks/blackjack-operations.md): rules as configuration, RTP, shoes, decision times, incidents, what a database writer can do
- In Baccarat one shoe serves many rounds. It is shuffled in a round on which nobody can bet, and its commitment is public before every bet. Plan: `docs/superpowers/plans/2027-01-01-baccarat.md`, [operations](docs/runbooks/baccarat-operations.md): bets as configuration, commission, returns, burn and cut card, who can know the cards, incidents
- The money wheel has a presenter, a top slot and four bonus rounds. A bonus is drawn when the wheel has stopped for everybody, and nobody decides anything in it. Plan: `docs/superpowers/plans/2027-01-02-money-wheel.md`, [operations](docs/runbooks/money-wheel-operations.md): name and licence, layout and weights as configuration, returns, the most that one player can win, a round that cannot be finished
- The provably-fair protocol is in `packages/fair`, pure functions shared by the RNG service and the verifier of the engine.
- Games are pure functions (`packages/game-sdk`, `packages/game-roulette`, `packages/game-blackjack`, `packages/game-baccarat`, `packages/game-money-wheel`). Paytables, limits, exposure caps and RTP bounds are data. A floor and a ceiling for the RTP hold for the whole platform and cannot be widened by a game; the values in the repository are placeholders, to be set per jurisdiction. No certification by a test laboratory.

## RNG service

`rng` provides HMAC-DRBG randomness with an append-only, hash-chained draw log, optional provably-fair rounds and an internal HTTP API. Games obtain outcomes only through `ResultProvider` (`VirtualProvider` over `packages/rng-client`). There is no other source of randomness: a test fails if `Math.random` appears in any source file.

- Design: `docs/superpowers/specs/2026-12-29-rules-and-rng-design.md`; plan: `docs/superpowers/plans/2026-12-29-rng-service.md`
- [Provably-fair protocol](docs/fairness/provably-fair-v1.md): how a player or an auditor verifies a draw
- [Operations](docs/runbooks/rng-operations.md)
- [Validation report](docs/validation/rng-validation-report.md): NIST CAVP HMAC_DRBG vectors as distributed by the `hmac-drbg` npm package (MIT), SP 800-22 battery, dieharder, ent, rngtest

To repeat the external validation (needs `dieharder`, `ent` and `rng-tools5`; 5 to 10 minutes per run, not part of CI):

```bash
services/rng/scripts/external-validation.sh validation-1   # reproducible seed
services/rng/scripts/external-validation.sh os             # seeded by the operating system
```

Known limits:

- Internal networks only; only the game engine may draw.
- No certification by a test laboratory.
- The entropy source (the operating system) has not been assessed; a KMS or HSM source can be plugged in through `SeedSource`.
- Commitments and chain heads are not published to an external store yet.
- Whoever can write to its database can decide standard draws in advance without the audit noticing: see [what a database writer can and cannot do](docs/runbooks/rng-operations.md#what-a-database-writer-can-and-cannot-do).

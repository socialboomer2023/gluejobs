# gluejobs

## Layout

Monorepo of small services; see `docs/superpowers/specs/` for the design and `docs/superpowers/plans/` for implementation plans.

Services:

- `ledger` (append-only hash-chained double-entry book of record, internal HTTP API)
- `wallet` (seamless wallet: deposit, reserve, settle, refund, reaper, reconciliation; one `close:<betId>` ledger key per bet)
- `player` (accounts, audited status changes, self-exclusion cool-off marker)
- `rng` (random number generation: HMAC-DRBG, unbiased draws, hash-chained draw log, provably-fair rounds; internal HTTP API)

Design: docs/superpowers/specs/2026-12-29-gaming-platform-design.md; plan: docs/superpowers/plans/2026-12-29-foundations-ledger-wallet-player.md

## Security status

All service APIs (`ledger`, `wallet`, `player`, `rng`) are unauthenticated. They are for internal networks only: do not expose them to players or the internet until the gateway and authentication plan is delivered.

## Known follow-ups

- Cancel path for `PENDING` bets (`refundRound` skips them).
- Rules check when a bet is retried.
- Player id case normalisation, and a wallet check that the player exists.
- Service entry points and schedulers for the reaper, reconciliation, audit and outbox drain.
- `settleRound`: detect duplicate and omitted bets.
- Reaper: verify the contents of the reserve entry it finds, not only that it exists.
- Restricted database role for each service.
- Upgrade to zod 4.
- Pagination for reconciliation and audit, and an external anchor for the ledger chain heads.
- Authorisation of the `actor` on player status changes.
- Maximum self-exclusion length.
- RNG (next plan): a keyed MAC for every draw and reseed log entry, with a key held outside the database, checked on replay and in the audit; publication of round commitments and chain heads to an external append-only store.
- Wallet `deposit`/`reserve`: a `CURRENCY_INACTIVE` answer to a retry after an earlier ambiguous `LEDGER_UNAVAILABLE` is not final (the first attempt may still land); retry with the same key/ids once the currency is active, or query the ledger entry.

## Running the tests

```bash
npm install
npm run db:up        # PostgreSQL 16 in docker, or set TEST_DATABASE_ADMIN_URL to an existing server
npm test             # all tests; each test file creates and drops its own database
npm run test:slow    # statistical battery of the rng service, about 15 minutes; green for the default seeds, finds gross defects only (see its validation report)
npm run typecheck
```

Without Docker, point `TEST_DATABASE_ADMIN_URL` at any PostgreSQL 16 server whose user can create databases, for example `TEST_DATABASE_ADMIN_URL=postgres://postgres@localhost:5433/postgres npm test`.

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

- Internal networks only; the API is unauthenticated.
- No certification by a test laboratory.
- The entropy source (the operating system) has not been assessed; a KMS or HSM source can be plugged in through `SeedSource`.
- Commitments and chain heads are not published to an external store yet.
- Whoever can write to its database can decide standard draws in advance without the audit noticing: see [what a database writer can and cannot do](docs/runbooks/rng-operations.md#what-a-database-writer-can-and-cannot-do).

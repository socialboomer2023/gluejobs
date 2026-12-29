# gluejobs

## Layout

Monorepo of small services; see `docs/superpowers/specs/` for the design and `docs/superpowers/plans/` for implementation plans.

Services:

- `ledger` (append-only hash-chained double-entry book of record, internal HTTP API)
- `wallet` (seamless wallet: deposit, reserve, settle, refund, reaper, reconciliation; one `close:<betId>` ledger key per bet)
- `player` (accounts, audited status changes, self-exclusion cool-off marker)

Design: docs/superpowers/specs/2026-12-29-gaming-platform-design.md; plan: docs/superpowers/plans/2026-12-29-foundations-ledger-wallet-player.md

## Security status

All service APIs (`ledger`, `wallet`, `player`) are unauthenticated. They are for internal networks only: do not expose them to players or the internet until the gateway and authentication plan is delivered.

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
- Lint rule that bans `Math.random`.
- Authorisation of the `actor` on player status changes.
- Maximum self-exclusion length.
- Wallet `deposit`/`reserve`: a `CURRENCY_INACTIVE` answer to a retry after an earlier ambiguous `LEDGER_UNAVAILABLE` is not final (the first attempt may still land); retry with the same key/ids once the currency is active, or query the ledger entry.

## Running the tests

```bash
npm install
npm run db:up        # PostgreSQL 16 in docker, or set TEST_DATABASE_ADMIN_URL to an existing server
npm test             # all tests; each test file creates and drops its own database
npm run typecheck
```

Without Docker, point `TEST_DATABASE_ADMIN_URL` at any PostgreSQL 16 server whose user can create databases, for example `TEST_DATABASE_ADMIN_URL=postgres://postgres@localhost:5433/postgres npm test`.

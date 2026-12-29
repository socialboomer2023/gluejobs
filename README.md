# gluejobs

## Layout

Monorepo of small services; see `docs/superpowers/specs/` for the design and `docs/superpowers/plans/` for implementation plans.

Services:

- `ledger` (append-only hash-chained double-entry book of record, internal HTTP API)
- `wallet` (seamless wallet: deposit, reserve, settle, refund, reaper, reconciliation; one `close:<betId>` ledger key per bet)
- `player` (accounts, audited status changes, self-exclusion cool-off marker)

Design: docs/superpowers/specs/2026-12-29-gaming-platform-design.md; plan: docs/superpowers/plans/2026-12-29-foundations-ledger-wallet-player.md

## Running the tests

```bash
npm install
npm run db:up        # PostgreSQL 16 in docker, or set TEST_DATABASE_ADMIN_URL to an existing server
npm test             # all tests; each test file creates and drops its own database
npm run typecheck
```

Without Docker, point `TEST_DATABASE_ADMIN_URL` at any PostgreSQL 16 server whose user can create databases, for example `TEST_DATABASE_ADMIN_URL=postgres://postgres@localhost:5433/postgres npm test`.

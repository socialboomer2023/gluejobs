# Gateway, Cashier, Back Office and Web Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task by task. Steps use checkbox (`- [ ]`) syntax for tracking.

> **STATUS: EXECUTED. The repository is authoritative.** Differences from the text below: the development database and broker are in a compose file of their own, `docker-compose.dev.yml`, so that the tests keep theirs; `npm run dev:up` starts the stack with demo data and `npm run dev:check` does the whole round for CI; end-to-end tests are in `tools/dev-stack/test` and `apps/web/e2e`; deposits have a state `REFUNDED` and refunds a state machine of their own; the oldest connection of a player makes room for a new one; Tasks 9 and 10 are one commit; there are no metrics hooks, only logs.

**Goal:** The platform runs as real processes on one laptop, and two kinds of people can use it. A player registers, logs in, deposits with a test card, plays live roulette and sees every change at once. An operator is created on the command line, logs in to a separate back office, finds a player by id and credits or debits money under maker-checker, with every step in an audit trail. No internal service answers a caller that cannot prove who it is.

**Architecture:** Every service gets an entry point built on `packages/service-kit` (configuration from the environment, sanitised logs, migrations as a command, graceful shutdown). Internal calls carry a short-lived token signed by the calling service (Ed25519), and each service has a list of which caller may use which route. Three new services: `gateway` (the only one players reach; accounts, sessions, WebSocket), `cashier` (deposit state machine over a `PaymentProvider`), `backoffice` (a separate realm for operators). `apps/web` is one Vite project with two pages. `tools/dev-stack` starts all of it on Windows, macOS and Linux with Node only.

**Tech Stack:** TypeScript (npm workspaces), PostgreSQL 16, fastify through `@gp/http-kit`, zod, `jose` (JWT), `ws`, `node:crypto` (scrypt, Ed25519, AES-GCM, HMAC), React, Vite 5, vitest, jsdom, Playwright (opt-in).

## Global Constraints

- Fail closed. No verdict, no provider, no identity, no configuration: no money moves. An unknown `NODE_ENV` counts as production; only exactly `development` and `test` unlock anything.
- Configuration comes only from the environment, is validated at the start, and a wrong value ends the process with the name of the variable and never its value. Licence, jurisdiction, KYC, limits, currencies, thresholds and PSP settings are data. Values in the repository are placeholders for development. Nothing here claims certification.
- No default account and no default password, in development neither.
- Card numbers and CVV are never stored and never logged, in no table, log, event, error or metric. Nor are passwords, tokens, TOTP secrets and seeds.
- A player id comes from the verified token, never from a request. A body that contains one is refused.
- Every movement of money has one ledger key made from a stored id: `deposit:<depositId>`, `deposit-refund:<depositId>`, `adjustment:<requestId>`. No HTTP call inside a database transaction.
- State changes that matter are append-only next to the current state (`deposit_transitions`, `request_transitions`, `admin_audit`), guarded by triggers.
- Every pool has a client-side query timeout. Every loop stops within bounded time. Bodies are strict and at most 64 KiB. Lists are bounded.
- Everything that developers run works under PowerShell and cmd: Node only, no shell scripts, no `&&` in npm scripts, `path` for paths.
- Existing behaviour changes only as listed under "Changes to existing services". No existing test is weakened.
- Tests wait for conditions; they do not sleep for fixed times. Production code has no fail points.

## Scope notes

1. **Not included:** withdrawals, a real PSP, KYC and document checks, e-mail (verification, password reset), geolocation, bonus, chat, native apps, TLS termination, serving the web client in production.
2. The dummy card is a sandbox. It simulates a provider inside the cashier so that the lifecycle can be exercised. A real provider means hosted fields: card data must then go from the browser to the provider and not through our servers.
3. Windows cannot be run where this was developed. The workflow `windows-smoke.yml` is the evidence; until it has been green, Windows is **unverified**.
4. A manual credit is not a deposit: see decision 9.

## Design decisions with their failure analysis

**1. Who calls: signed service tokens and a route list.** A shared secret would let any service pose as any other, so each service has an Ed25519 key and the others know its public key. A token names issuer, audience and expiry (60 s) and is sent in `x-gp-service-token`. The check is a hook in `http-kit`, configured with a list `caller -> "METHOD /route/pattern"`: the gateway cannot change an RTP bound even if it is taken over, and only the game engine can reach the RNG service. `/health` and `/ready` are open. `createApp` refuses to build an app without a decision about authentication when `NODE_ENV` is not `test` or `development`, so that forgetting it is not possible in production. The ledger in addition ties the `client` of an entry to the caller and limits the kinds that each caller may post: the back office cannot forge a `deposit`. *Remaining:* tokens are bearer tokens within 60 s; the network still needs TLS.

**2. Processes.** `defineService` gives each service a name, a schema for its configuration, its migrations and a `start` that returns a stop function. The same definition runs as its own process (`main.ts`), inside the single-process host of the dev stack, and in tests, so that what is tested is what runs. `main.ts migrate` applies migrations; `--migrate` does so before starting and is refused in production.

**3. Memory broker for laptops.** `InMemoryBroker` lives in one process, so with `BROKER=memory` one host process runs all services, each still on its own port, over HTTP and with internal authentication. The broker forgets everything at a restart. An event that was marked as published but not consumed would be lost, a self-exclusion among them. The host therefore marks the events of all outboxes as unpublished before it starts; consumers recognise what they have processed. `memory` is refused in production.

**4. Passwords.** scrypt from `node:crypto` (N=2^17, r=8, p=1, 32 bytes) with parameters in the hash, so that they can be raised; no native module that has to compile on Windows. At most a fixed number of hashes run at the same time and the queue is bounded, or login would be a way to exhaust memory. Policy: 12 to 128 characters, not the user name, not in a list of common passwords, and an interface for a breach service; no composition rules.

**5. Guessing passwords.** Counters are kept per account name and per address, in the database, keyed by a hash. An attempt is counted *before* the password is compared, so a hundred parallel guesses are a hundred attempts. The counter exists for names that do not exist too, and unknown names cost a hash as well: neither text, status nor time says whether an account exists. After 5 failures the name waits 1 minute, doubling up to an hour. *Accepted:* an attacker can make a victim wait; that is the usual price, and the wait is short.

**6. Player sessions.** Access token: JWT, EdDSA, 10 minutes, audience `gp-player`; every request also looks up the session, so logout works at once. Refresh token: 256 random bits in an HttpOnly, SameSite=Strict cookie limited to the path of `/v1/auth`, stored as a hash, used once. Using one a second time revokes the session, because one of two holders is not the player. *Accepted:* a lost answer to a refresh logs the player out. The refresh endpoint accepts only configured origins.

**7. Registration.** The account row is written first, then the player is created with the account id as its external reference, then linked. If the gateway dies in between, the next login finds the player by that reference and finishes. No second player can appear.

**8. Deposits.**

```
CREATED ──> AUTHORIZING ──> AUTHORIZED ──> CREDITED ──> REFUNDED
   │             │              └────────> FAILED     (charge refunded)
   ├─> DECLINED  ├─> DECLINED
   └─> EXPIRED   └─> EXPIRED
```

`advance(depositId)` makes the next step from the stored state; a request, the worker and a webhook all call it, so recovery is the normal path. A lease keeps two workers apart, but correctness does not rest on it: the charge has the provider key `charge:<depositId>`, the credit the ledger key `deposit:<depositId>`.
- *Rules first:* the deposit is checked before the card is charged, with the deposit id, so its amount is held against the limits while the charge runs. The wallet asks again before it posts; a denial then (the player has excluded themselves meanwhile) leads to a refund.
- *Unknown charge:* the state `AUTHORIZING` is committed before the provider is called. After a crash the provider is asked for the status of the key first. Only "unknown key", asked after no attempt can still be on its way, counts as "not charged".
- *Unknown credit:* a refund after a credit gives money away twice. If a credit attempt had no clear answer, a later denial does not lead to a refund at once: no further attempt is made, a quiet time passes, and the ledger is asked. Entry there: `CREDITED`. None: refund. A refunded deposit whose entry appears later still is reported.
- *Charge after expiry:* a provider success for a deposit that has expired or been declined is refunded, never ignored.
- *Webhooks* carry an HMAC over timestamp and body, are refused when older than 5 minutes, and each event id counts once. Their content is not believed: they only cause a status request.

**9. Manual credit and debit.** Kind `adjustment`, client `backoffice`, between `player:<id>:cash` and `house:adjustments`. `ACTIVITY_RULES` does not name the kind, so it adds nothing to deposited, wagered, lost or returned; the entry itself is counted, by the rules service and by the ledger alike, so reconciliation agrees. A test pins that down. A debit can never make a balance negative: the ledger refuses that for every player account, and there is deliberately no switch.

**10. Maker-checker.** `PENDING -> APPROVED -> EXECUTED | FAILED`, or `REJECTED | EXPIRED`. Approval takes the row lock, so of two approvers one wins. While what the operator has done alone today, together with what waits, is below `autoApproveBelow`, a request is approved at once and marked `autoApproved`. (Corrected: first it was each amount by itself.) `ALLOW_SELF_APPROVAL` is refused as configuration in production and marked `selfApproved` elsewhere. The daily cap per maker and currency counts open and executed requests, under a lock on the maker, and is checked before anything else can use the room. The status of the player is read again at approval: a player who has been excluded since needs an override reason. The same requests carry refunds of deposits and changes that concern superadmins.

*Corrected after the security review:* the same rule for operators. Giving somebody sensitive permissions (`adjustment.*`, `refund.*`, `admin.manage`, `admin.approve`), or a new way into an account that has them, takes a second superadmin; alone it is refused, except on the command line and, marked, in development. Nobody but the operator learns their password and second factor: they set them up with a code of which maker and approver hold one half each.

**11. Operators.** Own database, own origin, own key, audience `gp-admin`. A session ends after 15 minutes without use and after 8 hours in any case; the token lives 15 minutes, is renewed by rotation, and is kept only in the memory of the page. TOTP (RFC 6238, each step once, secret sealed with AES-256-GCM) is required unless `ADMIN_2FA=optional`, which production refuses. Roles and permissions are rows. An operator can hold several roles and cannot give one that ranks above their own. The route table names the permission of every route; a route without one does not start.

**12. Audit.** `admin_audit` is written in the transaction of the change, hash-chained, append-only. Successful and failed logins, reads of a player and every decision are in it. *Known:* the chain has no secret, so the owner of the database can rewrite it as a whole.

**13. Realtime.** The gateway consumes round, bet, deposit and ledger events idempotently and writes what clients may see to `realtime_events`, numbered per channel under a row lock: a global sequence would show gaps that are filled later, and a client that asks "since 41" would miss 40. Sockets are fed from that table. Channels: `table:<id>` for everybody, `player:<id>` only for its owner and without being asked for. A client reconnects with its last numbers and gets what it missed, or `resync` if that has been pruned. The ticket for the socket is random, stored as a hash, valid 30 s and deleted by its use. Above a bound of buffered bytes a client gets nothing more until it has read, and goes on from its cursor; one that reads nothing for 10 seconds is cut off, and catches up after reconnecting. (First built as a cut at the bound itself. On Windows, where the system takes less of a burst at once, that hit clients that were reading.) When a session ends its sockets are closed.

**14. The browser** never decides about money. It shows minor units formatted with the exponent that the server gives, counts down from server time, and gets the hint cards from the server only in sandbox mode. Access tokens stay in memory.

## State, configuration and ports

| Process | Port | Database (dev) | May be called by |
|---|---|---|---|
| ledger | 7001 | gp_dev_ledger | wallet, rules, rgs, cashier, backoffice, gateway, operator |
| wallet | 7002 | gp_dev_wallet | rgs, cashier, gateway, backoffice, operator |
| player | 7003 | gp_dev_player | gateway, backoffice |
| rng | 7004 | gp_dev_rng | rgs, operator |
| rules | 7005 | gp_dev_rules | wallet, cashier, gateway, backoffice, operator |
| rgs | 7006 | gp_dev_rgs | gateway, backoffice, operator |
| cashier | 7007 | gp_dev_cashier | gateway, backoffice |
| gateway, internal | 8081 | gp_dev_gateway | backoffice |
| **gateway, public** | 8080 | | players |
| **backoffice** | 8090 | gp_dev_backoffice | operators |
| **web** (Vite) | 5173 | | browsers; proxies `/api` and `/admin-api` |

`operator` is an identity without a service: scripts that configure games and rules, and audits. Everything binds to 127.0.0.1 unless `HOST` says otherwise.

Common variables: `NODE_ENV`, `HOST`, `PORT`, `DATABASE_URL`, `DB_POOL_MAX`, `LOG_LEVEL`, `BROKER` (`kafka`, `memory`), `KAFKA_*`, `INTERNAL_AUTH` (`required` by default; `off` refused in production), `SERVICE_PRIVATE_KEY`, `SERVICE_PUBLIC_KEYS`. The others are listed in the runbooks.

## Changes to existing services

- `http-kit`: `createApp({ auth })`; error codes `UNAUTHENTICATED` 401, `FORBIDDEN` 403, `RATE_LIMITED` 429, `UPSTREAM_UNAVAILABLE` 503, `PAYMENTS_UNAVAILABLE` 503.
- `db`: `PoolOptions.max`.
- HTTP clients of ledger, wallet, rules and rng: an optional last argument that supplies headers.
- `ledger`: `GET /v1/players/:playerId/entries` (newest first, bounded pages); with authentication on, the caller must be the `client` of an entry and may post only its kinds.
- `player`: `GET /v1/players?externalRef=`; `POST /v1/players/:id/self-exclusion`, so that the gateway needs no right to set other statuses.
- `wallet`: `GET /v1/currencies`; `defineCurrency` for operators.
- `contracts`: `HOUSE_ADJUSTMENTS`, events `cashier.deposit.state_changed@1` and `backoffice.adjustment.executed@1`.
- All: entry points; the loops of the wallet (reaper, reconciliation) and the relays start there.

## File structure

```
packages/http-kit/src/internal-auth.ts        service tokens, verification hook
packages/service-kit/src/{config,logger,access,service,upstream,loop}.ts
packages/auth-kit/src/{password,throttle,jwt,totp,secret,bucket}.ts, migrations
services/<each>/src/{process,main}.ts
services/cashier/{migrations,src/{cards,sandbox,provider,deposits,refunds,webhooks,app}.ts}
services/gateway/{migrations,src/{accounts,sessions,app,internal-app,proxy,realtime,sockets}.ts}
services/backoffice/{migrations,src/{admins,sessions,permissions,audit,requests,players,app,cli}.ts}
tools/dev-stack/{env,services,host,stack,seed,reset,smoke}.ts
apps/web/{index.html,admin/index.html,src/{player,admin,shared}/}
e2e/{api.test.ts,web.e2e.ts}
docs/guides/{local-windows,local-linux-mac}.md
docs/runbooks/{gateway,cashier,backoffice}-operations.md
.github/workflows/windows-smoke.yml, .gitattributes
```

## Running the tests

```bash
export TEST_DATABASE_ADMIN_URL=postgres://postgres@localhost:5433/postgres
npm test                 # includes the API end-to-end test over real services
npm run test:e2e         # browser tests; opt-in, starts its own stack
npm run dev:smoke        # against a running dev stack
```

---

### Task 1: Internal authentication

**Files:** `packages/contracts/src/{errors,accounts}.ts`, `packages/http-kit/src/{index,internal-auth}.ts`, `packages/db/src/index.ts`, the four HTTP clients; tests next to them.

**Interfaces:** `createServiceIdentity(name, privateKey)` → `{ name, headersFor(audience)() }`; `internalAuth({ audience, publicKeys, allow })`; `createApp({ auth: InternalAuth | 'public' | 'off' })`; `req.caller`.

- [ ] Failing tests: no token, tampered, expired, other audience, unknown issuer, key of another issuer, `alg`-like confusion, allowed caller on a route that is not its own, `/health` open, production without a decision refuses to build; clients send the header.
- [ ] Implement. Commit `feat(http-kit): authenticated internal calls with a route list per caller`.

### Task 2: Service kit

**Files:** `packages/service-kit`.

**Interfaces:** `defineService({ name, producer?, env, migrations, start })`, `runService(def)`, `startService(def, env, { broker, log })` → `{ url, stop }`, `Upstream` (typed internal HTTP), `ACCESS`.

- [ ] Failing tests: missing and malformed variables name the variable and not the value; production refuses `memory`, `INTERNAL_AUTH=off` and `--migrate`; the logger drops secrets, queries and addresses; a stop is bounded and ordered.
- [ ] Implement. Commit `feat(service-kit): configuration, logs and lifecycle of a service process`.

### Task 3: Additions to ledger, player, wallet, contracts

- [ ] Failing tests for each item under "Changes to existing services", and that an `adjustment` changes no counter of the rules service while reconciliation stays equal.
- [ ] Implement. Commits per service.

### Task 4: Entry points of the six existing services

- [ ] Failing test: each definition starts against a database of its own, answers `/health` and `/ready`, refuses an unauthenticated call on every route, and stops; one real child process is started, asked and stopped with a message.
- [ ] Implement. Commit `feat: entry points for ledger, wallet, player, rng, rules and rgs`.

### Task 5: Auth kit

- [ ] Failing tests: password hashes, policy, bounded queue; throttle counts parallel attempts, treats unknown names alike, doubles; JWT with `alg: none`, HS256 with the public key, wrong audience, expired; TOTP against the vectors of RFC 6238, replay; sealed secrets.
- [ ] Implement. Commit `feat(auth-kit): passwords, throttling, tokens and one-time codes`.

### Task 6: Cashier

- [ ] Failing tests: cards (only the test list; nothing of a card in database, logs, errors); every transition; a crash at every boundary; unknown charge and unknown credit; denial after the charge; late success; webhook signature, age, replay; refund; production without a provider refuses deposits; conservation of money over random histories.
- [ ] Implement. Commits `feat(cashier): …`.

### Task 7: Gateway: accounts, sessions, player API

- [ ] Failing tests: registration interrupted at each step; login; brute force; rotation and reuse; logout; audience confusion; every player route against another player's id, session and deposit; strict bodies; origins, headers, limits; an upstream that fails.
- [ ] Implement. Commits `feat(gateway): …`.

### Task 8: Gateway: realtime

- [ ] Failing tests over real sockets: ticket once and in time, private channels, order per channel, catch-up, resync, slow reader, flood, connection limit, heartbeat, session end, shutdown.
- [ ] Implement. Commit `feat(gateway): realtime channels with catch-up`.

### Task 9: Back office: operators, roles, audit, command line

- [ ] Failing tests: bootstrap, weak passwords, 2FA modes, idle and absolute end, rotation, lockout; a matrix of every route and role; rank; second superadmin; audit chain and tampering.
- [ ] Implement. Commits `feat(backoffice): …`.

### Task 10: Back office: players, adjustments, refunds

- [ ] Failing tests: search; reasons and notes; thresholds; self-approval by mode; two approvers at once; idempotency; cap under concurrency; excluded players; insufficient funds; crash between approval, ledger and record; statement.
- [ ] Implement. Commits `feat(backoffice): …`.

### Task 11: Dev stack

- [ ] `dev:stack`, `dev:seed`, `dev:reset`, `dev:smoke`; compose file; `.gitattributes`; `.gitignore`. Tests for the parts without processes (environment file, configuration of each service). Run it here.
- [ ] Commit `feat(dev-stack): run the whole platform with one command`.

### Task 12: API end to end, default suite

- [ ] Real services in one process with the memory broker and authentication on: register → deposit → bet → settle → admin credit; balances equal the ledger; an unauthenticated call to every internal service is refused; logs and databases contain no card data, password or token.
- [ ] Commit `test: the platform end to end over its public APIs`.

### Task 13: Web client

- [ ] Failing tests: money formatting, bet grid geometry against the server's own rules, countdown. Then player site and console. Playwright tests, opt-in.
- [ ] Commits `feat(web): …`.

### Task 14: Windows workflow, guides, runbooks, README

- [ ] Commit `docs: …`, `ci: …`.

### Task 15: Mutants and stability

- [ ] At least 30 mutants over authentication, token checks, roles, maker-checker, deposits, cards, ownership and internal authentication; survivors get tests. New tests ten times, whole suite three times, once under load.

## What remains before production

A real PSP with hosted fields and its PCI scope; KYC, age and AML providers; e-mail; licence configuration; TLS and a WAF in front, mTLS or a mesh inside; a secrets manager and key rotation; protection against denial of service; restricted database roles; an external store for the heads of the audit chains; load tests; a penetration test; an independent security review; certification by the regulator's laboratory.

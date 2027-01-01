# Gateway: operations

`services/gateway` is the only service that players reach. It keeps their accounts and sessions, passes requests on with the player id of the session, and tells browsers what happens. Design and failure analysis: `docs/superpowers/plans/2026-12-29-gateway-cashier-backoffice-web.md`. Not reviewed by anybody independent, not certified.

```
browser ──HTTPS──> [TLS, WAF] ──> gateway :8080 ──> player, wallet, ledger, rules, rgs, cashier
browser ──WSS────────────────────> gateway :8080 <── Kafka: rgs.round, rgs.bet, cashier.deposit, ledger.entry, player
backoffice ──────────────────────> gateway :8081 (accounts by name; never public)
```

## Starting

```
node --import tsx services/gateway/src/main.ts migrate     # a step of the deployment, before the new version starts
node --import tsx services/gateway/src/main.ts
```

A service does not migrate by itself, and does not start on a database that lacks migrations. `--migrate` does both, in development only. A wrong setting ends the process with the names of the variables, never their values.

`GET /health`: the process runs. `GET /ready`: it can work, with reasons if not. SIGTERM, SIGINT, Ctrl+Break on Windows and the message `shutdown` of a parent process stop it: open requests are finished, sockets are told (`1001`), work in hand is completed, then the process ends, after 40 seconds in any case.

### Settings of every service

| Variable | Default | |
|---|---|---|
| `NODE_ENV` | `production` | Only exactly `development` or `test` allow the settings that are marked **dev**. A typo is production |
| `HOST`, `PORT` | `127.0.0.1`, required | |
| `DATABASE_URL`, `DB_POOL_MAX` | required, 10 | One database per service. All pools together must stay below the server's limit |
| `BROKER` | `kafka` | `memory` **dev**. With `KAFKA_BROKERS`, `KAFKA_SSL`, `KAFKA_CLIENT_ID` |
| `INTERNAL_AUTH` | `required` | `off` **dev** |
| `SERVICE_PRIVATE_KEY`, `SERVICE_PUBLIC_KEYS` | required | See below |
| `LOG_LEVEL`, `CLOSE_GRACE_MS` | `info`, 20000 | |

### Settings of the gateway

| Variable | Default | |
|---|---|---|
| `INTERNAL_PORT` | required | The listener for the back office. **Never publish it** |
| `PLAYER_URL`, `WALLET_URL`, `LEDGER_URL`, `RULES_URL`, `RGS_URL`, `CASHIER_URL` | required | |
| `PLAYER_JWT_KEY` | required | Ed25519, base64 of the DER (PKCS 8) form. Not that of the back office |
| `ALLOWED_ORIGINS` | required | Origins of the web site, separated by commas. https outside development |
| `COOKIE_SECURE`, `COOKIE_PATH` | `true`, `/v1/auth` | `false` **dev**. The path as the browser sees it |
| `ADDRESS_PEPPER` | required | At least 32 characters. Makes pseudonyms of network addresses |
| `TRUSTED_PROXIES` | 0 | How many proxies in front may name the address of the client. Too low: all players share one limit. Too high: anybody can make up addresses |
| `JURISDICTIONS` | required | Licence data. The first is the default |
| `REGISTRATION_KYC_LEVEL` | 0 | There is no KYC provider |
| `EXCLUSION_DAYS` | `1,7,30,182,365,1825` | Placeholder |
| `SCRYPT_LOG_N` | 17 | Each login takes 128 MiB for some tenths of a second; at most 4 at a time per instance, 50 wait, further ones get a 429. Raising it rehashes each password at its next login |
| `RATE_ADDRESS_PER_SECOND` | 50 | |

## Internal authentication

Each service signs `x-gp-service-token` with its own Ed25519 key: who calls, whom, for 60 seconds. The other side knows the public keys and has a list of routes per caller, `packages/service-kit/src/access.ts`. A new route is closed until it is added there. `401`: not recognised. `403`: recognised, but not on the list. The caller reports both as `UPSTREAM_UNAVAILABLE`, because they are never the player's fault: look for `upstream failed` in its log.

A new key: `generateServiceKey()` in `@gp/http-kit`. **Changing a key** needs a short interruption at the moment: there is one public key per service, so the service and those that it calls must restart together. The identity `operator` belongs to no service. Its key configures rules and games and starts audits: keep it with people and not on servers.

The tokens are bearer tokens. Without TLS between the services, whoever reads the network can use one for a minute.

## Accounts and sessions

- Passwords: scrypt. 12 to 128 characters, a short list of common ones is refused. A breach service can be plugged in (`breached`); none is.
- Guessing: 5 attempts per account, user name and e-mail address together, then a wait of 1 minute that doubles up to an hour. 50 per address and hour, where an IPv6 network (/64) is one address. Names that do not exist are treated the same, each by itself. The price: whoever uses up the attempts of a user name and is then told to wait for an e-mail address as well has learnt that the two belong together. Anybody can make a known name wait that way; the player then has to wait too.
- Access token: 10 minutes, and the session is looked up with every request, so that a logout, a new password and a block hold at once.
- Refresh token: one use. **`refresh_reuse`** in `sessions.revoke_reason` means that a token was used twice: a copy was stolen, or the browser lost an answer and tried again. One case is nothing; a wave is an incident.
- All of a player's sessions: `update sessions set revoked_at = now(), revoke_reason = 'incident' where revoked_at is null and account_id = (select account_id from accounts where player_id = '...')`. Sockets follow within 5 seconds.
- Everybody's: change `PLAYER_JWT_KEY` and revoke all sessions as above.
- **Not there:** verification of e-mail addresses, "forgot password", a second factor for players, a warning about a login from a new device.

Registration tells whether a name or address is in use. It is limited to 50 attempts per address and hour.

## Realtime

The browser gets a ticket (30 seconds, one use) and opens `/v1/realtime?ticket=...`. The ticket is the only secret that is ever in a URL, and logs leave out queries; a proxy in front must do so too.

| Close code | Meaning |
|---|---|
| 1001 | The server restarts. Come back |
| 4401 | The session has ended |
| 4409 | A sixth connection of the same player; the oldest goes |
| 4429 | More than 30 messages at once, or 5 per second |
| 1006 | Cut off: no answer to a ping, or more than 256 KiB waiting and nothing of it taken for 10 seconds. A slow client that goes on reading is not cut off; its events wait in the database |

Who gets what: `table:<id>` has the rounds and hands of a live table, for everybody. A round for one player goes from beginning to end only to `me` of that player, with its `tableId`; the channel of such a table stays empty. `GET /v1/rounds/:id` answers the same way: a live round to everybody, a round for one player to that player, and 404 to all others, as if it did not exist.

**Live tables of baccarat** need a gateway that knows version 3 of `rgs.round.opened`: deploy it before the engine. The same holds for the **money wheel** and the event `rgs.round.bonus`, which the channel of the table gets as `round.bonus`.

**Upgrading from a version without this:** the gateway first, for it must know version 2 of the `rgs.round.*` events, then the engine without delay. In between `GET /v1/rounds/:id` answers 403 or 404, which the web pages do not use, and events of version 1 (result included, player not) of single-player rounds still reach the channel of the table, because they do not say whose round it is.

Events are kept for an hour. A client that was away longer gets `resync` and loads the state anew. Two rounds of a table can overtake each other on their way: clients go by round id and sequence.

Limits per instance, not per platform: requests per address, per login and per player, sockets (5 000). With n instances they are n times as high. There is no limit yet for attempts to open sockets with wrong tickets beyond the limits of the proxy in front.

## Metrics

Every service has `GET /metrics` in the text format of Prometheus, **only on its internal listener**: for the gateway that of `INTERNAL_PORT`, for the back office that of its own `INTERNAL_PORT` (without the variable it has none). The addresses for players and operators answer 404. Reading takes a service token of the identity `monitor`, which may do nothing else: make a key with `generateServiceKey()` and add its public key to `SERVICE_PUBLIC_KEYS` of all services.

Prometheus cannot sign such tokens by itself. They live for a minute, so a small process next to it must write a new one into the file that its `http_headers` setting reads, or fetch and pass on. That process is not part of this repository. On the development stack: `npm run dev:metrics`.

| Metric | Labels | |
|---|---|---|
| `gp_http_requests_total`, `gp_http_request_duration_seconds` | `route` (the pattern, or `unmatched`), `status` (`2xx` ... `5xx`, `aborted`) | Every service |
| `gp_http_requests_in_flight`, `gp_http_unhandled_errors_total` | | The second should stay 0 |
| `gp_failures_total` | `operation` | Background work that failed; the log has the reason |
| `gp_process_start_time_seconds`, `gp_db_pool_connections` | `state` | `waiting` above 0 for long: the pool is too small or the database too slow |
| `gp_outbox_unpublished`, `gp_outbox_oldest_age_seconds` | | Growing: the relay does not publish |
| `gp_consumer_lag` | `group` | Gateway, rules, game engine |
| `gp_logins_total` | `outcome`: `ok`, `wrong`, `throttled`, `closed`, `error` | Gateway |
| `gp_realtime_connections` | | Gateway |
| `gp_deposits_total` | `state` that was reached | Cashier |
| `gp_admin_logins_total` | `outcome`: `ok`, `failed`, `throttled` | Back office |
| `gp_admin_requests_total` | `kind`, `state` that was reached | Back office: adjustments, refunds, changes to operators |
| `gp_metrics_collect_failures` | | Values that could not be asked for; the last ones are shown |

Counters are per instance and begin at 0 with each start: use `rate()` and `sum()`. The databases are what counts, not these numbers. **Labels are for things of which there are few.** Never an id, a name, an address, an amount or a path as it was called; beyond 500 combinations a metric counts everything new as `other`.

## The web pages

`npm run build -w @gp/web` makes the pages for players and the console in `apps/web/dist`. Serve them over HTTPS from two origins of their own, each with its API below the same origin (`/api`, `/admin-api`): the pages call nothing else. There is no production web server in this repository.

**Whoever serves them must send the security headers**: `Content-Security-Policy` (own scripts and styles only, no script in a page, no frames), `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`. They are defined in `apps/web/security.ts`. The build writes them into `dist/_headers`, which some hosts read by themselves; for others copy them from there. Add `Strict-Transport-Security` where TLS ends. If an API has another origin, name it for the build with `GP_GATEWAY_ORIGIN` or `GP_BACKOFFICE_ORIGIN`, so that the policy allows it; the pages themselves do not know other origins yet. The development server sends the same headers and only allows styles in the page in addition. Check with `curl -sI`.

## Alarms

No alarms are set up. Build them on the log below and on the [metrics](#metrics).

| In the log | What to do |
|---|---|
| `upstream failed` | A service behind does not answer, or does not accept our token |
| `event dead-lettered`, `service: gateway` | Players see a stale table or balance until they reload. If it was `player.status_changed`, **a blocked player may still be logged in**: end the sessions by hand, then replay ([transport runbook](transport-operations.md)) |
| `relay` failures | Events are not published |
| the lag of the group `gateway-realtime` | Screens are late. Money is not affected |

After a service was killed instead of stopped, Kafka keeps its place in the group for up to 30 seconds. In that time the rules service does not hear of new players, and their first deposit or bet waits.

# Game engine (RGS): operations

`services/rgs` runs rounds: it takes bets, has the RNG service draw, computes results and payouts, and closes every bet through the wallet. Design and failure analysis: `docs/superpowers/plans/2026-12-29-game-engine.md`. Not certified by anybody.

```
             bets                                 draw           payout per bet
gateway ──> rgs ──> wallet ──> rules     rgs ──> rng       rgs ──> wallet ──> ledger
             │ outbox ──> relay ──> Kafka: rgs.round (key: round), rgs.bet (key: player)
```

**Internal networks only.** Callers prove who they are with a signed service token, and may use only the routes that `packages/service-kit/src/access.ts` lists for them ([gateway runbook](gateway-operations.md#internal-authentication)). The gateway vouches for `playerId`, and its list keeps players away from `/v1/audit`, `/v1/game-configs`, `/v1/platform`, `/v1/rtp`, and from every call that creates, changes or voids.

Games in which players decide between the cards have more states and rules of their own: [Blackjack](blackjack-operations.md). Games without decisions whose rounds share a shoe have a round for the shuffle: [Baccarat](baccarat-operations.md). Games whose first draws can lead to further ones have a state for that: [Money wheel](money-wheel-operations.md).

## Starting an instance

`services/rgs/src/main.ts` starts it, with settings from the environment (`RNG_URL`, `WALLET_URL`, `LEDGER_URL`, `POLL_MS` and the [common ones](gateway-operations.md#settings-of-every-service)). What it composes:

```ts
const pool = createTransportPool(process.env.RGS_DATABASE_URL!);          // a pool without query timeout is refused
await migrate(pool, [outboxMigrations, consumerMigrations, rgsMigrations]);
const runtime = new RgsRuntime({
  pool, broker, games: productionGames(),
  rng: new HttpRngClient(RNG_URL), wallet: new HttpWalletClient(WALLET_URL), ledger: new HttpLedgerClient(LEDGER_URL),
  onFailure: (f) => log.error(f), onMetric: (m) => metrics.record(m), closeAfterStop: [() => broker.close(), () => pool.end()],
});
await runtime.start();
const app = buildRgsApp(runtime.service, { logger: true });
// An OutboxRelay with producer 'rgs' on the same database publishes the events.
// Shutdown: await app.close(); await runtime.stop();
```

Run any number of instances. Run the service as a database role that owns nothing and has neither `TRIGGER` nor `TRUNCATE`.

| Setting | Default | Meaning |
|---|---|---|
| `reservationTtlMs` | 7 days | After this the wallet returns a stake by itself, and a winning bet **can no longer be paid**. Must exceed the longest outage that settlement is to survive. 3 to 30 days |
| `cancelGraceMs` | 60 s | How long "the wallet does not know this bet" is not believed. Must exceed the timeout of the wallet client plus the longest time the wallet can work on a request |
| `leaseMs` | 30 s | A round whose worker died is taken over after this |
| `pollMs` | 100 ms | Pause between two looks at what is due. Opening, locking, drawing, playing (decisions whose time is over), paying and probing have a loop each. A round is locked at most about this much late, however slow the wallet and the RNG service are, for locking needs only the database. Opening also waits for one call to the RNG service per table. Paying has no such bound: it takes what the wallet takes, for 4 rounds and `closeConcurrency` bets at a time |
| `drawBreakerThreshold` | 5 | After so many rounds in a row that could not be drawn, a table stops |
| `probeIntervalMs` | 30 s | How often a stopped table is tried |
| `closeConcurrency` | 4 | Payments at the same time per instance. Keep it below the connections of the pool |
| `playWaitMs` | 10 s | How long `play` waits for the result before it answers with the round as it stands |
| `maxOpenInstantRounds` | 5 | Rounds that one player may have open and not played |

## The life of a round

| State | What is true | What happens next |
|---|---|---|
| `OPEN` | Configuration version, game version and draw plan are fixed. Bets are taken until `closesAt`, by the time of the database | Live: locked at `closesAt`. Single player: locked by `play`; voided (`not_played`) if nobody plays |
| `LOCKED` | No bet is accepted any more. Bets that were not accepted yet are cancelled | At once `DRAWING` |
| `DRAWING` | The engine makes sure that the RNG service has no draw for the round, records that it now asks for them, releases the round there, and then stores and evaluates the draws | `RESOLVED`; `VOIDED` at the draw deadline if no draw could be stored; `VOIDED` with `predrawn` if there was a draw already. In games with decisions this state is called `DEALING`, and `PLAYING` and `DEALER` follow it |
| `BONUS` | Only in games with a bonus. The first draws are stored and told, and the further ones are made when everybody could see that | `RESOLVED`. Never `VOIDED` by the engine; [two people can do it](money-wheel-operations.md#a-round-that-cannot-be-finished) if it cannot be finished |
| `RESOLVED` | Result and every payout are stored, and can no longer change | At once `SETTLING` |
| `SETTLING` | Bets are being closed in the wallet | `SETTLED` when none is open |
| `SETTLED` | Every bet is closed. End | A fair round is revealed, if that has not happened yet |
| `VOIDED` | There is no result. Stakes are being returned; `finishedAt` is set when all are | End |

A bet is `PENDING` until the wallet has reserved the stake **and** the round was still open when that was recorded. Only then it is `ACCEPTED`, and only then the caller gets a 201. Any other bet does not take part. Bets that were refused after some doubt are `CANCELLING` until it is certain that nothing is reserved for them, then `CANCELLED`. That can take `cancelGraceMs`, and the round is not `SETTLED` before.

**Retries.** Every call can be repeated: a bet with the same `betKey`, `play` with the same client seed, `instant-rounds` with the same `roundKey`. After a 503 the caller does not know whether the bet was accepted, and must repeat the request with the same key. A refusal by wallet or rules is final for its key; a refusal by the table's own limits is not stored.

**Single-player rounds.** The order is the [provably-fair protocol](../fairness/provably-fair-v1.md): `POST /v1/instant-rounds` returns the commitment and the draw plan. **The front end must show both before it asks for the client seed.** Then bets, then `POST /v1/rounds/:id/play`. The reveal is in the answer, or in `GET /v1/players/:playerId/rounds/:id` a little later. That is the route for the gateway: a round for one player is unknown (404) to every other player. `GET /v1/rounds/:id` shows any round and is for the back office only.

## Alerts

`onFailure` gets operation, code, ids and a clipped cause. `onMetric` gets `round_state`, `bets_per_round`, `draw_latency_ms` (lock to stored draw) and `settlement_lag_ms` (result to last closed bet). `runtime.status()` gives the unfinished rounds by state, `dueLagMs`, and `contradictions`.

| Signal | Meaning | Action |
|---|---|---|
| `status().contradictions > 0`, or operation `closeBet` with `INVALID_STATE`, `NOT_FOUND` or `IDEMPOTENCY_CONFLICT` | The wallet says something about a bet that cannot be. The round stays `SETTLING` | [A bet that cannot be closed](#a-bet-that-cannot-be-closed). At once |
| `predrawn` | The RNG service had a draw for the round before the engine asked: somebody requested it while betting was open and may have bet on it. The round was voided and every stake returned | [A draw before the end of betting](#a-draw-before-the-end-of-betting). At once |
| `drawMismatch` | The RNG service gave different draws for one round. The first stored ones count | Stop opening rounds, have the RNG audited |
| `resolve` | A round is drawn but this build cannot evaluate it. It is retried for ever and never voided | Deploy a build that can. Nobody is told the draw meanwhile |
| `reveal` with `seed_mismatch` | A revealed seed is not the committed one | Incident of the RNG service. The seed is not published |
| `returnLateStake` | A reservation landed after its bet had been given up, and could not be returned. The wallet returns it when it expires | Raise `cancelGraceMs` if this happens more than once. To help the player sooner, call `refund` of the wallet for the bet |
| `bonusOverdue`, `status().overdueBonuses > 0` | A bonus could not be drawn for the time of the deadline. The stakes stay reserved and the table waits | [Money wheel](money-wheel-operations.md#alerts-and-incidents) |
| `tablePaused`, `status().pausedTables > 0`, metric `table_paused` 1 | A table has stopped opening rounds, because 5 in a row were voided at the draw deadline | [A table that has stopped by itself](#a-table-that-has-stopped-by-itself) |
| `probe` | The draw that a stopped table was tried with failed | As for `draw` |
| `draw` | A draw failed. Retried until the deadline, then the round is voided | See the RNG runbook |
| `dueLagMs` grows | Workers stand still or do not keep up | `/ready`, database, then more instances |
| Unpublished rows in `outbox` | The relay stands still. Rounds go on, totals and other consumers do not | Transport runbook |

`/ready` gives the reasons `not_running`, `worker_stalled` (one run of a worker takes longer than `maxStallMs`), `database_unavailable`, and `configuration` (this build lacks the game version of an open table, or a stored configuration is damaged). Do not restart an instance because it is not ready.

## Incidents

**RNG service away.** Bets of the running round are still taken. After the lock the draw is retried, at most every 10 s. At the deadline (`drawDeadlineMs` after the lock) there is one last attempt, then the round is voided and every stake returned. After 5 such rounds in a row the table stops by itself. A live table opens no other round before that. No round can be opened, for each must first be put on hold in the RNG service.

**Wallet, rules or ledger away.** Bets are refused with a 503. Drawn rounds stay `SETTLING`; payments are retried and nothing is lost for as long as `reservationTtlMs`. **If an outage approaches that time, raise the alarm: the wallet's reaper would return stakes of bets that have won.** Stop the reaper until the rounds are settled.

**Database of the engine away.** Everything is refused with a retryable 503. Afterwards rounds go on where they were. A round that was open longer than planned is locked then, not voided; no bet was taken after `closesAt`.

**Crash.** Nothing to do. Another instance, or the restarted one, goes on after `leaseMs` at most.

**Lost or restored database.** After a restore to an earlier point, rounds and bets of the lost time are missing while their money has moved. Do not start the engine. List the entries of the ledger with client `wallet` and a `ref` (the round id) that the engine does not know. The wallet's reaper returns stakes that nobody closes.

### A draw before the end of betting

Round id and draw plan are public while betting is open. So the engine puts each round on hold in the RNG service before it exists for anybody else, and the RNG service refuses to draw it until the engine releases it after the lock. If there is a draw all the same, the round is voided with the reason `predrawn`.

1. Find out who can reach the RNG service: only the engine may. Look in its request log for `POST /v1/draws` and `/release` with this round id.
2. Look at the bets of the round. Whoever bet a lot on the drawn value knew it.
3. Run the audit of the RNG service, and verify the other rounds of the period: `drawn_before_lock` is what to look for.
4. Until the gateway phase brings authentication, the hold stops mistakes and calls in the wrong order. Somebody inside the network could release a round too; that is then found, voided and reported, not prevented. It can also be used to have rounds voided on purpose.

### A table that has stopped by itself

When rounds can be opened but not drawn, a table would take bets and give them back, round after round. After `drawBreakerThreshold` rounds in a row that ended with `draw_timeout` it is paused: the running round is finished, no other is opened, and `POST /v1/instant-rounds` answers with a 503 and `cause: table_paused`. One result in between begins the count anew. Rounds voided by an operator, not played or `predrawn` do not count.

Every 30 seconds one instance tries a draw with the game and the draw mode of the table, under a round id of its own (`probe-…`) that nobody can bet on. When that succeeds the table goes on by itself. In the log of the RNG service these draws stay, as they should; they belong to no round of the engine.

`GET /v1/tables` shows `pausedAt`, and `operator_actions` has `table_paused` and `table_resumed` by `rgs`. To start a table by hand: `PATCH /v1/tables/:tableId` with `{ "actor", "status": "open" }`. To keep it stopped, set `closed`: closed tables are not tried.

## Stuck rounds

```sql
select round_id, table_id, state, attempts, due_at, locked_at, draw_deadline_at from rounds where finished_at is null and state <> 'OPEN' order by opened_at;
select bet_id, player_id, state, payout, close_attempts, last_error, due_at from bets where round_id = '...' and closed_at is null;
```

`attempts` counts failures in a row, `due_at` says when the next one is. To have a round looked at now: `update rounds set due_at = now() where round_id = '...' and finished_at is null`.

### A bet that cannot be closed

| `last_error` | Cause | What to do |
|---|---|---|
| `INVALID_STATE` | Mostly: the reservation has expired, the player has the stake back, and the payout is owed | Compare `reserve:<betId>` and `close:<betId>` in the ledger. The platform has no operation for a manual credit yet: record the debt, pay it by the operator's own procedure. The round stays `SETTLING` on purpose |
| `IDEMPOTENCY_CONFLICT` | The bet was settled with another payout | Verify the round. If it verifies except for the ledger, someone else has closed the bet |
| `NOT_FOUND` | The wallet has lost the reservation | Restored wallet database? Compare with the ledger |
| `WALLET_PENDING` | The wallet cannot find out from the ledger whether the stake was reserved | Resolves itself when the ledger answers |

Never edit `bets`, `rounds`, `round_draws` or `round_events`: triggers refuse it, and verification finds it.

## Voiding by hand

`POST /v1/rounds/:roundId/void` with `{ "actor", "reason" }`. Possible only before drawing, and never once a player has given a client seed: from then on the result is determined, and whoever could void could choose which results count. Stakes are returned, and the action is recorded in `operator_actions`.

A round that goes on with a shoe cannot be voided at all, for its cards exist. If that shoe was changed in the database the round cannot be dealt either: [two people call it off](baccarat-operations.md#a-damaged-shoe). The same holds for a round whose [bonus cannot be drawn](money-wheel-operations.md#a-round-that-cannot-be-finished).

To take a table out of service: `PATCH /v1/tables/:tableId` with `{ "actor", "status": "closed" }`. The running round is finished, no other is opened.

## Verification

`verifyRound` works a round out again from the pinned configuration, the stored draws and the stored bets, and compares the result with the stored outcome and payouts, the round's hash chain, the draw log of the RNG service (missing **and additional** draws), the seeds of a fair round, and the ledger entries of every bet. It writes nothing.

```bash
npx tsx services/rgs/scripts/verify-rounds.ts --round <roundId>
npx tsx services/rgs/scripts/verify-rounds.ts --from 2026-12-01T00:00:00Z --to 2026-12-02T00:00:00Z --rtp   # exit code 1: something is wrong, unchecked or overdue
```

`GET /v1/audit/rounds/:roundId` returns everything a regulator needs to repeat this: configuration, plan, draws, log entries, bets with their ledger entries, history and verdict. Run the command daily for the previous day. It names every round that is not finished 10 minutes after the end of betting as `overdue` (`--overdue-minutes`), and `--rtp` compares the running totals with all bets, giving events that are on their way a minute. It makes two requests to the ledger per bet, so give it a quiet time.

| Problem | Meaning |
|---|---|
| `chain`, `history` | The records of the round were changed after the fact, or do not fit each other. `history` also covers the order of the events, for example a bet accepted after the lock, and all times |
| `config` | The configuration was changed after it was stored, also when its hash was changed with it: the round knows the hash that it was opened with |
| `rtp_bounds` | The paytable returns more or less than the platform allowed when the round was opened, or the round names bounds that were not in force |
| `draw_log` | Draws, plan and the log of the RNG service differ |
| `drawn_before_lock` | The RNG service made a draw of the round before betting had ended: by its position in the draw log before the release, or by its time. The time may be up to a second early, for clocks differ. Without a recorded release every millisecond counts. **A settled round with this problem was played with a result that somebody may have known** |
| `voided_but_drawn` | The RNG service has draws for a voided round. One such round is a lost answer. **Several are a pattern: somebody may be voiding results they do not like** |
| `voided_after_client_seed` | A fair round was voided although its player had given the seed, so that its result was determined. The engine does this only when the RNG service did not answer until the deadline. See [Voided after the client seed](#voided-after-the-client-seed) |
| `voided_after_draw` | A round was voided after it had been drawn. The engine allows that only for a [round that cannot be finished](money-wheel-operations.md#a-round-that-cannot-be-finished), by two people, and then the detail says so; otherwise it was done in the database |
| `bonus` | In games with a bonus: the further draws do not follow from the first ones, or were made in another order or too early |
| `voided_with_cards` | A round that went on with a shoe was voided although its cards existed, and in games with decisions although somebody had bet. The engine allows that only for a [damaged shoe](baccarat-operations.md#a-damaged-shoe), by two people, and then the detail says so; otherwise it was done in the database. **Somebody who knows the shoe may be calling off the rounds that would cost money.** Compare who had bet, and how much, and work out from the shoe what the round would have paid |
| `fairness` | A fair draw does not follow from its seeds |
| `outcome`, `payout`, `outcome_hash` | The stored result is not the one the draws give |
| `ledger` | The money did not move as the bet says |
| `ledger` with "open here" | The wallet has closed a bet that the engine still has open. In a round that is being paid this lasts for a moment and is gone at the next look |
| `unpaid_winner` | A bet has won, and the ledger has returned its stake instead, mostly because the reservation expired. **The player is owed the payout.** See [A bet that cannot be closed](#a-bet-that-cannot-be-closed) |
| `exposure` | The exposure recorded for the round is less than its bets can win, or above the cap: the cap was got around |
| `unfinished_bet` | A finished round has an open bet |

`unchecked` is not `ok`: a service did not answer, or this build lacks the version of the game. **Keep every game version that was ever played in `productionGames()`.**

### Voided after the client seed

Once the player has given the seed, server seed, client seed and plan determine the result. Somebody who can read the RNG service's database and has its seal key could work it out, and stop the draw of rounds that would cost money. A single such round is an outage: compare its time with the alerts `draw`. It cannot be hidden, because the voided round keeps its client seed and the engine reveals the server seed, so that anybody can work out what the result would have been.

1. List them: `select round_id, table_id, player_id, locked_at from rounds where state = 'VOIDED' and client_seed is not null order by locked_at`.
2. Work out what each would have paid, from the revealed seed, the plan and the bets. Over many rounds the sum must be near the theoretical RTP. Rounds that would mostly have been won by the players mean that results were selected.
3. Look for rounds outside known outages, and for a player or a table that has more of them than others.

### What protects which field

| Field | Written by the service | Changed by the owner of the tables |
|---|---|---|
| configuration of a round, `opened_at`, `closes_at`, `locked_at`, `draw_requested_at`, `resolved_at`, `finished_at`, results, seeds; stake, selection, `accepted_at`, `closed_at`, `payout` of a bet; draws with `log_seq` and `created_at` | once, then refused by triggers | found: compared with the events of the round, or worked out again |
| `round_exposure` | never below the worst case of the live bets, never deleted (trigger) | found: `exposure` |
| `bets.refusal` | once, together with the refusal (trigger) | **not found.** It is what the player was told about a bet that took no part; no money depends on it |
| `rtp_totals` | at any time: it is derived from events | found by `--rtp`; can be built again |
| `due_at`, `attempts`, `close_attempts`, `last_error` | at any time | not checked: they only say when work is done |

What verification cannot show: the chains have no secret key. Whoever owns all the databases can rewrite a round consistently in all of them. An event at the end of the chain can be missing only if the round row was changed too.

## Configurations

`POST /v1/game-configs` creates the next version of a key. Versions never change. A new one applies to rounds opened from `effectiveFrom` on, by default now; a running round keeps its own. To go back, create a new version with the old content.

```json
{ "configKey": "roulette-standard", "version": 1, "gameId": "european-roulette", "gameVersion": "1.0.0", "createdBy": "anna",
  "config": {
    "rtpBounds": { "minBps": 8500, "maxBps": 9900 },
    "maxBetsPerPlayer": 100, "maxBetsPerRound": 10000,
    "currencies": { "USD": { "exposureCap": "50000000", "limits": { "default": { "min": "100", "max": "1000000" }, "straight": { "min": "100", "max": "50000" } } } },
    "game": { "payouts": { "straight": 35 } } } }
```

- Amounts are minor units as decimal strings. A bet type without a limit of its own and without `default` is not offered.
- `maxBetsPerRound` counts the bets that take part or still may. A refused bet gives its place and its exposure back at once; while the wallet is being asked, and after an answer that got lost, it keeps both. `maxBetsPerPlayer` counts every attempt of a player in the round, refused ones too: that bounds how much one player can write.
- `max` holds for the sum of one player's bets on one position in a round, however many bets that is.
- `exposureCap`: the sum of the worst case of every bet in the round. Bets that exclude each other are added all the same, so the cap is reached early, never late.
- The exact theoretical RTP of every bet type is computed and must lie within `rtpBounds`, or the configuration is refused with the report. Where a game rounds payouts down, the stake that returns least within the limits must reach the lower bound too (`lowest` in the report). The report is stored with the version. `rtpBounds` themselves, and the RTP, must lie within the [bounds of the platform](#rtp-bounds-of-the-platform), which no game configuration can widen. If those are stricter than 85 to 99 %, name `rtpBounds` in every configuration: the default would be refused.
- European roulette pays 36/37 = 97.297 % on every bet with the default payouts.

**An urgent change while another version is scheduled.** Versions take effect in their order, so a new one cannot be in force before one that waits for its time. Do not wait: create version 1 of a **new** key with the urgent content and move the table to it, `PATCH /v1/tables/:tableId` with `{ "actor", "configKey" }`. It holds from the next round on. The scheduled version does not apply to the table any more: schedule its content again under the new key. To stop play at once, close the table.

**New game version.** Deploy the build with old and new definition everywhere first, then create a configuration version that names the new one. An instance that lacks the version reports `configuration` in `/ready` and opens no rounds with it.

## RTP bounds of the platform

One pair of values, floor and ceiling, holds for every game, table and currency, whatever its configuration says. Every version is an immutable row, the highest is in force, and each round is pinned to the version that it was opened under; the verifier checks that (`rtp_bounds`).

**The values that the software comes with, 8500 and 9900, are placeholders, not those of any licence. Replace them before the first real bet.** Where jurisdictions differ, take the strictest: there is one pair per platform.

```json
POST /v1/platform/rtp-bounds
{ "version": 2, "rtpFloorBps": 9000, "rtpCeilingBps": 9850, "createdBy": "compliance", "reason": "licence 123, section 4" }
```

**There is no floor per game or per bet.** The pair has to be wide enough for the lowest bet and the highest game that you offer: a tie at baccarat returns 85.64 %, blackjack more than 99 %. A roulette or blackjack that returns 86 % then passes this check too. What keeps the other games tight is `rtpBounds` in their own configurations, which the engine enforces for every bet in the same way:

- Name `rtpBounds` in **every** configuration, as narrow as the game allows: for roulette 9700 to 9750, for blackjack a floor just below its insurance, and floors under 90 % only for baccarat with its side bets. The defaults, 8500 to 9900, are no protection.
- These are set by whoever creates the configuration, not by whoever answers for the licence. So somebody else should compare them before a version takes effect: give it an `effectiveFrom` that leaves the time, and read `GET /v1/game-configs/:configKey`.
- If your licence names a floor per kind of game or bet, this check does not prove that it is met. A floor per game would have to be part of what every round is pinned to, of its history and of the verifier; it is not built.

- `version` is one more than the last, so that of two writers one wins and a retry is recognised. `GET /v1/platform/rtp-bounds` lists all versions.
- Less strict bounds, a lower floor or a higher ceiling, need `"loosen": true` and are marked `loosened`. Every change is in `operator_actions` with old and new values. There is no authentication of persons here yet: the gateway must keep this call to those who answer for the licence.
- They hold at once. Running rounds are finished as they were opened. **A table whose paytable no longer fits opens no further round**, and `openRound` reports `platform_rtp_bounds`. The answer names these configurations in `outside`: create a version that fits for each of them, best before.

## Running RTP

`GET /v1/rtp` gives wagered, paid and their ratio per table, configuration version and currency, from `rgs.bet.settled` events. Compare it with the theoretical RTP of the version, and only over many rounds: after 10 000 even-money bets of the same size the ratio still differs by up to 2 percentage points in one of twenty cases, for single numbers by 11.

`compareRtp(pool)` compares the totals with the bets; differences are normal while events are on their way. To build the totals again, stop every instance and use `rebuildConsumer` as described in the [transport runbook](transport-operations.md), with group `rgs-rtp`, topic `rgs.bet`, and `delete from rtp_totals` as `clearDerived`.

## Retention and archiving

Nothing in the engine deletes data, and there is no archiving job yet. Plan for growth: a round without bets is one row in `rounds`, about ten in `round_events` and about ten in `outbox`; each bet adds one row in `bets`, two events and two rows in `outbox`.

**The rule: audit data is never deleted before it has been archived, and the archive has been verified.** How long it must be kept, often several years after the end of the customer relationship, is for the licence and the law of each jurisdiction to say. This document names no period.

| Table | Kind | Rule |
|---|---|---|
| `rounds`, `round_events`, `round_draws`, `round_actions`, `round_exposure`, `bets`, `game_configs`, `platform_rtp_bounds`, `operator_actions` | audit | Never deleted by the service: triggers refuse it. Archive as below. Configurations, bounds and operator actions are few: keep them for good |
| `outbox` | transport | May be deleted once published, after the time described in the [transport runbook](transport-operations.md). The rounds and bets hold the same facts |
| `processed_events` | transport | Only older than anything that can still be delivered or replayed, see there. Deleting too early counts bets twice |
| `rtp_totals` | derived | Small. **After rounds have been removed `--rtp` differs and the totals can no longer be built from the bets**: keep a copy of the totals at each archiving |
| `draw_log`, `round_gates`, `reseed_log`, `rounds` of the RNG service, entries of the ledger | audit, other services | The verifier needs them as long as a round is to be verified. Archive them together with the rounds, never earlier. The hash chains there span all rounds: removing old entries breaks the audit from the beginning, so an archive must hold the head at which it ends |

To archive a period:

1. Every round of it is finished, and `verify-rounds.ts --from … --to …` exits with 0. A round with a problem is not archived but investigated.
2. Export `GET /v1/audit/rounds/:roundId` for every round of the period. The bundle holds all that is needed to work the round out again, with the draw log and the ledger entries.
3. **Verify the export, not only the database**: load it into a separate database, run the verifier against that, and compare the number of rounds and bets and the sums of stakes and payouts per currency with the source. Keep the output with the archive.
4. Store it where nobody who operates the platform can change it, with a checksum kept elsewhere. Bundles hold player ids: protect them like the database, and treat requests for erasure by the rules of the jurisdiction.
5. Only then may the owner of the tables remove the rounds: bets, events, draws and exposures first. That means switching triggers off, so two people do it, and it is recorded outside this database. Test it on a copy. For large volumes, partition by month before that is needed.

## Adding a game

For games in which players decide, implement `InteractiveGame`, with `packages/game-blackjack` as the example: its state is worked out from the draws and the log of actions, may hold only what was dealt, and what a seat gets must not depend on when others act. For all others implement `GameDefinition` of `packages/game-sdk` as pure functions, prove every bet type by enumeration as in `packages/game-roulette/src/roulette.test.ts`, add the definition to `services/rgs/src/games.ts`, and create a configuration and a table. The engine needs no change for games in which all bets of a round share one outcome. If several rounds use the same cards, give the game a `shoe` as `packages/game-baccarat` does: then the cards are drawn in a round on which nobody can bet, and bound before the first bet. If the first draws decide whether there are more, give it a `bonus` as `packages/game-money-wheel` does. If it can pay very high multiples, give it `cappedReturn`, and a configuration can say with `currencies.*.maxWin` what one player gets from a round at most.

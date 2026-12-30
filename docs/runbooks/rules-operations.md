# Rules service: operations

Decides whether a bet or a deposit is allowed, keeps the counters behind the limits, and records every decision. When it cannot decide, nothing is allowed.

```
wallet ── POST /v1/checks/bet ──> rules ──> verdict + audit row + open authorization   (one transaction)
                                    ^
ledger.entry ── rules-counters ─────┤  counters; releases the authorization
player ──────── rules-eligibility ──┘  status, self-exclusion, jurisdiction, KYC level
```

Code: `services/rules`, client `packages/rules-client`. Design and failure analysis: [plan](../superpowers/plans/2026-12-29-rules-service.md). Events in general: [transport-operations.md](transport-operations.md).

## Running it

`services/rules/src/main.ts` starts it, with settings from the environment (`LEDGER_URL`, `MAX_EVENT_LAG_MS` and the [common ones](gateway-operations.md#settings-of-every-service)). What it composes:

```ts
const pool = createTransportPool(url);                       // a pool without a query timeout is refused
await migrate(pool, [outboxMigrations, consumerMigrations, rulesMigrations]);
const broker = new KafkaBroker({ ...kafkaConfigFromEnv(process.env, 'rules'), sasl });
const runtime = new RulesRuntime({ pool, broker, ledger: new HttpLedgerClient(ledgerUrl), onDecision, onFailure, onDrift, onLag, consumerHooks, closeAfterStop: [() => broker.close(), () => pool.end()] });
const app = buildRulesApp(runtime.service, { logger });
await runtime.start();
await app.listen({ port });
// on SIGTERM: await app.close(); await runtime.stop();
```

- Run a relay with `producer: 'rules'` for `rules.limit_changed`, and create the topic `rules.limit`.
- Run several instances. They share all state through the database.
- Termination grace period: 60 s (open connections are cut after 20 s, then the handler in hand up to 30 s).
- The clocks of the **ledger instances** and of the **database server of this service** must be synchronised: a counted entry belongs to the period in which the ledger instance made it, a check goes by the database. The clock of a rules instance decides nothing: self-exclusion markers, cooling-off periods, authorizations, sessions and configurations go by the time of the database.
- Deploy the rules service and the wallets with their `rules-client` together. Answers are strict: a client that does not know a field, or misses one, refuses. A mixture of versions therefore accepts nothing rather than too much.
- The wallet starts only with the client of this service (`HttpRulesClient`). A stand-in needs `allowTestRules: true` and `NODE_ENV` exactly `test` or `development`; any other value, a misspelt one or none counts as production.
- Internal networks only. Callers prove who they are with a signed service token, and may use only the routes that `packages/service-kit/src/access.ts` lists for them ([gateway runbook](gateway-operations.md#internal-authentication)). Only the identity `operator` can write configurations.
- The database role should not own the tables, and should have neither `TRIGGER` nor `TRUNCATE`: an owner can switch the append-only triggers off.

### First start

A new installation refuses everything, on purpose: its counters are empty. In this order:

1. Start the relays of ledger and player, and this service.
2. Write the global configuration (below). It must be complete.
3. Wait until both consumers have lag 0.
4. `npx tsx services/rules/scripts/rebuild-counters.ts open --currency USD --currency EUR` with every currency in use. It compares every known player with the ledger over the last 33 days and opens the service if all agree.

For step 4 the ledger topic must reach back 33 days, or to the first entry. If it does not, publish the outbox of the ledger again ([Fill a gap](transport-operations.md#fill-a-gap-in-the-topic)).

## What callers see

| Answer | Meaning | What the wallet does |
|---|---|---|
| 200 `allow` | Allowed; `realityCheckDue` if the player must be shown a message | goes on |
| 200 `deny` with `rule` | Refused by that rule | 403 `RULE_VIOLATION` with `rule` and `configVersion` |
| 503 `RULES_UNAVAILABLE` | Not decided | the same error; no money moves |
| 409 `IDEMPOTENCY_CONFLICT` | The id was used for something else | the same error |

**A denial is final for its id. An allowance is valid only while its authorization is open, and every replay of an allowance that is not posted yet re-checks all rules.** What a repeated check of the same id gets:

| Stored | Answer |
|---|---|
| denied, at first or at a later attempt | the same denial, for good. The next attempt needs a new id |
| allowed, and the ledger entry has been counted | the same allowance; the money has moved |
| allowed, authorization open | all rules are evaluated again with the configuration and the limits of now: the player, `bet_min`, `bet_max`, `session_limit` and the period limits. Its own amount counts already and is not added a second time, so a replay does not meet a limit that has not changed; one that was lowered below what counts refuses it. If allowed, the same answer again, and the authorization is extended |
| allowed, authorization open for `maxAuthorizationAgeMs` (30 minutes by default) or longer | the same evaluation, but as a new decision: `replayed` is false, `realityCheckDue` and `configVersion` are those of now, and the age begins anew |
| allowed, authorization expired | everything is evaluated like a new question; if allowed, the amount counts again |

If a limit is lowered while several amounts are open, each replay is measured against all of them, so that all can be refused although one would fit. After a denial, the amount of an open authorization goes on counting until its time is up, because an earlier post can be on its way. An allowed replay counts as activity of the session, like a new bet.

`maxAuthorizationAgeMs` (global and jurisdiction) limits how long repeating a question can keep an authorization alive. A replay just before that age still gets the whole `authorizationTtlMs`, or the post that follows it could land after the authorization has expired. The longest time without a new decision is therefore the sum of both.

`replayed` is true when the answer is an earlier verdict, and false when this call decided. Every decision has a row in `decisions`; `attempt` numbers those of one id. The row in `authorizations` keeps the first verdict.

The wallet asks whenever it is about to post. A retry of a `PENDING` bet looks for its ledger entry first: if it is there, the bet is adopted without asking; if not, the rules service must allow it again, and a denial makes it `REJECTED`. If an earlier post lands afterwards, the reaper returns the stake. For a deposit, a denied retry says nothing about an earlier attempt that is still in flight: the ledger entry `deposit:<key>` decides.

`authorizationTtlMs` (5 minutes by default) **must exceed the longest time a post to the ledger can take**: waiting for a connection (5 s) plus its roughly 17 statements, each at its timeout of 10 s: about three minutes in theory, milliseconds in practice. Raise it together with those timeouts. A post that is in flight longer than that can land after its authorization has expired and others have used the room. That is the remaining way to exceed a limit.

`cause` in the detail of `RULES_UNAVAILABLE`:

| `cause` | Reason | What to do |
|---|---|---|
| `not_serving` | New installation or rebuild | [open](#rebuilding-the-counters) |
| `stale_player_data` | The consumer of player events has not caught up for 60 s (`maxEventLagMs`), or the broker does not answer | Restore broker or consumer; recovers by itself |
| `player_unknown` | `player.created` has not arrived. Normal for a moment after registration | If it lasts: relay of the player service, dead letters |
| `kyc_unknown` | A KYC level is required, and `player.kyc_level_set` has not arrived. Normal for a moment after registration | If it lasts: as above. Players registered at level 0 before that event was sent for level 0 too need it [once](#players-without-a-kyc-event) |
| `player_data_incomplete` | An event of this player is in the dead letters; it may be a self-exclusion | Replay or resolve it, group `rules-eligibility` |
| `no_configuration` | No complete global configuration is in force | Write one |
| `invalid_configuration` | A row was written past the service and is invalid. `retryable: false` | Write a new version |
| a database code, `QUERY_TIMEOUT`, `TRANSACTION_ABORTED` | Database busy or away | Database |
| `internal` | A defect. `retryable: false` | Logs (`causeMessage`) |

## Rules

Evaluated in this order; the first that fails is reported: `player_status`, `self_exclusion`, `jurisdiction_allowed`, `kyc_level`, `currency_kind_policy`, `bet_min`, `bet_max`, `session_limit`, `wager_limit`, `loss_limit`. For deposits: the first five, then `deposit_limit`.

### Limits

- Per player, currency and period: day, ISO week (from Monday), calendar month. There is no limit across currencies.
- The limit in force is the smaller of the player's own and the operator's (`limits` in the configuration). Exactly the limit is allowed.
- Counted are ledger entries of the period plus open authorizations plus the new amount.
- **Wager:** stakes that were not returned. **Deposit:** deposits; withdrawals do not lower it.
- **Loss:** the net loss of the period, `max(0, stakes - returned stakes - payouts)`, over the whole day, week or month and each for itself. Winnings give room only up to the start of the period: they offset losses of the same period, and a player who is ahead counts as having lost nothing. With a limit of 10, a player who has won 1 000 today can stake 10 at a time, not 1 010 at once. Note what this does not do: bet by bet, such a player can lose the 1 000 again, until the day stands at a loss of 10. The limit is about the result of the period, not about the way down from its best moment; use a wager limit for that.
- `lossFloorAtZero: false` (global or jurisdiction) switches the floor at zero off: then what was won in the period can be risked in one bet on top of the limit. The default is true. `inputs.used.loss` in `decisions` holds the sum before the floor and can be negative.
- A returned stake is taken off the period in which it was staked. Winnings count when they are paid.
- A player whose bets fail for lack of funds can meet a limit for up to `authorizationTtlMs` too early: those amounts count until the ledger confirms that they were never posted.

### Changing a player's limit

- Lower, or a first limit: at once. It also withdraws a raise that is waiting.
- Raise or removal: after `limitRaiseCoolingOffMs` of the player's jurisdiction, 24 hours by default. The time is fixed when the request is made. Asking again for the same amount does not restart it; another amount does.
- Never above the operator's limit.
- A lowered limit also holds for bets and deposits that were allowed before and are not posted yet, when they are sent again.
- Raises are applied every 30 s by a loop. If the loop stands still, the old, lower limit stays in force.
- No interface shortens the period, for support staff either. Do not do it in the database: `limit_changes` would no longer explain the limit.
- Each step is a row in `limit_changes` and an event `rules.limit_changed`. `reason` must not contain personal data.

### Self-exclusion

The player service owns it: minimum period, extension, no early end. This service only follows its events and refuses while the status is `self_excluded` **or** the marker `selfExcludedUntil` lies in the future, whatever the status. After the marker has passed, the status still refuses until the player service has set it to `active`.

It holds for everything that has not been posted: new bets and deposits, retries of `PENDING` bets, bets that were allowed earlier and never placed, and deposits that are sent again. Bets that are in the ledger are settled or refunded as usual.

Between the change at the player service and its enforcement here lies the way through outbox, relay, broker and consumer, normally well below a second. What can go wrong on it:

- Broker or consumer stuck: after 60 s every check is refused (`stale_player_data`).
- The event is in the dead letters: this player is refused.
- **The relay of the player service is stuck: this service cannot notice it, and the exclusion is not enforced.** Alert on `relay.lag().oldestAgeMs` of the player service above 30 s, and treat it as an incident: stop the rules service if it cannot be repaired at once.
- **The database of the player service was restored or recreated**: see [below](#after-a-restore-of-the-player-database).

A check that was answered just before the exclusion arrived can still be posted: the wallet does so directly after the answer.

### After a restore of the player database

Events are numbered by the outbox, and a restored database hands out numbers a second time. This service keeps, for each player, the number and the time of the event that status and KYC level came from. A new event with an old number must not be mistaken for an old event, or a self-exclusion would be skipped:

- The id was used before: the consumer reports `id_conflict`, and the player is refused.
- The id is free, but number and time contradict each other by more than a minute: dead letter `handler_failed`, "the number and the time of the event contradict each other", and the player is refused. The same happens when the clock of that database goes back.
- The id is free, its number is not higher than the last one, and the time of the last event is not known, because it came before migration 003 (`status_at` or `kyc_at` is null while `status_seq` or `kyc_seq` is above 0): dead letter `handler_failed`, "the number of the event is not higher than the last one, whose time is not known", and the player is refused. An old dead letter that is replayed for such a player ends there too, although it is only late: if it is older than what is stored, resolve it instead. The next event with a higher number brings the time.

**Before the player service starts again** after a restore, move the sequence beyond every number used before, as in [transport-operations.md](transport-operations.md): `select setval('outbox_id_seq', <highest number seen> + 1000000)`. The highest one seen here: `select max(greatest(status_seq, kyc_seq)) from player_eligibility`. Then nothing of the above occurs. Afterwards compare status and `self_excluded_until` of all players in both databases: changes that the restore has lost are still in force here, and the player service must make them again.

If events were dead-lettered already: move the sequence, make sure that the player service has the right status, and for the players concerned run `update player_eligibility set status_seq = 0, status_at = null, kyc_seq = 0, kyc_at = null where player_id = '<id>'`, then replay their dead letters in order. An `id_conflict` cannot be replayed: make the change again at the player service, which gives it a new number, and mark the dead letter as resolved. The players stay refused until that is done.

### Players without a KYC event

The player service announces the level of every new player, 0 included. Players that it registered at level 0 before that have no such event, and are refused with `kyc_unknown` where a level is required. Announce it once, in the database of the player service, with its relay running:

```sql
insert into outbox (topic, msg_key, payload, version, partition_key)
select 'player.kyc_level_set', p.id::text, jsonb_build_object('playerId', p.id::text, 'level', p.kyc_level), 1, p.id::text
from players p where p.kyc_level = 0
  and not exists (select 1 from outbox o where o.topic = 'player.kyc_level_set' and o.msg_key = p.id::text);
```

### Sessions

- One session per player, for all devices and currencies. It starts with `POST /v1/sessions` or with the first allowed bet, and ends by request or after `idleTimeoutMs` without an allowed bet.
- `session_limit` refuses once `maxDurationMs` of play time is reached. Play time starts anew after `minBreakMs` without an allowed bet, and not before; ending and starting a session does not shorten that.
- `idleTimeoutMs` must not exceed `minBreakMs`: otherwise a session would outlive a sufficient break, and the player would be refused after it. Within one configuration this is refused; if the two values come from different scopes, the idle time is cut to `minBreakMs`.
- `realityCheckDue` comes with every allowed bet, and in `GET /v1/players/:playerId/session`, until `POST /v1/sessions/:id/reality-check`. This service does not refuse bets because of a missing acknowledgement: the client must show the message.

## Configuration

`POST /v1/configs`:

```json
{ "scope": "jurisdiction", "scopeKey": "DE", "version": 3, "effectiveFrom": "2027-01-01T00:00:00.000Z", "createdBy": "ops-17",
  "rules": { "jurisdictionAllowed": true, "utcOffsetMinutes": 60, "limits": { "deposit": { "month": "100000" } } } }
```

Scopes from general to specific: `global` (`*`), `jurisdiction` (`US`, then `US-NJ`), `currency` (`EUR`, then `DE:EUR`), `game`, `player`. Each field comes from the most specific scope that sets it. `null` removes a limit that a more general scope has set.

- **The most specific value wins, not the strictest.** A `betMax` for the currency `EUR` replaces one for the jurisdiction `DE`, and a game or a player can replace both. What a regulator prescribes therefore belongs in the [floor](#regulatory-floor).
- Which scope can set what: `floor`, `lossFloorAtZero`, `jurisdictionAllowed`, `utcOffsetMinutes`, `authorizationTtlMs`, `maxAuthorizationAgeMs`, `limitRaiseCoolingOffMs` only `global` and `jurisdiction`; `session` also `player`; `limits` and `currencyKinds` not `game`.
- Amounts are minor units of whatever currency is checked. Amounts in `global` or `jurisdiction` apply to every currency alike.
- `version` is the latest version of that scope plus one. Sending the same request again is safe. `INVALID_STATE` names the latest version.
- `effectiveFrom` must not be in the past; without it the version applies now. Of several versions the one that began last applies.
- Offsets are fixed. For daylight saving, write a version for each change of the clocks, effective at the change. Periods are recomputed from 15-minute counters, so nothing needs a rebuild.

### Regulatory floor

`floor` in a global or jurisdiction configuration holds what the licence demands. It is applied after all scopes have been merged, so no currency, game or player configuration can loosen it. With several floors (global, `US`, `US-NJ`) the strictest value of each field counts.

```json
{ "scope": "jurisdiction", "scopeKey": "DE", "version": 4, "createdBy": "ops-17",
  "rules": { "utcOffsetMinutes": 60, "floor": {
    "kycMinLevel": { "bet": 2, "deposit": 2 }, "limits": { "deposit": { "month": "100000" }, "loss": { "day": "5000" } }, "betMax": "10000",
    "currencyKinds": ["real"], "session": { "maxDurationMs": 7200000, "minBreakMs": 900000, "realityCheckIntervalMs": 3600000 }, "limitRaiseCoolingOffMs": 86400000 } } }
```

| Field | Effect |
|---|---|
| `betMax`, `limits.<kind>.<period>`, `session.maxDurationMs`, `session.realityCheckIntervalMs` | the value in force is at most this, also where a scope says `null` |
| `kycMinLevel.bet`, `kycMinLevel.deposit`, `session.minBreakMs`, `limitRaiseCoolingOffMs` | at least this |
| `currencyKinds` | other kinds are refused for bets and deposits. Listing a kind does not allow it |

- **Set `limitRaiseCoolingOffMs` in the global floor.** Without it a configuration may set any time, one millisecond included.
- `session.maxDurationMs` needs `session.minBreakMs`: otherwise a narrower scope could make every pause a break.
- The exemptions `exemptFromKyc` and `exemptFromOperatorLimits` apply to a floor only when a global or jurisdiction configuration grants them (play money). A currency or player configuration cannot exempt anybody from a floor. An exemption lifts the floor's KYC levels or period limits for that kind of currency; `betMax`, `currencyKinds` and `session` hold for every kind.
- Amounts are minor units of whatever currency is played, as everywhere in global and jurisdiction configurations. If the currencies of a jurisdiction differ much in value, the floor must be set for the least valuable one, and exact limits in `DE:EUR`.
- Changing a floor takes a new version of its own scope. It is compared with the latest version, with the one in force at its `effectiveFrom`, and with every one that takes effect before that. If one of them has a floor, the new version must have one that demands at least as much; otherwise it is refused, with the fields in `looser`. So a removal that is scheduled for later does not let a version in between drop the floor early.
- **Loosening or removing a floor** takes `"loosenFloor": true` in the request, beside `rules`, and the new floor written down (`"floor": {}` for none). It is meant for a change of the licence, or for a floor that was entered too strict by mistake. Whoever can write configurations can set it.
- A jurisdiction's floor that is looser than one of a wider scope in force at `effectiveFrom` is refused too, whatever `loosenFloor` says; loosen the wider one first.
- The version of each decision names the row that the floor came from. `GET /v1/configs/effective` shows the combined floor and the values after it.

**Rolling out:** write the version with an `effectiveFrom` some time ahead, check `GET /v1/configs/effective?playerId=&jurisdiction=&currency=` after that instant, and watch decisions by rule. **Undoing:** write a new version with the old content. Rows cannot be changed or deleted. A future version cannot be withdrawn; write another one effective at the same instant, the higher version wins.

## Watching

| Signal | Meaning | Suggested alert |
|---|---|---|
| `GET /ready` 503 | This instance refuses checks; `reasons` | at once. Do not restart it for that: it refuses on purpose. Use `/health` for restarts |
| `onDecision` by verdict and rule | Decisions | a rule that suddenly refuses many more |
| `onFailure` | Every failure that is not the caller's fault | `retryable: false` at once; others by rate |
| `onLag` for `rules-counters` | Counters behind. Meanwhile stakes and deposits go on counting as open authorizations, so limits do not become looser; winnings and refunds are missing, so they can be too strict. This holds for what was posted after a check, with a time-out above the longest post, and not for entries that others post under the client `wallet` | growing for 5 minutes |
| `onLag` for `rules-eligibility` | Player data behind | above 0 for 30 s |
| `onDeadLetter` | An event was not applied | every one |
| `onDrift`, rows in `reconciliation_findings` | Counters differ from the ledger | every one |
| Relay lag of the player service | Self-exclusions on their way | above 30 s |
| Open authorizations older than an hour | Ledger events are not counted | any |

```sql
select count(*), min(created_at) from authorizations where verdict = 'allow' and released_at is null and created_at < now() - interval '1 hour';
-- why was this bet refused?
select * from decisions where kind = 'bet' and subject_id = '<bet id>' order by attempt;
-- which rules applied? config_version lists scope:key@version
select rules, effective_from, created_by from rule_configs where scope = 'jurisdiction' and scope_key = 'DE' and version = 3;
```

The thresholds are starting points, not measured values.

## Reconciliation

The ledger is right by definition. `reconcilePlayer` compares the counters of one player with it, and `reconcileAll` those of every player seen; windows begin and end on a multiple of 15 minutes. Run `reconcileAll` at least once a day over the previous day; there is no scheduler yet.

Compared is every column that a limit uses. In `differences`, `counter` is what is stored and `ledger` what it must be:

| Field | Compared with |
|---|---|
| `staked`, `refunded`, `paidOut`, `deposited`, `entries` | the ledger |
| `returned` | returned stakes, recomputed from the counted entries, each at the time of its stake |
| `wagered`, `netLoss` | what follows from the ledger and `returned` |
| `bookedStaked`, `bookedRefunded`, `bookedEntries` | the ledger: the counted entries (`applied_entries`) are not those of the ledger |
| `buckets` | 0: the number of quarters of an hour whose stakes, refunds, payouts, deposits, returned stakes or number of entries are not those of the counted entries in them, also when all sums are right |

So a stake, payout or deposit that was moved to another day in the counters is found in a window of any length, and `open` refuses.

Not seen:

- An amount that was moved in `player_counters` **and** in the same way in `applied_entries`, within the window. The ledger is asked only for the whole window. The daily run over a single day finds it, unless it stays within that day.
- An amount moved between quarters of an hour with an entry that was counted before migration 004: those do not say what they paid out or deposited, and for these two amounts such a quarter is taken to be right. The sums over the window are compared all the same.

**After the update to migration 004**, a service that is open stays open. But `open` refuses as long as such an entry lies in the last 33 days, so if the service is closed for any reason within that time, [rebuild the counters](#rebuilding-the-counters) first. That is the reason to plan one rebuild with the update: it also makes the old entries comparable. `select count(*) from applied_entries where created_at >= now() - interval '33 days' and (paid_out is null or deposited is null)` says how many there are. Stop all instances of the old version before: they go on writing such entries.

A difference is looked at five times over four seconds, and does not count while the consumer has lag. Then it is stored in `reconciliation_findings` and reported. Nothing is ever corrected by itself.

On a finding:

1. Is the relay of the ledger behind (`relay.lag()`)? Then wait and repeat.
2. Are there open dead letters of `rules-counters`? Fix the cause, replay, repeat.
3. Otherwise counters were lost or changed by hand: rebuild.

Counters below the ledger let players exceed limits. If many players are affected, rebuild at once: that closes the service.

## Rebuilding the counters

**From step 1 until step 5 has passed, no bet and no deposit is accepted.** Announce it. Settlements and refunds go on.

1. Stop every instance of the service. The consumer group must be empty, for the dry run too: with a running instance both end with "the group still has members". The broker can count a killed instance as a member until its session has timed out.
2. Dry run: `npx tsx services/rules/scripts/rebuild-counters.ts rebuild`. Needs `RULES_DATABASE_URL`, `LEDGER_URL` and `KAFKA_BROKERS`. It shows the offsets and changes nothing; to go back, start the instances again.
3. `... rebuild --execute`. It closes the service, resets the offsets, checks that the broker will deliver the events again, copies `player_counters` and `applied_entries`, and clears them together with the marks. If it fails, the counters are unchanged and the service stays closed.
4. Start the service, and wait until the lag of `rules-counters` is 0. `/ready` says `not_serving`.
5. `... open --currency ...`. It refuses while there is lag, an open dead letter, a counted entry without its amounts (from before migration 004), or a single difference in any of the fields above over the last 33 days. If it does not open, find the cause; **do not set `service_state.serving` by hand.**
6. Drop the copies (`..._before_rebuild_...`).

Verdicts, authorizations, limits and the audit trail are not touched. Player data has its own consumer group and stays in force.

## Incidents

**The service is down, or refuses.** The wallet answers bets and deposits with 503 `RULES_UNAVAILABLE`, with `Retry-After` when a retry can help. Players see that play is temporarily not possible; a client should say so and must not present it as a limit. Bets in play are settled and refunded as usual. There is no switch to go on without rules, and the wallet refuses to start with anything but the client of this service.

**The broker is down.** The first 60 s nothing changes. Then every check is refused, because self-exclusions could be on their way. Afterwards everything recovers by itself. Raising `maxEventLagMs` keeps bets going longer and enforces self-exclusions later: a decision for compliance, not for operations.

**The ledger is down.** Bets fail at the ledger. Open authorizations stay open, so limits are too strict until it is back.

**A wrong configuration is in force.** Write a new version. Decisions made meanwhile name the version they rested on:

```sql
select verdict, rule, count(*) from decisions where config_version like '%jurisdiction:DE@3%' group by 1, 2;
```

**A limit was exceeded.** Look at `decisions` (`inputs` has the counters, the open amount and the limits seen), then `reconciliation_findings`. Known ways:

- **A post in flight for longer than `authorizationTtlMs`.** The ledger had no entry when the time was up, the room was given to others, and then the post landed. The excess is the sum of all stakes or deposits that were in flight that long at once, not just one. The period counts them, so nothing further is allowed. Look for `attempt = 1` rows older than the time-out whose ledger entry is much younger; raise `authorizationTtlMs` or find out why the ledger hangs. A bet that is *sent again* after its authorization has expired is not such a way: it is evaluated like a new one.
- **Entries that were posted without a check**, by another program under the client `wallet`. They are counted when their event arrives.
- **A ledger instance and the rules database disagree about the time** at the end of a period.
- For `loss`: the limit is about the result of the period. A player who was ahead can lose more than the limit counted from the best moment ([Limits](#limits)).

## Known limits

- Self-exclusions stuck in the outbox of the player service are not noticed here (see above).
- The player service has no operation to change a KYC level after registration. When it gets one, it must emit `player.kyc_level_set`, in the transaction of the change.
- `authorizations`, `decisions`, `applied_entries` and `processed_events` grow with every bet, `decisions` also with every retry of an allowance that is not posted yet. Only `processed_events` can be pruned, as described in the transport runbook. Rows of the others are needed for retries, refunds and audits; archiving is not solved.
- Limits per currency only; fixed offsets only.
- Append-only is enforced by triggers. There is no hash chain: whoever owns the tables can change history without a trace here.

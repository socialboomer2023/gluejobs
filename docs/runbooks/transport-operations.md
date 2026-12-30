# Event transport: operations

How events get from the ledger, wallet and player databases to their consumers, what is guaranteed, and what to do when something is stuck.

```
service transaction ──> outbox table ──> OutboxRelay ──> Kafka topic ──> consume() ──> effect + processed_events
  (state + event)        (per database)   (one active      (keyed by      (one transaction, then
                                           per database)    player)        the offset is committed)
```

Packages: `packages/contracts/src/events.ts` (schemas), `packages/outbox`, `packages/outbox-relay`, `packages/broker`, `packages/consumer`. Broker settings: [infra/kafka/README.md](../../infra/kafka/README.md). There are no service entry points yet; whoever writes them composes these libraries as shown below.

## What is guaranteed

- **No loss.** An event exists if and only if its state change was committed. It is marked as published only after the broker has acknowledged it, and an offset is committed only after its effect.
- **Effects once, for writes through `tx`.** Delivery is at-least-once: any crash can cause duplicates. `consume` drops them by event id, in the same transaction as the effect. This holds only for what a handler writes through its `tx`. Anything else, such as a call to another service or a write through another connection, can happen more than once and needs its own idempotency key.
- **Dead letters are not applied.** An event in `dead_letters` has had no effect until it is replayed or corrected by hand. Until then the consumer's state lacks it.
- **Order per key.** For one partition key, the first delivery of each event comes in commit order.
- **Unknown means stop, not skip.** An unregistered event halts the relay. An unreadable message goes to `dead_letters`. A consumer with an undecided event type does not start.

### Limits of the order guarantee

- Only within one topic and one key. Between topics (`ledger.entry` and `wallet.reservation`) there is no order.
- A ledger entry that touches several players is keyed by its entry id, with `playerId: null`. It has no order relative to the single-player entries of those players. Take the affected players from the postings, and use effects that commute.
- Two events written by concurrent transactions have no order of their own, even with the same key (for example, one player's entries in two currencies).
- Dead-lettered events are applied late, after others with the same key.
- Adding partitions to a topic breaks the order of events in flight. `createTopics` refuses it.

## Events

| Topic | Events (all version 1) | Key | Emitted by |
|---|---|---|---|
| `ledger.entry` | `ledger.entry.posted` | the player, if the entry touches exactly one; else the entry id | ledger |
| `wallet.reservation` | `wallet.reservation.reserved`, `.settled`, `.refunded`, `.expired`, `.rejected` (`.pending` is registered but not emitted) | the player | wallet |
| `player` | `player.created`, `player.kyc_level_set`, `player.status_changed` | the player | player |
| `rules.limit` | `rules.limit_changed` | the player | rules |

One topic per aggregate, because order exists only within a topic: `reserved` and `settled` of one bet must not be able to overtake each other.

Envelope: `{ id, type, version, key, occurredAt, producer, payload }`. `id` is `<producer>:<outbox id>`, for example `ledger:42`, and is the same in every copy of an event. Amounts are decimal strings in minor units. For ledger periods use `payload.createdAt`, the ledger's own time, not `occurredAt`.

`wallet.reservation.expired` can come twice for one bet: first with `stakeReturned: false`, later with `true`. These are two different events.

Producers store events with `enqueueEvent`, which applies the contract before the insert. A breach fails the request with `INTERNAL` and rolls its state change back, instead of surfacing later as a dead letter. An alert on `breaks its contract` in the service logs finds the bug.

### Versioning

Payloads are strict: an unknown field is an error. So every change of a payload is a new version, an added optional field too.

1. Add `'<type>@2'` to `EVENTS`, beside version 1, with tests. Never edit a version that has been published.
2. Add a handler for version 2 to every consumer of the topic. They refuse to start without one, or without an entry in `ignore`. **Deploy all consumers first.**
3. Deploy the relay of the producing service: it halts at versions it does not know.
4. Let the producer emit version 2 (`enqueueEvent(..., { version: 2, ... })`) instead of version 1.
5. Remove version 1 when no topic, outbox or dead letter holds it any more.

If step 4 comes too early, consumers dead-letter the events as `unknown_event`. Nothing is lost: deploy the consumers and replay.

Changing the envelope itself, or moving an event to another topic, affects every consumer at once: treat it as a migration of its own.

## Relay

```ts
const pool = createTransportPool(url); // createPool with a client-side query timeout of 15 s
const broker = new KafkaBroker({ ...kafkaConfigFromEnv(process.env, 'ledger-relay'), sasl });
await broker.createTopics([{ topic: 'ledger.entry', partitions: 12 }]);
const relay = new OutboxRelay({ pool, broker, producer: 'ledger', hooks });
relay.start();
// on SIGTERM: await relay.stop(); await broker.close(); await pool.end();
```

- **Termination grace period: at least 30 s** (`terminationGracePeriodSeconds`). `relay.stop()` finishes the event in hand and starts no other, which takes at most one publish (15 s with `KafkaBroker`, `publishTimeoutMs` 20 s otherwise), plus the query timeout (15 s) if the database hangs as well: use 60 s to cover that too. A relay that is killed earlier loses nothing; its successor publishes some events a second time.
- Run two instances per database for failover. A Postgres advisory lock lets one publish at a time; if it dies, the other goes on with the first unpublished event. More instances do not add throughput.
- If the holder hangs with an open connection, Postgres ends its transaction after twice `publishTimeoutMs` (40 s by default).
- The relay and `consume` refuse a pool without a client-side query timeout, because a connection that freezes without closing would stop them until a restart. `createTransportPool` sets 15 s; keep it above the statement timeout (10 s), so that the server gives up first and the outcome is known.
- Do not run plain `drain` beside a relay: it does not keep the order.
- Throughput: one event per broker round trip. If the backlog grows while the broker is healthy, this is the limit.

### Alerts

| Signal | Meaning | Suggested alert |
|---|---|---|
| `relay.lag().oldestAgeMs` | Age of the oldest unpublished event | above 30 s |
| `relay.lag().unpublished` | Backlog | growing for 5 minutes |
| `relay.status().lastPassAt` | Last contact with the database | older than 2 minutes: restart the instance |
| `onError`, `consecutiveFailures` | Broker or database trouble | above 5 |
| `onError` with "is not a registered event" | The relay is older than the service, or has the wrong `producer` | at once |
| `consumer.lag()` | Events not processed by the group | growing for 5 minutes, or above what the consumer's own limits tolerate |
| `consumer.status().lastProcessedAt` | Last progress | old while the lag is not zero |
| `onRetry` with `transient: true` | A partition waits for an outage to end | `attempt` above 10 |
| `onDeadLetter` | An event was not applied | every one |

The thresholds are starting points, not measured values. `relay.lag()` reads every unpublished row: do not call it more than every few seconds during a large backlog.

Hooks and errors carry ids, topics, offsets and error messages, never payloads. Database error messages can quote a value, so treat them as internal.

### The relay is stuck at one event

`onError` names the `eventId`. The usual cause is an event the relay does not know: deploy the right version, and it goes on by itself. Never delete the row or set `published_at` by hand; both lose the event for every consumer.

## Consumer

```ts
const pool = createTransportPool(url);
const consumer = await consume({
  pool, broker, group: 'rules-counters', topics: ['ledger.entry'],
  handlers: { 'ledger.entry.posted@1': async (event, tx) => { await tx.query('...'); } },
  hooks,
});
// on SIGTERM: await consumer.stop(); await broker.close(); await pool.end();
```

`packages/consumer/test/activity-consumer.ts` is a complete example. Apply `consumerMigrations` to the consumer's database first.

- **Termination grace period: `handlerTimeoutMs` plus 15 s** (45 s by default): `consumer.stop()` waits for the handlers in hand and then leaves the group. A consumer that is killed earlier loses nothing either.
- Write only through `tx`, await every query, and do not catch a failed statement and go on.
- Never end the transaction in a handler: neither `COMMIT` nor `ROLLBACK`. `tx.query` refuses both, as well as `BEGIN`, `SAVEPOINT` and `SET TRANSACTION`, and the event is dead-lettered. To undo, throw an error.
- The group name is also the key of `processed_events`. Renaming a group applies every event again.
- The pool needs a connection for every partition worked on at once (`partitionsConsumedConcurrently`, default 4), besides what else uses it.

What happens when a handler fails:

| Failure | Reaction |
|---|---|
| Database or a called service unreachable, lock timeout, deadlock, handler timeout, `TransientError`; also when the handler catches such a database error and hides it | The partition waits, with backoff and without limit. Never dead-lettered |
| `NonRetryableError` | Dead-lettered at once |
| Any other error | Tried `maxAttempts` times (default 5), then dead-lettered |

Outages block on purpose. Dead-lettering healthy events during an outage would make counters too low without anyone noticing, and limits computed from them would allow bets they should refuse. A consumer whose lag is too high should make its service fail closed.

If one event blocks its partition for good, for example because its handler always runs into the statement timeout, fix the handler. To set the event aside instead, deploy a handler that throws `NonRetryableError` for exactly that event id, and replay it later.

A message that kills the process each time (out of memory, for example) is not counted as an attempt: the consumer restarts at it again and again. Look for a group whose offset does not move while its members restart.

## Dead letters

```sql
select id, topic, partition, "offset", key, event_id, reason, error, attempts, created_at
from dead_letters where consumer = 'rules-counters' and resolved_at is null order by id;
```

| `reason` | Cause | What to do |
|---|---|---|
| `handler_failed` | Bug in the handler, or data it does not accept | Fix, deploy, replay |
| `unknown_event` | Consumer older than producer | Deploy the consumer, replay |
| `invalid_payload` | Producer broke its contract | Fix the producer. The stored event stays invalid: correct the effect from the source (the ledger), then resolve by hand |
| `malformed` | Not an event of this platform, or on the wrong topic or key | Find who writes to the topic. Usually resolve by hand |
| `id_conflict` | Two different events with one id: a producer's database was restored or recreated and its outbox ids started again | See below |

Replay with the handlers of the running consumer; it is safe while the consumer works, and safe to repeat:

```ts
const { resolved, failed, skipped } = await replayDeadLetters({ pool, group: 'rules-counters', handlers, ids: ['17'] });
```

Without `ids` it takes the 100 oldest. Look at one first, then replay the rest.

A dead letter whose replay has failed 10 times (`maxReplayAttempts`; column `replay_attempts`) is left out from then on, so that it cannot block newer ones, and is listed in `skipped`. Failures during an outage count too. **`skipped` must be empty at the end:** remove the cause and replay those by `ids`, or resolve them by hand. Alert on open dead letters by the query above, not by the result of a replay.
 Resolve by hand only when the event must not be applied, and note why in the incident:

```sql
update dead_letters set resolved_at = now() where id = 17;
```

`raw` holds the exact bytes, which can contain personal data (`reason` of a status change): treat the table like the events themselves.

**After `id_conflict`:** the affected events were not applied. Before the producer starts again after a restore, move its sequence beyond every id used before: `select setval('outbox_id_seq', <highest id any consumer has seen> + 1000000)`. Counters of the affected time must be rebuilt from the ledger. For the player service see also [After a restore of the player database](rules-operations.md#after-a-restore-of-the-player-database): self-exclusions depend on it.

## Replaying a topic

For the counters of the rules service, use its own command, which also closes the service and opens it again: [rules-operations.md](rules-operations.md#rebuilding-the-counters).

### Rebuild a consumer from the start

For instance after a bug in its counters. **The danger:** a consumer whose counters were cleared but whose offsets did not move has nothing to read. It shows lag 0 and no error, its counters are zero, and limits computed from them allow bets they must refuse. `kafka-consumer-groups.sh --reset-offsets` does exactly nothing unless `--execute` is given, and what it prints without it looks like success.

So: **from step 1 until step 8 has passed, nothing may use this consumer's state for a limit check. The service that does must refuse (fail closed).**

`rebuildConsumer` (`@gp/consumer`) does steps 3 to 6 and refuses to clear anything unless the broker confirms that the messages come again. Use it, or its command, rather than doing them by hand. The command shows a dry run unless `--execute` is given, and keeps copies of the tables:

```bash
export CONSUMER_DATABASE_URL=... KAFKA_BROKERS=...
npx tsx packages/consumer/scripts/rebuild-consumer.ts --group rules-counters --topic ledger.entry --clear-table player_activity            # dry run
npx tsx packages/consumer/scripts/rebuild-consumer.ts --group rules-counters --topic ledger.entry --clear-table player_activity --execute
```

Name every topic the consumer subscribes to and every table it fills. By hand:

1. **Refuse limit checks** that depend on this consumer.
2. **Stop every instance of the consumer.** The group must be empty; a killed instance counts as a member until its session times out (30 s). `--describe --members` must list none.
3. **Dry run.** This changes NOTHING. Check that `NEW-OFFSET` is the start of each partition:

   ```bash
   kafka-consumer-groups.sh --bootstrap-server "$KAFKA_BROKERS" --group rules-counters --topic ledger.entry --reset-offsets --to-earliest --dry-run
   ```

4. **The reset itself**, with `--execute`. Repeat it for every topic of the consumer:

   ```bash
   kafka-consumer-groups.sh --bootstrap-server "$KAFKA_BROKERS" --group rules-counters --topic ledger.entry --reset-offsets --to-earliest --execute
   ```

5. **Mandatory: check that the lag is above 0.**

   ```bash
   kafka-consumer-groups.sh --bootstrap-server "$KAFKA_BROKERS" --group rules-counters --describe
   ```

   `CURRENT-OFFSET` must be the `NEW-OFFSET` of step 3, and `LAG` must be `LOG-END-OFFSET` minus `CURRENT-OFFSET`: above 0 for every partition that holds messages. If `LAG` is 0 everywhere, the reset did not happen (usually `--execute` was missing): **do not go on.** Nothing is broken yet; go back to step 4.

6. **Copy and clear the derived state and the marks, in one transaction**, on the consumer's database. The marks in `processed_events` must go together with the counters: with the marks kept, every event is skipped as a duplicate and the counters stay at zero; with the counters kept, everything counts twice.

   ```sql
   \set ON_ERROR_STOP on
   begin;
   create table player_activity_before_rebuild as table player_activity;   -- the copy; one for each derived table
   select count(*) from processed_events where consumer = 'rules-counters'; -- compare with the lag of step 5
   delete from processed_events where consumer = 'rules-counters';
   delete from player_activity;                                             -- every table the consumer fills
   commit;
   ```

   If the count is above the lag, the topic no longer holds all events that had been applied: the rebuilt counters will be too low, and the missing part has to come from the ledger. Do `rollback` and decide first. Check the lag once more after the commit: it must not have fallen.

7. **Start the consumer** and wait until its lag is 0. Look at `dead_letters`: an event that fails again is opened again there, also if it had been resolved before.
8. **Mandatory: reconcile with the ledger.** For every player and currency that is in the copy, in the new table, or in both, compare the new counters with `GET /v1/players/:playerId/activity` as described under [Checking counters against the ledger](#checking-counters-against-the-ledger), over the whole time the counters cover (several windows if it is longer than 366 days). A player missing from the new table is a difference too. **The consumer must not serve limit checks until this passes without a difference.** If it does not pass, keep refusing and find the cause; do not put the copy back beside the new marks.

If something fails before the commit of step 6, starting the consumer is safe: its marks are in place, and it skips what comes again.

### Fill a gap in the topic

For instance after the broker has lost data: on the producer's database, `update outbox set published_at = null where id between ... and ...`. The relay publishes them again under the same ids; consumers that had them skip them. Their order relative to newer events is lost.

Both need the events to exist still, in the topic or in the outbox. For the ledger, `GET /v1/players/:playerId/activity` gives the totals in any case.

## Checking counters against the ledger

`GET /v1/players/:playerId/activity?currency=USD&from=...&to=...` (at most 366 days, `from` inclusive, `to` exclusive) computes stakes, returns, payouts and deposits from the postings. `entries` and `byKind` count every entry that touches any of the player's accounts, `bonus` included; the four amounts count only `cash` and `reserved`, so an entry that touches nothing but the bonus account adds to `entries` and to no amount. `activityDeltas(event)` applies the same rules to one event; summed over a window, the two are equal. Compare only windows that ended at least a minute ago and only when `consumer.lag()` was zero afterwards: an entry gets its time shortly before it commits.

## Broker outage

- Settlements go on, and so do bets and deposits for the first minute. Events collect in the outbox tables.
- Relays and consumers retry with backoff (up to 30 s and 15 s) and recover by themselves. A restart is not needed.
- Afterwards, expect a few duplicates. They show up as `onDuplicate`.
- Services that depend on fresh events see their lag grow and must decide for themselves when to refuse work. The rules service refuses every bet and deposit after 60 s ([why](rules-operations.md#incidents)).
- Watch the disk of the service databases during a long outage: the outbox grows with every event.

## Housekeeping

Nothing is pruned automatically yet. Suggested, once a day:

```sql
delete from outbox where published_at < now() - interval '30 days';                                      -- producer

-- consumer: never the mark of an event with an open dead letter, or replaying that would apply the event a second time
delete from processed_events p
where p.consumer = 'rules-counters' and p.processed_at < now() - interval '60 days'
  and not exists (select 1 from dead_letters d where d.consumer = p.consumer and d.event_id = p.event_id and d.resolved_at is null);
```

`pruneProcessedEvents(pool, group, olderThanMs)` runs the second statement.

Keep `processed_events` longer than the topic retention and the outbox history together. A mark that is deleted while its event can still be delivered allows a second effect. Keep `outbox` as long as you want to be able to publish again.

## Known limits

- The topics are not authenticated: whoever can write to the broker can invent events. Give each service credentials of its own and rights to its own topics in the broker.
- Rows written to an outbox before the transport phase break the contract and would be dead-lettered as `invalid_payload`. **Ledger** rows lack fields of the payload. **Wallet** rows have no `partition_key`, so their key falls back to the bet id, which is not the partition key of the payload (the player). No deployment has such rows; if one ever does, mark them as published before the first start of the relay, and take the totals from the ledger and the states of bets from the wallet.
- If a group's offset falls behind the retention of a topic, Kafka clients continue at the oldest message still there. The gap is reported only as a client log message ("Offset out of range", `onClientLog`). Reconciliation against the ledger finds it.

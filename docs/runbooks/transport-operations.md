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
- **Effects once.** Delivery is at-least-once: any crash can cause duplicates. `consume` drops them by event id, in the same transaction as the effect. This holds for writes through the handler's `tx`; a call to another service from a handler can happen more than once and needs its own idempotency key.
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
| `player` | `player.created`, `player.status_changed` | the player | player |

One topic per aggregate, because order exists only within a topic: `reserved` and `settled` of one bet must not be able to overtake each other.

Envelope: `{ id, type, version, key, occurredAt, producer, payload }`. `id` is `<producer>:<outbox id>`, for example `ledger:42`, and is the same in every copy of an event. Amounts are decimal strings in minor units. For ledger periods use `payload.createdAt`, the ledger's own time, not `occurredAt`.

`wallet.reservation.expired` can come twice for one bet: first with `stakeReturned: false`, later with `true`. These are two different events.

### Versioning

Payloads are strict: an unknown field is an error. So every change of a payload is a new version, an added optional field too.

1. Add `'<type>@2'` to `EVENTS`, beside version 1, with tests. Never edit a version that has been published.
2. Add a handler for version 2 to every consumer of the topic. They refuse to start without one, or without an entry in `ignore`. **Deploy all consumers first.**
3. Deploy the relay of the producing service: it halts at versions it does not know.
4. Let the producer emit version 2 (`enqueue(..., { version: 2 })`) instead of version 1.
5. Remove version 1 when no topic, outbox or dead letter holds it any more.

If step 4 comes too early, consumers dead-letter the events as `unknown_event`. Nothing is lost: deploy the consumers and replay.

Changing the envelope itself, or moving an event to another topic, affects every consumer at once: treat it as a migration of its own.

## Relay

```ts
const pool = createPool(url, { queryTimeoutMs: 15_000 });
const broker = new KafkaBroker({ ...kafkaConfigFromEnv(process.env, 'ledger-relay'), sasl });
await broker.createTopics([{ topic: 'ledger.entry', partitions: 12 }]);
const relay = new OutboxRelay({ pool, broker, producer: 'ledger', hooks });
relay.start();
// on SIGTERM: await relay.stop(); await broker.close(); await pool.end();
```

- Run two instances per database for failover. A Postgres advisory lock lets one publish at a time; if it dies, the other goes on with the first unpublished event. More instances do not add throughput.
- If the holder hangs with an open connection, Postgres ends its transaction after twice `publishTimeoutMs` (40 s by default).
- Set `queryTimeoutMs`. Without it, a connection that freezes without closing stops that instance until it is restarted.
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
const consumer = await consume({
  pool, broker, group: 'rules-counters', topics: ['ledger.entry'],
  handlers: { 'ledger.entry.posted@1': async (event, tx) => { await tx.query('...'); } },
  hooks,
});
// on SIGTERM: await consumer.stop(); await broker.close(); await pool.end();
```

`packages/consumer/test/activity-consumer.ts` is a complete example. Apply `consumerMigrations` to the consumer's database first.

- Write only through `tx`, await every query, do not catch a failed statement and go on, and do not `COMMIT` in a handler.
- The group name is also the key of `processed_events`. Renaming a group applies every event again.
- The pool needs a connection for every partition worked on at once (`partitionsConsumedConcurrently`, default 4), besides what else uses it.

What happens when a handler fails:

| Failure | Reaction |
|---|---|
| Database or a called service unreachable, lock timeout, deadlock, handler timeout, `TransientError` | The partition waits, with backoff and without limit. Never dead-lettered |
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
const { resolved, failed } = await replayDeadLetters({ pool, group: 'rules-counters', handlers, ids: ['17'] });
```

Without `ids` it takes the 100 oldest. Look at one first, then replay the rest. Resolve by hand only when the event must not be applied, and note why in the incident:

```sql
update dead_letters set resolved_at = now() where id = 17;
```

`raw` holds the exact bytes, which can contain personal data (`reason` of a status change): treat the table like the events themselves.

**After `id_conflict`:** the affected events were not applied. Before the producer starts again after a restore, move its sequence beyond every id used before: `select setval('outbox_id_seq', <highest id any consumer has seen> + 1000000)`. Counters of the affected time must be rebuilt from the ledger.

## Replaying a topic

*Rebuild a consumer from the start*, for instance after a bug in its counters: stop it; in one transaction, delete its effects **and** its rows in `processed_events`; set the group's offsets to the beginning (`kafka-consumer-groups.sh --reset-offsets --to-earliest`); start it. If effects are kept and marks deleted, everything counts twice; the other way round, nothing is applied.

*Fill a gap in the topic*, for instance after the broker has lost data: on the producer's database, `update outbox set published_at = null where id between ... and ...`. The relay publishes them again under the same ids; consumers that had them skip them. Their order relative to newer events is lost.

Both need the events to exist still, in the topic or in the outbox. For the ledger, `GET /v1/players/:playerId/activity` gives the totals in any case.

## Checking counters against the ledger

`GET /v1/players/:playerId/activity?currency=USD&from=...&to=...` (at most 366 days, `from` inclusive, `to` exclusive) computes stakes, returns, payouts and deposits from the postings. `activityDeltas(event)` applies the same rules to one event; summed over a window, the two are equal. Compare only windows that ended at least a minute ago and only when `consumer.lag()` was zero afterwards: an entry gets its time shortly before it commits.

## Broker outage

- Bets, settlements and deposits go on. Events collect in the outbox tables.
- Relays and consumers retry with backoff (up to 30 s and 15 s) and recover by themselves. A restart is not needed.
- Afterwards, expect a few duplicates. They show up as `onDuplicate`.
- Services that depend on fresh events see their lag grow and must decide for themselves when to refuse work.
- Watch the disk of the service databases during a long outage: the outbox grows with every event.

## Housekeeping

Nothing is pruned automatically yet. Suggested, once a day:

```sql
delete from outbox where published_at < now() - interval '30 days';                                      -- producer
delete from processed_events where consumer = '...' and processed_at < now() - interval '60 days';       -- consumer
```

Keep `processed_events` longer than the topic retention and the outbox history together. A mark that is deleted while its event can still be delivered allows a second effect. Keep `outbox` as long as you want to be able to publish again.

## Known limits

- The APIs and topics are not authenticated: internal networks only until the gateway plan.
- Rows that were in a ledger outbox before the payload was extended do not satisfy the contract and would be dead-lettered as `invalid_payload`. No deployment has such rows; if one ever does, mark them as published before the first start of the relay and take the totals from the ledger.
- If a group's offset falls behind the retention of a topic, Kafka clients continue at the oldest message still there. The gap is reported only as a client log message ("Offset out of range", `onClientLog`). Reconciliation against the ledger finds it.

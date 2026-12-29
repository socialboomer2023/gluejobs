# Transport Prerequisites Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task by task. Steps use checkbox (`- [ ]`) syntax for tracking.

> **STATUS: EXECUTED. The repository is authoritative.** Differences from the text below: shared helpers are in `packages/broker/src/util.ts` (not `backoff.ts`); `drainExclusive` wraps a failure as `failure: { error }`; `onPublished` reports `byType`; consumer transactions also set `idle_in_transaction_session_timeout`, because a frozen member would otherwise keep an event locked for everyone; relay and consumer are additionally killed with `SIGKILL` as separate processes.

**Goal:** Deliver every committed domain event from the ledger, wallet and player databases to any number of consumers, without losing one and without applying one twice, so that the rules service can build its counters from them and reconcile those counters against the ledger.

**Architecture:** Each service already writes its events to an outbox in the same transaction as the state change. A relay per database, made exclusive by a transaction-scoped Postgres advisory lock, publishes the rows in id order as versioned envelopes to a Kafka-compatible log, keyed by player. Consumers record the event id and apply the effect in one database transaction and commit the broker offset only afterwards; what cannot be processed goes to a dead-letter table. Delivery is at-least-once, effects are effectively-once. A read-only ledger endpoint computes the same per-player activity from the postings and is the reference that consumers are checked against.

**Tech Stack:** TypeScript (npm workspaces), PostgreSQL 16, zod, vitest, `kafkajs` 2.2.4, Apache Kafka 3.7.1 (validation) / Redpanda (local development).

## Global Constraints

- No event loss and no duplicate effect under any single crash (relay, consumer, broker, database connection). Each such claim has a failure-injection test.
- The broker is never a source of truth. The ledger is.
- Existing behaviour of ledger, wallet, player and rng does not change, except for the ledger event payload, the new endpoint and the partition key stored beside each event. Ledger hash material is untouched. No existing test is weakened.
- Money is `bigint` minor units in code and a canonical decimal string in events.
- Validation of anything received never throws; it returns a typed failure. Everything unknown fails closed: it is dead-lettered, blocks, or is refused at start-up; it is never skipped silently.
- Payloads and raw messages are never logged. Hooks and errors carry ids, topics, offsets and clipped error messages only.
- No unhandled rejection from any loop, hook or late promise. A hook that throws, or returns a rejected promise, changes nothing.
- No `Math.random` (a repository test enforces it): jitter uses `crypto.randomInt`.
- Every wait is bounded or cancellable, and `stop()` cancels waits.
- Tests poll for a condition with a generous deadline. No test asserts that something happened within a short real time.

## Scope notes

1. The rules service, `HttpRulesClient` and process entry points (`main`) are not in this plan. The relay and the consumer are libraries that an entry point composes.
2. Service-to-service authentication and broker credentials wait for the gateway and cloud plans. TLS and SASL settings are injected; nothing secret is stored in the repository.
3. **One topic per aggregate, not one per event type.** Kafka orders messages only within a partition of one topic. If `player.created` and `player.status_changed` (or `wallet.reservation.reserved` and `.settled`) were separate topics, a consumer could see the second before the first. So the topics are `ledger.entry`, `wallet.reservation` and `player`, and the envelope's `type` tells events apart. This refines section 4 of the rules and RNG spec.
4. **Event ids are `<producer>:<outbox id>`**, for example `ledger:42`. Outbox ids are per database, so a bare `42` would make a consumer of two services drop one of two different events as a duplicate. As a second line of defence the consumer stores a fingerprint with the id: the same id with different content (say, after a database was restored and its sequence went back) is dead-lettered, not skipped.
5. **Partition key.** Player events: the player id. Wallet events: the player id (the outbox `msg_key` stays the bet id). Ledger events: the player id if the postings touch the accounts of exactly one player, otherwise the entry id. `playerId` in the ledger payload is that player or null. An entry with several players (pots, transfers; none exist yet) has no order relative to the single-player entries of those players; consumers must take the affected players from the postings, and their effects must commute, as sums do.
6. A `wallet.reservation.pending` schema is registered for completeness, but the wallet does not emit that event today.

## Design decisions with their failure analysis

**Exclusive relay.** `SELECT ... ORDER BY id FOR UPDATE SKIP LOCKED` never gives two drainers the same row, but it does not keep order: while drainer A holds rows 1-100, drainer B publishes 101-200, and a key in both ranges arrives out of order. The relay therefore takes `pg_try_advisory_xact_lock` as the first statement of each batch transaction. The lock, the row locks and the `published_at` updates live and die with one transaction on one connection: if the holder dies, Postgres releases all of them together, and another instance continues with the first unpublished row. There is no lease to expire and no leader state to go stale.

*Zombie holder* (its connection is dead but the process still publishes): both the zombie and its successor publish the same rows in the same order from the same starting row, so the *first occurrence* of every event is still in order, and the rest are duplicates that consumers drop. A holder that hangs with a live connection is ended by `idle_in_transaction_session_timeout`, set for the batch transaction.

*Id order against commit order:* sequence values are taken before commit, so a lower id can become visible after a higher one. Events of one key that depend on each other are written under a common row lock (currency chain head, reservation row, player row), hence the later one gets its id after the earlier one committed. For events written by concurrent transactions there is no order to preserve.

**Partial batches.** If publishing row *n* fails, rows before *n* are committed as published, and then the failure is reported. A broker that fails on every tenth message does not cause the same nine to be sent for ever.

**Idempotent producer.** `kafkajs` rolls its sequence number back when a send fails. If the broker had in fact stored that batch and only the acknowledgement was lost, the next *different* message with the same sequence number is acknowledged as a duplicate and silently discarded. So after any failed or timed-out publish the producer is thrown away and a new one, with a new producer id, is created; and publishes through one producer are serialised, so none can slip in between.

**Offsets.** Auto-commit is off. The offset is committed after the handler has succeeded, message by message. A failed message is not skipped: its partition is paused, and it is delivered again after a backoff, while other partitions continue.

**Which failures are dead-lettered.** Malformed or unknown events: at once. Handler errors that look like a fault in the event or the code: after a bounded number of attempts. Infrastructure errors (database or another service unreachable, lock timeout, deadlock): never. They block the partition and are retried until they pass, because dead-lettering a healthy event during an outage would make counters silently too low, and a limit computed from them would let through bets it should stop. Lag is the alarm.

**Swallowed SQL errors.** If a handler catches a failed statement, the transaction is aborted, and Postgres answers `COMMIT` with `ROLLBACK` without raising an error. The consumer checks the command tag; anything but `COMMIT` is a failure, otherwise the effect would be lost and the offset committed.

**Missing handlers.** A topic carries several event types. `consume` refuses to start unless each registered event on its topics has a handler or is listed in `ignore`.

## File structure

```
packages/contracts/src/time.ts               strict ISO instant
packages/contracts/src/events.ts             envelope, payload schemas, registry, parseEvent
packages/contracts/src/activity.ts           PlayerActivity, activityDeltas (event -> per-player deltas), wire schema
packages/db/src/errors.ts                    transientDbCause (moved from services/rng)
packages/db/src/index.ts                     PoolOptions.queryTimeoutMs
packages/outbox/migrations/002_event_columns.sql   version, partition_key
packages/outbox/src/index.ts                 enqueue options, drain (partial progress), drainExclusive, outboxLag
packages/broker/src/types.ts                 Broker, BrokerMessage, Subscription, errors
packages/broker/src/backoff.ts               full-jitter backoff, cancellable sleep
packages/broker/src/memory.ts                InMemoryBroker
packages/broker/src/kafka.ts, config.ts      KafkaBroker, configuration from the environment
packages/broker/test/contract.ts             contract suite for both implementations
packages/outbox-relay/src/index.ts           OutboxRelay
packages/consumer/migrations/001_consumer.sql      processed_events, dead_letters
packages/consumer/src/index.ts               consume, replayDeadLetters, consumerMigrations
packages/consumer/test/                      end-to-end scenario, shared by both brokers
services/ledger/src/activity.ts              the activity query
infra/kafka/                                 README, local-broker.sh
vitest.kafka.config.ts                       npm run test:kafka (*.kafka.test.ts)
docs/runbooks/transport-operations.md
```

`packages/consumer` is separate from `packages/broker` because it needs Postgres and the contracts; the broker package knows nothing of either database or business events.

## Running the tests

```bash
export TEST_DATABASE_ADMIN_URL=postgres://postgres@localhost:5433/postgres
npm test                                             # in-memory broker
KAFKA_BROKERS=localhost:9092 npm run test:kafka      # against a real broker; skipped without KAFKA_BROKERS
```

Outage tests also need `KAFKA_CONTROL=<script>` that accepts `kill` and `start` (`infra/kafka/local-broker.sh`).

---

### Task 1: Event contracts

**Files:** Create `packages/contracts/src/{time,events}.ts`, `packages/contracts/src/events.test.ts`. Modify `packages/contracts/src/index.ts`.

**Interfaces (produces):**
- `isIsoInstant(v: unknown): v is string`: UTC with `Z`, 0-3 fraction digits, a real calendar date.
- `EventEnvelope<P> { id; type; version; key; occurredAt; producer; payload: P }`.
- `EVENTS`: registry `'<type>@<version>' -> { topic, producer, payload: ZodSchema }`; `EventName`, `EventPayload<N>`, `EventOf<N>`, `eventDefinition(type, version)`, `eventsOnTopic(topic)`, `EVENT_TOPICS`.
- `parseEvent(raw: Uint8Array | string | null, source?: { topic; key }): { ok: true; name; event } | { ok: false; reason: 'malformed' | 'unknown_event' | 'invalid_payload'; error: string; eventId: string | null }`.
- `playerIdsOf(postings)`, `solePlayerIdOf(postings)`: the partition key rule in one place.

- [ ] **Step 1:** Failing tests: a valid example of every event; each required field missing; an unknown field at each level; amounts that are numbers, decimals or padded; a payload state that disagrees with its type; `playerId` that disagrees with the postings; unbalanced postings; impossible dates; wrong topic, key or producer; null, empty, non-UTF-8 and non-JSON bytes; `__proto__` keys; deep nesting; property test: `parseEvent` never throws for arbitrary JSON or bytes.
- [ ] **Step 2:** `npx vitest run packages/contracts` fails.
- [ ] **Step 3:** Implement. Objects are strict: adding a field is a new version.
- [ ] **Step 4:** Tests and typecheck pass. Commit `feat(contracts): versioned event envelopes and registry`.

### Task 2: Database helpers

**Files:** Create `packages/db/src/errors.ts`, `errors.test.ts`. Modify `packages/db/src/index.ts`, `db.test.ts`, `services/rng/src/infrastructure.ts` (re-export, same behaviour).

**Interfaces:** `transientDbCause(e): string | undefined`; `PoolOptions.queryTimeoutMs` (default none, unchanged). With it, a connection that has frozen without closing fails its query on the client.

- [ ] **Step 1:** Failing tests: classification table; a TCP proxy that stops forwarding makes a query fail with `queryTimeoutMs`, and the pool then gives out a working connection.
- [ ] **Step 2:** Implement; rng tests stay green. Commit `feat(db): client-side query timeout and transient error classification`.

### Task 3: Outbox: version, partition key, exclusive drain

**Files:** Create `packages/outbox/migrations/002_event_columns.sql`. Modify `packages/outbox/src/index.ts`, `outbox.test.ts`.

**Interfaces:**
- `enqueue(db, topic, key, payload, { version = 1, partitionKey }?)`. Refuses an empty or over-long topic or key and a payload above 512 KiB, inside the caller's transaction. An event the broker can never accept would block the relay for good.
- `OutboxMessage` gains `version`, `partitionKey` (falls back to `key`), `createdAt`.
- `drain` as before, but commits the rows published before a failure and then throws.
- `drainExclusive(pool, publisher, { batch, maxBatchMs, idleTimeoutMs }): Promise<{ leader: boolean; published: PublishedRef[]; more: boolean; failure?: unknown }>`.
- `outboxLag(pool): Promise<{ unpublished: number; oldestAgeMs: number | null }>`.

- [ ] **Step 1:** Failing tests: defaults; limits; failure at the third of five publishes two and then resumes at the third; two concurrent exclusive drains: one is leader, the other publishes nothing; order per key under four competing drainers; holder's backend terminated mid-batch: the other takes over from the first unpublished row and first occurrences are in order; frozen holder is ended by the idle timeout; time-limited batch; lag.
- [ ] **Step 2:** Implement. Commit `feat(outbox): event version, partition key and exclusive ordered drain`.

### Task 4: Producers: ledger payload, partition keys, `BetCheck.betId`

**Files:** Modify `services/ledger/src/ledger.ts`, `services/wallet/src/{wallet,rules}.ts`, `services/player/src/player.ts` and their tests.

**Interfaces:** `ledger.entry.posted` v1 = `{ id, seq, client, idempotencyKey, kind, ref, currency, playerId, createdAt, postings }`. `BetCheck.betId: string`. Partition key as in scope note 5. The player service uses the id as stored (lower case), not as given by the caller, so one player has one key.

- [ ] **Step 1:** Failing tests: for every event that each service writes, building the envelope from the row and parsing it with `parseEvent` succeeds and the partition key is right; entry hash is unchanged by the payload change; the rules stub receives `betId`; a status change with an upper-case id keeps the key.
- [ ] **Step 2:** Implement. Commit `feat(ledger,wallet,player): registered event payloads keyed by player`.

### Task 5: Ledger activity endpoint and client

**Files:** Create `packages/contracts/src/activity.ts` (+ test), `services/ledger/src/activity.ts`, `services/ledger/src/activity.test.ts`; possibly `services/ledger/migrations/002_*.sql`. Modify `services/ledger/src/app.ts`, `packages/ledger-client/src/index.ts` (+ test).

**Interfaces:**
- `GET /v1/players/:playerId/activity?currency=&from=&to=` for `from <= createdAt < to`, at most 366 days. Answers `{ playerId, currency, from, to, staked, refunded, paidOut, deposited, entries, byKind: [{ kind, entries }], firstAt, lastAt }`. `byKind` is a list, because a kind may be any ledger text, `__proto__` included.
- `HttpLedgerClient.activity({ playerId, currency, from, to })`, interface `LedgerActivityReader` (separate from `LedgerClient`; the wallet does not need it).
- `activityDeltas(entry): Map<playerId, ActivityDelta>`: the same rules applied to one event; consumers use it.

| Field | Entry kind | Postings counted |
|---|---|---|
| `staked` | `reserve` | credits to `player:<id>:reserved` |
| `refunded` | `refund`, `expire` | credits to `player:<id>:cash` |
| `paidOut` | `settle` | credits to `player:<id>:cash` |
| `deposited` | `deposit` | credits to `player:<id>:cash` |

- [ ] **Step 1:** Failing tests: each kind; window edges (inclusive start, exclusive end); other players, currencies and similar ids (`p1`, `p10`, `p_1`); sums above 2^53; empty window; every invalid input; repeated query parameters; client: every malformed or inconsistent answer is `LEDGER_UNAVAILABLE`; property test: `activityDeltas` summed over random entries equals the endpoint.
- [ ] **Step 2:** Implement in one SQL statement (one snapshot).
- [ ] **Step 3:** `EXPLAIN (ANALYZE, BUFFERS)` with some hundred thousand entries and one heavy player. Add `journal_entries (currency, created_at)` only if it helps; record the plans.
- [ ] **Step 4:** Commit `feat(ledger): authoritative per-player activity endpoint and client`.

### Task 6: Broker interface and in-memory broker

**Files:** Create `packages/broker/{package.json,src/{index,types,backoff,memory}.ts,test/{contract,memory.test}.ts,src/backoff.test.ts}`.

**Interfaces:**
```ts
interface BrokerMessage { topic: string; partition: number; offset: string; key: string | null; value: Buffer | null }
interface Broker {
  createTopics(topics: { topic: string; partitions?: number }[]): Promise<void>; // idempotent; refuses a different partition count
  publish(topic: string, key: string, envelope: EventEnvelope): Promise<void>;   // resolves once stored; rejects with BrokerError in bounded time
  subscribe(o: { group: string; topics: string[]; handler: (m: BrokerMessage) => Promise<void>; fromBeginning?: boolean }): Promise<Subscription>;
  lag(group: string, topics: string[]): Promise<bigint>;
  close(): Promise<void>;
}
interface Subscription { ready(): Promise<void>; stop(): Promise<void> }
```
- `fromBeginning` defaults to **true**, unlike Kafka clients: a new group must not skip history silently.
- `fullJitter(attempt, { baseMs, maxMs })`, `sleep(ms, signal)`.
- In-memory extras for tests: `setAvailable(false)`, `loseNextAck()`, `crash()` on a subscription.

- [ ] **Step 1:** Contract suite: order per key; groups independent; members share partitions; a failing handler gets the same message again and nothing after it on that partition; other partitions go on; the offset is not committed when the handler failed; a new subscriber resumes from the committed offset; `stop()` finishes the message in hand and none after it, and is idempotent; publishing to an unknown topic rejects; raw poison bytes arrive as they are; `close()`.
- [ ] **Step 2:** Implement in memory. Commit `feat(broker): broker interface, contract suite and in-memory implementation`.

### Task 7: Kafka broker

**Files:** Create `packages/broker/src/{kafka,config}.ts`, `packages/broker/src/config.test.ts`, `packages/broker/test/broker.kafka.test.ts`, `vitest.kafka.config.ts`, `infra/kafka/local-broker.sh`. Modify root `package.json`, `vitest.config.ts`.

**Interfaces:** `new KafkaBroker({ brokers, clientId, ssl?, sasl?, ... })`; `kafkaConfigFromEnv(env)` reads `KAFKA_BROKERS`, `KAFKA_CLIENT_ID`, `KAFKA_SSL`; SASL without TLS is refused.
- Producer: idempotent, `acks: -1`, one request at a time, replaced after a failure. No automatic topic creation.
- Consumer: `eachBatch`, manual commit, heartbeats while a handler runs, a new client per attempt. A supervisor replaces a consumer that `kafkajs` gave up on, so a subscription never dies silently.

- [ ] **Step 1:** Start a real broker; run the contract suite (red, then green).
- [ ] **Step 2:** Failure tests: acknowledgement lost, then a different message with the same key (it must arrive); broker killed and restarted mid-stream; rebalance with two members; handler slower than the session timeout.
- [ ] **Step 3:** Commit `feat(broker): kafka implementation`.

### Task 8: Outbox relay

**Files:** Create `packages/outbox-relay/{package.json,src/index.ts,src/relay.test.ts}`.

**Interfaces:** `new OutboxRelay({ pool, broker, producer, batch?, pollIntervalMs?, publishTimeoutMs?, maxBatchMs?, backoff?, hooks? })` with `start()`, `stop()`, `lag()`, `status()`; hooks `onPublished({ count, lastId, byTopic })`, `onError({ stage, message, consecutiveFailures, eventId?, topic? })`; `envelopeFromOutbox(producer, message)`.
- An event type that is not registered for this producer stops the relay at that row, with an alarm: nothing is lost or reordered, and deploying the right version cures it.

- [ ] **Step 1:** Failing tests: envelope content; outage, then everything is delivered in order; growing backoff that resets; two instances; holder's connection killed mid-batch; hanging publish times out and its late rejection is handled; `stop()` during a batch, a backoff and an idle wait; throwing hooks; unregistered type; no payload in any hook.
- [ ] **Step 2:** Implement. Commit `feat(outbox-relay): exclusive relay from outbox to broker`.

### Task 9: Idempotent consumer

**Files:** Create `packages/consumer/{package.json,migrations/001_consumer.sql,src/index.ts,src/consumer.test.ts}`.

**Interfaces:**
```ts
consume({ pool, broker, group, topics, handlers, ignore?, maxAttempts?, backoff?, handlerTimeoutMs?, fromBeginning?, hooks? }): Promise<Consumer>
type Handlers = { [N in EventName]?: (event: EventOf<N>, tx: Tx) => Promise<void> }
replayDeadLetters({ pool, group, handlers, ids?, limit? }): Promise<{ resolved: string[]; failed: { id: string; error: string }[] }>
```
- `processed_events(consumer, event_id, fingerprint, processed_at)`, primary key `(consumer, event_id)`.
- `dead_letters(id, consumer, topic, partition, "offset", key, event_id, reason, raw bytea, raw_hash, error, attempts, created_at, resolved_at)`; `raw` is bytea because text cannot hold every message (NUL, invalid UTF-8), and a dead letter that cannot be stored would itself be a poison pill. Unique per position and content, so a redelivery does not add a second row.

- [ ] **Step 1:** Failing tests: effect and marker commit together; duplicate; same id with other content; crash after commit and before the offset; crash before commit; malformed, unknown, invalid, NUL and null messages; attempts and then dead letter; `NonRetryableError`; transient error never dead-lettered; swallowed SQL error; handler timeout; concurrent delivery of one event to two members; start-up checks; stop during backoff; replay, repeated and concurrent replay.
- [ ] **Step 2:** Implement. Commit `feat(consumer): idempotent consumer with dead letters and replay`.

### Task 10: Local infrastructure

**Files:** Modify `docker-compose.yml`, root `package.json` (`broker:up`). Create `infra/kafka/README.md`.

- [ ] **Step 1:** Redpanda single node with health check; `infra/kafka/README.md` with topic settings for production (replication 3, `min.insync.replicas` 2, retention). Docker is not available where this plan is executed: the compose file can be parsed, not run.
- [ ] **Step 2:** Commit `chore(infra): kafka-compatible broker for local development`.

### Task 11: End-to-end test, in memory

**Files:** Create `packages/consumer/test/{e2e.ts,e2e.test.ts}`.

- [ ] **Step 1:** Scenario: real ledger over HTTP, relay, broker, activity consumer. 200 concurrent postings for 20 players; duplicates, relay killed mid-batch, consumer crash, broker outage, relay restart. For each player the consumer's row equals `HttpLedgerClient.activity`.
- [ ] **Step 2:** Prove that the test can fail: disable de-duplication and see it go red.
- [ ] **Step 3:** Commit `test(transport): end-to-end activity counters equal the ledger`.

### Task 12: Real-Kafka failure injection

**Files:** Create `packages/consumer/test/{e2e.kafka.test.ts,crash-child.ts}`.

- [ ] **Step 1:** The scenario on real Kafka, with the broker killed (`SIGKILL`) and restarted; a consumer process killed with `SIGKILL` between handler commit and offset commit; two consumers with a rebalance under load.
- [ ] **Step 2:** Commit `test(transport): failure injection against real kafka`.

### Task 13: Documentation

- [ ] `docs/runbooks/transport-operations.md` (contracts and versioning, adding a version, relay and consumer operation, lag alerts, dead letters, replay, ordering and its limits, outages); README; refinements in the rules and RNG spec. Commit `docs: transport operations runbook`.

### Task 14: Verification

- [ ] New test files ten times in a row; full suite three times, and once with four busy loops; typecheck; Kafka suite; no leftover databases, processes or broker data. Report in `.superpowers/sdd/transport-report.md`.

## Self-review

- **Coverage of the brief:** contracts (1), ledger (4, 5), wallet (4), broker (6, 7), relay (3, 8), consumer (9), infrastructure (7, 10), end to end (11, 12), docs (13), verification (14).
- **Deviations from the brief:** aggregate topics; producer-prefixed event ids; `byKind` as a list; extra columns in both consumer tables; `fromBeginning` defaults to true; `Broker.lag` and `Subscription.ready` added.
- **Not solved here:** a message that kills the consumer process each time is not counted as an attempt; publishing is one message at a time per relay; `processed_events` and published outbox rows grow until pruned (runbook).

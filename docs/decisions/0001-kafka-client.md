# 0001: Kafka client

Status: accepted, 2026-12-29. Review when one of the triggers below occurs, and before the first production launch.

## Decision

`packages/broker` uses `kafkajs`, pinned to exactly 2.2.4. Only `packages/broker/src/kafka.ts` and `src/testing.ts` import it. Everything else depends on the `Broker` interface.

## Facts (checked 2026-12-29)

- The last release is 2.2.4 of 27 February 2023, almost four years ago. Treat the library as unmaintained: a fault has to be worked around or patched here.
- MIT licence. Pure JavaScript, no native build, no dependencies of its own.
- `npm audit` reports nothing for it. For a library with little maintenance that is weak evidence.

## Known faults and what the code does about them

| Fault | Handling in `kafka.ts` |
|---|---|
| After a lost acknowledgement the idempotent producer reuses its sequence number, and the next message is confirmed but never stored | A producer that has failed once is replaced; publishes run one at a time |
| Consumers restart in some failure cases and give up in others, also after `stop` | Its own restart is off; `KafkaSubscription` replaces the consumer |
| Consumers of one client share offset state | A client of its own for every producer, consumer and admin |

Default suite: `kafka-client.test.ts` (one publish at a time, producer replaced, rebalance during a batch). Real broker: `broker.kafka.test.ts`.

## Alternatives

| Client | For | Against |
|---|---|---|
| `@confluentinc/kafka-javascript` 1.11.1 (MIT) | Maintained by Confluent, built on librdkafka, has an API close to kafkajs | Native module: platform builds and a C library to patch |
| `@platformatic/kafka` 2.24.0 (Apache-2.0) | Maintained, pure JavaScript | Not evaluated here |

Neither has been tested against our contract suite.

## Consequences

Replacing the client means one new class that implements `Broker` and passes `packages/broker/test/contract.ts`, the outage and lost-acknowledgement tests in `broker.kafka.test.ts`, and `e2e.kafka.test.ts`. Events, topics and group offsets stay as they are. The partitioner must give the same partitions (murmur2, as the Java client and `Partitioners.DefaultPartitioner`), or the order per key breaks at the switch.

Triggers for the replacement: a security advisory for kafkajs; a broker version that drops the protocol versions it speaks; a Node.js version it does not run on; a new fault that loses or reorders messages.

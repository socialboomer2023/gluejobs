# Message broker

The platform needs a broker that speaks the Kafka protocol. Applications see only the `Broker` interface of `packages/broker`, configured by the environment:

| Variable | Meaning |
|---|---|
| `KAFKA_BROKERS` | Required. Comma-separated `host:port` |
| `KAFKA_CLIENT_ID` | Name in the broker's logs and metrics. Default: chosen by the service |
| `KAFKA_SSL` | `true` or `false` (default) |

SASL credentials are not read from these variables: the entry point of a service passes them to `KafkaBroker` from wherever the deployment keeps its secrets. SASL without TLS is refused.

## Local development

```bash
npm run broker:up                # Redpanda in Docker on localhost:9092
```

The compose service has not been started where it was written, because Docker is not available there; only its syntax was checked. The broker code was validated against Apache Kafka 3.7.1 instead, started without Docker:

```bash
export KAFKA_HOME=/path/to/kafka_2.13-3.7.1   # needs Java 11 or later
export KAFKA_DATA=/path/to/throwaway/data
infra/kafka/local-broker.sh start             # stop | kill | clean | status
```

## Tests against a real broker

```bash
KAFKA_BROKERS=localhost:9092 npm run test:kafka
```

Tests that kill the broker also need `KAFKA_CONTROL=$PWD/infra/kafka/local-broker.sh`, with `KAFKA_HOME` and `KAFKA_DATA`; without it they are skipped. Never point these tests at a shared cluster: they create topics and leave them behind.

## Production settings

These belong to the cluster, and the guarantees in the [runbook](../../docs/runbooks/transport-operations.md) depend on them:

- Replication factor 3 and `min.insync.replicas=2`. The producer waits for all in-sync replicas; with one replica, a lost disk loses events that the outbox has already marked as published.
- `unclean.leader.election.enable=false`.
- `auto.create.topics.enable=false`. Topics are created by deployment with `createTopics` and an explicit number of partitions.
- `cleanup.policy=delete`, never `compact`: several events share a key, and all of them count.
- Retention well above the longest time a consumer may be down. An event deleted before a group has read it is gone for that group.
- `offsets.retention.minutes` above the longest time a group may be stopped. When its offsets expire, a group starts from the beginning again; processed events are then skipped as duplicates.
- **Choose the number of partitions generously at the start.** Adding partitions later moves keys to other partitions and breaks the order of events in flight. `createTopics` refuses an existing topic with another count.

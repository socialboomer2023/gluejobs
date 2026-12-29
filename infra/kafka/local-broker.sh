#!/usr/bin/env bash
# A throwaway single-node Apache Kafka (KRaft) for the real-broker tests, where Docker is not available.
#
#   KAFKA_HOME  unpacked Kafka distribution (3.7 or later)
#   KAFKA_DATA  directory for its data, log and pid; removed by `clean`
#   KAFKA_PORT  default 9092
#
#   local-broker.sh start | stop | kill | clean | status
#
# `kill` ends the broker with SIGKILL, for the outage tests. `start` returns once the broker answers.
set -euo pipefail

: "${KAFKA_HOME:?set KAFKA_HOME to an unpacked Kafka distribution}"
: "${KAFKA_DATA:?set KAFKA_DATA to a directory for the broker data}"
PORT="${KAFKA_PORT:-9092}"
CONTROLLER_PORT=$((PORT + 1))
PID_FILE="$KAFKA_DATA/broker.pid"
CONFIG="$KAFKA_DATA/server.properties"
export KAFKA_HEAP_OPTS="${KAFKA_HEAP_OPTS:--Xms256m -Xmx512m}"
export LOG_DIR="$KAFKA_DATA/logs"

running() { [[ -f "$PID_FILE" ]] && kill -0 "$(cat "$PID_FILE")" 2>/dev/null; }

wait_gone() {
  for _ in $(seq 1 300); do running || { rm -f "$PID_FILE"; return 0; }; sleep 0.1; done
  echo "broker did not stop" >&2; return 1
}

case "${1:-}" in
  start)
    if running; then echo "already running"; exit 0; fi
    mkdir -p "$KAFKA_DATA/logs"
    if [[ ! -f "$CONFIG" ]]; then
      cat > "$CONFIG" <<PROPS
process.roles=broker,controller
node.id=1
controller.quorum.voters=1@localhost:$CONTROLLER_PORT
listeners=PLAINTEXT://localhost:$PORT,CONTROLLER://localhost:$CONTROLLER_PORT
advertised.listeners=PLAINTEXT://localhost:$PORT
controller.listener.names=CONTROLLER
listener.security.protocol.map=PLAINTEXT:PLAINTEXT,CONTROLLER:PLAINTEXT
log.dirs=$KAFKA_DATA/data
offsets.topic.replication.factor=1
offsets.topic.num.partitions=4
transaction.state.log.replication.factor=1
transaction.state.log.min.isr=1
group.initial.rebalance.delay.ms=0
group.min.session.timeout.ms=1000
auto.create.topics.enable=false
PROPS
      "$KAFKA_HOME/bin/kafka-storage.sh" format -t "$("$KAFKA_HOME/bin/kafka-storage.sh" random-uuid 2>/dev/null)" -c "$CONFIG" >"$KAFKA_DATA/logs/format.log" 2>&1
    fi
    setsid nohup "$KAFKA_HOME/bin/kafka-server-start.sh" "$CONFIG" >>"$KAFKA_DATA/logs/stdout.log" 2>&1 < /dev/null &
    echo $! > "$PID_FILE"
    for _ in $(seq 1 600); do
      running || { echo "broker failed to start, see $KAFKA_DATA/logs/stdout.log" >&2; exit 1; }
      if (exec 3<>"/dev/tcp/localhost/$PORT") 2>/dev/null; then echo "started on localhost:$PORT"; exit 0; fi
      sleep 0.1
    done
    echo "broker did not answer in time" >&2; exit 1 ;;
  stop) if running; then kill "$(cat "$PID_FILE")"; wait_gone; fi ;;
  kill) if running; then kill -9 "$(cat "$PID_FILE")"; wait_gone; fi ;;
  clean) "$0" stop; rm -rf "$KAFKA_DATA" ;;
  status) if running; then echo running; else echo stopped; fi ;;
  *) echo "usage: $0 start|stop|kill|clean|status" >&2; exit 2 ;;
esac

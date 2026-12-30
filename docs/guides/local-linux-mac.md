# Run everything on Linux or macOS

The same as on [Windows](local-windows.md), which explains the two sites, the test cards and the operator's part in detail. This way was run on Linux with an installed PostgreSQL 16, both with events in memory and with Apache Kafka 3.7.1. macOS and the way with Docker have not been run.

You need Node.js 22 or later, Git, and either Docker or a PostgreSQL 16 whose user may create databases.

```bash
npm install
# Only without Docker:
echo 'DATABASE_ADMIN_URL=postgres://postgres:YOUR-PASSWORD@localhost:5432/postgres' > .env.local

npm run dev:up          # secrets, databases, services, pages, demo data; Ctrl+C stops it
```

- Players: http://localhost:5173/ — Admin console: http://localhost:5173/admin/ — passwords: `~/.gp-dev/dev-credentials.txt`

In a second terminal:

```bash
npm run dev:smoke       # plays an evening through and checks the books
npm run admin:create -- --username your.name --role superadmin --role finance
npm run admin:verify-audit
npm run dev:reset       # with the stack stopped: deletes the databases gp_dev_* and nothing else
```

## Each service as a process of its own, with a real broker

```bash
BROKER=kafka npm run dev:up                                  # Redpanda in Docker
BROKER=kafka KAFKA_BROKERS=localhost:9092 npm run dev:up     # a broker that is there already
```

A process that was killed instead of stopped keeps its place in the consumer group for up to 30 seconds after the next start. Until then new players are not known to the rules service and their deposits wait.

## Settings

In `.env.local` or in the environment, which wins:

| | Default | |
|---|---|---|
| `DATABASE_ADMIN_URL` | PostgreSQL in Docker | |
| `BROKER` | `memory` | or `kafka`, with `KAFKA_BROKERS` |
| `GP_PORT_<NAME>` | see the [plan](../superpowers/plans/2026-12-29-gateway-cashier-backoffice-web.md#state-configuration-and-ports) | ports |
| `GP_TABLE_WINDOW_MS` | 20000 | how long a round takes bets; counts when the table is created |
| `GP_WEB` | on | `off`: without the pages |
| `LOG_LEVEL` | `warn` | |
| `GP_POSTGRES_PORT`, `GP_KAFKA_PORT` | 55432, 19092 | of the containers |

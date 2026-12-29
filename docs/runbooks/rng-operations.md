# RNG service: operations

## When draws fail with `RNG_UNAVAILABLE`

`detail.retryable` says whether waiting helps; `detail.cause` says why. A retry must use the same `(roundId, purpose, drawSeq)`: a draw that was stored although its answer was lost is then replayed, never drawn again. The original error is only in the service's own logs (`cause` of the logged error).

| `retryable` | `cause` | Meaning | Action |
|---|---|---|---|
| true | `reseed_pending` | The generator took a new seed and could not record its commitment in `reseed_log` yet. It refuses to draw until it can. | None: the next draw tries again. If it lasts, check the database and the network to it. |
| true | `CONNECT_TIMEOUT`, `CONNECTION_LOST`, `QUERY_TIMEOUT`, `ECONNREFUSED` and other `E…` codes | The database cannot be reached, does not answer, or no pooled connection was free. `EMFILE`/`ENFILE`: out of file handles. | Check the database, the network and the limits of the host. |
| true | a five-character code | PostgreSQL's SQLSTATE. `55P03`, `57014`: waited too long for a lock or statement. `25006`: connected to a read-only standby. `25P03`: the transaction was idle for too long. `53…`: out of connections, memory or disk. `57P…`: shutting down or starting. | As the code says; the service recovers by itself. |
| false | `seed_source` | The entropy source failed. | Find the cause, then restart. |
| false | `seed_health` | The entropy source returned a seed that failed the health checks. | Take the machine out of service and investigate the source. |
| false | `seed_reuse` | The seed, or the id of its reseed event, is already in the log under another event. Typical for a machine cloned from a running one, or a broken entropy source. | Take the machine out of service; do not just restart. Replace clones with freshly started machines. |
| false | `reseed_hook` | The database answered, but refused the reseed record for a reason a retry cannot cure (login refused, missing privilege, missing table). | Fix the cause, then restart. |

With `retryable: false` the generator has stopped for good and only a restart brings it back. Logged draws can still be replayed.

## Rotating the database credentials

A refused login (`28P01`, `28000`) is not treated as an outage. If the generator has to open a new reseed connection while its credentials are refused, it stops permanently (`reseed_hook`). Rotate so that both credentials are valid for a while, and restart every instance after the rotation.

## Starting

The first seed must be recorded before the service exists. When the database is down or does not answer, `createDrawService` fails within about 4 seconds instead of waiting; the supervisor has to start it again.

## A slow or silent database connection

- A reseed is recorded within 4 seconds or fails. A connection that accepts data but never answers is given up after 3 seconds (measured: the draw fails after 3.0 s). The first draw that meets such an outage holds the chain head for that time, and the draws of all other instances wait for it. If a reseed for another operation is ahead of it, both times add up. While the reseed stays pending, the instance tries again without holding the chain head.
- If the network fails in the middle of recording, PostgreSQL ends that session after 4 idle seconds. Until then other instances cannot record reseeds.
- PostgreSQL ends a transaction of the service that has been idle for 15 seconds, so a hung client cannot keep the chain head. Until then draws of other instances fail with `55P03`.
- The draw connections have no client-side timeout. A draw whose own connection goes silent waits until TCP reports the failure; callers need their own timeout (the RNG client has one).
- `shutdown()` ends the service's own reseed connections within about 2 seconds. The draw pool belongs to the caller.

## Requirements on the log database

- **Synchronous replication.** A draw counts as logged, and a reseed as recorded, when the primary confirms the commit. With asynchronous replication a failover can lose the newest entries although their results were already used.
- The service's role must not own the tables and must not have the `TRIGGER` or `TRUNCATE` privilege.
- Keep the clocks of the service's machines synchronised. The audit reports a draw whose reseed is dated more than 5 seconds after it.

## Not implemented yet

Publishing the head hashes and the round commitments to an external append-only store. Until then an owner of the database who rewrites a whole chain together with its head is not detected (see "What the chains do not prove" in [provably-fair-v1.md](../fairness/provably-fair-v1.md)).

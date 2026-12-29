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

## What a database writer can and cannot do

The logs are hash chains without a secret key. Anyone can compute a correct next hash, so the chains protect against editing the past, **not against somebody who can write to the database**. The triggers stop the service's own role from editing or deleting; they do not stop it from appending. "Owner" below means an owner of the tables or a superuser, who can disable the triggers. All of the abilities were reproduced against a test database.

**Not detected** (`audit` answers `ok: true`):

| # | Ability | Rights needed |
|---|---|---|
| 1 | **Deciding a standard draw in advance.** Append a correctly hashed `draw_log` row for a `(roundId, purpose, drawSeq)` that has not been drawn yet, with a chosen value, and move `chain_head` to it. When the game asks for that draw, the service finds it and returns it as a replay. The audit does not even check that the value fits the request (the RNG client does, and refuses it). | the service role's own `INSERT` and `UPDATE` |
| 2 | Rewriting a whole chain, from any point to the end, together with its stored head. | owner |
| 3 | Closing or revealing a round with a false `closed_at` or `revealed_at`. The service role can do that at the moment of the transition; changing the times afterwards takes an owner. | service role / owner |
| 4 | Deleting or replacing a round that has no fair draws yet. | owner |
| 4a | Inserting a complete, already revealed round with a seed of one's own, and fitting fair draws. It verifies, but its commitment was never shown to a player. | service role |
| 5 | Appending `reseed_log` entries for seeds that were never used. | service role |

**Detected:**

| Change | How |
|---|---|
| an edited value, request, purpose, commitment, client seed or time of a log entry | the entry does not match its hash: `chainOk: false`, `brokenAtSeq` |
| a deleted, inserted or reordered entry in the middle | the links break: `chainOk: false`, `brokenAtSeq` |
| entries cut off at the end | `headMatches: false` (as long as the head was not changed to match) |
| a round's commitment or client seed changed after a fair draw, or the round deleted | `fairMismatches` |
| a forged value of a **fair** draw | `fairMismatches`, but only after the round is revealed. Before that the audit is clean. |
| a damaged or exchanged sealed seed | `roundProblems` |

For fair draws there is a second line of defence that does not depend on the database: the player who noted the commitment before supplying a client seed. A round that was replaced, or a value that was forged, does not verify against that commitment. A writer who sets the client seed of an open round before the player does causes an `IDEMPOTENCY_CONFLICT` when the player's seed arrives; treat that as an incident. **Standard draws have no such defence.**

**Control today: access.**

- The database role of the RNG service is used by the service alone: no other service, no person, no shared credentials. Keep its password in the secret store and rotate it when somebody who could read it leaves.
- Separate roles: the service, operators and auditors (`SELECT` only), migrations (the owner; used only for deployments).
- The service needs no more than: `SELECT` on all tables; `INSERT` on `draw_log`, `reseed_log` and `rounds`; `UPDATE` on `chain_head`, `reseed_head` and `rounds`; `USAGE` on the sequences. This was tested. The repository has no script yet that creates such a role.
- No person has direct write access. Emergency access is granted for a limited time, by a second person, and logged outside this database.
- Only the hosts of the service can reach the database.
- Turn on the server's statement or connection logging for the owner and send it to another system.

**Planned (next plan, not implemented):** a keyed MAC for every log entry, with a key held outside the database and checked on every replay and in the audit, which stops abilities 1, 2, 4a and 5 for anyone without the key; and publishing the head hashes and round commitments regularly to an external append-only store, which also bounds what somebody with the key can change later.

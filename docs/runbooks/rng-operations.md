# RNG service: operations

## When draws fail with `RNG_UNAVAILABLE`

`detail.retryable` says whether waiting helps; `detail.cause` says why. A retry must use the same `(roundId, purpose, drawSeq)`: a draw that was stored although its answer was lost is then replayed, never drawn again. The original error is never in the answer, only in the service's own logs: start the HTTP app with a `logger`, and look for the line at level `error` with the same `code`; its `causeMessage` is the message of the original error, for example what the entropy source reported. Programs that use `DrawService` directly pass `onFailure` instead.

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

## `500 INTERNAL`, "round seed failed its integrity check"

A round's server seed cannot be used, because it does not match the commitment that was published. The service neither draws from such a seed nor reveals it. `detail.roundId` names the round; the log line's `causeMessage` says what is wrong:

| `causeMessage` | Meaning |
|---|---|
| `sealed seed cannot be opened: …` | Wrong seal key, or damaged data. If **many** rounds are affected at once, suspect the key: was it changed, or does this instance have another one than the rest? See "Losing or changing the seal key". |
| `sealed seed does not match its commitment` | The seed or the commitment was replaced by somebody who has the seal key, or by a fault. Treat it as tampering. |
| `revealed seed is missing or malformed`, `revealed seed does not match its commitment` | The record of an already revealed round was changed. Treat it as tampering. |

What to do:

1. Stop offering the round. Nothing is retried successfully until the cause is gone.
2. If the key was wrong, correct it and restart. Nothing else is lost.
3. Otherwise keep the database as it is (a copy for the investigation), run the audit, and compare the row in `rounds` with a backup and with the commitment that was shown to the player. Do not repair the row by hand: that takes disabled triggers and destroys the evidence.
4. If the seed cannot be recovered, the round can never be revealed. Void it under the game's rules and tell the players.

## Losing or changing the seal key

The seal key (`sealKey`, 32 random bytes) encrypts the server seeds of all rounds that are not revealed yet. The service refuses a key that is constant or has fewer than 8 different byte values; that catches placeholders, not weak keys. Generate it with a cryptographic generator, for example `openssl rand -hex 32`, and decode the hex.

If the key is lost:

- Every open or closed round that was not revealed becomes **unrevealable, for good**. There is no way around it. Its fair draws can no longer be verified by anybody, and new fair draws in it fail with the 500 above. Such rounds have to be voided or settled under the game's rules, and players and, where required, the regulator told.
- The audit reports each of them in `roundProblems` ("sealed seed cannot be opened") and stays `ok: false`.
- Not affected: standard draws, the log, rounds already revealed, and replays of draws already made. New rounds work with a new key.

If the key **leaks**, somebody who can also read the database knows the outcomes of all open fair rounds. Close and reveal or void those rounds, and use a new key.

There is no rotation yet: a round does not record which key sealed it, so one instance can use only one key. To change the key, stop creating rounds, close and reveal all open ones, then restart every instance with the new key. Keep the key in a KMS or secret store with a tested backup, separate from the backups of the database.

## When the audit is not `ok`

`GET /v1/audit` reports what it finds and never repairs anything. For every finding: keep a copy of the database first, note the time and the last audit that was `ok`, compare with a backup, and find out who had write access. Do not delete or correct rows. Which changes the audit cannot see: see "What a database writer can and cannot do" below.

| Field | Meaning | Action |
|---|---|---|
| `chainOk: false` with `brokenAtSeq`, `brokenReason` | The draw log was changed at or directly before that entry: edited, or entries deleted, inserted or reordered. Entries after it were **not** checked. | Tampering or a damaged restore. Stop games that use this log until it is explained; take the entry from a backup and compare. |
| `headMatches: false` with `brokenAtSeq: null` | All entries fit together, but the stored head names another end: the newest entries were deleted, or the head was changed. | As above. After a failover or a restore, first check whether the newest transactions were lost (asynchronous replication): draws already used in games may be missing. |
| `fairMismatches` | `seq: null`: a revealed seed does not match its commitment. Otherwise a fair draw disagrees with its round (commitment, client seed, missing round, no client seed on the round) or does not follow from the revealed seed. | The round is not provably fair. Investigate, and decide about its bets under the game's rules. |
| `roundProblems` | A sealed seed that cannot be opened or does not match, a malformed revealed seed, or an unknown state. | See the 500 error above. Many at once: check the seal key of the instance that ran the audit. |
| `seedProblems` | A standard draw names a reseed that is not in the reseed log, or that is dated more than 5 seconds after the draw. | First check the clocks of the machines. A missing reseed: the reseed log was changed, or the draw was not made by the service. |
| `gateChainOk: false` with `gateBrokenAtId`; `gateHeadMatches: false` | The same as for the draw log, for the record of holds and releases. | As for the draw log. It is the proof that no round was drawn while it could be bet on. |
| `gateProblems` | A draw of a round that was on hold was made before its release, or without one. The service refuses that, so somebody wrote to the database. | Tampering. Compare with the engine's round: its verifier reports `drawn_before_lock`. |
| `reseedChainOk: false` with `reseedBrokenAtId`; `reseedHeadMatches: false` | The same as for the draw log, for the reseed log. | As for the draw log. No draw value depends on it, but the proof which seed was used is gone. |

`ok: true` with a jump in `seq` is normal: rolled-back transactions keep their numbers.

## Rounds on hold

`POST /v1/rounds/:roundId/hold` makes the service refuse every draw of a round, in both modes, with `409 INVALID_STATE` and `detail.reason: round_not_released`, until `POST /v1/rounds/:roundId/release`. The game engine puts every round on hold before anybody can see it, and releases it when betting has ended. Rounds that nobody has put on hold are drawn as before, so other callers need no change.

- Both calls are idempotent. The first release counts: `afterSeq` in its answer is the last entry of the draw log at that moment. Every draw of the round must have a larger `seq`.
- A hold is refused for a round that has draws (`round_has_draws`) or was released (`round_already_released`).
- `round_gates` keeps both, append-only and hash-chained, and the audit checks it. A hold without a release is normal: the round was voided, or its id was never used.
- **Only the game engine can hold, release and draw**: its service token is required ([gateway runbook](gateway-operations.md#internal-authentication)). Whoever has the key of the engine, or runs the service with `INTERNAL_AUTH=off`, can also call `release`. The hold prevents mistakes and calls in the wrong order; against a caller who means harm it makes the act visible, because the engine finds the early draw, voids the round and raises an alarm. Preventing it takes the authentication of the gateway phase.

## Test seed sources and seeds in memory

- `DeterministicSeedSource` makes every draw predictable. It carries `testOnly`, and the engine refuses such a source, but only while `NODE_ENV` is exactly `production`, and only when it sees the mark: a wrapper around the source that does not pass `testOnly` on goes unnoticed. The check is a safety net against a wrong configuration, not a protection. Set `NODE_ENV=production` in every real deployment and check in the deployment review which seed source is used.
- The engine erases its own copy of a seed after use. The buffer that the seed source returned belongs to the source and is left alone; it stays in memory until the garbage collector has reused it, and so may appear in a core dump or a swap file. The same is true of the caller's copy of the seal key (the service keeps its own for as long as it runs). Turn off core dumps and swap on the hosts, or encrypt them, and restrict debugger access.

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
| 1 | **Deciding a standard draw in advance.** Append a correctly hashed `draw_log` row for a `(roundId, purpose, drawSeq)` that has not been drawn yet, with a chosen value, and move `chain_head` to it. When the game asks for that draw, the service finds it and returns it as a replay. The value must fit the request (an int in its range, a permutation, a valid index, hex of the right length): the audit checks that for every draw and reports a value that does not fit (`value does not fit its request`). A forged value that does fit is not detected. | the service role's own `INSERT` and `UPDATE` |
| 2 | Rewriting a whole chain, from any point to the end, together with its stored head. | owner |
| 3 | Closing or revealing a round with a false `closed_at` or `revealed_at`. The service role can do that at the moment of the transition; changing the times afterwards takes an owner. | service role / owner |
| 3a | Changing `client_seed_at` of a round together with the dates of its fair draws (and re-hashing them), so that the order commit → client seed looks different. The time is recorded, not hash-chained; the audit only reports a fair draw dated more than 5 s before it. | owner |
| 3b | Evaluating a round for other `purpose`/`drawSeq`/spec labels than the game rules allow, and showing the favourable one. Visible only in the operator's own log; see `docs/fairness/provably-fair-v1.md`, section 6. | the service API |
| 4 | Deleting or replacing a round that has no fair draws yet. | owner |
| 4a | Inserting a complete, already revealed round with a seed of one's own, and fitting fair draws. The audit stays clean: the hashes, the commitment, the revealed seed and every draw re-derived from it are all consistent. Only the player's own record of the commitment (see below) exposes it. Mitigated only by the keyed MAC and external publication listed as next-plan items. | service role |
| 5 | Appending `reseed_log` entries for seeds that were never used. | service role |

**Detected:**

| Change | How |
|---|---|
| an edited value, request, purpose, commitment, client seed or time of a log entry | the entry does not match its hash: `chainOk: false`, `brokenAtSeq` |
| a deleted, inserted or reordered entry in the middle | the links break: `chainOk: false`, `brokenAtSeq` |
| entries cut off at the end | `headMatches: false` (as long as the head was not changed to match) |
| a round's commitment or client seed changed after a fair draw, or the round deleted | `fairMismatches` |
| a fair draw dated more than 5 s before its round's `client_seed_at` | `fairMismatches` (`fair draw is dated before its round got its client seed`) |
| a forged value of a **fair** draw | `fairMismatches`, but only after the round is revealed. Before that the audit is clean. |
| a draw whose value cannot be a result of its request (standard or fair), even when every hash was recomputed | `chainOk: false`, `brokenAtSeq`, `brokenReason: 'value does not fit its request'` |
| a damaged or exchanged sealed seed | `roundProblems` |

For fair draws there is a second line of defence that does not depend on the database: the player who noted the commitment before supplying a client seed. A round that was replaced, or a value that was forged, does not verify against that commitment. A writer who sets the client seed of an open round before the player does causes an `IDEMPOTENCY_CONFLICT` when the player's seed arrives; treat that as an incident. **Standard draws have no such defence.**

**Control today: access.**

- The database role of the RNG service is used by the service alone: no other service, no person, no shared credentials. Keep its password in the secret store and rotate it when somebody who could read it leaves.
- Separate roles: the service, operators and auditors (`SELECT` only), migrations (the owner; used only for deployments).
- The service needs no more than: `SELECT` on all tables; `INSERT` on `draw_log`, `reseed_log`, `round_gates` and `rounds`; `UPDATE` on `chain_head`, `reseed_head`, `gate_head` and `rounds`; `USAGE` on the sequences. This was tested. The repository has no script yet that creates such a role.
- No person has direct write access. Emergency access is granted for a limited time, by a second person, and logged outside this database.
- Only the hosts of the service can reach the database.
- Turn on the server's statement or connection logging for the owner and send it to another system.

**Planned (next plan, not implemented):** a keyed MAC for every log entry, with a key held outside the database and checked on every replay and in the audit, which stops abilities 1, 2, 4a and 5 for anyone without the key; and publishing the head hashes and round commitments regularly to an external append-only store, which also bounds what somebody with the key can change later.

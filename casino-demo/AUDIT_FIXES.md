# Audit fixes applied (user-authorized: FM-001, FM-002, FM-003, FM-005)

Pristine audited source remains untouched in `audit_workspace/src_original/casino-demo`.

## FM-001: outcomes shared across accounts
- `casino/games.py`: RNG input is now `HMAC_SHA256(server_seed, "<player_id>|<client_seed>:<nonce>")` for single-step and multi-step games (new `_entropy_seed`). `fairness()["method"]` documents it. Stored `client_seed` is unchanged, so rounds stay verifiable.
- Not covered: colluding accounts can no longer share a stream, but the plaintext seed in the DB (FM-023), per-player nonces and the other findings are unchanged. Rotate the server seed after deploying. Rounds recorded before this change cannot be replayed with the new formula.
- `tests/test_security_ops.py:144`: the test that pre-computes a winning seed now uses `_entropy_seed` (formula change only).

## FM-002: Fruit Fiesta 100 RTP
- `casino/slots.py:689`: pay scale 0.983 -> 0.83. Exact enumeration: RTP 1.1499 -> 0.9636 (siblings 0.94-0.97; README claim 95-96.5% now true).
- Not done: `monitor.py` EXPECTED_RTP still covers only 6 games; the loose 0.7-1.3 band in `tests/test_video_slots.py` is unchanged. Exact-RTP check added in new test.

## Tests
- New: `tests/test_audit_fixes.py` (cross-account independence, verifiability, exact RTP of Fruit Fiesta 100).
- Full suite (excl. Spark e2e): all pass after the one test adaptation above. Spark e2e not re-run.
- The Tester's exploit tests that asserted the defect (identical streams, scout wins) now show the defect gone.


## FM-003: stored XSS in the back office
- Root cause: `esc()` writes `&#39;` for a quote, but inline `onclick="credit('${esc(name)}')"` is decoded by the browser BEFORE the JS runs, so a username like `x');...//` broke out of the string.
- `casino/web/backoffice.html`: new `ja()` helper (JSON string literal, then attribute-escaped); all 17 inline-handler arguments now use `${ja(x)}` instead of `'${esc(x)}'`.
- `casino/auth.py`: usernames restricted to `[a-z0-9._-]{3,32}` (defence in depth; applies to new accounts only; existing accounts in a live DB should be reviewed).
- `casino/web/index.html`: `ME.name` is now escaped in the player UI pill (self-XSS).
- Not done: no Content-Security-Policy (the back office relies on inline script/handlers); full move to `addEventListener` + CSP is still recommended.

## FM-005: two-person approval gaps
- `casino/platform.py`: `TWO_PERSON_SETTINGS = frozenset(sweeps.DEFAULTS)`: every sweepstakes setting (incl. wheel, tasks, streak, amoe, age_min) needs a second admin; new settings are covered automatically. Audit entries for setting changes now record old and new values.
- `casino/sweeps.py`: hard ceilings on any single free grant (`MAX_SC_GRANT` 100.00 SC, `MAX_GC_GRANT` 1,000,000.00 GC) in settings validation.
- Not done (other findings): sub-threshold finance credits (FM-006), role separation for payouts, issuance-rate alerts (FM-028).
- `two_person=False` still lets one admin change everything; keep it on in any real deployment.

## Tests (updated)
- `tests/test_audit_fixes.py`: 27 tests (RNG, RTP, XSS encoding executed in node, username validation, two-person coverage, caps, audit values).
- `tests/test_sweeps.py::test_http_signup_play_store_redeem` was outcome-dependent on the old shared seed; it now derives the expected balance from the round result.
- Full suite excl. Spark e2e: all pass after these adaptations. Spark e2e not re-run.

## FM-004: one half-open POST froze the whole platform
- `casino/api.py` `serialize` middleware now reads the full request body BEFORE taking the global lock (10 s timeout -> 408, >1,000,000 bytes -> 413, client disconnect handled) and exempts `/healthz` from the lock. Verified live against uvicorn with the Tester's probe: `/healthz` 0.0036 s while a half-open POST is pending (was an 8 s timeout).
- Also closes TS-028 (no body-size limit). Not covered: slow *headers* are handled by the server/proxy, not by this code; a reverse proxy with request timeouts is still recommended.
- The lock itself remains (SQLite single-writer); it is still the only thing masking EV-014 (double payout across processes), so do not run multiple workers.

## FM-007: AML hold control defeated
- `casino/payments.py`: approving or rejecting a withdrawal no longer closes all AML cases. Approving while any case is open raises `aml_case_open` unless `aml_override=True`; the API grants that only to admins (finance still cannot release an AML-held cash withdrawal). Rejecting closes only the automatic `low_wagering_before_withdrawal` case for that request (funds are returned; the ratio is re-checked on each request); all other cases stay open.
- `casino/sweeps.py`: releasing a held redemption no longer closes cases.
- `casino/compliance.py`: `escalated` cases still block (`open_cases` includes them); new `resolve_case` is the only way to close a case (`cleared_by_<staff>` / `reported_by_<staff>`), exposed as admin-only `POST /api/backoffice/aml-cases/{id}/resolve` with a mandatory note, audited. Monitor counts open+escalated.
- Back office: admins get [clear] / [mark reported] links on a player's open cases.
- Behaviour change to be aware of: after an override-approved payout the case stays open and holds that player's later withdrawals until an admin resolves it.

## FM-008: self-exclusion could be shortened
- `casino/compliance.py` `self_exclude`: extend-only (`until = max(new, current)`). No path lifts an exclusion; an expired one can be replaced. Any "revoke exclusion" feature should be a deliberate, staff-approved, cooling-off flow.

## Tests
- `tests/test_audit_fixes.py` now has 36 tests (adds half-open/oversize requests against a live uvicorn thread, extend-only exclusion, AML override/case semantics, API roles). `tests/test_sweeps.py` AML test updated for the new semantics.

## FM-006: finance segregation of duties
- `casino/platform.py`: unapproved staff credits are now capped cumulatively, not per call. In any rolling 24 h, one staff member's unapproved credits and one player's unapproved credits (any staff) may total at most `credit_approval_threshold` (1,000.00; GC on sweepstakes counted at 1/100); anything beyond that needs a second admin (the existing approval flow, which already blocks self-approval). Approved credits do not consume the cap. New `staff_credits` table (created automatically) records maker and approver.
- Segregation of duties: whoever credited a player (or approved a credit to them) cannot approve that player's cash withdrawal or redemption (`segregation_of_duties`). Rejecting is still allowed (it only returns funds). Applies when `two_person` is on.
- Not done: a per-staff hard daily ceiling even with approvals, reason taxonomy, issuance-rate alerts (FM-028), identity uniqueness / multi-account (FM-036).

## FM-009: stuck payouts and deposits
- Unexpected PSP failures no longer surface as a bare 500 with a silent stuck row: deposits stay `pending`, payouts stay `paying` (funds stay ring-fenced) and the caller gets `payment_unconfirmed` / `payout_unconfirmed`.
- New resolver (`PaymentService.resolve_stuck`, `SweepsService.resolve_stuck`, `Platform.bo_resolve_stuck`): asks the PSP what actually happened (`psp.lookup(merchant_ref, direction)`; a real adapter must implement it against the provider's status API) and books it with the SAME idempotency keys as the normal path: PSP paid -> booked as paid; PSP has no payout -> compensating reversal returns funds (status `failed`); deposit charged -> credited; not charged -> `failed`. More than one PSP record, or an amount/currency mismatch -> refused for manual handling. Never retries a payout blindly.
- API: `GET /api/backoffice/stuck-payments` (finance), `POST /api/backoffice/stuck-payments/resolve` (admin); with `two_person` on it needs a second admin's approval (approval kind `stuck_payment`) and is audited.
- Also: `fee_pct` is validated to 0-50 (TS-016: a 100% fee wedged a payout).
- Not done: sweeps *purchases* stuck in `pending` after a PSP charge are not covered by the resolver; no back-office UI for the stuck queue yet (API only); no automatic timeout/scheduler; the MockPSP lookup stands in for a real provider status API.

## Tests
- `tests/test_audit_fixes.py`: 50 tests (adds credit-splitting caps, segregation of duties, stuck withdrawal/deposit/redemption resolution in both PSP outcomes, idempotency, ambiguity refusal, maker-checker).

## Collateral updates (needed by the fixes above)
- `casino/api.py`: simulator-only legacy review route takes `?aml_override=true` (refused in prod); `simulator/simulate.py` uses it for the large-depositor release. Spark e2e: 13 passed.
- `tools/e2e_audit.py` (the 286-check audit script): fixture funding now uses `admin_credit` (FM-006 caps repeated `bo_credit`); AMOE setting change goes through second-admin approval (FM-005); AML release no longer closes the case, an explicit admin resolve does (FM-007); whale funding raised because outcomes are now player-specific (FM-001). Result: 288/288 checks pass (two checks added).
- Final status: pytest 214 passed (excl. Spark e2e) + Spark e2e 13 passed + e2e_audit 288/288.

---
# Medium findings, batch 1 (ledger, payments, game rounds)

## FM-017 ledger tamper-evidence, FM-018 idempotency, FM-045 currency (casino/wallet.py, platform.py, monitor.py)
- Append-only at the DB: triggers refuse UPDATE/DELETE on `postings` and `transactions`.
- Keyed hash chain (HMAC-SHA256, version 1): the key is `CASINO_LEDGER_KEY` or a random `<data_dir>/ledger.key` (0600) created on first start; it must be kept out of the database and backed up separately (losing it makes new-format chains unverifiable). The hash now also covers transaction metadata (type, currency, ref, player, idempotency key). Legacy rows (`hv=0`) still verify with the old formula, so existing databases keep working; new rows are version 1.
- Signed per-account chain heads (`chain_heads`) detect a truncated tail and forged heads.
- The monitor shares the same verifier (`verify_chains`) instead of a second, unkeyed copy.
- Residual risk: someone with both database write access AND the key (or DDL rights plus the key) can still rewrite history; the key must be protected like any signing secret, and an off-box anchor (periodic signed head export) is still recommended.
- FM-018: reusing an idempotency key with a different type/amount/player/legs now raises `IdempotencyConflict` (HTTP 409) instead of silently returning the old transaction. A true replay still returns the original. Still open: no idempotency key on `/api/play` (rounds), staff-supplied credit keys share the global key space.
- FM-045: a posting whose currency differs from its account's currency is refused.

## FM-019 failed payments (casino/payments.py, sweeps.py)
- Declined/unconfirmed deposits and purchases are recorded in a permanent `payment_attempts` table (player, kind, amount, outcome, reason, ref; no card data) instead of being deleted.

## FM-025 minimum stake (casino/games.py)
- Stakes below 1.00 (`min_stake` per jurisdiction, default 100 minor units) are refused; below that, integer payout rounding pushed effective RTP far under the stated one.

## FM-026 open rounds (casino/games.py)
- Abandoned multi-step rounds forfeit after 24 h (`OPEN_ROUND_TTL_HOURS`; payout 0, stake kept, recorded as `{"expired": true}`) when seed rotation or a new multi-step round is attempted, so they no longer block rotation. Policy choice: forfeiture rather than refund, since a refund would let a player void a losing hand. Tell players about it in the rules. There is no background sweeper yet.

## FM-040 / FM-041 payouts (casino/payments.py, sweeps.py, api.py, back office)
- Approving a held withdrawal/redemption re-checks suspension and refuses (rejecting is still allowed).
- The hold reason is persisted on the payment (`hold_reason`, added by an automatic ALTER for old databases) and the back-office queue now shows hold reason, suspension and the number of open AML cases.

## Tests / collateral
- `tests/test_audit_fixes.py`: 65 tests. Two existing tamper tests now DROP the append-only trigger first (they simulate an attacker with DDL rights) and still require the chain to flag it. Two sweeps tests use stakes of 1.00 (the new minimum).
- Status: pytest 242 passed (incl. Spark e2e) and `tools/e2e_audit.py` 288/288.

---
# Medium findings, batch 2 (authentication, access control, defaults)

## FM-031 rate limits / proxy trust (casino/api.py, platform.py)
- `X-Forwarded-For` is read from the RIGHT: the client address is the Nth entry from the right, N = `CASINO_TRUSTED_PROXY_HOPS` (default 1). Forged leftmost entries no longer let a client dodge limits.
- Login lockout is keyed by username AND address, so a stranger cannot lock a victim (or a staff member) out from their own address; a looser per-username ceiling (100 per 15 min; 50 for staff) still slows distributed guessing.
- Not done: limiter state is still in-memory per process (needs a shared store such as Redis before running more than one process).

## FM-032 authentication (casino/auth.py)
- Player passwords: 10+ characters (was 8); new hashes use PBKDF2 600,000 iterations; older accounts verify with their stored count (`iters` column, added automatically) and are re-hashed on their next successful login.
- Login does the hash work for unknown usernames, removing the timing difference.
- Not done: staff MFA/TOTP, breached-password screening, signup `username_taken` still reveals which usernames exist (inherent to username-based signup; use email-based signup with enumeration-safe responses in production).

## FM-033 viewer role (casino/api.py)
- The read-only `viewer` role now gets masked names (`A*** S***`), year-only date of birth, and no transaction list/recent rounds; `support` and above keep full detail. Not done: PII is still stored in plaintext in the database (encryption at rest / field-level encryption is a deployment decision).

## FM-034 insecure defaults (platform.py, Makefile, run.bat, reset.bat, README)
- `Config.from_env()` now defaults to `CASINO_ENV=prod` (fail closed; start-up checks on, docs hidden). Local demos must set `CASINO_ENV=dev` (`run.bat` and `make api` do).
- `make demo` simulates into its own `demo-sim-data` folder instead of wiping the folder `make api` uses; `make clean` and `reset.bat` now ask before deleting.

## FM-043 player account security (casino/auth.py, api.py)
- `POST /api/change-password` (verifies the old password, enforces the minimum, revokes every other session) and `POST /api/logout-everywhere`. Not done: password reset / recovery (needs a verified email or phone, which signup does not collect) and a button for these in the player UI.

## Tests
- `tests/test_audit_fixes.py`: 73 tests. Status: pytest 250 passed (incl. Spark e2e), `tools/e2e_audit.py` 288/288.

---
# Medium findings, batch 3 (reconciliation, reporting, game economics, monitoring)

## FM-016 PSP reconciliation (etl/jobs/recon_psp_settlement.py)
- Adds break types `duplicate_at_psp` (two different PSP references for one payment), `direction_mismatch`, `currency_mismatch` (besides missing/amount). Everything except `missing_at_psp` (possibly just settlement lag) is now a CRITICAL data-quality failure that stops the pipeline; `missing_at_psp` stays a warning. Tests (`tests/test_recon.py`) cover clean, duplicate payout, unknown PSP record, and lag.
- Still circular in one respect: the "our side" is built from our own events; a true bank-statement/clearing reconciliation (FM-020) is separate and not done.

## FM-021 / FM-030 gold tables
- `gold.player_balances` now pivots GC, redeemable SC, locked SC and SC pending redemption, and `customer_liability` includes redeemable + pending SC (GC and locked SC reported but not counted).
- AML `wagered` / `wager_to_deposit_ratio` count cash rounds only (GC/SC stakes no longer inflate it). FM-029's currency mixing in the regulatory report is per-jurisdiction by design (a sweepstakes jurisdiction only has SC), so it was left as is; its "GGR vs ledger" check is still partly circular.

## FM-022 max win (casino/games.py)
- Every round's payout is capped at `max_win` per jurisdiction (default 200 x the maximum stake); capped rounds are flagged `capped`/`uncapped_payout` in the outcome. Not done: the progressive jackpot pool is still not in the ledger, and when a jackpot win is capped the pool is still reduced by the uncapped amount; the house account can still go negative (alerted, see below).

## FM-023 server seed at rest (casino/games.py)
- New server seeds are `HMAC(ledger key, salt)`; only `enc1:<salt>` is stored, so a database copy no longer reveals upcoming outcomes. Existing plaintext seeds keep working and are replaced at the next rotation (rotate the seed after deploying). The key file/env var must therefore be protected like a signing key and backed up separately.

## FM-027 / FM-028 tests and monitoring
- New `tests/test_slot_rtp_exact.py`: exact RTP of all 47 classic-blitz/fruit slots must be 90-99% (this would have caught the 114.99% game; ~90 s). Bespoke slot engines, table games, hold & spin, bingo are still only sampled.
- Monitor: new table-free critical alert `house_negative:<game>` when any game's observed return is significantly above 100% (z > 4 after 3,000 rounds), regardless of whether it has an expected-RTP entry.
- Not done: house-negative balance, issuance-velocity and round-to-ledger reconciliation alerts.

## FM-035 supply chain
- `requirements.lock.txt` pins the exact tested versions. Not done (needs your decision): CI (the repo has Jenkinsfiles), migration tooling to replace ad-hoc ALTERs, and a multi-writer database.

## Not done in this batch, and why
- FM-020 (bank reconciliation / SC liability accounting / fund safeguarding) and FM-024 (RTP disclosure and certification): business/legal/accounting decisions.
- FM-036 (multi-accounting): needs real identity verification (document uniqueness, device signals); a name+DOB check is trivially evaded.
- FM-037, FM-038, FM-039, FM-042, FM-044: product, legal or business policy (redemption rights for restricted players, responsible-gaming feature set, AMOE evidence process, package pricing, sweepstakes structure) - for you and counsel.
- FM-015: the double-payout race is only live if the global lock is removed or several processes share one database; documented, not coded (needs compare-and-set status transitions plus a multi-writer database).
- FM-029 (partly), FM-046, FM-047 (CSP), FM-048 and the LOW/INFO items are untouched.

## Tests
- Status: pytest 307 passed (incl. Spark e2e and the exact-RTP suite), `tools/e2e_audit.py` 288/288.

---
# LOW and INFO items

- **FM-046** compliance events (registration, KYC result, limits, exclusion, suspension, AML cases) now go through the wallet outbox. `Platform.register` runs player creation, accounts and sweepstakes enrolment in ONE transaction, so a failed enrolment leaves no player row and publishes no event.
- **FM-047** `Content-Security-Policy` header on every page and API response (self-only sources, no plugins, no framing, no base tag, forms only to self). It still allows inline script/style because both pages use them; moving them to files and dropping `'unsafe-inline'` is the remaining work. The player session token is still in `localStorage` (cookie-based sessions would need CSRF protection); the player-name escaping was done in batch 1.
- **FM-048 / FM-055** money fields are strict integers (JSON `true`, floats and strings are refused) with an upper bound of 10^12 minor units; malformed VIP/claim kinds return 4xx instead of 500.
- **FM-049** the payments docstring no longer overstates SAQ-A: it says hosted PSP fields are required and the demo checkout form is a stand-in.
- **FM-050** `tools/create_staff.py --reset` fails for unknown usernames, refuses to touch a disabled account unless `--reactivate` is given, and audits as `os:<operator>` instead of `system`.
- **FM-051 / FM-052** already fixed earlier (fee limit; request-body cap).
- **FM-053** `_claim` only turns a duplicate-key error into "already claimed"; other database faults surface.
- **FM-058** per-player throttles: 240 rounds/actions per minute and 20 money operations per minute (`CASINO_PLAYS_PER_MINUTE`, `CASINO_MONEY_OPS_PER_MINUTE`). `tools/stress_test.py` needs these raised.
- **FM-054 / FM-056 / FM-057** informational (design choice, strengths, front-end review): nothing to change.
- Status: pytest 314 passed, `tools/e2e_audit.py` 288/288 (it now runs with the throttles lifted).

---
# Round 2 audit: critical and high findings (FM2-001, FM2-002) + closed-trial companions

## FM2-001 CRITICAL: ambiguous RNG message format (casino/rng.py, games.py, slots.py, api.py)
- New `casino/rng.py` is the ONE place randomness is derived. Message: `v2|<purpose>|<len>:<entropy>|<nonce>[|<block>]` with purpose in {floats, roll, stream, boost} and the entropy length-prefixed, so no player-chosen value can shift field boundaries; the mapping is injective (property-tested). `floats()`, `roll()`, `stream()` and the slot `:boost` wheel (formerly an aliasable `entropy + ":boost"`) all use it. The entropy itself is `<len(pid)>:<pid>|<client_seed>`.
- Secondary defence: client seeds are limited to `[A-Za-z0-9_-]{0,64}` (API 422, service `invalid_params`).
- The published `/api/fairness` method string describes the new format; reference implementation in `casino/rng.py`.
- Seeds created before this change are marked grammar 1 and are retired automatically at the next start-up (revealed, so old rounds stay verifiable under the OLD format; a new seed is created). If a multi-step round is open the rotation is postponed with a warning; rotate once no round is open. Rounds made before the change can no longer be replayed with the new published formula.
- Forensics still advisable: review accounts/redemptions made before this fix for large first-round wins on high-multiplier bets.
- Not done: an independent RNG review/certification; multi-block previews were never executed by the auditors.

## FM2-002 HIGH: payout/approval races (payments.py, sweeps.py, platform.py)
- Compare-and-set transitions: withdrawal `held -> approved|rejected`, `approved -> paying`, `paying -> paid|failed`, deposit `pending -> completed|failed`, redemption `pending_review|held -> approved|rejected`, `approved -> paying`, `paying -> paid|failed`. A second caller (another thread, process or instance) gets `not_held` / `not_pending` before any PSP call or refund. Reject claims the row and posts the refund in ONE database transaction.
- The PSP interface is idempotent per merchant reference (a duplicate payout/charge returns the first PSP reference; a different amount for the same reference is refused). A real adapter must send the payment id as the provider's idempotency key.
- Daily deposit limit, store-purchase limit and redemption limits are checked and recorded in ONE transaction (in-flight deposits/purchases count), so two processes cannot both spend the same allowance.
- Single-writer lock: `Config.from_env()` (the production path) refuses to start a second process on the same data folder (`CASINO_ALLOW_MULTI_WRITER=1` overrides). Verified live: second uvicorn exits with an explanatory message; the first keeps serving.
- Evidence: the thread-race test (`test_fm2_002_threads_racing_approve_and_reject`) fails on the pre-fix snapshot and passes now. The single-process sequential checks pass on both.
- Still true: SQLite remains a single-writer database; a real multi-writer deployment needs a database with row locking, plus PSP-side idempotency and automatic (scheduled) reconciliation.

## Companions from the Tech Lead's "ready only after critical fixes" list
- `CASINO_ENV` must be exactly `dev` or `prod` (a typo such as `production` used to disable every production safeguard).
- A missing `ledger.key` is no longer replaced silently when the database already holds keyed data (the platform refuses to start); a brand-new data folder or a legacy unkeyed one still creates a key.

## Not done (readiness gates or medium findings; need decisions or integrations)
- FM2-003 chargebacks/refunds/webhooks and FM2-004 real identity/age/geolocation: integrations with a PSP and KYC vendor.
- FM2-007 (keyed-chain `hv=0` downgrade), FM2-005/008/009/010 etc. and all other medium/low round-2 findings.

## Tests
- `tests/test_audit_fixes.py`: 99 tests. Status: pytest 329 passed (incl. Spark e2e and the exact-RTP suite), `tools/e2e_audit.py` 288/288.

---
# Round 2 audit: medium findings, batch A (ledger verification, resolver, approvals)

- **FM2-005 ledger downgrade (wallet.py):** `ledger_meta` stores a signed `legacy_cutoff` (the last posting that predates keyed hashing). Every posting after it must be keyed; keyed rows may not be followed by legacy rows; a forged cutoff, a missing signed head, an emptied account or a cached balance that differs from the sum of its postings all make `verify_chain()` report the account. Existing unkeyed databases are adopted at first start with a key and keep verifying.
- **FM2-007 false monitor alarms (wallet.py):** the whole chain check runs in one read transaction (a snapshot), so a monitor connection verifying while another connection commits sees a coherent ledger. The regression test (250 plays with a concurrent verifier) shows 123 false alarms on the pre-fix code and 0 now.
- **FM2-008 approver sees the value (platform.py, back office):** a setting-change request now carries `current` and `value`, its summary reads `change sweepstakes setting 'x': <old> -> <new>` (clipped), and the approval card shows both.
- **FM2-010 stuck-payment resolver (payments.py, sweeps.py):** "the PSP has no record" is only acted on after 15 minutes (`too_recent` otherwise) and after the reference is cancelled at the PSP (`psp.cancel`, new `psp_cancelled` table in the mock; a real adapter must call the provider's void/cancel API). A late execution of a cancelled reference is refused.
- **FM2-011 AMOE segregation (platform.py):** approving a free-entry request is logged (`staff_credits.kind='amoe'`), so the same person cannot then approve that player's redemption. AMOE does not consume the staff-credit cap.
- **FM2-012 redemption AML re-check (sweeps.py, api.py):** approving a `pending_review` redemption now re-checks AML cases opened after the request; with an open case it needs an admin (`aml_override`), as for cash withdrawals. The case stays open.
- Status: pytest 338 passed, `tools/e2e_audit.py` 288/288.

---
# Round 2 audit: medium findings, batch B

- **FM2-009 stuck purchases (sweeps.py, platform.py, api.py, monitor.py):** an unconfirmed coin purchase is now reported as `payment_unconfirmed` (it used to surface as a raw error) and stays `pending`; new `stuck_purchases()` / `resolve_stuck_purchase()` (PSP charged -> coins issued through the same path and idempotency keys as a normal purchase; no charge -> after 15 min and a PSP-side cancel, marked `failed`). The back-office stuck queue and `/api/backoffice/stuck-payments/resolve` accept `kind=purchase`; the monitor's "stuck payments" alert counts stuck purchases and redemptions.
- **FM2-013 staff audit log and approvals (staff.py, payments.py):** audit rows are now HMAC-keyed (legacy rows adopted via a signed cutoff), the log and the approvals table are append-only by trigger (a decided approval and its request fields cannot change), and a signed head detects a deleted tail or emptied log. `payments.decided_by/decided_at` record who approved or rejected a held withdrawal.
- **FM2-019 per-player monitoring (monitor.py):** the monitor lists players (per coin) with 20+ rounds who won at least 2x their stakes with 50.00+ net profit (warning for SC/cash, info for GC).
- **FM2-020 staff MFA (staff.py, platform.py, api.py, back office, tools/create_staff.py):** RFC 6238 authenticator codes (verified against the RFC vectors), one-time use per 30 s step, secret stored masked with a key-derived mask. `CASINO_REQUIRE_STAFF_MFA` (default on in prod): unenrolled staff cannot sign in and prod refuses to start while any active staff account lacks it. Enrol with `tools/create_staff.py --enroll-mfa --username NAME`; the sign-in form has a code field. Not done: recovery codes, per-device trust, MFA for the player side.
- **FM2-018 verifier (tools/verify_round.py):** standard-library-only re-implementation of the published formula so players and auditors can check any round after the seed is revealed.
- **FM2-006 key lifecycle (tools/backup_db.py):** consistent online backup with an integrity check; the ledger key is deliberately not copied and must be backed up separately. (Silent key regeneration was fixed in the round-2 critical/high batch.)
- Not done: FM2-014 identity de-duplication (needs real KYC: document uniqueness, device signals), FM2-015 package economics (business decision), FM2-003/004 gates; the low/informational round-2 items.
- Status: pytest 354 passed, `tools/e2e_audit.py` 288/288.

---
# Round 2 audit: low findings

- **FM2-021 signup atomicity (api.py, auth.py):** credentials are validated BEFORE anything is created (`validate_credentials`), and the player, bonus coins and login are created in ONE transaction, so a late failure leaves no orphan player or bonus.
- **FM2-022 idempotency (api.py, games.py):** `/api/play` accepts an optional `idempotency_key`; a retry returns the original round (`replayed: true`) instead of playing and charging twice; the same key with a different game/stake is a 409. Staff credit keys are now namespaced (`staffcredit:<key>`) so they cannot collide with system ledger keys. Not done: other service-level replays still return the first record without comparing every field.
- **FM2-023 credit tooling:** the credit API now requires an idempotency key (a retry without one used to credit twice) and refuses suspended players. Still credit-only: there is no debit/reversal tool.
- **FM2-025 read-path side effect (api.py):** `/api/me` no longer pays referral rewards; they are paid when the friend's first round or purchase happens.
- **FM2-026 (partly):** `/api/open-round` is throttled. Not done: booking the redemption-fee difference, and moving AML-case closure inside the money transaction.
- **FM2-028 limiter memory (security.py):** expired keys are reclaimed. Not done: scale traps that need infrastructure (shared limiter store, multi-writer database, ETL off the request path).
- **FM2-029 ETL gate (gold_player_balances.py):** the quality gate also rejects negative pending-withdrawal, GC, redeemable-SC, locked-SC and pending-redemption balances. (No dedicated Spark test was added for this.)
- **FM2-031 sanctions screen (compliance.py):** names are normalised (accents, case, punctuation, repeated spaces, word order) before matching. Still a two-name mock list; a real screening vendor is required.
- **FM2-032 unhandled 500s:** an unknown payment id returns 404; `/api/client-log` accepts any JSON body.
- **FM2-033 open rounds (compliance.py, games.py):** `act()` lets a player finish an ALREADY OPEN round after self-excluding or after their state became blocked (KYC, suspension and location still apply); nothing new can be started.
- Not done: FM2-024 (jackpot pool is still an off-ledger counter and is reduced by an uncapped win), FM2-027 (cash-model withdrawal controls), FM2-030 (exact-RTP tests for the bespoke slot engines), and the informational items FM2-034..037.
- Status: pytest 362 passed, `tools/e2e_audit.py` 288/288.

---
# Windows compatibility fix
- The single-writer lock used `fcntl`, which does not exist on Windows (the app would have crashed at start-up there). It now uses `msvcrt.locking` on Windows. This path could not be run in the Linux build environment, so it is untested on a real Windows machine.
- `run_trial.bat` sets `CASINO_REQUIRE_STAFF_MFA=0` so the closed-trial first login works (staff two-factor is on by default in `prod`).
- `run_trial.bat` / `run.bat` check whether the port is free (default 8000, override with `set CASINO_PORT=8001`) and print the owning process id instead of a bind error.
- Reef Blaster "Out of ammo" banner: for sweepstakes accounts it now names the coin, offers "Open the Store" instead of the cash-model "Add 1,000.00", and offers "Play with Gold Coins" when the Gold Coin balance still covers a shot.
- **Regression fixed (found by manual UI testing):** the minimum stake (1.00, FM-025) made Reef Blaster spam HTTP 422 because the UI still offered bets of 0.10-0.50 (and defaulted to 0.50 on Sweeps Coins). The bet steps now start at 1.00, the stake field minimum is 1, the default after switching to SC is 1.00, the shooter's `stakeC()` never sends less than 1.00, and the error text names the real range.

---
# Lag investigation (Reef Blaster "stops, then starts again")

Measured, not guessed (Linux build box; scripts in the session scratchpad):
- **Server cost per shot is tiny:** about 1.2 ms of service time (one database commit per round), 3.5 ms median / 6.5 ms p99 round trip over real HTTP, `/api/history` 2.4 ms. Not the cause on this box.
- **Background monitor does not freeze gameplay:** a full ledger verification took 148 ms for 18k postings and 666 ms for 89k postings, but the longest stall seen by other threads was 21 ms. The monitor's regular checks cost about 21 ms.
- **Headless-browser run (AUTO fire, 100 s):** no frame over 100 ms, one 53 ms long task. Shots per 10 s varied between 12 and 37 because the game itself caps bullets in flight at 10 and slows firing when 12 results are queued.
- **CONFIRMED CAUSE:** my own per-player speed limit (FM-058, 240 rounds/minute). The UI fires once per 190 ms while the button is held or AUTO is on (up to 316 shots/min; a 60 fps display fires faster than the 30 fps headless browser did, which reached 222/min). Replaying the UI cadence against the real server: shot 241 at 45.7 s was refused with 429 ("too many attempts, try again in 1 minute"), 76 of 395 shots were refused in 75 s, and the UI switched AUTO off and stopped firing until the player clicked again.
- **Another non-bug pause:** when the balance is low, the game reserves each bullet's stake and waits ("Waiting for your shots to land...") until results come back.

Fixes: the default limit is now 600/minute (`CASINO_PLAYS_PER_MINUTE`); when the server does say "too many requests" the shooter pauses for 3 s and keeps AUTO on instead of switching it off; the per-round blocked-state check no longer deep-copies every setting on each shot (about a quarter of the per-round CPU). New `tools/lag_probe.py` measures disk commit time and shot round trips on the player's own machine. Not testable here: Windows disk/antivirus commit cost, GPU rendering on a real display, and sound playback.

---
# Fixes before the trial session (round 3 audit, "Immediate" list)
Each has a regression test in `tests/test_trial_fixes.py`; the tests were first run against the audited version, where they failed.
- **FM3-012 / game options:** every game accepts only the options it uses; roulette bets only type, amount and value; `/api/play` and `/api/act` bodies are limited to 16 kB. Old tests that sent options no game reads were corrected.
- **FM3-006, FM3-056 / login floods:** password hashing runs outside the global lock with a cap on parallel hashes; all sign-in attempts are counted (20 per account and address, 120 per address, per 15 minutes), before the slow check, so parallel guesses cannot outrun the limit; 10 sessions per player. `/api/config` is cached. Measured live with 20 clients: a shot takes about 56 ms (audit: about 7 s).
- **FM3-002, FM3-015, FM3-047 / signed records:** the app and every staff tool refuse to start when the ledger or audit signature records are missing or were made with another key, or when the server seed does not match its published hash. `CASINO_ADOPT_LEGACY=1` adopts a pre-signature database, once and on purpose. Stray spaces around `CASINO_LEDGER_KEY` are ignored. Audit entries and their signature are written together, and a deleted entry is no longer covered by the next one (FM3-052).
- **FM3-003 / restore:** every server start begins a new seed; rounds open across a restart keep theirs, which is published once they end. A restored backup also signs everybody out and refunds open rounds. Not covered: a data folder copied by hand gets a new seed, but its open rounds stay open.
- **FM3-058 / backup and monitoring:** folder names with `#`, `%` and `?` work; a backup is compared with its source table by table; `--restore` added and tested live. Event ids are random, so events after a restore are not dropped as duplicates (FM3-030).
- **FM3-053 / event files:** a half-written line is removed and the event sent again.
- **FM3-001 / packages:** $49.99 now carries 50 SC and $99.99 carries 100 SC. A package whose SC could be turned into more than its price cannot be saved, and one saved earlier is not sold.
- **FM3-008 / paytables:** the published slot and scratch prizes follow the return setting; the page fetches them again when a game or paytable is opened. The wrong sentence in the shooter help is gone.
- **FM3-026 / staff sign-in:** being asked for the code no longer counts as a failure, success clears earlier mistakes, 20 failures per address instead of 5. `CASINO_GEO_HEADER` without `CASINO_TRUST_PROXY` is refused in prod. Two-factor is on in `run_trial.bat`, with step-by-step set-up (`create_staff.py --enroll-missing`).
- **FM3-085 / Windows launchers:** Windows line endings (kept by `.gitattributes`), an interrupted install is noticed and finished, settings do not leak into the command window, `reset.bat` deletes nothing while the casino runs. NOT run on Windows: checked as text only.

---
# Fixes before production (round 3 audit, roadmap section 2)
Everything here runs against the MOCK payment and identity vendors. It does not make the platform ready for real money, and it is not a statement of legal compliance.
Tests: `tests/test_preproduction_fixes.py`, `test_preproduction_payments.py`, `test_preproduction_reports.py`, and `tools/browser_preproduction.js` for both web pages.

- **FM3-005, FM3-046 / one person (identity.py, compliance.py):** a second sign-up with a matching name and the same birth date is refused with a neutral message; exclusion covers every account of the person. False names still get past it.
- **FM3-043, FM3-013 / where prizes go (payouts.py):** payout account in the player's own name (password needed, a changed one waits 24 hours), card money returns to the card first, 14 days' wait after a card payment.
- **FM3-007 / money that comes back (disputes.py):** refunds, disputes, returned payouts, signed provider messages applied once, staff debit. Coins already used become a debt held back from later prizes.
- **FM3-016, 019, 021, 044 / payout states:** no refund unless the provider confirms that no money moved; the fee is fixed when the prize is requested; messages say what really happened.
- **FM3-010, 040, 022, 023, 017 / compliance (aml.py):** coin rules for totals, speed, declined cards and little play; staff can open cases; a reported case stays on hold until another admin releases it; players no longer see that a review exists.
- **FM3-004 / prizes of excluded players and closed states:** prizes already won can be collected. Setting `wind_down`; counsel must confirm. The play-through is not waived.
- **FM3-018, 033, 041 / free entry:** the arrival date decides, search and paging for staff, the store stays closed with real payments until the mailing address is set.
- **FM3-036, 025 / games:** the page shows the capped prize; an unfinished round ends at its present value instead of being lost. The cap and the rule are published.
- **FM3-057, 037 / player protection:** operator maximum for the daily purchase limit, loss limit, hourly reality check, acceptance of the rules, own-data download, account closing, yearly prize list.
- **FM3-039, 048, 052, 034 / tamper checks (anchors.py):** date and licence are signed too, approvals are signed, and an old copy of the database is refused at start.
- **FM3-029, 045, 050, 053, 054 / reports:** a payment difference marks the report "not reconciled" instead of stopping it; players counted once; tax on the daily net; refunds and disputes included; new alerts become cases.
- **FM3-032 / location:** checked at sign-up as well; state header supported. A location vendor is still missing.
- **Older tests changed because the rule changed (none deleted):** expired rounds, ledger row version 2, sign-up location, hidden hold status, the $5,000 maximum, Sweeps Coins counted in the AML table, prizes of excluded players.
- **Not done, needs others:** the real vendors (FM3-011, FM3-009), legal opinions per state, game and random-number certification. Not run here: Windows launchers and the Python browser tools (their sign-up was updated).

---
# Short-term fixes (round 3 audit, roadmap section 3, and the jackpot pool)
Still against the MOCK payment and identity vendors; not a statement of legal compliance and not clearance for real money.
Tests: `tests/test_shortterm_games.py`, `tests/test_shortterm_staff.py`, and new checks in `tools/browser_preproduction.js`.

- **FM3-020, 064, 049, 070 / repeated requests:** a key stands for one exact request (a different amount, game or player with it is refused, 409); every round has a key, every move a number (`seq`), so a lost answer can be asked for again. Buttons on both pages lock and keep their key until the server has answered.
- **FM3-027 / free entry:** a note is always needed; above 250 SC per staff member in 24 hours a second admin approves; an alert above 1,000 SC in total.
- **FM3-028, 072, 082 / settings:** VIP grants and tasks have ceilings, a partial change keeps the other fields, an approval made for an older version of a setting is refused.
- **FM3-069, 089 / approvals:** a request lapses after 72 hours (`CASINO_APPROVAL_TTL_HOURS`), and when its requester is no longer active; suspension is checked again when a credit is approved.
- **FM3-073 / start in prod:** refused with fewer than two active admins or without two-person approval, unless `CASINO_ACCEPT_SINGLE_ADMIN=1`. `run_trial.bat` sets it, for a closed trial only.
- **FM3-055, 084 / roles:** viewers get no names, reasons, codes or transactions and cannot search by name; lifting a suspension needs a reason, and one for fraud, disputes or legal reasons needs finance or an admin.
- **FM3-031, 042, 059, 060, 083, 087 / monitoring:** figures per coin, a two-sided check for all games of pure chance (upper limit for games of skill), alerts for a changed staff log, waiting prizes, many free entries and a jackpot difference; a slow alert service no longer holds up the page. Prizes: minimum 10 SC, 5 open requests per player, paged queue.
- **FM3-038, 056 / speed:** ledger, staff-log and health scans run outside the global lock.
- **FM3-063, 065, 066, 076, 088 / game and page texts:** Double is hidden above the maximum stake, the stated returns are the exact or simulated ones (`casino/returns.py`), a balance carries the coin of its round, dice targets end at 96.
- **FM3-078 / return setting:** the setting is now the real return of the game (before, it was a share of a nominal 96%). Saved settings are converted once so that players keep getting what they got.
- **FM3-086 / play-through:** a changed multiplier counts for coins given from then on.
- **Jackpot pool (FM2-024):** the Grand pool is an account of the main ledger; an existing pool is booked once at the first start. Known and unchanged: Gold of the Titans returns more at small stakes, because the Grand is paid in full from a stake of 10.00. Above a pool of about 10,318.00 the best return passes 100%; the back office then shows a note. Changing that is a decision about the game.
- **Older tests changed because the rule changed (none deleted):** small prizes in tests switch the minimum off, free-entry approvals carry a note, reinstating carries a reason, one-admin starts say so, viewers see "held" instead of the reason, paytables follow the real return.
- Not run here: the Windows launchers and the Python browser tools (both were edited).

---
# Fixes after audit round 4
Still against the MOCK payment, identity and location vendors. Not a statement of legal compliance and not clearance for real money.
Tests: `tests/test_round4_restore.py`, `tests/test_round4_rules.py`, and new checks in `tools/browser_preproduction.js`, `tools/e2e_audit.py` and `tools/sweeps_pipeline_check.py`.

- **FM4-001 / reports:** jackpot entries in the ledger no longer stop the pipeline.
- **FM4-002, 050, 052 / restore (recovery.py):** the replaced database is compared with the backup; protections are put back, payments since then are listed, and the casino stays closed until an admin has settled and checked them. The restore mark is signed. Cancelled rounds do not count as play-through.
- **FM4-003, 011, 048, 056 / who is who:** names in every script and one spelling of birth dates; impossible names and dates are refused; similar names open a case instead of a refusal.
- **FM4-004, 028 / play-through:** counted per grant of coins, with the factor of that grant.
- **FM4-005, 010, 041 / money-laundering rules:** split requests and earlier play no longer avoid the low-play rule; nightly findings can open a new case; rules skipped by a crash are caught up.
- **FM4-006, 016, 020, 022 / second person:** needed for payouts of players with a recent, open or reported case, however the amount is split; large cash payouts wait for review; take-backs have a daily total.
- **FM4-007, 008, 012, 019, 043, 044 / provider messages (disputes.py):** early or unfitting messages are kept, tried again and shown to staff; cash disputes, refunds and late charges are booked; debts can be settled.
- **FM4-013, 023, 025, 042 / payouts:** not to a card that returned the money, cash goes back to its source first, small remainders of closed accounts can be collected, later card purchases count for the waiting period.
- **FM4-014, 047, 055, 057 / tampering:** staff accounts and payout accounts are signed, missing last rows are noticed, a staff action and its log entry stand or fall together, the database refuses nonsense values.
- **FM4-015, 017, 051, 064 / amounts on the page:** nothing above the win limit is shown, the Grand is shown for the chosen stake, Mines and Hi-Lo cash out at the limit, the rules say that the return is lower where the limit applies, and the page says that the spin has already decided the jackpot pick.
- **FM4-018, 036, 063, 066, 067 / player page:** the break message stops autoplay, automatic fire and keys, and a reload does not restart the hour; no birth date is filled in; typed search text is not run; closing an account needs the password.
- **FM4-009, 046, 053 / start:** production needs a trusted source for the state; forwarded addresses are ignored unless set up; `run.bat` does not open the trial's data.
- **FM4-021, 024, 030, 031, 035, 039, 040, 058, 065, 068 / operations:** staff-log checks on time, a crash at start does not block the next one, honest "reconciled", nothing hidden in the pipeline page, private data folder, failed staff sign-ins logged, events and withdrawals on the right day, support does not see that a case was reported, the last admin cannot be switched off.
- **FM4-026, 027, 029, 032, 033, 037, 038, 045, 049 / accounts and games:** no free-entry coins for excluded players, referral rewards follow refunds, tax list per person, complete own-data file, deletion really deletes, no double for excluded players, safe upgrades.
- **Older tests changed because the rule changed (none deleted):** production settings carry a state header, closing an account sends the password, a restore is opened by an admin first.
- **Not fixed, on purpose or because others are needed:** real vendors and certified maths (FM4-062), one process with one SQLite file (FM4-061), Windows never tried (FM4-054; launchers edited as text), the return setting stays in the play answers because players need it to check a round (FM4-059), the shortest and longest exclusion period (FM4-060). The last two are the owner's decision.

---
# Two small faults found while setting up AWS (25 December)
Found by the developer on the first AWS test server, not by an audit. Tests: `tests/test_preproduction_reports.py`, `tests/test_sweeps.py`.

- **Run pipeline answered with error 500 in an almost empty casino.** Three causes, each hidden behind the one before: the back office read
  the report files its own way and stumbled over a report without rows (it now uses `read_table`, like the jobs); a casino without any event
  had no event table; the sum of an empty ledger is NULL and counted as "not balanced". A ledger that has entries is checked as strictly as
  before. A mistyped data folder still ends in an error, now with a clear text, and no longer creates that folder.
- **One test failed now and then by chance:** `test_redemption_needs_1x_play_then_pays_out_after_review` expected "not enough coins", but with
  bad luck in its random rounds less than the minimum of 10 SC was left. The test now switches the minimum off first. The casino was right.
- **Texts corrected:** GUIDE.md on deleting personal data, README.md on the sweepstakes reconciliation (it exists, see `tools/sweeps_pipeline_check.py`).
- **Windows, new facts:** `run_trial.bat` started on the owner's laptop on 21 December and `run.bat` on 24 December. `backup.bat`, `restore.bat`,
  the present `run_trial.bat` and the pipeline on Windows are still untried.

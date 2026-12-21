# TESTER INDEPENDENT FINDINGS (Phase A) — TS2-001 … TS2-016

Scope: /home/user/gluejobs/audit_workspace_v2/src_fixed/casino-demo (read via sandbox copy `tester/sandbox`). Interpreter: pre-installed venv, used only as interpreter.
Tests: `tester/sandbox/audit_tests/` (copied to `tester/tests/`). Run from `tester/sandbox` with `python -m pytest -s audit_tests/<file> -p no:cacheprovider` (some need `PYTHONPATH=.`).
All testing used throwaway temp dirs, the mock PSP, TestClient or localhost-only uvicorn; no external network, no real data.
Counts: CRITICAL 0 · HIGH 1 · MEDIUM 9 · LOW 6 · INFORMATIONAL 1 (see end). Nothing here is "independently verified" — these are my own reproductions; see limitations in TESTER_COVERAGE_GAPS.md.
Comments in code mentioning audit/FM ids were treated as claims only.

---
## TS2-001 — HIGH — Wallet/payments: approve/reject (and approve/approve) races create money and double-pay when more than one request is processed concurrently
- Module: casino/payments.py `review_withdrawal` (l.222-250), `_payout` (l.252-264); casino/sweeps.py `review_redemption`/`_pay`; casino/api.py middleware `serialize` (l.205-262).
- Description: `review_withdrawal` reads status (`_get`), then acts, with no transaction/compare-and-set around the read-check-write. The ONLY thing preventing a race is the process-global `asyncio.Lock` in api.py middleware ("SQLite is single-writer, so API calls run one at a time"). Nothing prevents or detects a second worker/instance (`uvicorn --workers N`, two containers on shared volume): `Wallet._lock`/`RLock` is per-process, SQLite `BEGIN IMMEDIATE` only protects the individual ledger post, not the status check. Concurrent approve+reject on the same held withdrawal: approve pays the PSP and books `withdrawal_paid` (pending −amount); reject books `withdrawal_reversal` (pending −amount, cash +amount). Result: player is both paid by PSP AND refunded; `pending_withdrawal` goes negative; trial balance stays 0 (so the "ledger balances" check does not catch it).
- Evidence (REPRODUCED, two variants):
  1. Real HTTP, two uvicorn processes (ports 8771/8772) on one data dir, 30 held withdrawals (10,000 of 50,000 each), simultaneous approve→A and reject→B as admin: **4 of 30 pairs returned 200 to both**; DB afterwards: trial_balance 0, 4 `pending_withdrawal` accounts negative, 4 players with cash back at 50,000 whose payment also has a PSP payout record; PSP withdrawal records 20 vs 18 payments in status `paid`. (Script: `tests/seed_mi.py`, race script in scratchpad described in TEST_EXECUTION_RESULTS.md §3.)
  2. Threads, one Platform, service layer (API lock bypassed), `tests/test_probe3.py::test_approve_reject_race_single_process_services`: 14 of 15 trials ended with cash 50,000 + PSP payout + pending −10,000.
  3. Two Platform objects on one DB, concurrent approve+approve: **2 PSP payout records** for one withdrawal (`test_multi_instance_same_db`).
- Expected: one decision wins, the other gets `not_held`; exactly one PSP payout. Actual: see above.
- Single-process default deployment is protected by the lock (the TestClient/API path serialises) — so exploitability requires multi-worker/instance or lock bypass (client-disconnect cancellation behaviour of the middleware not tested: UNVERIFIED). There is no startup guard or doc-enforced check against multiple workers.
- Recommendation (document only): atomic status transition (`UPDATE … WHERE status='held'` + rowcount, inside the same transaction as the ledger post), PSP idempotency key per payment, startup guard/advisory lock for single-writer assumption.
- Test: tests/test_probe3.py, tests/seed_mi.py. Status: REPRODUCED. Confidence: high.

## TS2-002 — MEDIUM — Multi-instance: daily deposit limit bypass, same-key IntegrityError 500, and "database is locked" (no busy_timeout)
- Module: casino/payments.py `deposit` (l.128-159), casino/infra.py `connect` (no `busy_timeout`).
- Description: limit check (`_deposited_on` counts only `completed`) and insert are separate; pending deposits are not counted, so concurrent deposits all pass. Same idempotency key sent concurrently to two instances: second gets raw `sqlite3.IntegrityError` (UNIQUE payments.idempotency_key) → unhandled 500. SQLite connection has no busy timeout, so writers fail instantly with `OperationalError: database is locked`.
- Evidence (REPRODUCED, two Platforms/threads): limit 100,000; four concurrent 100,000 deposits → 300,000 deposited, one `OperationalError('database is locked')` (`test_deposit_limit_race_multi_instance`); same-key concurrent → `IntegrityError('UNIQUE constraint failed: payments.idempotency_key')`, 1 PSP charge (`test_same_key_concurrent_deposit`). Same-process threads at service level showed no errors (6 threads×40 plays: trial balance 0, chain OK, no drift).
- Impact: responsible-gaming deposit-limit control can be exceeded; errors on contention. Single-process API path is serialised. Status REPRODUCED (service level). Confidence: high. Test: tests/test_probe3.py.

## TS2-003 — MEDIUM — Signup creates orphan players (and mints bonus coins) when the second validation step fails
- Module: casino/api.py `signup` (l.374-393) vs casino/auth.py `create_user` (l.46-60).
- Description: API validates password ≥ 8 and username ≥ 3; `P.register()` then runs (player row, accounts, sweeps enrolment, **signup bonus GC+locked SC issued**, events); only afterwards `AuthService.create_user` enforces password ≥ 10 and `^[a-z0-9._-]{3,32}$`. A 8–9 character password or a username with e.g. a space/`!` returns 422 but the registered player and bonus remain. No cleanup; username stays free so it can be retried indefinitely (limited only by 20 signups/hour/IP).
- Evidence: `tests/test_probe2.py::test_orphan_bonus` — 3 attempts with password `abcdefgh9` → 3×422, `players`=3, `users`=0, **45,000,000 minor GC (450,000 GC) issued** to unreachable accounts; also `test_api_500s` showed username `Bad Name!` → 422 after registration. Confirmed in probe1 too.
- Impact: ledger issuance, events/ETL, regulator report, player counts polluted by never-usable accounts; AML/KYC records for people who never completed signup. Status REPRODUCED. Confidence high.

## TS2-004 — MEDIUM — Ledger hash-chain "keyed v1" protection can be downgraded: rows marked hv=0 verify with the unkeyed formula and skip the signed-head check
- Module: casino/wallet.py `verify_chains` (l.99-124), `chain_digest` (l.88-92); no trigger prevents `ALTER`/DDL; `hv` column attacker-controlled.
- Description: verification chooses the digest by the row's own `hv`. An attacker with DB write access (the threat the keyed chain is documented to resist) drops the `postings_no_update` trigger, changes an amount, recomputes the *unkeyed* SHA-256 (needs no secret) and sets `hv=0`. Chain verifies; the head-MAC check runs only when the last row has `hv==1`. No requirement that a chain never regresses to v0.
- Evidence (REPRODUCED): `tests/test_probe1.py::test_ts2_chain_downgrade` — account credited 5,000; amount rewritten to 999,999 with hv=0 + recomputed hash; `verify_chain()` returned `[]` (no broken chain). (Trial balance/cache-drift checks would still flag the imbalance unless the attacker also balances the counter-leg and cache; not attempted.)
- Expected: tamper detected. Actual: not detected by chain verification. Status REPRODUCED. Confidence high.

## TS2-005 — MEDIUM — Staff audit log is unkeyed, has no DB-level protection, and tail deletion is undetectable
- Module: casino/staff.py `audit` (l.134-142), `verify_audit` (l.144-151).
- Description: SHA-256 chain with no secret and no stored head/anchor; no append-only triggers (unlike postings). Deleting the most recent rows leaves a valid chain; anyone with DB write can recompute the entire chain after editing history.
- Evidence (REPRODUCED): `test_ts2_tail_truncate_audit` — delete latest audit row → `verify_audit()` still True; UI/API shows "intact" (`/api/backoffice/health` `audit_chain_ok`).
- Impact: maker-checker/approval evidence can be erased silently. Status REPRODUCED. Confidence high.

## TS2-006 — MEDIUM — AMOE approval mints redeemable SC with a single `finance` user, outside two-person/segregation controls; same user can then release the payout
- Module: casino/platform.py `bo_review_amoe` (l.347-350), `_assert_not_funder` (l.204-212), api.py `bo_amoe_review` (l.662-665); casino/sweeps.py `amoe_review`.
- Description: staff credits are threshold-limited, approval-gated and logged in `staff_credits`, and `_assert_not_funder` blocks the crediting staff from approving that player's payout. AMOE approval (finance role) issues SC (5.00 default, counts only 1× play-through) directly via `coins.issue` — not logged to `staff_credits`, no second person, no per-staff limit. `bo_review_redemption` checks `_assert_not_funder` only against `staff_credits`, so the same finance user who approved the AMOE can approve that player's redemption.
- Evidence (REPRODUCED): `test_amoe_sod_bypass` — `fin-1` approves AMOE (+5.00 SC), player plays through, redeems; `fin-1` approves → status `paid` (two_person=True).
- Impact: one insider + an accomplice account can mint and cash out SC; limited by 1 AMOE/day/account and signup rate limits, but unlimited accounts (see TS2-010). Status REPRODUCED. Confidence high (design gap; intended business rule UNVERIFIED).

## TS2-007 — MEDIUM — Redemption in `pending_review` can be approved by `finance` even if an AML case was opened after the request (no admin override), unlike cash withdrawals
- Module: casino/api.py `bo_redemption_review` (l.649-655) vs `bo_review` (l.667-675); casino/sweeps.py `review_redemption`.
- Description: admin role is demanded only when the redemption row's status is already `held`; open AML cases are not re-checked at decision time for `pending_review`. Cash withdrawals re-check `open_cases` at decision.
- Evidence (REPRODUCED): `test_redemption_aml_after_request` — redemption `pending_review`, AML case opened, finance token approves → HTTP 200, status `paid`.
- Impact: AML hold bypassed by a non-admin role; inconsistent with the cash path. Status REPRODUCED. Confidence high.

## TS2-008 — MEDIUM — Failed/ambiguous PSP charge during a coin purchase leaves a permanent `pending` purchase that no stuck-payment tooling covers
- Module: casino/sweeps.py `purchase` (l.276-322); `stuck_*`/`resolve_stuck` only for `payments` and redemptions; casino/monitor.py `stuck_payments` alert counts `payments` only.
- Description: only `ComplianceError` from `psp.charge` is handled (row deleted + attempt recorded). Any other exception (timeout, network) propagates as 500 with the row left `pending` and no `payment_attempts` entry. A retry with the same idempotency key returns the pending row. No stuck listing, no resolve path, no monitor alert; if the PSP actually charged, the player paid and never receives coins.
- Evidence (REPRODUCED, mock PSP made to raise): `test_purchase_stuck` — row `pending`; `bo_stuck_payments(0)` → `{'payments': [], 'redemptions': []}`; retry returns `pending`.
- Status REPRODUCED. Confidence high.

## TS2-009 — MEDIUM — Fail-open environment flag: any CASINO_ENV other than the exact string "prod" disables all production safeguards
- Module: casino/platform.py `Config.startup_problems` (l.34-37), `from_env` (l.24-32); api.py (`prod = cfg.env == "prod"`).
- Description: `CASINO_ENV=production` / `Prod ` (typo/natural value) is treated as dev: mock-PSP/KYC/geo/no-staff start-up refusals skipped, Swagger/OpenAPI exposed, no HSTS, and `sweeps_only` defaults False (cash deposit/withdraw model enabled with the mock PSP).
- Evidence (REPRODUCED): `test_env_production_typo` — `Config(env="production").startup_problems(0) == []`; `Config.from_env()` with CASINO_ENV=production → `sweeps_only False`.
- Status REPRODUCED. Confidence high.

## TS2-010 — MEDIUM — No identity de-duplication: unlimited accounts per person, each with a sign-up bonus
- Module: casino/platform.py `register`; casino/sweeps.py `enroll`; casino/compliance.py `register`.
- Description: no uniqueness on name/DOB/state/payment instrument; KYC is a mock that accepts any DOB. Each registration receives 150,000 GC and 2.00 locked SC. Only rate limit: 20 signups/hour/IP.
- Evidence (REPRODUCED): `test_multi_account_bonus` — five registrations with identical name/DOB all verified, 5×2.00 locked SC issued.
- Mitigation claimed in docs (KYC vendor) is a MOCK by design; severity assumes real launch. Winnings from locked SC are redeemable, so farming has real cost to the operator. Status REPRODUCED. Confidence medium-high.

## TS2-011 — LOW — Sanctions screen is exact-match after strip/lower: internal whitespace/diacritics bypass
- Module: casino/compliance.py `_kyc_check` (l.95-101).
- Evidence: `test_sanctions_bypass` — "Ivan  Sanctioned" (two spaces) → `verified`; "Ivan Sanctioned" → `rejected`. Mock list, so LOW; shows no normalisation requirement carried over to a real adapter. REPRODUCED.

## TS2-012 — LOW — Unhandled exceptions → HTTP 500
- (a) `POST /api/backoffice/withdrawals/{id}/review` with unknown id: `payments._get` does `dict(None)` → 500 (api.py l.671). (b) `POST /api/client-log` with a JSON list body: `body.get` AttributeError → 500 (unauthenticated). 
- Evidence: `test_api_500s` (500, 500). Error-rate alert (>2% 5xx) can be driven by unauthenticated requests to (b). REPRODUCED.

## TS2-013 — LOW — Idempotency key replay with different parameters silently returns the first result (payments/purchases/redemptions)
- casino/payments.py `_by_key` used before validation (l.129-131, 179-181); sweeps `purchase`/`redeem` likewise. Wallet-level post() does detect conflicts, but the payment layer returns the original record for a different amount/package.
- Evidence: `test_idem_diff_amount` — deposit key "k" 1000 then 90000 → both return amount 1000, balance 1000; withdrawal key reuse 500 vs 700 → 500. A client that reuses keys believes the second request succeeded. REPRODUCED.

## TS2-014 — LOW — Self-excluded (or newly blocked) player cannot finish an open multi-step round; stake is forfeited after TTL
- casino/games.py `act` (l.243-247 `assert_can_play`) and `expire_open_rounds`.
- Evidence: `test_selfexcluded_open_round` — mines round open, self-exclude 1 day, `act` → `self_excluded`; 25h later expiry settles with payout 0 (balance 99,000 of 100,000). Consumer-fairness/RG design question. REPRODUCED.

## TS2-015 — LOW — Public progressive pool makes olympus-gold's Grand positive-EV above a threshold (advantage play), contrary to a flat "~96% incl. jackpots" claim
- casino/slots.py `TitanGold` (l.215-263), `/api/jackpots` is unauthenticated and shows the pool.
- Evidence: Monte-Carlo 400,000 rounds at stake 10.00 with pool at seed (5,000.00): RTP 97.56% total (Grand part 3.00%, 24 Grand hits, so wide CI), RTP excl. Grand 94.56%, Grand probability 6e-5/round → break-even pool ≈ 9,070 (seed 5,000). Players can wait for pool > ~9,070 and bet ≥10.00. Estimate has large statistical uncertainty (24 hits); status REPRODUCED (statistical), confidence medium.

## TS2-016 — LOW — Ledger HMAC key is generated next to the database in the data dir
- casino/platform.py `_ledger_key` (l.91-104). The docstring says to keep it outside backups' reach, but the default location is `<data_dir>/ledger.key` beside `casino.db`, so a copy of the data dir (backup, support bundle) yields both; the server seed is also derived from it (games.py `_derive_seed`), so seed-secrecy and chain integrity share one key. CODE-READING-ONLY (file mode 0600 confirmed in code, not by test).

## INFORMATIONAL
- TS2-I01 — Negative results (areas probed with no defect found): role × endpoint matrix for all 19 back-office routes (viewer/support/finance/admin/none/player token) matched the documented roles (`tests/test_matrix.py`); stored-XSS probe with hostile payloads in player name, AML rule/detail, suspension reason, audit detail, approval summary, AMOE note across 8 back-office tabs and the player page: no script execution, payload rendered as text (`tests/seed_xss.py`, Playwright, localhost) — only the views opened were covered; statistical RTP of dice (targets 2/50/98), coin, wheel, fruit-slots, crash (1.01/2/100), scratch, roulette(red), peg-drop within ~2.5σ of theory (`tests/test_rtp.py`); ledger verify cost ≈5 s/1M postings (not a DoS concern at demo scale); same-process thread contention (6 threads×40 plays) produced no corruption.

## Severity totals
CRITICAL 0 · HIGH 1 (TS2-001) · MEDIUM 9 (TS2-002…010) · LOW 6 (TS2-011…016) · INFORMATIONAL 1.

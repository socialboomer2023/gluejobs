# TESTER — Independent Findings (Phase A)

Role: TESTER (adversarial). Target: `src_original/casino-demo` ("WINDFALL"), tested in sandbox copy `tester/sandbox` (application code unmodified; only `audit_tests/`, `tests/` copies and `results/` scripts added).
Evaluator output was **not** read. This list is my own and is **not self-certified**; every item is labelled REPRODUCED / CODE-READING-ONLY / UNVERIFIED.
Test IDs refer to `tester/sandbox/audit_tests/*.py` (copies in `tester/tests/`); scripts/outputs in `tester/results/`.
Convention: the audit tests assert the SAFE behaviour, so a failing test = defect confirmed. Line numbers are from the pristine source.

## Summary table

| Sev | Count | IDs |
|---|---|---|
| CRITICAL | 2 | TS-001, TS-002 |
| HIGH | 9 | TS-003, TS-004, TS-005, TS-006, TS-007, TS-008, TS-009, TS-010, TS-011 |
| MEDIUM | 12 | TS-012 … TS-023 |
| LOW | 9 | TS-024 … TS-032 |
| INFORMATIONAL | 4 | TS-033 … TS-036 |

Totals: 36 findings (2 / 9 / 12 / 9 / 4). Positive controls that held are listed at the end.

---

## CRITICAL

### TS-001 — Game outcomes are identical across accounts for the same (client_seed, nonce): a free "scout" account reveals guaranteed wins for any other account
- **Severity:** CRITICAL (systemic game-integrity / financial manipulation) · **Module:** games / RNG · **Status:** REPRODUCED · **Confidence:** High
- **Where:** `casino/games.py` `play_game` L363-385 (`seeds = (self.server_seed, client_seed, nonce)`), `_next_nonce` L295-298 (nonce is per player, starts at 0), `floats` L110, `roll` L115; `casino/slots.py` `stream` L30. One **global** server seed (`_load_seed` L258) is shared by all players; `client_seed` is chosen by the player on every request (`PlayIn.client_seed`, `api.py` L135) and GC and SC rounds use the same stream.
- **Description:** Outcome = f(server_seed, client_seed, nonce) with no per-player/per-account component. Any two accounts at the same nonce using the same client_seed get the same result, independent of coin (GC/SC/cash) and stake. Because the nonce of a fresh account is 0 and an account can raise its nonce freely with 1-unit GC rounds, a syndicate (or one person with many free accounts) can: (1) use free GC "scout" accounts to *observe* the result of (client_seed X, nonce k) at ~zero cost, (2) store winning pairs, (3) place the real SC/cash stake only where the pair is a known win. Sign-up bonus gives every scout 1,500 GC; multi-accounting is unrestricted (TS-013).
- **Evidence:** `test_outcome_is_not_shared_across_accounts_for_same_client_seed_and_nonce` — with a *real random unknown server seed*, a GC round and an SC round on two accounts at nonce 0 with seed "shared" gave the identical roll. `test_scout_accounts_find_guaranteed_win_for_sc_account` — 78 scout accounts (1 GC unit, dice target 2) found client_seed `x77` that wins; a fresh SC account played it at nonce 0 with stake 2.00 SC and won 97.00 SC (48.5x). Existing repo tests only prove replay determinism, never cross-account independence.
- **Repro:** `cd tester/sandbox && ../venv/bin/python -m pytest -q audit_tests/test_audit_game.py -k "shared_across or scout"`.
- **Expected vs actual:** Expected: an observer cannot learn another account's future outcomes (per-player server seed or server-generated per-player entropy; client seed committed before the round). Actual: outcomes are public-once-observed and re-usable.
- **Impact:** House edge can be converted into player edge at will; SC wins are redeemable for USD (limited by $3,000/day base redemption cap, manual review, max stake 500). In cash jurisdictions the same applies to real money. Dice target 2 (2% pairs) found in ~50 free scouts; crash x100 (~1%) similar. Scales with accounts.
- **Recommendation (document only):** per-player (or per-round) server-side entropy mixed into the stream; commit/reveal per player; rate-limit/ID-bind accounts; re-audit RNG against GLI-19.

### TS-002 — "Fruit Fiesta 100" pays back >100% (player-favourable); tests and monitoring cannot detect it
- **Severity:** CRITICAL (negative house edge on a live game) · **Module:** slots · **Status:** REPRODUCED (statistical) · **Confidence:** High
- **Where:** `casino/slots.py` L689 `_fruit("fruit-fiesta-100", "Fruit Fiesta 100", 100, 0.983, scatter_w=3, fs=(8, 10, 12))`; calibration constant `0.983`; engine `ClassicBlitz.play` (L149).
- **Evidence:** `results/rtp_fruit.txt`: 250,000 spins RTP 1.1385 ±0.0182; 125,000 spins (other seed) 1.1590 ±0.0271; `results/rtp_fruit2.txt` stakes 100/10,000/50,000 → 1.107–1.109 ±0.036; `results/rtp_all_slots.txt` (50k spins × every slot): 1.1709 ±0.0419 flagged OVER100, the only slot whose 95% CI excludes ≤100%. Pooled ≈ 1.12. All other 65+ slots measured within noise of 93–100% (several point estimates 0.99–1.00 with wide CI — see coverage gaps). Docs claim ~96% ("RTP measured over 200k+ simulated rounds", `games.py` docstring). Allowed in every jurisdiction (`config/jurisdictions.json`).
- **Why undetected:** `tests/test_video_slots.py::test_fruit_machines` L241 asserts only `0.7 < paid/(stake*n) < 1.3` (8,000 spins); `casino/monitor.py` L25 `EXPECTED_RTP` lists only 6 classic games, so no slot gets an RTP alert (`_games` L258).
- **Repro:** `../venv/bin/python ../results/rtp_fruit.py` (≈ 1 min).
- **Expected vs actual:** expected ≈ 96%; actual ≈ 111–117% ⇒ house loses ~12 cents per unit staked; at max stake (500.00) EV ≈ +60 per spin.
- **Recommendation:** recalibrate/remove game; tighten tests to CI-based RTP assertions per game; add all games to monitor; independent maths certification.
- **Limitation:** statistical estimate from ≈3×10^5 spins (CI shown); exact RTP requires full enumeration (UNVERIFIED to better than ±0.02).

---

## HIGH

### TS-003 — One unauthenticated half-open HTTP request freezes the whole platform (global lock held while request body is read)
- **Sev:** HIGH (arguably CRITICAL for availability) · **Module:** api middleware · **Status:** REPRODUCED (live local uvicorn) · **Confidence:** High
- **Where:** `casino/api.py` `serialize` middleware L187-210: `await lock.acquire()` (L192) then `await call_next(request)` — FastAPI reads/validates the body inside `call_next`, i.e. while holding the single global asyncio lock.
- **Evidence:** `results/slowloris_probe.py`: baseline `/healthz` 0.06 s; after opening one socket that sends `POST /api/login` with `Content-Length: 1000` and 10 body bytes, `/healthz` from another connection times out (8 s, no response); after closing the socket, 0.0035 s. No auth required. (Local sandbox server on 127.0.0.1 only.)
- **Impact:** a single client can deny service to all players and staff indefinitely (no body-read timeout by default). Also `/api/backoffice/run-pipeline` deliberately blocks all traffic (docstring L595).
- **Recommendation:** do not hold the global lock during I/O; per-request timeouts; reverse-proxy buffering/timeouts; move to a real DB with row/txn isolation.

### TS-004 — No real payment integration: cash deposit and coin purchase credit value with a client-/hard-coded token; "acknowledged mock" mode is production-startable
- **Sev:** HIGH (CRITICAL if ever deployed with real payouts) · **Module:** payments · **Status:** REPRODUCED · **Confidence:** High
- **Where:** `api.py` L359 `ui_deposit` passes the literal `"tok_visa"`; `PurchaseIn.card_token` (L95) is a client-chosen `tok_[a-z_]{3,24}`; `payments.py` `MockPSP.charge` L48-53 accepts every token except `tok_decline`/`tok_insufficient`; `platform.py` `startup_problems` L49-66 passes in `CASINO_ENV=prod` once three env flags are set.
- **Evidence:** `test_deposit_endpoint_has_no_real_payment_instrument`, `test_prod_with_mock_acknowledgements_still_issues_free_money`: in prod mode with the flags, a sweeps buyer posts token `tok_anything`, package p9999 and receives GC + 105 SC bonus; sweeps redemption pays via `MockPSP.payout` with no payee/destination at all.
- **Missing (CODE-READING-ONLY):** PSP webhook endpoints (so no webhook auth/duplication handling exists), refund, chargeback, dispute and deposit-reversal flows; no payout destination/payee binding/name matching; no velocity limits on payouts per destination.
- **Recommendation:** treat as blocker; implement PSP adapter with server-side tokenisation, signed webhooks, idempotent status machine, chargeback/refund postings, payee verification.

### TS-005 — Insecure-by-default configuration
- **Sev:** HIGH · **Module:** platform/config · **Status:** REPRODUCED · **Confidence:** High
- **Where:** `platform.py` L27 `env: str = "dev"`, `Config.from_env` L42; `startup_problems` returns `[]` unless `env == "prod"`.
- **Evidence:** `test_default_config_is_fail_closed`, `test_docs_and_openapi_exposed_by_default`: with no `CASINO_*` variables, env is `dev`: geo check off (every player "at home", `api.py` `where` L236), startup refusal off, `sweeps_only` off (cash deposit/withdraw model reachable), `/docs` and `/openapi.json` expose the full route list, no HSTS.
- **Recommendation:** fail closed (default prod), explicit `CASINO_ENV=dev` opt-in.

### TS-006 — Two-person approval does not cover several money-moving sweeps settings
- **Sev:** HIGH · **Module:** back office / sweeps settings · **Status:** REPRODUCED · **Confidence:** High
- **Where:** `platform.py` L249 `TWO_PERSON_SETTINGS = {"blocked_states","redemption","packages","playthrough_x","referral","signup_bonus","vip"}` (missing `wheel`, `tasks`, `streak`, `amoe`, `age_min`); `bo_set_sweeps_setting` L251-258; `sweeps._validate` L116-171 has no upper bounds.
- **Evidence:** `test_single_admin_cannot_mint_via_unprotected_wheel_setting`: with `two_person=True`, one admin POST `{"key":"wheel","value":[{"gc":0,"sc":50000000,"w":1}]}` applied immediately (HTTP 200); `test_two_person_keys_cover_all_money_settings` lists `['amoe','streak','tasks','wheel']`. A single insider can then claim 500,000 SC daily via the wheel (the 1x playthrough can be met cheaply, e.g. 98% dice at ~1% cost), bounded only by redemption limits.
- **Recommendation:** put every value-bearing setting under approval; add upper bounds/sanity ranges.

### TS-007 — Single finance user can create unlimited money in sub-threshold increments; no velocity/aggregate cap
- **Sev:** HIGH · **Module:** back office credit · **Status:** REPRODUCED · **Confidence:** High
- **Where:** `platform.py` `bo_credit` L179-192 (approval only if `amount > credit_approval_threshold` (100,000 = 1,000.00); GC threshold ×100), `admin_credit` L127.
- **Evidence:** `test_staff_credit_splitting_below_threshold_is_bounded`: 50 consecutive 1,000.00 credits by one finance token (two-person ON) all returned 201. Staff has no MFA (TS-020); only a hash-chained audit log (unkeyed, TS-017).
- **Recommendation:** per-staff/per-player/per-day cumulative caps requiring approval, MFA, alerting.

### TS-008 — Approving a held withdrawal/redemption does not re-check player state (suspension etc.)
- **Sev:** HIGH (borderline MEDIUM) · **Status:** REPRODUCED · **Confidence:** High
- **Where:** `payments.py` `review_withdrawal` L182-200 → `_payout` L202; `sweeps.py` `review_redemption` L530-550 → `_pay` L552. Neither calls `assert_can_play`/suspension check.
- **Evidence:** `test_withdrawal_approval_rechecks_suspension`, `test_sweeps_redemption_approval_rechecks_suspension`: request → player suspended ("fraud suspected") → approval → status `paid`.
- **Recommendation:** re-validate KYC/suspension/AML/self-exclusion state at approval and payout time.
- *(Severity: I rate HIGH because it defeats the purpose of suspension for fraud; the Tech Lead may down-grade to MEDIUM since a human approves.)*

### TS-009 — Cash-withdrawal AML hold can be released by `finance`, and releasing one withdrawal silently closes ALL of the player's open AML cases
- **Sev:** HIGH (AML control integrity) · **Status:** REPRODUCED · **Confidence:** High
- **Where:** `api.py` L553-556 (`finance`), `payments.py` L186-187 (`for case in open_cases: close_case(... "cleared" if approve ...)`). Contrast sweeps path `api.py` L539-540 requires `admin` for held redemptions and only closes cases for `held` rows.
- **Evidence:** `test_finance_role_can_release_aml_held_cash_withdrawal_but_sweeps_needs_admin`; `test_withdrawal_release_clears_unrelated_aml_cases` (an unrelated manual `structuring` case was marked cleared by approving a different withdrawal). Cases are cleared with the outcome string `"cleared"` — no reviewer identity stored (cash path) .
- **Recommendation:** per-case review with reviewer, reason, role escalation; never bulk-clear.

### TS-010 — Crash/failure windows leave customer money stranded with no recovery path
- **Sev:** HIGH · **Module:** payments/sweeps · **Status:** REPRODUCED by fault injection (monkeypatched failures; not an organic crash) · **Confidence:** Medium-High
- **Where:** `payments.deposit` L117-132 (PSP charged at L120, ledger credit L124); `_payout` L202-217 (`paying` committed, PSP payout, then ledger); `sweeps._pay` L552-574.
- **Evidence:** `test_deposit_wallet_failure_after_psp_charge_is_recoverable`: after charge succeeded and ledger post failed, retry with the same idempotency key returns `status=pending`, balance 0, PSP ledger holds the charge, forever (no completion/refund path in code; `_by_key` returns the pending row). `test_withdrawal_psp_failure_leaves_funds_recoverable`: PSP payout failure leaves the row `paying`, funds in `pending_withdrawal`; `review_withdrawal` rejects (`not_held`), no other code path completes or refunds it. Reconciliation (`etl/jobs/recon_psp_settlement.py`) only *reports*; monitor `stuck_payments` alerts but nothing resolves.
- **Recommendation:** explicit state machine with resolve/refund/retry operations and back-office tooling; PSP status polling.

### TS-011 — Self-exclusion can be shortened or cancelled by the excluded player
- **Sev:** HIGH (responsible-gambling regulatory breach) · **Module:** compliance · **Status:** REPRODUCED · **Confidence:** High
- **Where:** `compliance.py` `self_exclude` L158-165 overwrites `self_excluded_until` unconditionally; API `ui_exclude` `api.py` L435-437 requires only a session; no check of an existing exclusion.
- **Evidence:** `test_self_exclusion_cannot_be_shortened` (service) and `test_self_exclusion_api_shorten` (HTTP): 365-day exclusion replaced by a 1-day one via `POST /api/self-exclusion {"days":1}`. (Excluded players can log in and call it; `assert_can_play` is not applied.)
- **Recommendation:** exclusions only extendable; revocation via staff after cooling-off; no cancel at all in most regimes.

---

## MEDIUM

### TS-012 — Multi-worker race: daily deposit limit and redemption limit not enforced under concurrent processes; unhandled IntegrityError
- **Status:** REPRODUCED · **Confidence:** High (mitigated by documented "run one process", README L290, but nothing enforces it)
- **Where:** `payments.deposit` L103-112 (limit check `_deposited_on` outside `wallet.atomic`), `_by_key` L100-102, `sweeps.redeem` L495-507.
- **Evidence:** `results/race_loops.txt`: 25 iterations, two `Platform` instances on one DB file (≡ two uvicorn workers): deposit limit exceeded 25/25 (200,000 vs limit 100,000); redemption daily limit exceeded 4/25; same-idempotency-key race returns `IntegrityError: UNIQUE constraint failed: payments.idempotency_key` (HTTP 500) instead of replay. Overdraft is still prevented (`no_overdraft` inside `BEGIN IMMEDIATE`): `test_two_workers_concurrent_withdrawals_cannot_overdraw` PASSED; trial balance stayed 0.
- **Also:** one shared SQLite connection (`infra.connect`, `check_same_thread=False`) means non-`atomic()` writes from another thread would join an open transaction; safe today only because of the global asyncio lock (see TS-003).

### TS-013 — No identity uniqueness: unlimited free accounts each with redeemable-value sign-up bonus (bonus farming/multi-accounting); mock KYC
- **Status:** REPRODUCED · **Confidence:** High
- **Where:** `platform.register` L101-122, `sweeps.enroll` L190-211 (bonus 1,500 GC + 2.00 SC locked), `compliance._kyc_check` L93-98; `api.signup` rate limit `signups_per_hour=20` per IP (`platform.py` L35, `client_ip` honours XFF only if `trust_proxy`).
- **Evidence:** `test_signup_rate_limit_and_multi_account_same_identity`: 20 accounts for identical name/DOB created in one hour; `results/bonus_farm.txt`: 600 identical-identity accounts, no purchase, two 1.00 SC dice (target 2) bets each → 807.50 SC redeemable (≈ $1.35/account; theory ≈ $1.9). Redemption has `manual_review=True` by default (mitigation) and KYC is mock (acknowledged via `CASINO_ALLOW_MOCK_KYC`). Combined with TS-001 this multiplies.
- **Recommendation:** KYC with document/identity dedupe, device/payment fingerprints, bonus gating.

### TS-014 — Coin packages bundle Sweeps Coins at ≈ 1 SC per $1 of price (legal-structure risk)
- **Status:** configuration REPRODUCED; legal conclusion **UNVERIFIED (needs counsel)** · **Confidence:** Medium
- **Where:** `sweeps.py` DEFAULTS `packages` L47-54 — p499: 5.00 SC for $4.99; p999: 10.00 SC; p1999: 20.00 SC; p4999: 51.00 SC; p9999: 105.00 SC. `redeem` pays 1 SC = $1 (`sweeps.py` L558 comment). Docstring states "Sweeps Coins can NOT be bought" but the SC "free with package" scales ≥1:1 with price; `test_purchase_package_sc_per_dollar_ratio_is_not_a_sale_of_sc`.
- **Impact:** regulators/courts (several US states) treat bundled-SC-at-par as sale of redeemable currency (consideration). Not a code defect but an exposure; also `blocked_states` list is dated 19 Dec 2026 and self-declared (TS-029).

### TS-015 — Open multi-step rounds never expire; one abandoned round blocks fairness-seed rotation indefinitely
- **Status:** REPRODUCED · **Where:** `games.rotate_seed` L273-286 refuses while any `open_rounds` row exists; no expiry/void/auto-settle anywhere (`test_open_round_funds_have_expiry_or_staff_void`); `_start_multi` L492-511.
- **Evidence:** `test_abandoned_open_round_cannot_block_seed_rotation`: a player starts `gem-mines` with 1 GC-unit stake and never acts; `rotate_seed()` raises `round_in_progress`. Staked funds also remain in limbo (liability not reported). Provable-fairness reveal (a regulatory/trust control) can be griefed by anyone.

### TS-016 — Redemption `fee_pct` unvalidated: 100% (or >100%) wedges payouts after the PSP record is written
- **Status:** REPRODUCED · **Where:** `sweeps._validate` L143-157 (any int ≥ 0 for `redemption.fee_pct`); `_pay` L558-575.
- **Evidence:** `test_redemption_100pct_fee_does_not_wedge_payout`: fee_pct=100 → `usd=0` → `LedgerError('zero-amount leg')` after status set to `paying` and `psp_ledger` row inserted (1 row) → redemption stuck `paying`, player funds in `sc_pending`. `test_redemption_fee_pct_over_100...`: 150% accepted (negative USD payout). (`redemption` is two-person controlled, so requires config error, not an exploit.)

### TS-017 — Ledger tamper-evidence is weak; no reconciliation between game_rounds and ledger
- **Status:** REPRODUCED · **Where:** `wallet.py` hash chain L158-170 (unkeyed SHA-256, no external anchor); schema has no triggers preventing UPDATE/DELETE on `postings`; `monitor._ledger` L221-245 checks trial balance, cache drift, negatives, chain only.
- **Evidence:** `test_ledger_recomputed_chain_after_edit_is_detected`: edit one bet's two legs (balanced), recompute chain for both accounts, fix `account_balances` → `verify_chain()==[]`, trial balance 0, `monitor.run_once()` raises **no** alert even though `game_rounds.stake` (1000) ≠ ledger bet (1700). `test_postings_are_immutable_at_db_level`: UPDATE/DELETE allowed. Tail-truncation is likewise undetectable. Hash chain protects only against naive edits (existing test `test_tampering_breaks_the_hash_chain`).
- **Also:** house accounts may go negative without alert; jackpot pools (`jackpots` table) are not ledger-backed (CODE-READING).

### TS-018 — Idempotent replay ignores payload mismatches; staff-supplied idempotency keys collide with system ledger keys
- **Status:** REPRODUCED · **Where:** `wallet.post` L135-142 (returns existing txn for same key regardless of legs); `platform.admin_credit` L140 uses the caller-supplied key directly as the global ledger key.
- **Evidence:** `test_staff_credit_key_cannot_collide_with_system_ledger_key`: key `signup:gc:<pid>` → API reports success with a balance but nothing was applied; `test_staff_credit_same_key_other_player_is_not_silently_dropped`: the same key for a second player is swallowed (player B gets 0); `test_idempotent_replay_with_different_legs_is_detected` fails (different amount silently accepted as replay). Same-key payment replays also return the first payment regardless of amount (INFO). Also `wallet.post` does not enforce currency/kind consistency: `test_currency_mismatch_between_legs_is_rejected` fails (a GC account posted in a USD transaction). `test_posting_to_unknown_account_is_rejected` PASSED (FK).

### TS-019 — Lock-out denial of service on player and staff logins
- **Status:** REPRODUCED · **Where:** `api.login` L319-331, `staff_login` L440-450, limiter keyed by *target username* (5 fails / 15 min, `platform.py` L95-97).
- **Evidence:** `test_login_lockout_dos_victim_cannot_login_with_correct_password`, `test_staff_lockout_dos`: 5 bad attempts from any client lock the victim (including every staff username, which are guessable, e.g. role names) out for 15 minutes; repeatable.

### TS-020 — Weak credential controls: no MFA for staff who can create money; 8-char player passwords; PBKDF2-200k for players
- **Status:** REPRODUCED/CODE · **Where:** `auth.py` L29 `ITERATIONS=200_000` (staff 600,000, `staff.py` L297); `api.signup` L305 only length ≥ 8; no password reset/change endpoint; no MFA.
- **Evidence:** `test_password_hash_params`, `test_password_policy` (`12345678` accepted). Docstrings state production would use a managed identity service with MFA.

### TS-021 — Monitoring blind spots
- **Status:** REPRODUCED/CODE · `monitor.py` L25: `EXPECTED_RTP` only for 6 games (+shooters) — 60+ slots/tables unmonitored (hid TS-002); `stuck_payments` and `outbox` only warn; no alert for house accounts negative, for GC/SC issuance anomalies, for staff-credit velocity, nor for game_rounds↔ledger mismatch (TS-017).

### TS-022 — State/geolocation compliance is self-declared and country-level only
- **Status:** CODE-READING + `test_blocked_state_is_self_declared_only` · **Where:** `sweeps.check_state` L182, `api.where` L227-236 (country from trusted header or "at home"), `register` stores the state typed at sign-up; blocked-state gating (`_gate` L177) re-checks only the *declared* state. A resident of a banned state can declare another; with no geo header every request counts as "at home". Legal sufficiency **UNVERIFIED**.

### TS-023 — ETL/data-quality controls are weaker than they appear
- **Status:** CODE-READING-ONLY (e2e suite passes; I did not mutate lake data) · **Where:** `etl/jobs/gold_ggr.py` L33-37 "GGR equals ledger game_revenue movement" sums *all currencies* (USD + GC + SC) on both sides so it is trivially true; `silver_wallet.py` trial-balance DQ is true by construction per balanced event; no reconciliation of the event lake to the operational ledger (events lost in the bus never appear); `recon_psp_settlement.py` severity `warning` only, no direction/currency comparison, and `run_pipeline` only stops on `critical`; `gold_regulatory_report.py` sums SC "stakes/ggr" as a monetary column with USD. Some events bypass the outbox (`compliance.py` `bus.publish` L83-89, 142, 162, 171, 183) so they are not atomic with the DB change.

---

## LOW

### TS-024 — Small-stake rounding: no minimum stake, floor() makes advertised RTP unattainable at tiny stakes; "wins" that pay ≤ stake
- **Status:** REPRODUCED (exact arithmetic) · `games.payout_for` L122, `play_coin` L149. Dice target 98, stake 1 unit: a "win" pays 0; stake 1, target 50: exact RTP 0.50; coin flip stake 1: 0.50; stake 5: 0.90; ≥100 units: ≥0.96 (`test_dice_win_*`, `test_dice_floor_loss_for_small_stakes`; output in TEST_EXECUTION_RESULTS). Also target 98 at any stake flags `win=true` with payout < stake. Disclosure/consumer-fairness issue, no ledger impact.

### TS-025 — Unhandled 500s on malformed input
- **Status:** REPRODUCED · `POST /api/rewards/claim {"kind":"level:abc"}` → 500 (`sweeps.claim` L397 `int(...)`, uncaught `ValueError`); `POST /api/deposit-limit` with an integer ≥ 2^63 → 500 (SQLite OverflowError); amounts ≥ 2^63 on other fields return 4xx. Game `/api/play` & `/api/act` fuzz (24 games × 33 weird values + act actions) produced **no** 5xx and the ledger stayed balanced (`test_play_endpoint_fuzz_has_no_500` PASSED).

### TS-026 — Username enumeration
- **Status:** REPRODUCED · signup returns `username_taken` before validation (`api.py` L303); login timing differs (existing user ≈ 38 ms median vs unknown ≈ 7 ms, PBKDF2 skipped for unknown users, `auth.py` login L48-52; staff login does the dummy hash correctly).

### TS-027 — Player-controlled name rendered via innerHTML (self-XSS); no CSP
- **Status:** CODE-READING + test · `web/index.html` L1423 `${ME.name}` unescaped (name ≤100 chars, `SignupIn.name`); bearer token in `localStorage` (L1267, 1350); no `Content-Security-Policy` header (`test_security_headers_csp_present`). Impact limited to the player's own browser unless a future feature shows names to others; back-office page escapes values (`esc`).

### TS-028 — No request-body size limit
- **Status:** REPRODUCED · `/api/client-log` accepted a 5 MB JSON body (200) (`test_oversized_body_rejected`); combined with TS-003 amplifies DoS.

### TS-029 — Mock sanctions screening trivially bypassable
- **Status:** REPRODUCED (mock, acknowledged) · `compliance._kyc_check` L93-98 exact lowercase match on a 2-name list: `"ivan  sanctioned"`, `"Ivan Sanctioned Jr"`, `"Sanctioned Ivan"`, `"Iván Sanctioned"`, NBSP variant all `verified` (`test_sanctions_screen_bypass_variants`). Becomes HIGH if the mock reaches production.

### TS-030 — Back-office `viewer` role can read player PII (name, DOB)
- **Status:** CODE-READING-ONLY · `api.py` L504-507 (viewer) → `platform.player_profile` L276-296 returns `dob`, name, full cash ledger; principle of least privilege.

### TS-031 — `_claim` swallows every exception as "already claimed"
- **Status:** CODE-READING-ONLY · `sweeps._claim` L311-314 `except Exception → already_claimed`; masks DB errors (locked/IO) as a player-facing duplicate message and can lose a legitimate claim. Streak counter update (L383) runs outside the claim transaction.

### TS-032 — Weak withdrawal wagering requirement logic can be met by low-cost turnover
- **Status:** CODE-READING-ONLY · `payments.request_withdrawal` L159-165: ratio 1.0 on total `bet` postings (any game, incl. 97%-RTP hedged bets such as red+black roulette); a requirement of `1x` turnover is weak AML control (design choice, UNVERIFIED regulatory adequacy).

---

## INFORMATIONAL

### TS-033 — Existing test suite gives weaker assurance than its size suggests
Assertions such as `0.7 < paid/(stake*n) < 1.3` (`test_video_slots.py` L241), `0.85–1.08` (L47, `test_more_games.py` L18), `0.80–1.15` (L166); 8,000-spin samples; **no concurrency, multi-process, cross-account RNG independence, approval-flow-after-state-change, fault-injection or crash-recovery tests**; tamper test only covers naive edits. All 164 non-Spark tests + 13 Spark tests passed and still missed TS-001/002/003/006/008–012.

### TS-034 — No automated test or code for chargebacks, refunds, reversals of deposits, PSP webhooks (absence confirmed by grep; see TS-004).

### TS-035 — Progressive jackpot & house-account accounting
Jackpot pool (`jackpots` table, `games._JackpotCtx`) is a number not backed by a ledger account; Grand payouts come out of `house:game_revenue` which has no overdraft protection (by design) and no alert. CODE-READING-ONLY.

### TS-036 — Bool accepted as amount
`{"amount": true}` accepted as 1 minor unit by pydantic lax mode (`test_bool_and_float_amounts_rejected`); float with fraction and NaN strings rejected. Cosmetic.

---

## What held up (positive evidence, not certification)
- Role matrix exhaustive over 15 routes × 4 roles matches the documented hierarchy (`test_role_matrix_exhaustive`); player tokens ≠ staff tokens; unauthenticated access rejected (`test_unauthenticated_and_cross_role_access`).
- No IDOR on `/api/act`, `/api/open-round`; idempotency keys scoped per player (`test_idor_...`).
- Client-supplied country/`player_id` ignored; geo-header mode enforced (`test_geo_header_mode...`).
- SQL injection probes (q=`' OR 1=1 --`, URL path, signup fields) harmless (`test_sql_injection_probes`).
- Sessions: expiry honoured, logout works, tokens stored hashed.
- Ledger: unbalanced/zero legs rejected, FK on unknown account, no negative player balance, mid-round failure rolls back bet+win+round+outbox, 8-thread contention on one platform kept ledger/chain consistent (`test_same_process_threads_share_one_connection_safely`).
- Provable fairness replay verifies for dice after seed reveal (`test_provably_fair_replay_matches_recorded_rounds`) — note this validates *verifiability*, not unpredictability (TS-001).
- RTP sampling of coin-flip, dice, wheel, fruit-slots (1.5M spins ≈ 0.9656 ±0.01), crash, roulette, baccarat, peg-drop (exact 0.9705–0.9728), gem-mines, shooters scaling consistent with claims; adjustable RTP scale works (75% setting → 74.3%).

## Limitations / honesty notes
- Single tester, no reviewer: findings are unvalidated by the Evaluator or Tech Lead.
- Statistical RTP findings carry sampling error (stated). Several slot RTP estimates have wide CIs (≥ ±4%); only gross errors (like TS-002) are detectable at 50k spins. Table games (blackjack, video-poker, hi-lo, multihand/pairs blackjack) RTP **not** independently verified beyond a naive-strategy blackjack (−4.1%) and mines MC — UNVERIFIED.
- Fault-injection tests simulate crashes with monkeypatching; real crash timing not exercised.
- Multi-worker tests use two Platform objects in one process (threads) as a proxy for two processes.
- No real PSP/KYC/geo vendors, no real network penetration, no browser/UI automation (Playwright tools not run), no load test; Spark tests ran locally after `pip install pyspark`.
- Legal/compliance statements are technical observations, not legal advice (UNVERIFIED legally).

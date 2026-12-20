# TESTER — Test Execution Results

Environment: Linux, Python 3.13.18 in `tester/venv` (fastapi 0.168.3, starlette 1.11.2, httpx 0.29.0, pytest 9.2.0, pyspark 4.3.0, OpenJDK 21). Sandbox: `tester/sandbox` (copy of `src_original/casino-demo`; app code untouched). All data in pytest tmp dirs / `tester/results/livedata`. No network penetration, no real payments/PII.
Raw outputs: `tester/results/`.

## 1. Existing repository test suite

| Command (cwd `tester/sandbox`) | Result | Time | Output file |
|---|---|---|---|
| `../venv/bin/python -m pytest -q -W ignore tests --ignore=tests/test_end_to_end.py` | **164 passed**, 0 failed, 0 skipped | 108.6 s | `results/pytest_nospark.txt` |
| `../venv/bin/python -m pytest -q -W ignore tests/test_end_to_end.py` (needs Java + PySpark; Spark `local[2]`) | **13 passed** | 48.4 s | `results/pytest_e2e.txt` |

- First attempt to run the whole suite failed at collection with `ModuleNotFoundError: pyspark` (not installed in the base image); after `pip install pyspark` the Spark tests ran (`results/pytest_run1.txt` = that failed first attempt, kept for transparency).
- Only `tests/test_end_to_end.py` needs Spark/Java (fixture `spark` in `tests/conftest.py`); nothing is skipped via markers. 177 tests pass in total.
- Test inventory: compliance 7, e2e 13, games 3, more_games 11, security_ops 29, sweeps 26, ui_flow 9, video_slots 13, wallet 7 (=118 functions; parametrisation brings it to 177 items).
- Assessment of what they prove: see TESTER_COVERAGE_GAPS.md §2 (RTP bands 0.7–1.3, no concurrency, no cross-account RNG test, mocks of PSP/KYC/geo). **A fully green suite coexisted with TS-001, TS-002, TS-003, TS-006, TS-008–TS-012.**

## 2. Tester audit tests (asserting SAFE behaviour: FAIL = defect confirmed)

Command: `../venv/bin/python -m pytest -q -W ignore audit_tests -p no:cacheprovider --tb=line -rA` → **48 failed, 33 passed** (81 items), 26.6 s. Per-test status list: `results/audit_tests_status.txt`. Files: `audit_tests/test_audit_fin.py` (financial), `test_audit_game.py` (game/RNG/input), `test_audit_sec.py` (security) — copies in `tester/tests/`.

### 2.1 FAILED (defect or confirmed gap) → finding
| Test | Finding |
|---|---|
| test_audit_game::test_outcome_is_not_shared_across_accounts_for_same_client_seed_and_nonce | TS-001 |
| test_audit_game::test_scout_accounts_find_guaranteed_win_for_sc_account | TS-001 (78 GC scouts → x77 wins → fresh SC account wins 97.00 SC) |
| test_audit_fin::test_single_admin_cannot_mint_via_unprotected_wheel_setting; ::test_two_person_keys_cover_all_money_settings | TS-006 |
| test_audit_fin::test_staff_credit_splitting_below_threshold_is_bounded | TS-007 (50×1,000.00 accepted) |
| test_audit_fin::test_withdrawal_approval_rechecks_suspension; ::test_sweeps_redemption_approval_rechecks_suspension | TS-008 |
| test_audit_fin::test_withdrawal_release_clears_unrelated_aml_cases; ::test_finance_role_can_release_aml_held_cash_withdrawal_but_sweeps_needs_admin | TS-009 |
| test_audit_fin::test_deposit_wallet_failure_after_psp_charge_is_recoverable; ::test_withdrawal_psp_failure_leaves_funds_recoverable | TS-010 |
| test_audit_fin::test_self_exclusion_cannot_be_shortened; test_audit_fin::test_self_exclusion_api_shorten | TS-011 |
| test_audit_fin::test_two_workers_cannot_exceed_daily_deposit_limit; ::test_two_workers_same_idempotency_key_single_charge | TS-012 |
| test_audit_fin::test_locked_bonus_winnings_redeemable_...multi_account (note: passes trivially because fixed test seed makes every account win identically — it is a TS-001 artefact; the quantification used is `results/bonus_farm.py` with a random seed) ; test_audit_sec::test_signup_rate_limit_and_multi_account_same_identity | TS-013 |
| test_audit_fin::test_purchase_package_sc_per_dollar_ratio_is_not_a_sale_of_sc | TS-014 (config evidence; legal UNVERIFIED) |
| test_audit_game::test_abandoned_open_round_cannot_block_seed_rotation; ::test_open_round_funds_have_expiry_or_staff_void | TS-015 |
| test_audit_fin::test_redemption_fee_pct_over_100_or_100_is_rejected_by_validation; ::test_redemption_100pct_fee_does_not_wedge_payout | TS-016 |
| test_audit_fin::test_ledger_recomputed_chain_after_edit_is_detected; ::test_postings_are_immutable_at_db_level | TS-017 |
| test_audit_fin::test_staff_credit_key_cannot_collide_with_system_ledger_key; ::test_staff_credit_same_key_other_player_is_not_silently_dropped; ::test_idempotent_replay_with_different_legs_is_detected; ::test_currency_mismatch_between_legs_is_rejected | TS-018 |
| test_audit_sec::test_login_lockout_dos_victim_cannot_login_with_correct_password; ::test_staff_lockout_dos | TS-019 |
| test_audit_sec::test_password_hash_params; ::test_password_policy | TS-020 |
| test_audit_sec::test_default_config_is_fail_closed; ::test_docs_and_openapi_exposed_by_default | TS-005 |
| test_audit_sec::test_prod_with_mock_acknowledgements_still_issues_free_money; ::test_deposit_endpoint_has_no_real_payment_instrument | TS-004 |
| test_audit_game::test_dice_win_never_pays_...; ::test_dice_win_pays_at_least_stake...; ::test_dice_floor_loss_for_small_stakes | TS-024 |
| test_audit_game::test_money_fields_overflow_give_4xx_not_5xx; test_audit_sec::test_claim_malformed_kind_no_500 | TS-025 |
| test_audit_sec::test_username_enumeration_via_signup; ::test_login_timing_does_not_reveal_username (median 38 ms vs 7 ms) | TS-026 |
| test_audit_sec::test_stored_xss_in_player_name_...; ::test_security_headers_csp_present | TS-027 |
| test_audit_sec::test_oversized_body_rejected | TS-028 |
| test_audit_sec::test_sanctions_screen_bypass_variants | TS-029 |
| test_audit_game::test_bool_and_float_amounts_rejected | TS-036 (bool `true` accepted as 1) |

### 2.2 PASSED (controls that held; 33)
test_zero_and_unbalanced_rejected, test_posting_to_unknown_account_is_rejected, test_player_cash_can_never_go_negative_via_wallet, test_two_workers_concurrent_withdrawals_cannot_overdraw, test_two_workers_double_redeem_daily_limit (single shot; see §3.2 – race exists), test_same_process_threads_share_one_connection_safely, test_mid_round_failure_rolls_back_everything, test_sc_not_purchasable_directly_and_gc_cannot_be_redeemed, test_roll_modulo_bias_is_negligible, test_provably_fair_replay_matches_recorded_rounds, test_play_endpoint_fuzz_has_no_500, test_rtp_matches_claim[coin-flip | dice | wheel | fruit-slots (400k spins) | crash | peg-drop | roulette | baccarat], test_dice_high_payout_variance_rtp_at_target_2, test_unauthenticated_and_cross_role_access, test_role_matrix_exhaustive, test_idor_player_cannot_act_on_other_players_round_or_data, test_client_supplied_geo_and_player_id_ignored, test_geo_header_mode_requires_header_and_blocks_foreign, test_prod_refuses_mock_flags, test_login_error_is_uniform, test_session_expiry_and_logout, test_session_expiry_honoured, test_tokens_stored_hashed, test_sql_injection_probes, test_underage_and_edge_dobs, test_blocked_state_is_self_declared_only (asserts the limited protections that do exist).

Test-design notes (honesty): an early fruit-slots RTP check failed on a 60k sample (0.907) and was *not* a defect — it was sampling noise (2σ); rerun with 1.5M spins gave 0.9656 and the test now uses 400k spins. `test_prod_with_mock...` initially contained a junk assertion that I fixed before counting it. `test_two_workers_double_redeem_daily_limit` passed once but the loop in §3.2 shows the race is real.

## 3. Additional scripts (outputs in `tester/results/`)

### 3.1 Live slow-request probe (TS-003) — `results/slowloris_probe.py`, server `uvicorn casino.api:app` on 127.0.0.1:18765 with throwaway `CASINO_DATA_DIR=results/livedata` (started and stopped by me)
```
baseline /healthz: 0.0599 s
while ONE half-sent POST is open: /healthz -> FAIL after 8.0s: TimeoutError
after closing the half-open request: 0.0035 s
```
### 3.2 Multi-worker race loop — `results/race_loops.py` → `results/race_loops.txt`
`iterations=25: daily DEPOSIT limit exceeded in 25/25; daily REDEMPTION limit (3000.00) exceeded in 4/25; errors seen 21` (trial balance asserted 0 in every iteration).
### 3.3 RTP simulations (function-level, server seed fixed per script, 1,000-unit stake; "±" = 95% CI)
- `results/rtp_all_slots.txt` (50,000 spins × every one of the slot games): all within noise of 93–100% except **fruit-fiesta-100: 1.1709 ±0.0419 (OVER100)**.
- `results/rtp_fruit.txt`: fruit-fiesta-100 1.1385 ±0.0182 (250k), 1.1590 ±0.0271 (125k); other four fruit machines 0.937–0.987 (CIs ±0.014–0.027).
- `results/rtp_fruit2.txt`: fruit-fiesta-100 at stakes 100 / 10,000 / 50,000 → 1.1069 / 1.1093 / 1.1093 (±0.036).
- `results/rtp_slots.txt`: 10 slots at 60k + adjustable-RTP scaling (setting 75% → 0.7433 ±0.019; 80% → 0.7931 ±0.020).
- Inline (not saved as files): peg-drop exact RTP low/medium/high = 0.9705 / 0.9706 / 0.9728; gem-mines MC (100k each) 0.967–0.976; naive-strategy blackjack net −4.14% of stake (200k hands); fruit-slots 1.5M spins 0.9656.
### 3.4 Bonus farming — `results/bonus_farm.py` → 600 same-identity accounts: 807.50 SC redeemable, mean $1.35/account, trial balance 0.

## 4. Not executed / could not be executed safely
See TESTER_COVERAGE_GAPS.md: browser/UI (Playwright tools in `tools/browser_*.py` not run), `tools/stress_test.py` / `tools/e2e_audit.py` (not run), real PSP/KYC/geo vendors, multi-process (true OS processes) deployment, AWS/Glue/Iceberg targets, penetration of any external host.

---
# Phase 4 additions — validation of Evaluator findings (EV-001..038)

| Command | Result | Output |
|---|---|---|
| `../venv/bin/python -m pytest -q -W ignore audit_tests/test_validate_ev.py -p no:cacheprovider -s` (cwd `tester/sandbox`) | **23 passed** (PASS = Evaluator's claim reproduced). After fixing one test-input bug (credit reason < 3 chars → 422) | inline |
| `../venv/bin/python ../results/ev014_live.py` — real uvicorn on 127.0.0.1:18766, two concurrent HTTP approvals of one held withdrawal, 20 trials | **0 / 20 double PSP payouts** (statuses always `[200, 409]`) | `results/ev014_live.txt` |
| Same race at service level, 2 threads on ONE `Platform` (30 trials, run twice) | **13/30 and 10/30** double PSP payouts (Evaluator: 15/30) | pytest `-s` output |
| Same race with TWO `Platform` objects on one DB file (≈ 2 workers), 30 trials | **30/30** double PSP payouts | pytest `-s` output |
| `../venv/bin/python ../results/ev006_recon.py` (Spark 4.3, full `run_all`) — paid withdrawal + a second PSP payout row with the same merchant_ref | `recon breaks: 0`, `recon_psp_matches rows: 3`; DQ rule severity `warning`, passed | `results/ev006_recon.txt` |
| EV-002 test | tasks/amoe/wheel changed by one admin (200) while `packages` → `pending_approval`; claim of `task:free` gave ≥1,000,000.00 redeemable-class SC; trial balance 0; audit detail = `{key}` only; **redeem blocked by `playthrough_not_met`** | pytest |
| EV-003 test | 5 × 1,000.00 SC staff credits, 0 approvals; player met 1× play-through with 14 bets; same finance token approved the redemption → `paid` | pytest |
| EV-010 test | p4999 purchase → 11 coin-flip rounds → play-through met → redemption `pending_review` → finance approve → `paid`; 0 AML cases | pytest |
| EV-024 test | `trust_proxy=True`: 10/10 signups succeed with rotating spoofed `X-Forwarded-For` (limit 3); default (`trust_proxy=False`): 3/10 | pytest |

---
# Phase 5 / Round 2 additions
| Command | Result | Output |
|---|---|---|
| `../venv/bin/python ../results/exact_rtp.py` (analytic enumeration; per-cell marginals independent across reels + scatter-count convolution + free-spin chain DP, cap 40) | **fruit-fiesta-100 exact RTP = 1.14988** (before final integer floor); sanity: cherry-spark-5 0.95798, neon-sevens 0.95789, cherry-express 0.95181, bell-frenzy 0.95413, clover-blitz 0.96609 (consistent with design ≈96%) | `results/exact_rtp.txt` |
| nginx 1.24 (apt-installed, default request buffering) in front of uvicorn; `slowloris_probe.py` against both | via nginx: `/healthz` 0.004 s while a half-open POST is held (**not blocked**); direct to uvicorn: timeout after 8 s | `results/nginx.conf`, run output in ROUND2 file |
| `pytest audit_tests/test_round2.py` | 2 passed: two independent UI-style players (no `client_seed`) get identical coin-flip sequences for 20 rounds with `client_seed == "demo"`; `index.html` contains no `client_seed` | pytest |
| `../venv/bin/python ../results/etl_probe.py` (Spark) | sweeps player with 5.00 SC wagered shows `wager_to_deposit_ratio` 301.6 (GC counted); `gold.player_balances` lists SC/GC rows with 0 liability while real balances exist | `results/etl_probe.txt` |

---
# Phase 5 / Round 4 additions
| Command | Result | Output |
|---|---|---|
| `../venv/bin/python ../results/exact_rtp_all.py` — exact analytic RTP for all 44 ClassicBlitz/FruitMachine slots incl. wild multipliers and expanding wilds | 43 games 0.9410–0.9747; **fruit-fiesta-100 = 1.1499** (only outlier) | `results/exact_rtp_all.txt` |
| Code reads: `index.html` checkout (l.3340-3375), `payments.py` l.1-6, `tools/create_staff.py` l.46-66 | see ROUND4 | — |

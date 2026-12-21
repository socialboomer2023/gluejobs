# TEST EXECUTION RESULTS (Tester, Phase A)
Interpreter: /home/user/gluejobs/audit_workspace/tester/venv/bin/python (Python 3.13). Working copy: tester/sandbox (copy of read-only snapshot; application code unchanged; my tests only in sandbox/audit_tests, copied to tester/tests).

## 1. Existing suite
`cd tester/sandbox && python -m pytest -q -W ignore tests -p no:cacheprovider --durations=10`
→ **314 passed in 306.40 s** (raw: tester/tests/existing_suite.txt). Java/Spark present, so the PySpark tests (tests/test_end_to_end.py, tests/test_recon.py; ~40 s Spark session set-up) ran. Spark-dependent: end-to-end ETL + recon; the rest are pure Python.
Assessment of strength: RTP tests use loose bands (|rtp−0.96| < 0.03/0.08 in test_more_games.py l.105/144; ±0.01 in test_games.py l.16) and single-process, single-connection execution; no test exercises threads, two Platform instances on one DB, hv=0 downgrade tamper, signup with a 8–9-char password, pending purchases after PSP errors, AMOE segregation, or env-flag typos. All defects TS2-001…010 pass the existing suite untouched — i.e. a green suite does not demonstrate the controls it names.

## 2. My probe tests (all run from tester/sandbox)
| File | Command | Result |
|---|---|---|
| audit_tests/test_probe1.py | `pytest -q -s audit_tests/test_probe1.py` | 3 passed (chain downgrade undetected; audit tail-delete undetected; signup orphans: 3 players / 0 users) — these "pass" = defect reproduced |
| audit_tests/test_probe2.py | idem | 8 passed = TS2-003, 006, 007, 008, 009, 010, 011, 012 reproduced |
| audit_tests/test_probe3.py | idem | 6 passed; printed evidence: approve/reject race 14/15 bad trials; approve+approve on two instances → 2 PSP payouts; deposit limit 300,000 vs 100,000 limit + `OperationalError('database is locked')`; same-key → IntegrityError; 6-thread plays: no errors, tb 0, chain [], drift 0 |
| audit_tests/test_probe4.py | idem | 4 passed: idempotency replay mismatch (1000/1000, 500/500); verify_chain 24,030 postings 0.12 s; self-exclusion forfeits mines stake (balance 99,000); stake bounds 99 rejected/100 ok/50000 ok/50001 rejected |
| audit_tests/test_matrix.py | idem | role×endpoint matrix matched expectations (no unauthorised 200) |
| audit_tests/test_rtp.py | idem | dice50 .9652, dice98 .9698, dice2 .9385(sd .027), coin .9794 (+2.4σ), wheel .9567, fruit .9721 (σ .0255), crash2 .9598 (−2.5σ), crash100 1.0135 (σ .022), crash1.01 .9696, scratch .965, roulette red .9715, peg-drop(medium) .9751 — all within ~2.5σ of theory at 60k–200k rounds; baccarat probe errored on my params (not re-run) |
| audit_tests/test_jackpot_ev.py | idem (20 s) | N=400k, stake 10.00, pool=seed: RTP .9756, Grand part .0300 (24 hits), excl-Grand .9456, break-even pool ≈ 9,070 |

## 3. Multi-instance HTTP race (TS2-001)
Setup: `seed_mi.py` creates data dir with admin + 30 players each with a held 10,000 withdrawal (funds 50,000); two `uvicorn casino.api:app` (CASINO_ENV=dev) on ports 8771 and 8772 on the same data dir; `race_multi_instance.py` fires approve (→8771) and reject (→8772) for every payment simultaneously (60 threads).
Output: `pairs where BOTH approve and reject returned 200: 4 of 30`; statuses seen: 200/paid, 200/rejected, 409/not_held. Post-check SQL: trial_balance 0; psp withdrawal rows 20; negative pending_withdrawal accounts 4; 4 payments both PSP-paid and player cash back to 50,000; payments status paid 18 / rejected 12. Servers were stopped afterwards (only my processes killed).

## 4. Browser XSS probe
Throwaway server on 127.0.0.1:8765 (CASINO_ENV=dev, temp data), headless Chromium via Playwright (node). Hostile `<img src=x onerror=...>` payloads seeded into name, AML rule/detail, suspension reason, audit detail, approval summary/reason, AMOE note. Opened overview, money, players (search + open detail), approvals, prizes, sweeps, rtp, audit tabs and the player page. `window.__xss` stayed 0, no dialogs; payload visible as escaped text. Limited to views loaded; not every code path in the 3,479-line index.html exercised.

## 5. Not run / limitations
No load test, no ETL fuzzing beyond the existing suite, no TLS/proxy-header tests, no multi-process test of sweeps redemption double approve (code-reading-only), no verification of client-disconnect behaviour of the global lock middleware.

---
# Phase 4 additions (validation of the Evaluator's report)
Files: tester/tests/test_val1.py, test_val2.py (copies of sandbox/audit_tests). Run: `cd tester/sandbox && python -m pytest -q -s -W ignore audit_tests/test_val1.py audit_tests/test_val2.py -p no:cacheprovider` → 7 + 6 passed ("pass" = probe ran; evidence is in the printed output below). All on temp dirs / TestClient; nothing external.

| Test | Output (verbatim figures) |
|---|---|
| test_val1::test_ev002_baccarat_banker_rtp | 250,000 rounds through `play_baccarat` bet=banker: **RTP 0.9909 ± 0.0019** (theory from code's 1.95 payout/push-on-tie ≈ 0.9896) |
| test_ev002_blackjack_basic_strategy_rtp | 60,000 rounds, my own crude no-split basic-strategy policy through the real Blackjack class: payout/total staked 1.0018, per-initial-stake 1.002 ± 0.0045 → cannot confirm the Evaluator's "~99%"; my policy is imperfect, so only "≈ 98–100%, not distinguishable at this n" |
| test_ev002_end_to_end_mechanics | Real service path: buy p4999 → sc_redeemable 51.00 (+2.00 locked); playthrough required 51.00; ONE 51.00 SC banker bet → `met: True`; that sample won (redeemable 99.45 SC) and `redeem` → `pending_review` |
| test_ev014_locked_bonus_conversion | 1,500 fresh sweeps accounts, each ONE 2.00-SC (locked bonus) bet at dice target 2: **39 winners; total redeemable 3,705.00 SC; mean 2.47 SC/account** (EV by arithmetic 1.90; 39 vs 30 expected winners = +1.6σ); **all 39 winners already had playthrough met** (locked-only play adds no requirement) |
| test_ev021_seed_prediction | From `ledger.key` + the salt in `server_seeds` I derived the live seed (hash matched published `server_seed_hash`) and predicted the next dice roll: predicted 69.01 = actual 69.01. DB alone stores only `enc1:<salt>` |
| test_ev010_false_chain_alert | `verify_chains` on a read-only connection, looped for 12 s while one thread played coin-flip continuously on an UNTAMPERED ledger: **326 of 386 verification runs reported a broken chain**; the main-connection verify after quiescing: `[]` |
| test_ev009_cache_and_empty_account | cache +5,000,000 → `verify_chain() == []`, balance reads 5,005,000; a 4,000,000 withdrawal request against it was accepted (held for wagering); after deleting every posting of one account `verify_chain() == []` |
| test_val2::test_ev003_no_refund_paths | 48 routes, none matching refund/chargeback/webhook/reverse/debit/clawback/dispute; grep of casino/*.py for chargeback/refund/clawback/dispute: no hits |
| test_ev004_geo_state | blocked state NY → 403; claiming TX → 201 (unverifiable); play from geo header FR → 403; **wheel claim from FR → 201, AMOE request from FR → 201**; redeem from FR → 403; DOB 1900-01-01 → 201 |
| test_ev012_admin_credit | credit to a suspended player works; same body twice without idempotency_key → 201, 201, balance 1000 (double credit); only `/api/backoffice/credit` among backoffice routes (no debit/reversal) |
| test_ev015_csp_mfa | CSP contains `script-src 'self' 'unsafe-inline'`; staff login with password only returns a token |
| test_ev016_get_me_mints_referral | referrer SC 200 → 200 → **2,700** after the *referee* calls GET /api/me (+25.00 SC); note the trigger is the referee's GET, not the referrer's |
| test_ev017_ev023 | per-currency posting sums GC 0 / SC 0 / USD 0; global trial balance 0 (mixes currencies by design) |
Not executed: ETL, ui_flow beyond the existing run (my Phase-A run executed all 314 tests incl. test_ui_flow; the Evaluator ran 304).

---
# Phase 5 / Round 4 additions (tester/tests/test_r4.py; also test_r2_*.py, slow_server.py, seed_dc.py from Round 2)
- TS2-017 with purchased packs (service level, 8 and 6 fresh sweeps accounts): p4999 → stake all 53.00 SC (51 bought + 2 locked) on predicted straight-up: 8/8 hits, redeemable 1,906.00 SC each; p9999 → 107.00 SC stake: 6/6 hits, 3,850.00 SC redeemable each; redeem request of 1,906.00 → `pending_review`; the p9999 account's full redeem is refused by the $3,000/day limit (`daily_limit`), 3,000.00 accepted → `pending_review`. Control (round 1 uses client_seed "z" instead of "k"): 6 hits / 101 usable (≈2.7 expected; 6 is within ~2σ of chance for a Poisson count, vs 102/102 for the exploit).
- EV2-010 frequency: read-only `verify_chains` polled every ~50 ms for 15 s against one writer: ~2 plays/s → 2 of 293 runs false-broken (1%); ~10/s → 4/288 (1%); ~46/s → 59/264 (22%). Ledger tiny in all cases (verification window short); larger ledgers lengthen the window.

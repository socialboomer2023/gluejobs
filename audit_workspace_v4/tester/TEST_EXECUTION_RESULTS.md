# Tester: test execution results (audit round 4)

Interpreter: `/home/user/gluejobs/audit_workspace/tester/venv/bin/python`. Working copy: `/home/user/gluejobs/audit_workspace_v4/tester/sandbox` (compared with the source at the end: no application file or existing test differs). Test scripts: `/home/user/gluejobs/audit_workspace_v4/tester/tests`. Full outputs: `/home/user/gluejobs/audit_workspace_v4/tester/logs`. All runs used simulated vendors, temporary data and localhost ports 8250-8255.

To run a script, copy `tests/` to `sandbox/audit_tests/` and start it from `sandbox/`. In the outputs HELD means the control worked and DEFECT means the result differed from what was expected.

## Existing suite

| Command | Result | Log |
|---|---|---|
| pytest part A: test_audit_fixes, wallet, games, more_games, compliance, sweeps, trial_fixes | 353 passed in 168 s, exit 0 | suite_a.txt |
| pytest part B: preproduction_*, security_ops, shortterm_*, ui_flow, video_slots, slot_rtp_exact, recon, end_to_end | 311 passed in 585 s, exit 0 | suite_b.txt |
| `node tools/browser_preproduction.js 8252 <folder>` | 55/55 checks passed | t7_existing_browser.txt |
| `python tools/sweeps_pipeline_check.py` (real PySpark run) | PASS, 21 data checks, 3 of 3 payments matched | etl_check.txt |

**Do the tests prove what they claim?** Mostly for the normal path and for the exact cases named in earlier audits. They do not cover the gaps found here: sign-ups in the tests I searched use ISO dates and Latin names; I found no test that repeats an 'unmatched' provider message after the payment is resolved, or that removes the newest ledger rows together with restoring old signed heads. The passing suite is therefore no evidence against those findings. I ran the suite completely but read only parts of the test code.

## Own tests

| Script | Checked | Result |
|---|---|---|
| t1_identity_payments.py | identity, webhook order, returns, disputes, holds | 13 DEFECT lines (TS4-001 to 006, 016, 017, 018, 022); held: exclusion does not waive play-through; ledger sound |
| t2_tamper_play.py | database tampering, exclusion, loss limit | defects TS4-007, 008, 009; held: loss limit (at most 484 of 500 lost), its removal waits 24 h |
| t3_rtp.py | exact returns and simulation | see below; TS4-010 |
| t4_http.py | role matrix, fuzz, object access, approvals | defects TS4-002, 011, 012, 023, 024, 025; held list below |
| t5_races.py | 4 processes at once, 66 kill -9 points | all held except TS4-015 |
| t6_ops.py | real server in production mode: kill, backup, restore, keys | defects TS4-013, 014, 020; held list below |
| t7_ui.js | every game in a real browser, two tabs, lost connection, script injection | no defect (note below) |
| t8_mfa_rng_mig.py | staff 2FA, randomness, round expiry, jackpot, upgrades, changed return settings | defects TS4-019, 021; rest held |
| t9_xff_etl.py | forwarded-address header with and without uvicorn's default | confirms TS4-020 |
| t11_dob_unlimited.py | repeated sign-up with one compact date | defect TS4-001; held: exclusion on a normal account blocks other spellings |
| t10_cash_http.py | exclusion bypass over HTTP; cash deposits, withdrawals, 24 kill -9 points | defects TS4-001, 015; rest held |

## Controls that held

- **Money:** 4 processes redeeming 60.00 of 100.00 gave one success; 4 approvals gave one payout (sweepstakes and cash); same purchase key 12 times gave one charge; one round per key; no overdraft; daily deposit limit held under 8 parallel requests; 90 kill -9 points recovered with ledger equal to the simulated provider.
- **Staff access:** no token or a player token gives 401 on all 30 staff routes tested; roles as documented; only an admin decides approvals, once; self-approval, edited and expired approvals refused.
- **Staff 2FA:** no code, wrong code, used code, older code and a code two steps ahead refused; old secret refused after re-enrolment; guessing blocked after 5 tries.
- **Randomness:** same client seed gives other results on another account; no number used twice; hostile client seeds refused; uniformity chi-square 119.7 (99 degrees of freedom), not significant at 5%.
- **Database start-up:** second writer, missing key, wrong key, older raw copy and removed approval signatures refused; old sessions ended after a restore. An older-shaped database killed at each of 117 write statements started again with the right balance; one point leaves TS4-019.
- **Pages:** hostile player name and staff reason were shown as text in both pages; no script errors; no request loop in 12 s (4 requests); a round moved in another tab is picked up; offline play gives a clear message and frees the button.
- **Server:** oversized body 413; half-open requests do not block others.

## Returns

Exact: dice 97% (lowest 96.12% at stake 1.00, target 89), wheel 96%, fruit slots 95.83%, peg drop 97.05 / 97.06 / 97.28%, roulette 97.30%, scratch 96.00%, baccarat player 98.76 / banker 98.94 / tie 85.64%. All match `casino/returns.py`.

| Simulated | Rounds | Return, 99% interval | Published range | Same rounds at stake 500.00 with the win limit |
|---|---|---|---|---|
| solar-scarab | 2M | 0.9496 ±0.0104 | 0.947-0.961 | 0.9342 |
| vault-breaker | 2M | 0.9644 ±0.0147 | 0.957-0.978 | 0.9229 |
| bingo-reels | 2M | 0.9475 ±0.0089 | 0.943-0.957 | 0.9338 |
| bingo-boost | 2M | 0.9415 ±0.0124 | 0.930-0.947 | 0.9160 |
| abyss-treasure | 3M | 0.9509 ±0.0172 | 0.935-0.965 | 0.8592 |
| olympus-gold | 3M | 0.9717 ±0.0078 | 0.941-1.000 | 0.9523 |
| dragon-throne | 1.5M | 0.9749 ±0.0072 | 0.9729 | 0.9748 |

Changed settings (300,000 rounds each): reef-blaster 75% gave 0.7530 and 96% gave 0.9615; cherry-spark-5 75% gave 0.7550 and 96% gave 0.9665; scratch 75% gave 0.7508. All inside the interval. Jackpot pool and ledger liability were equal (8,000.00) after 1,500 rounds.

## Notes on failed or corrected test runs

- **t7:** the first run was cut off by its time limit after 47 games ("page has been closed"), and hi-lo and Mines showed STUCK because my script made no second move. Both were mistakes in my test. The remaining games and the corrected script passed (t7b, t7c, t7d).
- **t5:** the first dispute race used the wrong clock; corrected, applied once.
- **t10:** a first version called one database connection from 8 threads without the server's request lock and gave driver errors. Repeated with separate processes: one payout. The deposit-limit test still uses threads and shows some driver errors; the limit and the ledger held.
- **t8:** removing the approval signatures made the server refuse to start. This is the intended protection, so that step was taken out of the upgrade test.

## Phase 4: validation of the Evaluator's findings

| Script | Covers | Result (log) |
|---|---|---|
| v1_services.py | EV4-002 to 006, 008 to 010, 012 to 017, 020, 021, 023, 025 | all shown (`v1.txt`, `v1b.txt`); two script mistakes of mine (005 last line, 015 argument name) corrected and re-run |
| v2_etl.py | EV4-001, 018, 019 | shown (`v2.txt`); 019 only with the endpoint's expression |
| v3_small.py | EV4-001 old pool, 022, 026 | 9 of 40 runs failed; 7.4 s wait; old pool stops the pipeline (`v3.txt`, `v3b.txt`; the first old-pool run was spoilt by my own stub and repeated) |
| v4_combo.py | TS4-003, TS4-004, EV4-005 | new event id applied; `payout.paid` on failed ignored (`v4.txt`) |
| v5_more.py | EV4-002, 004, 017 | carried credit used up after 4 purchases; one admin does every staff step (`v5.txt`) |
| v7, v8 | EV4-007, small database | polling delayed one outside record at 900 s; alert not prevented. First v7 run inconclusive |
| v9 | EV4-007, 40 minutes | **no result**: killed by a session shutdown |
| v10 | EV4-007, monitor pass 0.5 s longer | control alerted at 303 s; with polling no alert in 990 s |

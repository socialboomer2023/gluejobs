# Tester: test execution results

Interpreter: Python 3.13.18, fastapi 0.168.3, starlette 1.11.2, pydantic 2.14.4, pyspark 4.3.0, pytest 9.2.0; Playwright 1.63.0 with headless Chromium; Linux, 4 cores shared with other work.
All servers were throwaway, on 127.0.0.1, with temporary data folders. The source copy was not changed.

| Run | Command (from `tester/sandbox`) | Result | Log |
|---|---|---|---|
| Existing suite (separate copy) | `python -m pytest -q -W ignore tests` | **368 passed** in 11 min 59 s | logs/existing_suite.log |
| My tests | `python -m pytest -v -W ignore audit_tests` | **77 passed, 1 skipped** in 4 min 25 s: 53 defects reproduced, 24 controls held | logs/audit_tests_full.log |
| Exact + simulated returns | `python audit_tests/rtp.py 300000` | completed | logs/rtp.log |
| Back-office read cost | `python audit_tests/perf.py 40000` | completed | logs/perf.log |
| Browser: every game | `node audit_tests/ui1.js <url> <dir>` | all 73 games played one round (shooters: 6 s of AUTO); no HTTP error, page error or stuck state. The script then stopped with a selector timeout **of my own making** (coin switch is hidden in a game); the rest ran as ui3.js | logs/ui1.log (also holds a fragment of an earlier overlapping run) |
| Browser: other checks | `node audit_tests/ui3.js <url> <dir>` | completed | logs/ui3.log |
| Browser: PSP timeout | `node audit_tests/ui2.js <url> <dir>` | defect reproduced | logs/ui2.log, screens/false_payment_approved.png |

A pass in `test_repro_*` means the DEFECT was reproduced. The skipped test is a free-entry daily-limit race between processes: the race was not hit (1 code issued by 4 processes), so nothing is claimed.

Corrections made to my own tests along the way: a SQL typo in one tamper test; stubs removed from the withdrawal kill test, so it now uses the unmodified hold logic; the package-profit test re-run without the sign-up bonus because the bonus had inflated the first figure (7.79, now 3.81); the upgrade test split in two after it exposed TS3-032.

## Controls that held

| Area | What was tried | Result |
|---|---|---|
| Overdraft | 24 threads, 10.00 balance, 1.00 shots | never negative, chains and trial balance clean |
| Process races (4 OS processes) | withdraw, redeem, same-key deposit, deposit limit, wheel claim, redemption approval | exactly one winner each, one PSP payout |
| Nonces | 4 processes x 40 plays | 160 consecutive nonces, no reuse |
| Kill before/after the PSP call | deposit, redemption payout | the resolver gave the right outcome in all 4 cases |
| Role x endpoint matrix | 25 staff routes x 7 callers, 174 combinations | no mismatch (admin run-pipeline deliberately not called) |
| IDOR | another player's round, shared idempotency key | refused / separate |
| Bad input | SQL/HTML strings, NUL, emoji, huge numbers, wrong types on 11 games, login, act, claim, search | no 5xx except the `vip` setting (TS3-038) |
| XSS | script payloads in name, suspension reason, credit reason; both pages in a browser | no script ran |
| Staff two-factor | not enrolled, replay, guessing | refused; 429 after 5 failures |
| Location header | missing / foreign / allowed on play | 403 / 403 / 201 |
| Sessions | password change, expiry | old sessions refused |
| RNG message format | 200,000 random hostile inputs over 4 purposes | no collision |
| Failed bet | insufficient funds | no outcome leaked, nonce not used |
| Double cash-out | second cash-out after settlement | refused |
| Tampering without the key | changed amount | detected |
| Backup/restore | without key / with key / server stopped | refused / verified / works |
| Upgrade from an old schema (balance cache present) | columns and tables removed, unkeyed history | balances and chains intact |
| Approvals | same person; crash before closing; second decision | refused; credited once; refused |
| Production start-up | no settings | refuses to start, 4 reasons listed |
| Idle page | 12 s in the lobby | 4 requests, no loop |

## Return to player

Exact, by my own enumeration (setting 96%): the 49 line-based slots (themed copies included) lie between 94.10% and 97.48%; full list in logs/rtp.log. Dice, coin, crash 97%; wheel 96%; fruit slots 95.83%; peg drop 97.05 / 97.06 / 97.28%; mines 96.25-97.00% depending on choices.

| Game (300,000 rounds each) | Return per initial stake | 95% CI |
|---|---|---|
| Abyssal Treasure | 92.1% | +-3.6 |
| Bingo Blast Reels | 95.3% | +-1.9 |
| Bingo Booster | 93.3% | +-2.3 |
| Vault Breaker | 95.7% | +-2.6 |
| Solar Scarab | 96.1% | +-2.0 |
| Gilded Scratch | 95.3% | +-0.8 |
| Baccarat player / banker / tie | 98.7 / 99.1 / 85.5% | +-0.3 / 0.3 / 0.9 |
| Blackjack (basic strategy) | 99.96% | +-0.40 |
| Multi-hand / Pairs blackjack | 99.0 / 98.9% | +-0.3 / 0.4 |
| Pairs with half the stake on the side bet | 97.1% | +-0.7 |

No game was shown to return more than 100%. Blackjack's interval includes 100%, so its house edge is not established here. The normal-approximation intervals are optimistic for games with rare large wins.

## Does the existing suite prove what it claims?

It is broad and passes, but several tests are narrower than their names:
- **Crash safety (fm009):** crashes are simulated by exceptions; no test kills a process, and the approved -> paying boundary is not covered. It fails (TS3-004).
- **Append-only (fm017, fm2_013):** tests cover UPDATE/DELETE, not INSERT OR REPLACE. "Metadata is covered by the hash" changes only txn_type; created_at and jurisdiction are not covered (TS3-022).
- **Play idempotency (fm2_022):** tests a changed stake, not a changed coin or pick, nor a retry after a double (TS3-034).
- **Finishing a round after exclusion (fm2_033):** only 'stand'; doubling is not tried (TS3-017).
- **Exact slot returns:** any value from 90% to 99% passes, so it would not notice a 3-point error.
- **Reconciliation:** the mock PSP writes to the same database and connection as the ledger, so agreement between two independent systems is never tested.
- **Backup:** checks that the copy is valid, not what happens when play resumes on it (TS3-003, TS3-028).
- README says '100 tests, about 1-2 minutes'; there are 368 and they took 12 minutes on this loaded machine.

# Phase 4 runs (validation of the Evaluator's findings)

All scripts are my own. `test_val_*` passes when the behaviour asserted in the test was observed; some assert that an Evaluator statement is wrong or incomplete. A fresh environment was started before these runs, so timings are not comparable with Phase 1.

| Run (from `tester/sandbox`) | Result | Log |
|---|---|---|
| `python -m pytest -v audit_tests/test_v1_evaluator_claims.py audit_tests/test_v2_ev_caps.py` | 24 passed in 39 s | logs/v_claims.log |
| `python -m pytest -s audit_tests/test_v3_etl.py` (real Spark jobs, 6 data sets) | 6 passed in 2 min 43 s | logs/v_etl.log |
| `python audit_tests/v_ev.py` (2,000 account-days x 3 strategies) | roulette $103.85 +-5.29, baccarat $170.14 +-29.64, blackjack $205.40 +-33.62 per account-day | logs/v_ev.log |
| `python audit_tests/v_login.py` (real uvicorn on 127.0.0.1) | median play 5.8 ms, then 290 / 1,446 / 5,734 ms with 1 / 5 / 20 login connections | logs/v_login.log |
| `node audit_tests/ui4.js <sweeps url> <cash url>` | search box ran typed markup; a link did not fill the box; heading shows `${GAME_COUNT}` | logs/ui4.log |

**Corrections to the controls listed above.** 'Tampering without the key: detected' holds only for a plain edit of an amount; the re-chaining attack (EV3-003) is accepted after any later start. 'XSS: no script ran' did not include the lobby search box. 'Bad input: no 5xx except vip' did not include malformed Unicode or tasks without a title, which also return 500.

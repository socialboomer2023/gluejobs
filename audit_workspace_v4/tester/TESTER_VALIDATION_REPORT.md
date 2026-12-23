# Tester: validation of the Evaluator's findings (audit round 4, Phase 4)

Author: Tester. My conclusions have not been checked by anyone else. Source: `/home/user/gluejobs/audit_workspace_v4/src/casino-demo` (application code unchanged). All tests are my own; I did not run the Evaluator's scripts. Scripts: `tests/v1_services.py` to `v10_monitor_busy.py`; output: `logs/v1.txt` to `v10_8291.txt`. "HTTP" means through the API routes: an in-process test client for 004, 008, 009, 020, 023, 025; a real server for 007 and 026.

## Status per finding

| ID | Evaluator severity | Status | My severity | How checked |
|---|---|---|---|---|
| EV4-001 | HIGH | CONFIRMED (wider than stated) | HIGH | real PySpark runs + back-office button |
| EV4-002 | MEDIUM | CONFIRMED | MEDIUM | executed |
| EV4-003 | MEDIUM | CONFIRMED | MEDIUM (split), LOW (lifetime part) | executed; lifetime part with a counter set by SQL |
| EV4-004 | MEDIUM | CONFIRMED (held variant also possible with one admin) | MEDIUM | HTTP |
| EV4-005 | MEDIUM | CONFIRMED (same receiver flaw as TS4-003) | MEDIUM | executed |
| EV4-006 | MEDIUM | CONFIRMED | MEDIUM for cash mode | executed |
| EV4-007 | MEDIUM | PARTIALLY CONFIRMED | MEDIUM | real server, unmodified timers |
| EV4-008 | MEDIUM | CONFIRMED | LOW | HTTP |
| EV4-009 | MEDIUM | CONFIRMED | MEDIUM | HTTP + start-up check |
| EV4-010 | MEDIUM | CONFIRMED | MEDIUM | executed |
| EV4-011 | MEDIUM | PARTIALLY CONFIRMED | LOW | executed |
| EV4-012 | LOW | CONFIRMED | LOW | real process killed with kill -9 |
| EV4-013 | LOW | CONFIRMED | LOW | executed |
| EV4-014 | LOW | CONFIRMED | LOW | executed |
| EV4-015 | LOW | CONFIRMED | LOW | executed |
| EV4-016 | LOW | CONFIRMED (works in both directions) | LOW | executed |
| EV4-017 | LOW | CONFIRMED, limited reach | LOW | executed |
| EV4-018 | LOW | CONFIRMED | LOW | real PySpark run |
| EV4-019 | LOW | PARTIALLY CONFIRMED | LOW | same Spark expression run; endpoint only read |
| EV4-020 | LOW | CONFIRMED | LOW | HTTP |
| EV4-021 | LOW | CONFIRMED | LOW | executed on a rebuilt old database |
| EV4-022 | LOW | CONFIRMED | LOW | check script run 40 times; texts read |
| EV4-023 | INFO | CONFIRMED | LOW to INFO | HTTP |
| EV4-024 | INFO | PARTIALLY CONFIRMED | INFO | HTTP in Phase A; page read |
| EV4-025 | INFO | CONFIRMED | INFO | HTTP |
| EV4-026 | INFO | CONFIRMED | INFO | real server, pipeline replaced by a 4 s wait |
| EV4-027 | INFO | DUPLICATE of TS4-027; substance confirmed | INFO | reading |

Counts: CONFIRMED 22, PARTIALLY CONFIRMED 4 (007, 011, 019, 024), DUPLICATE 1 (027, substance confirmed), REJECTED 0, UNVERIFIED 0, NEEDS FURTHER INVESTIGATION 0.

## Details

### EV4-001 CONFIRMED, HIGH
- One 1.00 round of `olympus-gold`, in SC or in GC, stops `run_all` with "GGR equals ledger game_revenue movement". Only `ggr_daily` is written. The same round on `vault-breaker` (which also shows a jackpot but has no ledger pool) writes all nine gold outputs. Only games with `jackpot_seed` are affected.
- **Not mentioned by the Evaluator:** a database that already had a pool fails even if nobody plays a jackpot round, because the old pool is booked at start (`logs/v3b.txt`).
- The failure is permanent: day 3 without a jackpot round failed too, also with `strict=False`. The back-office button answers 500.
- Lost or stale: player_balances, aml_features, rg_features, recon_psp_breaks, recon_psp_matches, regulatory_daily, regulator_exports, dq_results. After an earlier good run the old files stay, and the stored dq_results show no failure. A reader of the files sees yesterday's clean result.
- Nightly AML cases are not created either, because the import follows the pipeline. The live AML rules keep working.
- No existing test shows it: tests, simulator and `sweeps_pipeline_check.py` run the ETL only on other games. My Phase A pass used only `cherry-spark-5`.
- Remedy: the proposed sum held in 400 GC rounds (revenue 2,240,000 + pool 700,000 = 2,940,000 = stakes - payouts). No Grand win occurred, so that case is untested. The remedy must also cover the opening entry for an old pool.

### EV4-002 CONFIRMED, MEDIUM
- After 400 SC of earlier play, 100 newly bought SC were accepted for redemption with no play. A fresh player with the same purchase was refused. The credit is finite: buy 100 / redeem 100 worked four times, then stopped.
- The page says "Sweeps Coins must be played through 1x before they can be redeemed". The code comment calls the counter "ever". The lifetime total therefore looks deliberate, but it breaks the published rule: a defect against the rule, or a rule text to change.
- Cost: price $99.99, prize $100.00, plus card fees. With production settings the payout waits 14 days, needs staff review and goes back to the card, so this is not a quick profit.
- Cash: in the test configuration the second deposit was paid out without a bet. With production defaults it was held (`recent_card_payment`).

### EV4-003 CONFIRMED
- One request of 300 SC opened `low_play_redemption`; two requests of 150 SC by the same kind of player opened nothing. This is a clear gap in the rule.
- The comparison of 30-day purchases with lifetime play is a design weakness; the comment in the code is unclear about it. For that part I set the play counter by SQL.
- Cost: one lost review signal. Staff still review each redemption, but without the warning.
- Remedy: sum the requests over the same 30 days and count only play in that window.

### EV4-004 CONFIRMED, MEDIUM (2,500 SC, two-person rule on)

| Order of steps | Who is needed |
|---|---|
| Request, case opened later, admin tries to pay | second admin (correct) |
| Request, case opened later, admin clears it, same admin pays | **one admin** |
| Same, but a finance user pays after the clearing | one admin + one finance user, no approval step |
| Case first (request is `held`), admin clears, pays | second admin (correct); finance refused |
| Case first, admin clears and rejects, player asks again, admin pays | **one admin** and the player's new request |
| Case marked `reported` | a different admin must release it (correct) |

Finance alone cannot do it: clearing needs an admin. The payout still goes to the player's own registered destination. The remedy must also cover the reject-and-ask-again route.

### EV4-005 CONFIRMED; combined with TS4-003 and TS4-004
- A full dispute of 99.99 after a 50.00 refund: opened = unmatched, lost = unmatched, repeat = duplicate. The account is not suspended and the remaining coins stay redeemable.
- **Combined description.** (a) *Same cause, EV4-005 and TS4-003:* the receiver stores the event id even when the message could not be applied. A repeat with the same id is then answered "duplicate". This happens when the message is early (payment unconfirmed) or its amount does not fit (partial refund). Only a counter alert remains; there is no list or route to work on it. (b) *Different defect, TS4-004:* a confirmation for a record already marked failed is answered "ignored", which is not counted and raises no alert. I now executed `payout.paid` on a failed redemption too: ignored, no alert, and the player has the coins back.
- A message with a **new** event id was applied in both (a) cases, so the loss is final only for repeats of the same id.
- The alert never clears: still active after one simulated year, so new losses are hidden behind old ones.

### EV4-006 CONFIRMED, MEDIUM (cash mode only; off by default in production)
Lost chargeback of 500.00: player suspended, case opened, no ledger entry, player cash still 500.00. A returned cash payout and a refund made at the provider were also "unmatched". This confirms my unverified Phase A note.

### EV4-007 PARTIALLY CONFIRMED
The defect is real, but whether it can be used depends on the size of the database. The reading must fall between the end of the 300 s and the monitor's next pass. That gap is about five times the duration of one pass.

| Run (viewer over HTTP, 60 s and 300 s timers unmodified) | Result |
|---|---|
| Near-empty database, nobody polls (`v7`, `v8`) | outside record written at 300, 600, 900 s; altered staff log alerted at 301 s |
| Near-empty database, summary polled every 2 s or 0.04 s, log unaltered (`v7`) | written at 300 and 600 s, missing at 900 s |
| Same polling, staff log altered at 40 s (`v8`) | **alert still sent at 301 s**: polling did not prevent it |
| Each monitor pass 0.5 s longer, no polling (`v10`, control) | alert at 303 s |
| Each monitor pass 0.5 s longer, polling every 1 s (`v10`) | **no alert in 990 s**; the timer was taken by the poll in all three cycles |

- The 0.5 s is an added wait. It stands for about 1 million rounds, using the code's own figure of about 50 ms per 100,000 rounds; I did not build such a database.
- So "polling every few seconds does so nearly every time" is wrong for a small casino and right for a grown one. The Evaluator's test moved the timer by hand and therefore always won the race.
- Not hidden: `/api/backoffice/health` still answered `audit_chain_ok` = False in every altered run. Its alert list, and the alert message to the operator, were missing in the suppressed run.
- Two long runs gave no usable result: the first `v7` run (no way to see the alert time; `logs/v7_first_inconclusive.txt`) and `v9` (killed when the session was shut down).
- MEDIUM is right because the lowest role can silence a detection control. Separate timers are a sufficient remedy.

### EV4-008 CONFIRMED, I propose LOW
One finance user took back 5 x 1,000.00 over HTTP without approval; 1,000.01 asked for approval. Credits of 600 + 600 did ask on the second. LOW because the staff member gains nothing, every step is logged and it can be corrected. The inconsistency with credits is real.

### EV4-009 CONFIRMED, MEDIUM
The start-up check returned no problem without a region header. A request whose (unconfigured) region header said AZ, a blocked state, signed up by typing TX: 201. With the header configured: 403. Clear failure at start-up is the right remedy.

### EV4-010 CONFIRMED, MEDIUM
Case cleared, same finding 90 days later: no case. An existing test asserts this ("the same finding was already judged"), so it is intended for one finding, but the key has no date, so new behaviour is suppressed too. That test must change with the fix.

### EV4-011 PARTIALLY CONFIRMED, I propose LOW
True: cash withdrawals never go back to the card. But the README does say "card money goes back to the card first" next to a text about prizes; whether cash is promised is unclear. With production defaults the withdrawal was held for a recent card payment and goes only to an account in the player's own name. Cash is off by default. MEDIUM is fair if cash mode is launched.

### EV4-012 CONFIRMED, LOW
A real `kill -9` between anchor and commit, with one abandoned round to expire: next start refused. With nothing to expire: next start worked. The backup tool accepted the same folder. Removing the last anchor line by hand repaired it, which staff should not have to learn. The order is deliberate for restores.

### EV4-013 to EV4-018
- **013:** closed account with 5 SC: `below_minimum`; an excluded player with 5 SC: accepted.
- **014:** an excluded player's balance went from 2 to 7 SC when staff credited an earlier card; a closed account was credited too. A new code request was refused. No play is possible, so LOW. It could be argued that the entry was valid when mailed: counsel (5).
- **015:** 25 SC reward stayed after all 11 purchases ($1,099.89) were refunded. These are locked promotional coins and refunds are a staff act.
- **016:** rule 3x, coins given at 1x: taking back 50 of 100 SC removed the whole requirement and the rest was redeemable at once. Opposite direction: 3x coins under a 1x rule kept 250 required for 50 left (fair: 150).
- **017:** two accounts of one person with 400 each: neither over the 600 limit. Production refuses the second account, so it needs TS4-001, TS4-002 or older accounts.
- **018:** a purchase missing at the provider for 40 days gave `missing_at_psp` and `reconciled = True`. The job's own text says the report must be empty to close the day. The rule "no reconciliation breaks" did fail, as a non-critical one.

### EV4-019 PARTIALLY CONFIRMED, LOW
The endpoint's order (first 200 rows, then filter) on 250 rows with 20 alerts at the end showed 0. I did not run the endpoint itself with more than 200 players.

### EV4-020 to EV4-027
- **020:** the export lacked state, free-entry code, reward claim and declined attempt. See also TS4-011.
- **021:** 7500 on `blue-dragon` became 7352, a value the setter itself refuses. The payout is unchanged (0.7813 against 0.7812).
- **022:** the first half of `sweeps_pipeline_check.py` failed in 9 of 40 runs with KeyError 'status'. Two `or True` checks exist (lines 202, 238). Contradictory texts confirmed by reading.
- **023:** support sees the case detail and "reported" in the player profile and case list; a viewer does not. I would call it LOW if tipping-off rules apply: (4)/(5).
- **024:** the page shows no return figure, but the API sends `rtp_bp` to players (TS4-024). So "not told" is true for the page only.
- **025:** 1 and 3,650 days accepted; 0 and 36,500 refused.
- **026:** a player's round waited 7.4 s while the (simulated) pipeline ran. Phase A: a second process is refused.
- **027:** same as TS4-027.

## "Every experiment left the ledger balanced"
My 16 checks in v1, plus the checks in v2, v4 and v5, were all sound, as in Phase A. The Evaluator's sentence says "that I checked for it"; its scripts call the check in only a few places. It is a fair statement with a narrow basis. Balanced does not mean complete: EV4-006 and the lost messages leave a balanced ledger that disagrees with the provider.

## The 17 answers

| # | Evaluator | Tester | My position now |
|---|---|---|---|
| 4 | PARTIAL | PARTIAL | agree; reasons differ (EV4-007; TS4-007) |
| 5 | PARTIAL | PASS | **change to PARTIAL**: cash chargebacks are not booked |
| 8 | PARTIAL | PASS | keep PASS for separation of balances; EV4-002 is a play-through defect, so PARTIAL is also defensible |
| 11 | PARTIAL | PARTIAL | agree; EV4-001 is the main reason and I had missed it |
| 12 | PASS | PARTIAL | keep PARTIAL: TS4-013, TS4-015, TS4-019; EV4-012 is itself such a case |
| 13 | PASS | PARTIAL | authentication and replay: PASS; processing valid messages: fails. Keep PARTIAL, the difference is wording |
| 14 | PARTIAL | PARTIAL | agree; add EV4-004 and EV4-008 |
| 16 | PASS | PARTIAL | PASS through the application; PARTIAL only with direct file access (TS4-007) |
| 17 | PARTIAL | PARTIAL | agree |

The other eight are PASS in both reports.

## What the Evaluator missed (my findings without a counterpart)
TS4-001 and TS4-002 (both HIGH), TS4-004 to TS4-010, TS4-012 to TS4-022, TS4-025 (by title only; I did not compare every side remark). Partly covered: TS4-003 (EV4-005), TS4-011 (EV4-020), TS4-024 (EV4-024), TS4-027 (EV4-027). Offset 500 (TS4-023) and the reality check (TS4-026) are also without an own finding.

## What I missed
EV4-001, 002, 004, 007, 008, 009, 011 to 019, 021, 022, 023, 025. EV4-003, 006 and 010 were in my report only as unverified notes.

## Corrections to my own (frozen) findings
1. "The pipeline check passed" is true only for games without a ledger jackpot pool. It says nothing about EV4-001.
2. TS4-003, title "lost for good": too strong. A repeat with the same event id is lost; a new event id is applied.
3. Question 5: PARTIAL, not PASS. Question 11: add EV4-001.
4. TS4-004: `payout.paid` on a failed redemption is now executed, not only read.
5. The unverified notes on one case per rule for ever, cash chargebacks and low-play are now confirmed as EV4-010, EV4-006 and EV4-003.

## Limits
Simulated clock except in EV4-007 and the process kill test; simulated provider; one machine. No outside legal check was made.

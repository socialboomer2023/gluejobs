# Debate round 1: Evaluator

Evidence scripts and logs: `debate/evaluator_r1/` (all mine, run on my own sandbox copy). "Read" means code reading only. My Phase 1 reports are unchanged; this file corrects them.
Reading the Tester's folder means none of this is blind.

## Summary

- **Conceded:** EV3-006 to MEDIUM, EV3-024 to HIGH, EV3-038 to MEDIUM (merged with TS3-022), EV3-050 to LOW; the text of EV3-001, 004, 028, 045, 047; one claimed strength.
- **I now think I overrated:** EV3-009 and EV3-014, HIGH to MEDIUM. EV3-016 is a launch condition, not a defect.
- **Challenged on the Tester's side:** TS3-014 (LOW, not MEDIUM), TS3-039 (MEDIUM, not LOW), the blackjack figure in the EV3-001 correction, the tax claim in TS3-022, Question 12.
- **Combined effect:** I argue one chain deserves CRITICAL.
- **New:** EV3-051 to EV3-053.

## 1. Disputed severities

| Pair | My position | Conceded? | Evidence | Remaining uncertainty |
|---|---|---|---|---|
| EV3-006 / TS3-015 | **MEDIUM**, must be fixed before any real PSP adapter | **Yes** | `r1_misc.log` A. If the PSP honours the cancel, the late payout is refused. An adapter that raises when a cancel is refused also stops the refund: status stays `paying`, funds stay pending. So double payment needs a timeout, late execution and a cancel that wrongly reports success. In production a second admin must also approve the resolution. My "cancel result is ignored" was too strong: an exception is respected, only a silent failure is not | The chosen PSP |
| EV3-024 / TS3-009 | **HIGH** | **Yes** | `r1_disk.log`. I did what neither of us had done and filled a volume: 60 MB took 23 rounds from one free account. A few small plays still worked, then **every play returned 500**. The ledger stayed intact, login still worked, `/healthz` still said OK, and event relay stopped. The monitor does raise a disk alert | Time on a real disk: about an hour per 100 GB at the measured rate |
| EV3-038 / TS3-022 | **MEDIUM** for the merged finding | **Yes, for a different reason** | `r1_misc.log` B. REPLACE changed the deposit's date and jurisdiction, and a decided approval's requester and decider, with both checks clean. REPLACE itself does not raise the severity: whoever can write the file can also drop a trigger. Approvals having no integrity protection does | None on mechanism |
| EV3-050 / TS3-037 | **LOW** | **Yes** | Crediting a player suspended for fraud is a control gap, not an observation | None |

## 2. The Tester's corrections to me

| Finding | Position | Evidence |
|---|---|---|
| EV3-001 range | **Accept the correction, then correct it again.** The top of the range is higher: **$2.17 to $4.69 per package, $109 to $235 per account per day** | `r1_bj.py` solves single-deck blackjack exactly under the engine's rules: player edge -0.33% per initial stake, **-0.30% per unit wagered** (doubles count towards play-through). Six million hands through the real engine with that policy gave -0.38% +-0.09, which agrees. The Tester's $205 +-34 used a simpler strategy and a wide interval; $235 lies inside it. The best strategy is composition-dependent, so a human would do slightly worse |
| EV3-001, "at least 94%" | **Concede.** False for baccarat tie (about 85.6%) and the pairs bet (93.89%). The break-even return is 95.23% | Arithmetic: 99.99 / 105 |
| EV3-004, "no restart needed" | **Concede.** Without a restart the next audit row exposes the forgery. My own log showed this and my report did not say so. With a start before the next row it holds for good | `evaluator/evidence/e01_ledger.log`, E1b and E1e |
| EV3-003, trigger | **Accept and add.** `create_staff.py --list` also re-signs the cutoff. `run_trial.bat` L16 runs exactly that before every launch, so on that launcher the forgery is blessed before the server's monitor ever starts | Read |
| EV3-028, "a day with no rounds" | **Concede.** A later day without rounds runs normally; only a lake that never had a round fails | `r1_etl.log`, last section |
| EV3-045, Gold of the Titans | **Concede.** About 96.8 to 97% up to a 10.00 stake matches the stated 96% closely enough. The defect is the missing stake condition (EV3-049). Dragonfire Throne, Bingo Booster and Pairs stand | My e06 and e14 logs: 94.19 - 0.29 + 2.86 = 96.76 |
| EV3-047 | **Concede.** Four vacuous checks, not three (L238 as well) | Read |
| Section 16, "catches truncated tails" | **Concede.** False when old signed heads are put back (TS3-023) | `r1_misc.log` C |

## 3. Tester findings I did not have

| ID | Verdict | Evidence and comment |
|---|---|---|
| TS3-010 false "Payment approved" | **AGREE, MEDIUM** | `r1_misc.log` I: first call 502, replay 201 with status `pending`, 0 coins. The page checks only the HTTP status (read) |
| TS3-012 active players | **AGREE, MEDIUM** | `r1_etl.log`: one registered player reported as 4 |
| TS3-014 lost AML case | **DISAGREE on severity: LOW** | The mechanism is real. "Silent" and "for ever" are not: the batch job recomputes it from payments, and gave `flag_large_deposit=True, aml_alert=True` for exactly this crash (`r1_etl.log`). The window is milliseconds, as in TS3-004. No current coin package reaches the threshold, so it affects only cash mode, off by default in prod |
| TS3-021 wrong ledger key | **AGREE, MEDIUM; easier to hit than stated** | `r1_misc.log` D: the **correct** key with a trailing newline in `CASINO_LEDGER_KEY` is a different key, because the file value is stripped and the variable is not. It started, changed the server seed, and left 2 chains broken after the right key returned |
| TS3-022 INSERT OR REPLACE | **AGREE, MEDIUM**, but the tax claim is **not supported** | Section 1. Gold tables take dates from the event files, not from `transactions.created_at` (read), so this edit does not move a reported tax period |
| TS3-023 rollback with old heads | **AGREE, MEDIUM** | `r1_misc.log` C: a staff credit and its audit row vanished, both checks clean, still clean after a new audit row. Needs no key and no restart |
| TS3-030 double-click Credit | **AGREE, MEDIUM** | `ui.log`: my own browser run gave 201 and 201. See EV3-052 for the player side |
| TS3-031 RG markers | **AGREE, MEDIUM** | `r1_etl.log`: a 500 GC flip after 5 SC gave escalation True. `r1_misc.log` J: no `payment.blocked` topic after a refused coin purchase. I saw the GC effect in Phase 1 and failed to report it |
| TS3-032 false alarm on upgrade | **AGREE, LOW** | `r1_misc.log` E. Reading one account clears only that account. Applies only to databases older than the balance cache; nobody has shown that one exists |
| TS3-035 GC shown as SC | **AGREE, LOW** | Read: the coin switch checks `busy`, not `ROUND_OPEN`, and `actRound` labels the balance with the selected coin. I rely on the Tester's browser run |
| TS3-039 one round blocks rotation | **AGREE, raise to MEDIUM** | It needs no hostile player. In a simple model (8 s hand, 4 s gap, `r1_misc.log` G) 5 table players leave 0.4% of moments free, and 20 leave none. A busy site must stop play to reveal a seed. It also blocks the remedy for EV3-005/TS3-003: an open round inside the restored backup makes `rotate_seed()` refuse (F) |
| TS3-043 jackpot edge | **AGREE, INFORMATIONAL** | My figure is 10,315 against 10,318. Contributions fund it; the long-run return stays near 98% at a 10.00 stake (calculated) |
| TS3-013 bonus farming | **AGREE, MEDIUM** | Follows from EV3-008; I had not quantified it |
| TS3-038 b, d; TS3-040; TS3-041; TS3-042 e, f | **AGREE, LOW** | Read; `/healthz` staying OK was seen in my disk test |

## 4. Severities I question

**The Tester's:**
- **TS3-004 to MEDIUM, TS3-018 to HIGH, TS3-036 to MEDIUM, TS3-038(a) to MEDIUM:** agree with all four revisions.
- **TS3-014 to LOW, TS3-039 to MEDIUM:** see section 3.
- **TS3-003 "unlimited-value exploit":** overstated wording, rating right. Redemption limits and staff review bound the cash that can leave.

**My own, although the Tester confirmed them:**
- **EV3-009: HIGH to MEDIUM.** The headline leak, `open_aml_case`, cannot appear in the default production mode, because nothing there can create a case (EV3-051). What remains is the staff's free-text suspension note, visible in the API reply but not shown by the page, and `sanctions_match`, which the page does show. Raise it again if cash mode or a working AML rule goes live.
- **EV3-014: HIGH to MEDIUM.** One setting, flagged in README, GUIDE and the settings page. The missing start-up check is a real gap; the launch condition stays.
- **EV3-016:** should sit in a list of launch conditions and not be counted as a defect.
- **EV3-012: stays HIGH**, stated with its condition: no effect at the default setting, wrong on every line win once the documented feature is used.

## 5. Combined effects: should any chain be CRITICAL?

**Chain:** EV3-001/002 (profitable package) + EV3-008 (no identity link) + EV3-015/051 (no AML signal possible) + EV3-030 (reviewer sees nothing) + EV3-011 (disputes cannot be recorded).

**Run (`r1_chain.log`):** 20 accounts, one name and birth date, one address, default limits, two-person mode on, one simulated day. Purchases and play went through the services; sign-up and staff approval through the API.

| Measure | Result |
|---|---|
| Bought | $99,990.00 |
| Paid out | $102,526.00 |
| Holds, AML cases, monitor alerts | 0, 0, 0 |
| What the approver's player page showed | Deposits 0, ledger rows 0 |
| Loss from arbitrage alone | $2,536 a day |
| Loss if the cards are then disputed | $102,526, about $5,100 per account, before fees |

**For CRITICAL:** it is remote, needs no insider, no database access and no restore, and uses only default settings. It scales with accounts. The one human barrier, redemption review, is shown zero deposits and an empty ledger. BRIEF.md defines CRITICAL as "major financial manipulation", and six figures a day from one address fits.

**Against:** nothing can be lost today, because payments are a mock. Arbitrage alone is 2 to 5% of turnover. The large figure needs disputed or stolen cards, which a real PSP partly screens. Real KYC might stop some duplicates, although our code would still not compare them.

**My position:** rate the chain **CRITICAL as a launch blocker**, conditional on connecting a real PSP, and keep the parts at their own ratings. If the Tech Lead rates only what can happen in the present mock build, HIGH is right.

**Not CRITICAL:** the insider chain (EV3-003 + 004 + TS3-023) needs file access; the restore chain (EV3-005 + TS3-039) needs a recovery event. Both stay HIGH.

## 6. The 17 questions

After the Tester's revisions (Q4 to FAIL, Q16 to PARTIAL) we differ on one:

| Q | Evaluator | Tester | My reason |
|---|---|---|---|
| 12, failures leave no partial state | PARTIAL | FAIL | Bets, sign-up and rejections roll back fully, and the Tester's own four kill tests around the PSP call recovered. Two narrow gaps remain (EV3-017, TS3-014), which the Tester now rates or I argue below HIGH. "Mostly yes, with named exceptions" is PARTIAL |

All other answers match. Q4 now has four independent reasons to be FAIL: EV3-003, TS3-022, TS3-023 and TS3-021.

## 7. New findings

**EV3-051 [MEDIUM] No one can open an AML case, so AML holds cannot occur in sweepstakes mode**
- Location: `casino/compliance.py` open_case L204; its only callers are `payments.py` L208, L250 (cash) and `sweeps.py` L353 (a purchase of $2,000 or more). `api.py` has only a resolve route.
- Evidence: caller search; route list in `r1_misc.log` H. The largest package is $99.99, so no caller can fire with default settings.
- Impact: a suspicious member of staff can only suspend the player. The hold, override and resolve controls for redemptions (EV3-009, EV3-021) are unreachable by default. This extends EV3-015 and TS3-008.
- Fix: a staff "open case" action with reason and audit row; cumulative rules. Status: read, routes executed. Confidence: high.

**EV3-052 [LOW] Double-clicking deposit or withdraw sends two operations**
- Location: `casino/web/index.html` L1487-1505. Each click makes a new key and the buttons stay enabled. Same cause as TS3-030.
- Evidence: `ui.log`: two 100.00 deposits and two 50.00 withdrawals, all 201.
- Impact: two card charges once a real PSP is connected. LOW only because cash mode is off by default in prod; the coin checkout is protected.
- Fix: one key per form, disable while pending. Status: reproduced in a browser. Confidence: high.

**EV3-053 [LOW] The regulator report books a cash payout on the day it was requested**
- Location: `etl/jobs/gold_regulatory_report.py` L29-34 (`requested_date`).
- Evidence: `r1_etl.log`: a withdrawal requested on 1 January and paid three days later changed the 1 January row from 0 to 50.00.
- Impact: a report already filed changes afterwards, and the payment date has no entry. Cash mode only: coin redemptions emit their event when paid.
- Fix: carry a paid date and report on it. Status: reproduced. Confidence: high.

## 8. My severities after this round

| | HIGH | MEDIUM | LOW | INFORMATIONAL |
|---|---|---|---|---|
| Phase 1 (50) | 16 | 21 | 11 | 2 |
| Now (53) | 14 | 25 | 13 | 1 |

Changes: 006, 009, 014 HIGH to MEDIUM; 024 MEDIUM to HIGH; 038 LOW to MEDIUM; 050 INFORMATIONAL to LOW; 051 added as MEDIUM; 052, 053 as LOW. The combined CRITICAL in section 5 is not counted. EV3-016 is still counted under HIGH until the Tech Lead decides.

## 9. Limits

- The rotation model (section 3) uses invented hand timings; it shows the direction, not a forecast.
- The disk test used a 60 MB memory-backed volume. The time for a real disk is calculated.
- The chain run used a simulated clock and called services directly for purchases and play. No dispute was simulated, because the application has no state for one.
- The blackjack solution covers only the single-deck game.
- Two agents using similar methods can share blind spots; agreement between us is not proof.

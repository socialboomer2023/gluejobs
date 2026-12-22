# Debate round 2: Tester

Scripts and logs: `debate/tester_r2/`. All tests are mine; I read the Evaluator's round 1 files first, so nothing here is blind. "Read" means not executed. My frozen findings file is unchanged; this file and TESTER_VALIDATION_REPORT.md correct it.

## Summary

- **Revised:** TS3-014 to LOW, TS3-039 to MEDIUM, the package range to $4.69, the tax claim in TS3-022 withdrawn, Question 12 to PARTIAL.
- **Maintained:** TS3-021 (MEDIUM), TS3-022 (MEDIUM without the tax claim).
- **One true disagreement left:** the rating of the combined chain. I say HIGH plus launch blocker; the Evaluator says CRITICAL as a conditional launch blocker.
- **New:** TS3-044 to TS3-047. The most important is TS3-044: deleted ledger or audit rows are forgotten after the next normal write.
- **Both of us were wrong** that the cash model is off in production (TS3-046).

## 1. Challenges to my findings

| ID | Evaluator | My position | Evidence and additional testing | Agreement | Remaining uncertainty |
|---|---|---|---|---|---|
| TS3-014 lost AML case | LOW | **REVISE to LOW** | `r2_etl.log`: after the crash the batch job gives flag_large_deposit and aml_alert True. But the alert creates no case, and the lost hold matters: 1,000.00 was then **paid automatically** where a case would have held it (`r2_misc.log` G). The window is milliseconds, as in TS3-004. "Only cash mode, off in prod" is not fully right; see TS3-046 | AGREED: LOW | Whether anyone reads the batch output |
| TS3-039 rotation blocked | MEDIUM | **REVISE to MEDIUM**, for a different reason | `rotation_model.log`. The 0.4% figure holds only if a hand is open 67% of the time. With 5 players at 10% or 25% it is 59% or 24%, so staff could simply retry. The strong cause is **abandoned rounds**, which stay open 24 h: at 1,000 table rounds a day with 0.1% abandoned, rotation is possible 37% of the time; at 10,000, never. One 1.00 Gold Coin round a day also blocks it on purpose. A restored backup with an open round refused rotation at once and at 23 h, and allowed it at 25 h (`r2_misc.log` F) | AGREED: MEDIUM | Real abandonment rate; the model assumes independent players |
| EV3-001 / TS3-001 upper bound | $4.69 per package | **ACCEPT** | `bj_solve.log`, my own exact solver: -0.3335% per initial stake, 0.107 average extra stake, -0.301% per unit wagered, so $104.68 back = **$4.69** ($235 per 50). Four million hands through the real engine: -0.391% +-0.111. Range is now $2.17 to $4.69 | AGREED | Needs perfect composition-dependent play |
| TS3-022 tax-period claim | Not supported | **WITHDRAW the claim; keep MEDIUM** | `r2_etl.log`: I moved the deposit to JUR-B and 2019 in the database and re-ran the pipeline. The regulator report kept JUR-A and 1 January 2026. The edit still falsifies the ledger's own record and what staff see in a dispute | AGREED: MEDIUM | None |
| TS3-021 ledger key | MEDIUM, trailing newline triggers it | **MAINTAIN MEDIUM, confirmed** | `r2_misc.log` E: the right key followed by a newline, a space or a carriage return starts, changes the active seed and leaves 2 chains broken after the right key returns | AGREED | None |

## 2. Question 12: failures leave no partial state

I stopped each operation at **every** database commit boundary and reopened the folder (`crash_sweep.log`, 12 operations). The ledger was balanced and its chains valid in every case.

| Operation, stopped after | What is left | Recoverable in the product? |
|---|---|---|
| Deposit or purchase: pending row, or PSP charge | pending, listed as stuck | Yes |
| Withdrawal or redemption: 'paying', or PSP paid | paying, listed as stuck | Yes |
| **Withdrawal or redemption: 'approved'** | funds in the pending account, not listed | **No** (TS3-004 / EV3-017) |
| **Large cash deposit: ledger commit** | deposit booked, AML case missing | **No** (TS3-014) |
| **Withdrawal rejected: refund commit** | refunded, low-wagering case still open, no audit row | Case: yes, by an admin. Audit row: no |
| **Redemption paid, free entry credited, player suspended, AML case cleared** | action done, **no audit row** | No (TS3-045) |
| **Free entry credited** | the segregation-of-duties row is missing, so the approver could release that player's payout | No (TS3-045) |
| **Credit approved by second admin** | money credited, approval still pending | Yes, approving again does not pay twice |
| **All-slots return change** | any number from 1 to 47 of 48 games changed | Yes, repeat it |
| **Daily streak claim** | reward paid, streak counter one day behind | No, minor |
| Game round | one commit, nothing partial | n/a |

**Settled: PARTIAL.** Money is never half-booked in the ledger, and most steps recover, so FAIL was too strong. The Evaluator's "two narrow gaps" is too few: I count eight rows above that leave something behind, one of which strands money.

## 3. The proposed CRITICAL chain

**Reproduced through HTTP only** (`chain_http.py`): production-like settings, two-person mode and staff two-factor on, default limits and throttles. Clocks were simulated together, so rate limits were respected.

| Measure | My run | Evaluator |
|---|---|---|
| Accounts, same name and birth date, one address | 20 (the 21st sign-up that hour gets 429) | 20 |
| Bought | $99,990 in 1,000 purchases | $99,990 |
| Paid out | **$101,934** | $102,526 |
| Arbitrage gain (expected value $2,172) | $1,944 | $2,536 |
| AML cases, holds, monitor alerts | 0, 0, 0 | 0, 0, 0 |
| Purchase throttling | about 2 minutes in total | not measured |

**What the reviewer handles and sees**
- **20 approvals, all by one finance user**, $4,852 to $5,250 each. No second person, no amount tier.
- The player page shows deposits 0 and 0 ledger rows. This is confirmed.
- "Sees nothing" is too strong. The Prizes tab showed sales of $99,990 against $101,934 waiting; the player page showed 53 rounds, $5,250 staked and $5,150 paid; and a search for the name listed 20 identical players. A careful reviewer could notice. Nothing prompts them, and varying the names removes the last clue.
- The card token and the sign-up address are not stored, so accounts cannot be linked afterwards.

**For CRITICAL:** remote, no insider, default settings, repeatable, scales with accounts, and the only human barrier gets no warning.

**Against CRITICAL:**
- The part that is a property of **this code** is the arbitrage: about 2 to 5% of turnover, roughly $109 to $235 per account per day. That fits HIGH.
- The six-figure loss needs disputed or stolen cards. Neither of us executed a dispute, and it depends on a PSP, card checks and payout rails that do not exist yet. Every merchant carries dispute risk.
- What the code adds to that risk is real: same-day payout, no velocity rule, no claw-back and no linking data. Those are EV3-011, 015 and TS3-005, 008, already HIGH.
- Default package prices are labelled placeholders, and one setting fixes the arbitrage.

**My position: HIGH, and an absolute launch blocker.** If a real PSP were connected with these parts unfixed, I would call it CRITICAL. We agree on facts, consequence and action, and differ on whether to print a conditional CRITICAL now. **UNRESOLVED - TECH LEAD DECISION REQUIRED.**

## 4. New Evaluator findings

| ID | Verdict | Evidence | Correction |
|---|---|---|---|
| EV3-051 nobody can open an AML case | **CONFIRMED, MEDIUM** | One INSERT into aml_cases, three callers of open_case(), no staff route (search plus my route matrix) | Two ways remain in production: a package priced at $2,000 or more (`r2_misc.log` D opened 'large_purchase'), and existing cash accounts (C opened 'low_wagering'). Say "with default settings and only sweepstakes accounts" |
| EV3-052 double-click deposit and withdraw | **CONFIRMED, LOW** | `ui5.log`: 201, 201 and 201, 201; balance 160.00 after 2 x 100.00 in and 2 x 20.00 out | None |
| EV3-053 payout reported on the request date | **CONFIRMED, LOW** | `r2_etl.log`: paid three days later, the 1 January row changed from 0 to 50.00. A coin redemption requested on day 4 and paid on day 6 was booked on day 6 | None |

## 5. The Evaluator's self-downgrades and concessions

| Item | My view | Reason |
|---|---|---|
| EV3-009 to MEDIUM | **Agree on the rating, not on the reasoning** | "Nothing there can create a case" is not strictly true (section 4). Also, since staff cannot open a case, suspension is their only tool, so its reason text is exactly where a suspicion gets written, and /api/me returns it. MEDIUM because the page does not display it |
| EV3-014 to MEDIUM | **Agree** | One documented setting. Keep it as a launch condition |
| EV3-016 as a launch condition | **Agree** | It must stay on the blocking list even if it is not counted as a defect |
| EV3-006 to MEDIUM | **Agree** | An adapter that raises on a refused cancel stops the refund (read in `r1_misc.log`; consistent with resolve_stuck). Must be fixed before a real adapter |
| EV3-024 to HIGH | **Agree** | The disk-fill result is the Evaluator's; I read its log and did not repeat it |
| EV3-038 merged at MEDIUM, EV3-050 to LOW | **Agree** | TS3-044 below adds to the first |

## 6. New findings (missed by both)

**TS3-044 [MEDIUM] Deleting the newest ledger or audit rows is forgotten after the next normal write**
- Location: `casino/wallet.py` post L337-351; `casino/staff.py` audit L225-237.
- Description: a new row links to whatever row is now last and re-signs the head there, without checking it against the old signed head. The application itself repairs the evidence of a deletion.
- Evidence (`r2_misc.log` A, B): (A) a 900.00 credit's audit row deleted: verify_audit() False, then **True after one staff login**. (B) a losing 50.00 bet deleted from the ledger and the balance cache corrected: chains broken, then **clean after one more bet**, trial balance 0, no critical alert, 50.00 back in the balance; still clean after a restart.
- Needs: write access to the database file. No key, no restart and no older copy, so it is easier than EV3-003, EV3-004 and TS3-023. Limits: only the newest rows of an account; each affected account must get another posting before the chain check, which runs about every 5 minutes. The orphan game round stays, but nothing compares it.
- Impact: one more reason for Question 4 = FAIL. The "truncated tail is detected" claim holds only until the next write.
- Fix: before appending, verify that the last row matches the signed head, and refuse to write otherwise. Reproduced. Confidence: high.

**TS3-045 [LOW] Staff actions and their audit rows are not saved together**
- Location: `casino/platform.py` bo_review_withdrawal L380-383, bo_review_redemption L424-426, bo_review_amoe L430-435, bo_suspend L399-400, bo_resolve_aml_case L390-392.
- Evidence: `crash_sweep.log`. A stop between the two commits leaves a paid redemption, a credited free entry, a suspension or a cleared case with no audit row; for free entry the segregation row is lost too. `decided_by` on the payment row survives where it exists.
- LOW because the window is milliseconds. Fix: one transaction per staff action. Reproduced. Confidence: high.

**TS3-046 [MEDIUM] The cash model stays live in a sweepstakes-only production start for accounts that already exist**
- Location: `casino/platform.py` register L177 (the only check); `casino/api.py` ui_deposit L458-464, ui_withdraw L466-472; config comment L40, "the old cash deposit/withdraw model is off".
- Evidence (`r2_misc.log` C): a cash account made in dev mode, then a production start with sweeps_only on the same folder: startup_problems() is empty, new cash sign-ups are refused, but the old account's deposit, play and withdrawal all return 201. `run.bat` (dev) and `run_trial.bat` (prod) use the same demo-data folder. README only advises a fresh folder.
- Impact: real-money-style gambling can run where the operator believes it is off. It also weakens the "off by default in prod" argument used for EV3-020, 034, 052, 053 and TS3-014. Ratings unchanged, because it needs leftover accounts.
- Fix: refuse cash routes when sweeps_only is set, and warn at start-up if cash accounts exist. Reproduced. Confidence: high.

**TS3-047 [LOW] Approving an old settings request silently overwrites a newer one**
- Location: `casino/platform.py` bo_decide L365-369; bo_set_sweeps_setting L407-415.
- Evidence (`r2_misc.log` H): play-through 1 -> 5 and 1 -> 2 requested; the second approved first. Approving the first showed "1 -> 5" while the live value was 2, and set 5. Same family as EV3-050.
- Fix: refuse if the current value differs from the one shown in the request. Reproduced. Confidence: high.

## 7. My severities after this round

| | HIGH | MEDIUM | LOW | INFORMATIONAL |
|---|---|---|---|---|
| After Phase 4 (43) | 9 | 23 | 10 | 1 |
| Now (47) | 9 | 25 | 12 | 1 |

Changes: TS3-014 MEDIUM to LOW; TS3-039 LOW to MEDIUM; TS3-044 and 046 added as MEDIUM; TS3-045 and 047 as LOW. The chain is not counted. All 17 answers now match: Q4 FAIL, Q12 PARTIAL, Q16 PARTIAL.

## 8. Limits

- The crash sweep refuses all statements after the chosen commit and closes the connection. It imitates a kill at database boundaries, not power loss or a kill inside a PSP call.
- The chain used the mock PSP, one test process and simulated clocks. No dispute was executed.
- The rotation model uses assumed rates; it shows sensitivity, not a forecast.
- One ETL run first failed because my test omitted a jurisdiction on a coin grant. The application always passes one, so I corrected the test and do not report it as a defect.
- TS3-044 to 047 have not been checked by anyone else.

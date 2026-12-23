# Agent debate and resolution (audit round 4)

Compiled by a neutral clerk from the agents' own documents. The clerk did not judge, re-rate, add or drop any finding. E = Evaluator, T = Tester, R1 to R4 = debate rounds. The full table with file and line references is in `CONSOLIDATED_FINDINGS_FOR_TECH_LEAD.md`.

## 1. Outcome

- 67 ids were discussed; none was rejected or withdrawn as a whole.
- No severity is disputed any more. The two real severity disputes ended with one side revising: TS4-001 (T: HIGH to MEDIUM) and EV4-029 (E: MEDIUM to HIGH).
- **Not checked by the other side:** TS4-032 and TS4-033, both raised in the last round. The Evaluator also had no chance to answer the Tester's round 4 corrections.
- Agreement does not prove that a finding is right. Both agents say so themselves.

## 2. Timeline

Times are file times on the audit machine.

| Step | Result | Time |
|---|---|---|
| Phase 1, Evaluator | EV4-001 to 027 | 22 Dec 23:24, frozen 23:25 |
| Phase 1, Tester | TS4-001 to 027 | 22 Dec 23:45, frozen 23:45 |
| Phase 4, Tester validates the Evaluator's findings | 22 confirmed, 4 partly, 1 duplicate | 23 Dec 01:13 |
| Phase 5, R1, Evaluator | Answers all 27 Tester findings; adds EV4-028, 029 | 01:22 |
| R2, Tester | Revises 9 severities; adds TS4-028 to 031 | 01:33 |
| R3, Evaluator | Confirms those four; revises EV4-029; adds EV4-030 to 034; table of 65 rows | 01:38 |
| R4, Tester | Confirms those five; corrects the table; adds TS4-032, 033 | 01:42, all four rounds frozen 01:43 |

The documents do not describe phases 2 and 3.

## 3. Independence

- Phase 1 was separate. Neither side reported seeing the other's material or earlier audit material.
- Both sides worked on one machine, with the same source, simulated vendors and Python interpreter. Shared conditions can produce shared errors.
- The Evaluator's context was compacted once in Phase 1. It states that it did not read the earlier audit files that the project notes point to.
- From Phase 4 the exchange was open by design. Agreement after that point is not independent discovery.
- The coordinator froze each Phase 1 report by sha256 only after its hand-back. The seven frozen files still match. The Tester's validation report, execution results and coverage gaps are not in a freeze file.
- Validation of the Evaluator's 27 findings: 22 CONFIRMED, 4 PARTIALLY CONFIRMED (EV4-007, 011, 019, 024), 1 DUPLICATE (EV4-027), 0 REJECTED. The Evaluator rejected none of the Tester's either. An absence of any rejection can mean good findings or too little opposition; the record cannot tell which.
- Three topics were found by both sides separately in Phase 1: EV4-005 / TS4-003, EV4-024 / TS4-024 and EV4-027 / TS4-027. EV4-020 and TS4-011 overlap in part. EV4-003, 006 and 010 were also in the Tester's report as unverified notes.

## 4. Concessions

**Evaluator**
- EV4-007, 008 and 011 from MEDIUM to LOW; EV4-007 'frequency claim was wrong', and one table row withdrawn.
- EV4-029 from MEDIUM to HIGH; admitted missing the duty named in the tool's help text.
- EV4-024 reworded. EV4-001 'understated the trigger'.
- Questions 12, 13 and 16 from PASS to PARTIAL. Accepts PASS on question 8.

**Tester**
- TS4-001 from HIGH to MEDIUM.
- TS4-006, 008, 009, 011, 012 and 014 from MEDIUM to LOW.
- TS4-023 and 025 from LOW to INFO, and TS4-024 by accepting the final table.
- Withdrew the harmful remedy of TS4-013 and the incomplete one of TS4-028.
- Withdrew 'lost for good' (TS4-003), 'staff are misled' (TS4-011) and 'no trace' (TS4-012); softened the title of TS4-030.
- Question 5 from PASS to PARTIAL. EV4-007 from MEDIUM to LOW.
- Admitted in Phase 4 to have missed EV4-001: 'the pipeline check passed' was true only for games without a jackpot pool.

## 5. Findings that were disputed, revised, extended or raised during the debate

Evidence file names are those listed in the consolidated table. "Disposition" is the agents' recommendation, not the clerk's.

### EV4-001: ETL stops after a jackpot round
- **Evaluator:** HIGH throughout. Raised it; accepted the wider trigger.
- **Tester:** HIGH. Confirmed as wider than stated: an old pool stops the pipeline even without a jackpot round.
- **Evidence:** One 1.00 round of olympus-gold stops `run_all` after `gold_ggr`; `logs/v2.txt`, `v3b.txt`.
- **Counterarguments:** None against it. No player money is lost and the ledger is right.
- **Additional testing:** E repeated the old-pool case with Spark (`r1_etl.txt`).
- **Final state:** **Agreed, HIGH**
- **Remaining uncertainty:** Remedy untested with a Grand win.
- **Disposition:** Fix; the remedy must cover the opening entry of an old pool and add a jackpot round to the ETL test.

### EV4-002: Old play pays for coins bought later
- **Evaluator:** MEDIUM. Accepted the refund path.
- **Tester:** MEDIUM. Confirmed; added that a full refund lowers the requirement but not the played counter.
- **Evidence:** 100 bought SC accepted for a prize with no play after 400 SC of earlier play.
- **Counterarguments:** T: the code comment suggests a deliberate lifetime total; production waits 14 days, needs review and pays back to the card.
- **Additional testing:** E ran the refund path with a control (`r3_held.txt`).
- **Final state:** **Agreed, MEDIUM**
- **Remaining uncertainty:** Whether per purchase or lifetime is intended.
- **Disposition:** Count per grant, or change the published rule. Owner decision.

### EV4-003: Low-play AML rule avoided
- **Evaluator:** MEDIUM.
- **Tester:** MEDIUM for splitting, LOW for the lifetime part.
- **Evidence:** One request of 300 or 398 SC opens a case; two halves open none.
- **Counterarguments:** T: every redemption is still reviewed by staff, only the warning is missing.
- **Additional testing:** T's lifetime test used a counter set by SQL.
- **Final state:** **Agreed, MEDIUM**, with T's split rating noted in R4.
- **Remaining uncertainty:** None recorded.
- **Disposition:** Sum the requests in the window and count only play in it.

### EV4-004: One admin clears a case and pays
- **Evaluator:** MEDIUM. Accepted the wider variant as 'slightly weaker'.
- **Tester:** MEDIUM. Confirmed over HTTP; also possible when the request was already held (reject, ask again).
- **Evidence:** 2,500.00 paid by the admin who cleared the case (`out/exp8.txt`, `v1.txt`).
- **Counterarguments:** T: money still goes to the player's own account; finance alone cannot do it.
- **Additional testing:** E ran the held variant (`r1_money.txt`).
- **Final state:** **Agreed, MEDIUM; separate from TS4-029**
- **Remaining uncertainty:** None recorded.
- **Disposition:** Second person for clearing while a payout waits; fix together with TS4-029.

### EV4-005 / TS4-003: Provider messages used up
- **Evaluator:** MEDIUM. Asked to merge.
- **Tester:** MEDIUM. Accepted the merge; withdrew 'lost for good'.
- **Evidence:** Message stored as 'unmatched'; a repeat is answered 'duplicate'.
- **Counterarguments:** A new event id is applied, so the loss is final only for repeats of the same id.
- **Additional testing:** E: later `dispute.lost` with a new id was applied. T: same (`v4.txt`).
- **Final state:** **Agreed, MEDIUM, merged**; title widened to amounts that do not fit.
- **Remaining uncertainty:** How a real provider repeats messages.
- **Disposition:** Process unmatched messages again; give staff a work queue.

### EV4-006: Cash chargebacks not booked
- **Evaluator:** MEDIUM; returned payout and refund only read.
- **Tester:** MEDIUM for cash mode.
- **Evidence:** Lost chargeback of 500.00: no ledger entry.
- **Counterarguments:** Cash mode is off by default in production.
- **Additional testing:** T executed the returned payout and the refund (`v1.txt`).
- **Final state:** **Agreed, MEDIUM**
- **Remaining uncertainty:** None recorded.
- **Disposition:** Implement, or keep cash mode off. Moves question 5 to PARTIAL.

### EV4-007: Polling delays the checks
- **Evaluator:** MEDIUM, then **LOW** (R1): 'my frequency claim was wrong'.
- **Tester:** Phase 4: partly confirmed, MEDIUM. R2: accepts **LOW**
- **Evidence:** Near-empty database: alert still sent at 301 s. Slower pass and polling: no alert in 990 s.
- **Counterarguments:** T: a viewer gains nothing alone and the live field still shows the damage. T also showed that the Overview page reads `/health`, not `/summary`.
- **Additional testing:** E: timed passes and a 48 h model (`r1_monitor.txt`), then checked `/health` (`r3_verify.txt`). T: real server (`v7`, `v8`, `v10`), `r2_health.txt`.
- **Final state:** **Agreed, LOW.** E withdrew the row 'Overview page as shipped'.
- **Remaining uncertainty:** No large database was built; the 48 h figures come from a model.
- **Disposition:** Separate timers.

### EV4-008: Take-backs have no total limit
- **Evaluator:** MEDIUM, then **LOW** (R1).
- **Tester:** Confirmed, **LOW**
- **Evidence:** 5 x 1,000.00 by one finance user without approval.
- **Counterarguments:** The staff member gains nothing; every step is logged and can be corrected.
- **Additional testing:** T repeated it over HTTP.
- **Final state:** **Agreed, LOW**
- **Remaining uncertainty:** None recorded.
- **Disposition:** Same total limit as for credits.

### EV4-011: Cash ignores 'return to source'
- **Evaluator:** MEDIUM, then **LOW** while cash is off (R1).
- **Tester:** Partly confirmed, **LOW**; MEDIUM is fair if cash is launched.
- **Evidence:** Card deposit, withdrawal not sent to the card.
- **Counterarguments:** T: README text stands next to prizes, so a promise for cash is unclear; production holds and pays only to the player's own account.
- **Additional testing:** E re-read the README.
- **Final state:** **Agreed, LOW; MEDIUM and launch condition if cash goes live**
- **Remaining uncertainty:** Meaning of the README for cash.
- **Disposition:** Same split as for prizes before cash goes live.

### EV4-012: Crash blocks the next start
- **Evaluator:** LOW.
- **Tester:** LOW; it also needs an abandoned round that expires at that start.
- **Evidence:** Refused with a round to expire, normal without (`v1.txt`).
- **Counterarguments:** T: the order is deliberate for restores.
- **Additional testing:** T: real `kill -9`.
- **Final state:** **Agreed, LOW**; precondition corrected in R4.
- **Remaining uncertainty:** None recorded.
- **Disposition:** Write the ordinary anchor after the commit.

### EV4-017: Tax list per account
- **Evaluator:** LOW.
- **Tester:** LOW, limited reach: production refuses a second account.
- **Evidence:** Two accounts of 400.00 each stay under 600.00.
- **Counterarguments:** Needs TS4-001, TS4-002 or older accounts.
- **Additional testing:** T re-ran (`v5.txt`).
- **Final state:** **Agreed, LOW**; precondition corrected in R4.
- **Remaining uncertainty:** Tax rules: adviser.
- **Disposition:** Group by person.

### EV4-019: Pipeline page can hide alerts
- **Evaluator:** LOW, by reading.
- **Tester:** Partly confirmed, LOW.
- **Evidence:** 250 rows with 20 alerts at the end: 0 shown.
- **Counterarguments:** None.
- **Additional testing:** T ran the same Spark expression, not the endpoint.
- **Final state:** **Agreed, LOW**
- **Remaining uncertainty:** Endpoint with more than 200 rows never run.
- **Disposition:** Filter first, then limit.

### EV4-023: Support reads case details
- **Evaluator:** INFO.
- **Tester:** 'LOW to INFO': LOW if tipping-off rules apply.
- **Evidence:** Support sees detail and 'reported'; viewer does not.
- **Counterarguments:** None.
- **Additional testing:** T over HTTP.
- **Final state:** **Agreed, INFO** (round 3 table, accepted in R4).
- **Remaining uncertainty:** Legal duty of confidentiality.
- **Disposition:** Limit to finance and admin; counsel.

### EV4-024 / TS4-024: Return shown or not
- **Evaluator:** INFO; corrected wording to 'not shown on the page' and asked to merge.
- **Tester:** TS4-024 was LOW; accepted INFO for EV4-024 and, through the R4 table, for TS4-024.
- **Evidence:** `rtp_bp` 9580 / 9579 in the play answer.
- **Counterarguments:** E: the value is no secret worth protecting.
- **Additional testing:** E ran the API (`r1_ops.txt`).
- **Final state:** **Agreed, INFO, merged**
- **Remaining uncertainty:** Whether disclosure is required.
- **Disposition:** Decide what is intended; then change code or guide.

### EV4-028: Database readable by local accounts
- **Evaluator:** LOW; raised in R1.
- **Tester:** LOW, confirmed; the event files are readable too.
- **Evidence:** Folder 0755, database 0644, key 0600.
- **Counterarguments:** Session tokens are stored hashed.
- **Additional testing:** T, umask 022 (`r2_misc.txt`).
- **Final state:** **Agreed, LOW**; event files added to the title.
- **Remaining uncertainty:** Default umask only.
- **Disposition:** Folder 0700, database 0600.

### EV4-029 / TS4-013: Restore: prizes and withdrawals paid twice
- **Evaluator:** R1 **MEDIUM** ('HIGH is arguable'); R3 **HIGH** 'reasons, not convergence'. Called the TS4-013 remedy harmful.
- **Tester:** TS4-013 MEDIUM, remedy withdrawn. EV4-029 **HIGH** in R2.
- **Evidence:** Sweepstakes: provider sent 5,000.00 for 3,000.00 SC. Cash, 20 players: 40,000 became 80,000 without staff.
- **Counterarguments:** For MEDIUM: a restore is rare, no player can cause it, the tool's help text names the duty, staff approve prizes, cash is off. For HIGH: it follows the documented procedure, the check staff are told to do passes, and real money leaves twice. T: a request that existed before the backup is not paid twice.
- **Additional testing:** T: official tools, provider with its own memory (`r2_restore.txt`). E: cash run with a real deposit, 527.50 became 1,055.00 (`r3_verify.txt`).
- **Final state:** **Agreed, HIGH.** TS4-013 (MEDIUM) merged. Both note that MEDIUM is defensible if only sweepstakes double prizes are counted.
- **Remaining uncertainty:** A real provider after a restore: unverified.
- **Disposition:** Keep play and payouts closed after a restore, compare with replaced database, event files and provider, reopen after signed review; document it.

### TS4-028: Restore cancels player protection
- **Evaluator:** R3: **HIGH**, confirmed, same root as EV4-029. Remedy only partly possible.
- **Tester:** **HIGH**; raised in R2. Agreed that the remedy was incomplete.
- **Evidence:** Excluded, suspended and closed accounts played; a switched-off admin signed in.
- **Counterarguments:** E: the event files lack the loss limit and the closure.
- **Additional testing:** E: official tools, with a control excluded before the backup. T: checked the event files and the replaced database (`r4_events.txt`).
- **Final state:** **Agreed, HIGH; one root cause with EV4-029**
- **Remaining uncertainty:** Damaged replaced database.
- **Disposition:** Read the replaced database first, the event files as fallback.

### EV4-030: Amounts shown that are never paid
- **Evaluator:** MEDIUM; raised in R3. Precondition 'above about 100.00'.
- **Tester:** **MEDIUM**, confirmed and wider: from 20.37 for the lowest slot, any stake in Mines.
- **Evidence:** Button 'Cash out 5,543,175.00', paid 100,000.00.
- **Counterarguments:** T: the limit is stated in game info and rules, the ledger is right, cases are rare, so not HIGH. E: separate from TS4-010.
- **Additional testing:** T: Chromium, page configuration of 52 games (`r4_browser.txt`, `r4_more.txt`).
- **Final state:** **Agreed, MEDIUM.** E has not answered the wider scope.
- **Remaining uncertainty:** See inconsistencies 6 and 7 in the consolidated file.
- **Disposition:** Limit every shown amount; end the round at the limit.

### EV4-031: Birth date filled in
- **Evaluator:** LOW; raised in R3.
- **Tester:** **LOW**, confirmed.
- **Evidence:** Account created with 1990-01-01, field untouched.
- **Counterarguments:** T: a separate 18+ box and a real identity vendor limit it.
- **Additional testing:** T: Chromium.
- **Final state:** **Agreed, LOW**
- **Remaining uncertainty:** None recorded.
- **Disposition:** Start with an empty field.

### EV4-032: Autoplay behind the break message
- **Evaluator:** LOW; raised in R3. 'At most 9 further rounds'.
- **Tester:** **LOW**, confirmed; the limit of 9 is wrong because of the SPACE key.
- **Evidence:** 9 of 9 rounds played behind the message.
- **Counterarguments:** TS4-032.
- **Additional testing:** T: Chromium.
- **Final state:** **Agreed, LOW.** E has not answered the correction.
- **Remaining uncertainty:** Legal need for a reality check.
- **Disposition:** Stop autoplay when the check is due.

### EV4-033: Search box runs markup
- **Evaluator:** INFO; raised in R3.
- **Tester:** **INFO**, confirmed.
- **Evidence:** Typed image tag ran.
- **Counterarguments:** No link filled the box, and a reload emptied it.
- **Additional testing:** T: six kinds of link.
- **Final state:** **Agreed, INFO**
- **Remaining uncertainty:** Other ways to fill the box.
- **Disposition:** Escape the text.

### EV4-034: Jackpot pick is a show
- **Evaluator:** INFO; raised in R3, read only.
- **Tester:** **INFO**, confirmed by running it.
- **Evidence:** '2 of 3' for the Grand in 68 of 120 picks that did not win it.
- **Counterarguments:** T: the pick never contradicted the prize in 180 runs.
- **Additional testing:** T: 180 picks (`r4_browser.txt`).
- **Final state:** **Agreed, INFO**
- **Remaining uncertainty:** Rules on near misses; no natural jackpot seen.
- **Disposition:** Counsel; tell the player that the prize is already decided.

### TS4-001: Other spelling of the birth date
- **Evaluator:** **MEDIUM** (R1); 'HIGH is defensible' if rated by control gap.
- **Tester:** **HIGH**, then **MEDIUM** (R2).
- **Evidence:** 19900101, then exclusion, then 1990-01-01 accepted.
- **Counterarguments:** E: needs a direct API call before the exclusion, and another false date works as well; the bonus per account is locked.
- **Additional testing:** T: Chromium in several languages; the page always sent the normal form (`r2_browser.txt`).
- **Final state:** **Agreed, MEDIUM**
- **Remaining uncertainty:** Browsers other than Chromium.
- **Disposition:** Store the normalised date; accept only YYYY-MM-DD.

### TS4-002: Names that never match
- **Evaluator:** **HIGH**. Added: a non-Latin list entry rejects everyone with an empty key.
- **Tester:** **HIGH**, extension confirmed.
- **Evidence:** Excluded and suspended player with a Chinese name signed up again with honest data.
- **Counterarguments:** E: the sanctions part alone is a launch condition (mock list).
- **Additional testing:** Both sides ran names and list entries (`r1_identity.txt`, `r2_misc.txt`).
- **Final state:** **Agreed, HIGH**
- **Remaining uncertainty:** Real vendor behaviour.
- **Disposition:** Compare a Unicode form; send names without a key to review.

### TS4-004: Late charge confirmation ignored
- **Evaluator:** MEDIUM. The settlement comparison named as backstop does not run while EV4-001 is open.
- **Tester:** MEDIUM; a different defect from EV4-005.
- **Evidence:** `charge.succeeded` on a failed purchase: 'ignored', no alert.
- **Counterarguments:** None.
- **Additional testing:** T executed `payout.paid` on a failed redemption; E re-ran the charge.
- **Final state:** **Agreed, MEDIUM**
- **Remaining uncertainty:** Real provider.
- **Disposition:** Book or refund; at least alert.

### TS4-005: Returned prize to the same card
- **Evaluator:** MEDIUM, narrower text: only the part owed to the card, until 180 days.
- **Tester:** MEDIUM.
- **Evidence:** Three returns in a row to the card.
- **Counterarguments:** E: 130.00 was split 49.99 card and 80.01 bank.
- **Additional testing:** E: larger request and 181 days (`r1_money.txt`).
- **Final state:** **Agreed, MEDIUM**
- **Remaining uncertainty:** T never commented on the narrower text.
- **Disposition:** Use the bank account after a card return, or an audited override.

### TS4-006: Debt of a lost dispute
- **Evaluator:** **LOW**: the account is not held for ever.
- **Tester:** MEDIUM, then **LOW** (R2).
- **Evidence:** Balance 150.00, debt 50.00: 100.01 refused, 100.00 accepted.
- **Counterarguments:** Double payment only if staff also debit.
- **Additional testing:** Both sides ran it.
- **Final state:** **Agreed, LOW**
- **Remaining uncertainty:** None recorded.
- **Disposition:** Settlement entry for the debt.

### TS4-007 / TS4-008: Database edits not noticed
- **Evaluator:** TS4-007 MEDIUM, narrower text. TS4-008 **LOW**, merge.
- **Tester:** TS4-007 MEDIUM. TS4-008 MEDIUM, then **LOW**, merged.
- **Evidence:** Deleted redemption not detected; role change without alarm.
- **Counterarguments:** E: needs the service account or root; with it a password hash can be replaced anyway; paying the 'deleted' redemption does raise an alert.
- **Additional testing:** E: three anchor positions (`r1_ops.txt`). T: replaced a password hash (`r2_sev.txt`).
- **Final state:** **Agreed, MEDIUM and LOW, merged**
- **Remaining uncertainty:** T never commented on the narrower text.
- **Disposition:** Global signed counter; anchors on another machine.

### TS4-009: Double after exclusion
- **Evaluator:** **LOW**: one extra stake in a hand begun before.
- **Tester:** MEDIUM, then **LOW** (R2).
- **Evidence:** 1.00 became 2.00 after the exclusion; new rounds refused.
- **Counterarguments:** E: a suspended player is refused; jurisdiction-dependent.
- **Additional testing:** E: all three blackjack games.
- **Final state:** **Agreed, LOW**
- **Remaining uncertainty:** Split only read.
- **Disposition:** Refuse actions that take a new stake.

### TS4-010: Win limit lowers the return
- **Evaluator:** MEDIUM, two statements corrected: no published return; effect only from about 100.00.
- **Tester:** MEDIUM, wording revised.
- **Evidence:** abyss-treasure at 500.00: 0.859 (T), 0.867 (E), 0.856 (T, R2).
- **Counterarguments:** E: a sensible Mines player is hardly affected.
- **Additional testing:** Both simulated again: 1,000,000 rounds (E), 700,000 (T).
- **Final state:** **Agreed, MEDIUM**
- **Remaining uncertainty:** Wide intervals; two slots re-run.
- **Disposition:** End the Mines round at the limit; limit stakes or show the return per stake.

### TS4-011: Deletion marked done
- **Evaluator:** **LOW**: screen and README say that nothing is deleted.
- **Tester:** MEDIUM, then **LOW**; withdrew 'staff are misled'.
- **Evidence:** Name and birth date still stored after 'done'.
- **Counterarguments:** E: a launch condition.
- **Additional testing:** T re-read the screen.
- **Final state:** **Agreed, LOW**
- **Remaining uncertainty:** Retention law.
- **Disposition:** Masking step that keeps required records.

### TS4-012: Failed staff sign-ins
- **Evaluator:** **LOW**: the web server log has them; limits and second factor hold.
- **Tester:** MEDIUM, then **LOW**; withdrew 'no trace'.
- **Evidence:** 0 new staff-log rows, no alert.
- **Counterarguments:** The access log lacks the user name.
- **Additional testing:** E ran it; T read the launchers.
- **Final state:** **Agreed, LOW**
- **Remaining uncertainty:** None recorded.
- **Disposition:** Log failures and alert.

### TS4-014: Late events on the wrong day
- **Evaluator:** **LOW**: needs a relay failure across midnight; totals right.
- **Tester:** MEDIUM, then **LOW** (R2).
- **Evidence:** Round of 23:59 filed on the next day.
- **Counterarguments:** None further.
- **Additional testing:** E ran it through the pipeline (`r1_etl.txt`).
- **Final state:** **Agreed, LOW**
- **Remaining uncertainty:** T accepted without a new run.
- **Disposition:** Store the business time.

### TS4-023: Huge offset
- **Evaluator:** **INFO** would do.
- **Tester:** LOW, then **INFO**
- **Evidence:** 10^30 gives 500.
- **Counterarguments:** Signed-in staff only.
- **Additional testing:** E re-ran.
- **Final state:** **Agreed, INFO**
- **Remaining uncertainty:** None recorded.
- **Disposition:** Limit the value.

### TS4-025: Closing needs no password
- **Evaluator:** **INFO**: staff can undo it, no money lost.
- **Tester:** LOW, then **INFO**
- **Evidence:** 200 with the session only.
- **Counterarguments:** See Evaluator position.
- **Additional testing:** E re-ran, including the undo.
- **Final state:** **Agreed, INFO**
- **Remaining uncertainty:** None recorded.
- **Disposition:** Ask for the password.

### TS4-029: One admin pays past an open or reported case
- **Evaluator:** **MEDIUM**, all three parts confirmed (R3).
- **Tester:** **MEDIUM**; raised in R2.
- **Evidence:** 3 x 1,000.00 by one admin with an open case; a reported case paid by the reporter; an old approval still paid 2,500.00.
- **Counterarguments:** E: up to 1,000.00 by one admin is the design, and the staff log records the open cases.
- **Additional testing:** E: control of 2,500.00 in one request asked for a second admin (`r3_ts029.txt`).
- **Final state:** **Agreed, MEDIUM; two defects in one control with EV4-004**
- **Remaining uncertainty:** None recorded.
- **Disposition:** Limit the sum per player; block while reported; approvals name their cases.

### TS4-030: Referral reward while suspended
- **Evaluator:** **LOW**, title too strong: paid when the friend bought for 1.99.
- **Tester:** **LOW**; raised in R2, new title accepted.
- **Evidence:** No reward and no alert 30 days after reinstatement.
- **Counterarguments:** Lost only if the friend never buys again.
- **Additional testing:** E (`r3_verify.txt`).
- **Final state:** **Agreed, LOW**
- **Remaining uncertainty:** None recorded.
- **Disposition:** Retry on reinstatement or show it to staff.

### TS4-031: Cancelled round counts as play
- **Evaluator:** **LOW**, confirmed.
- **Tester:** **LOW**; raised in R2.
- **Evidence:** Restore leaves 50 of 100 played, normal expiry 0 of 100.
- **Counterarguments:** None.
- **Additional testing:** E ran both paths.
- **Final state:** **Agreed, LOW**
- **Remaining uncertainty:** None recorded.
- **Disposition:** Correct the counter on the restore path.

### TS4-032: SPACE plays behind the message
- **Evaluator:** **None: never seen**
- **Tester:** **LOW**; raised in R4.
- **Evidence:** SPACE pressed four times: four rounds played.
- **Counterarguments:** None.
- **Additional testing:** None.
- **Final state:** **NOT CHECKED, not agreed**
- **Remaining uncertainty:** No second look; jurisdiction-dependent.
- **Disposition:** Ignore the key and stop autoplay while a message is open; a server check would be stronger.

### TS4-033: Grand shown in full at low stakes
- **Evaluator:** **None: never seen**
- **Tester:** **INFO**; raised in R4.
- **Evidence:** At 1.00 the ticker showed 5,000.00; 500.00 is payable (read).
- **Counterarguments:** T: the description says 'in full at a stake of 10.00 or more'.
- **Additional testing:** None.
- **Final state:** **NOT CHECKED, not agreed**
- **Remaining uncertainty:** No second look; payout part only read.
- **Disposition:** Show the amount for the chosen stake; fix with EV4-030.

## 6. Findings raised by one side and accepted without dispute

Severity is the same on both sides from start to end. Evidence and additional testing: the check by the other side is in column 4, the logs are in the consolidated table.

| Id | Raised by | Severity | Other side: position and own check | Counterarguments | Remaining uncertainty | Disposition |
|---|---|---|---|---|---|---|
| EV4-009 | E | MEDIUM | Agreed. T: sign-up from a blocked state accepted over HTTP; 403 with the header set | None | Legal need per state | Refuse to start without a region source |
| EV4-010 | E | MEDIUM | Agreed. T: same result after 90 days | An existing test asserts it for one finding | AML programme | Compare with the closing date; change that test |
| EV4-013 | E | LOW | Agreed. T: executed | None | None recorded | Treat a closed account as winding down |
| EV4-014 | E | LOW | Agreed. T: executed, closed account too | The entry may be valid when mailed | Counsel | Warn or hold |
| EV4-015 | E | LOW | Agreed. T: executed, 11 refunds | Coins are locked and refunds are a staff act | None recorded | Take back, or pay after the dispute period |
| EV4-016 | E | LOW | Agreed. T: executed, works in both directions | None | None recorded | Use each grant's own factor |
| EV4-018 | E | LOW | Agreed. T: PySpark run, 40 days | A non-critical rule does fail | None recorded | Treat as open after some days |
| EV4-020 | E | LOW | Agreed. T: over HTTP | None | State privacy laws | Add the missing tables |
| EV4-021 | E | LOW | Agreed. T: executed; E had only read it | The payout does not change | None recorded | Clamp or flag |
| EV4-022 | E | LOW | Agreed. T: 9 of 40 runs failed; texts read | None | E inferred the cause of the flaky run | Remove 'or True', fix the seed and texts |
| EV4-025 | E | INFO | Agreed. T: over HTTP | None | Jurisdiction | Make periods a setting |
| EV4-026 | E | INFO | Agreed. T: a round waited 7.4 s during a simulated pipeline run | None | Load | Move to a server database |
| TS4-015 | T | LOW | Agreed. E: read only, found T's crash runs convincing | None | Not executed by E | Same transaction, or re-run the rules |
| TS4-016 | T | LOW | Agreed. E: executed | None | None recorded | Compute the hold again at approval |
| TS4-017 | T | LOW | Agreed. E: executed | The ledger is right | None recorded | Count by ledger or refunded amount |
| TS4-018 | T | LOW | Agreed. E: executed | None | None recorded | Refuse and alert |
| TS4-019 | T | LOW | Agreed. E: state executed, kill not repeated | None | Kill test run once | One transaction; empty seed means 'do not reveal' |
| TS4-020 | T | LOW | Agreed. E: executed; the limit per user still holds | None | None recorded | Start with --no-proxy-headers |
| TS4-021 | T | LOW | Agreed. E: executed | None | None recorded | Encryption with a random nonce |
| TS4-022 | T | LOW | Agreed. E: read only | E: a deliberate trade-off without a review path | Not executed by E | Send near matches to review |
| TS4-026 | T | INFO | Agreed. E: read | None | Never executed | Keep the session start on the server |

EV4-027 and TS4-027 (launch conditions) were raised by both sides, never disputed, and merged at INFO.

## 7. Questions on which the answers differed

| Question | Start, E / T | What was argued | End |
|---|---|---|---|
| 5 Reversals are compensating entries | PARTIAL / PASS | Cash chargebacks have no entry (EV4-006); E agrees with PASS for sweepstakes alone | PARTIAL on both sides |
| 8 Promotional separate from redeemable | PARTIAL / PASS | T: balances are separate, and EV4-002 is a play-through defect. E: wording only | PASS, with a pointer to EV4-002 |
| 12 No partial state after failure | PASS / PARTIAL | EV4-012, TS4-015, TS4-019, EV4-029 | PARTIAL on both sides |
| 13 Messages authenticated and replay-safe | PASS / PARTIAL | Authentication holds; valid messages are used up without effect | PARTIAL on both sides |
| 16 Redemption not processed twice | PASS / PARTIAL | E: restore (EV4-029). T: file access (TS4-007) | PARTIAL on both sides; both reasons accepted |

## 8. Combined effects and CRITICAL

- E examined six chains in R1. Only restore plus normal payout became a finding of its own (EV4-029).
- T tried restore plus automatic cash withdrawals as a route to CRITICAL and rejected it: no player can start it, the amount is limited to what was paid since the backup, and cash is off by default.
- Both sides: no CRITICAL. T calls this 'one failed attempt, not proof'.

## 9. Open at the end

1. TS4-032 (LOW) and TS4-033 (INFO) have not been checked by the Evaluator.
2. The Tester's round 4 corrections have no answer, above all the wider scope of EV4-030 and the missing limit in EV4-032.
3. A real payment provider after a restore, browsers other than Chromium, and the endpoint of EV4-019 with more than 200 rows are unverified.
4. No item is marked "UNRESOLVED - TECH LEAD DECISION REQUIRED" at the end. TS4-001 carried that mark conditionally in R1, and T then accepted MEDIUM.
5. Both sides leave room on EV4-029: MEDIUM is defensible if only double prizes in sweepstakes mode are counted.
6. Owner decisions named by the Evaluator: play-through per purchase or lifetime, whether cash mode is launched, and whether closing a case needs two people.

Inconsistencies between the documents are listed in section 10 of the consolidated file.

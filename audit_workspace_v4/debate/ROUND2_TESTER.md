# Debate round 2: Tester

Scripts and outputs: `/home/user/gluejobs/audit_workspace_v4/debate/tester_r2/`. "Ran" = executed by me in this round. "Read" = code only. My frozen findings file is unchanged. My conclusions here have not been checked by anybody else.

## 1. Challenges to my severities

| Id | Evaluator | My position now | Evidence (this round) | Status |
|---|---|---|---|---|
| TS4-001 | MEDIUM, not HIGH | **REVISE to MEDIUM** | See 1.1 | AGREED |
| TS4-003 | merge with EV4-005 | **REVISE: merge**, MEDIUM | Same cause, shown in Phase 4 | AGREED |
| TS4-006 | LOW | **REVISE to LOW** | Ran: debt 50.00, balance 150.00; 100.01 refused, 100.00 accepted. Exactly the debt is kept back. No way to mark it settled remains the defect | AGREED |
| TS4-008 | LOW, merge with TS4-007 | **REVISE to LOW, merge** | Ran: with the same file access I replaced an admin's password hash and signed in; the log check stayed OK. Extra signatures on three tables would not stop this person | AGREED |
| TS4-009 | LOW | **REVISE to LOW** | No new run. One extra stake inside the 500.00 limit, in a hand begun before the exclusion | AGREED |
| TS4-010 | MEDIUM, wording | **REVISE wording, MEDIUM stays** | See 1.2 | AGREED |
| TS4-011 | LOW | **REVISE to LOW** | Read: the screen says "it does not delete anything by itself". My statement that staff are misled was wrong | AGREED |
| TS4-012 | LOW | **REVISE to LOW**, "no trace" withdrawn | Read: both launchers leave the web server's access log on (address and 401, no user name). Still no alert and no staff-log row | AGREED |
| TS4-013 | MEDIUM, remedy harmful | **REVISE remedy** | They are right: the later events are real payments. Compare, re-book or block; never drop | AGREED, now part of EV4-029 |
| TS4-014 | LOW | **REVISE to LOW** | Not re-run; the Evaluator's pipeline run fits my event dates. Totals stay right | AGREED |
| TS4-023, TS4-025 | INFO | **REVISE to INFO** | Signed-in staff only; the closing can be undone and loses no money | AGREED |

### 1.1 TS4-001: can a normal player send another date form?
**No, not with the shipped page.**
- Ran, real server and Chromium: the date field sent `YYYY-MM-DD` in all five language settings where the typed date was valid (en, de, ar, fa, th). The Japanese case typed an invalid date and was refused by the page. The headless date widget seemed to stay in the US layout, so this shows the sent value, not every layout.
- Ran, date field turned into a text field, as in a browser without date support: `19850203`, `03/02/1985` and `1985-W05-7` were stopped by the page's own check; nothing was sent. Only `1985-02-03` went out. A value from autofill passes the same check (read).
- Ran, server: it accepts `1990-01-01`, `19900101`, `1990-W01-1` and `1990W011` and stores them as typed. It refuses slashes, dots, spaces, day-of-year, Arabic digits and `1990-1-1`.
- Ran: if the first account has the normal form, the compact form is refused.

So the person needs a direct API call before the exclusion. That is a planned bypass, and another false date works just as well. My HIGH was too high.

### 1.2 TS4-010
Own simulation, 700,000 rounds per slot, standard error in brackets:

| Slot | No cap | 50.00 | 100.00 | 200.00 | 500.00 |
|---|---|---|---|---|---|
| abyss-treasure | 0.945 (.014) | 0.944 | 0.937 | 0.912 | 0.856 (.008) |
| vault-breaker | 0.965 (.010) | 0.965 | 0.963 | 0.935 | 0.918 (.004) |

This agrees with the Evaluator: the effect starts at about 100.00.
Ran for Mines (12 mines, 500.00): the cap is reached at pick 7. The game kept offering picks up to 12, showed "x388,022", gave no hint of the cap, and paid x200. Every further pick could only lose. This is the strongest part of the finding. Remedy: end or cash out the round when the cap is reached.

## 2. EV4-029 (restore pays prizes twice): CONFIRMED, my severity HIGH

I followed the README: backup tool, restore tool, server start. The simulated provider kept its own books across the restore.

| Case (ran) | Result |
|---|---|
| Prize of 2,500.00 requested and paid after the backup | paid again after the restore |
| Prize requested **before** the backup, paid after it | not paid twice: same id, provider recognised it |
| **Cash mode, production payout rules, 20 players with 2,000.00 each** | all 20 withdrawals paid again **automatically, without staff**: 40,000 became 80,000. No alert, ledger sound |

**What would expose it**

| Control | Does it show the problem? |
|---|---|
| Restore tool's closing message | No: "open Health and check the ledger", which passes |
| Tool's help text | **Yes, as a duty**: "compare payments with the payment provider before opening to players". The Evaluator missed this. It is not in README, GUIDE or the closing message |
| Alerts | None about it. The staff log has `database_restored` |
| Pipeline | One player with 9,000 SC: **0 breaks and no failed rule**, before and after the second payment. It stopped ("negative sc balance") only in my larger test, after the payments, where one player had been paid more than was ever issued and the prize requested before the backup was booked a second time |
| Provider message arriving after the restore | "unmatched" and a warning, if one still comes |

**Loss:** at most everything requested and paid between backup and restore. Per player the prize limits apply. In sweepstakes mode staff approve each prize; in cash mode nobody does. Purchases made in that time are charged but missing.

**For MEDIUM:** a restore is rare, no player can cause it, the help text states the duty, sweepstakes prizes need approval.
**For HIGH:** it follows from the documented procedure, the check that staff are told to do passes, real money leaves twice, and the same restore removes player protection (TS4-028).
**Position: HIGH**, together with TS4-028. If the Tech Lead looks at double prizes in sweepstakes mode alone, MEDIUM is defensible.

## 3. Other new points of the Evaluator

| Id | Result | Evidence |
|---|---|---|
| EV4-028 | **CONFIRMED, LOW** | Ran, umask 022: folder 0755, database and its two side files 0644, key 0600. **Addition:** the event files are 0644 too, so the remedy must cover the lake. The 0700 folder does |
| TS4-002 extension | **CONFIRMED** | Ran: with a Cyrillic list entry, an unrelated Chinese name and "-" are rejected; a mixed name with Latin letters and "Alice Smith" pass. The whole of TS4-002 stays HIGH: an excluded player with a Chinese name signed up again with honest data |

## 4. Its self-downgrades

| Id | My view |
|---|---|
| EV4-007 LOW | **Accept LOW.** The viewer gains nothing alone; somebody with file access must also act, and the live field still shows the damage. **One row is wrong:** "Overview page as shipped, every 15 s: 10 to 77 min". The Overview page reads `/health`. Ran: 3 reads of `/health` gave 0 calls of the faulty function and 3 outside records; 3 reads of `/summary` gave 3 calls and 0 records. The shipped page helps; only the Withdrawals and Prizes tabs read `/summary`, once per opening |
| EV4-008 LOW | Accept |
| EV4-011 LOW while cash is off | Accept, with the launch condition |
| EV4-024 INFO | Accept |

None went too far.

## 5. Does any chain reach CRITICAL?
I tried the strongest one I found: restore + automatic cash withdrawals. It doubles payouts without staff and without an alert. **I agree that it is not CRITICAL**: no player can start it, the amount is limited to what was paid since the backup, no coins or money are created in the ledger, and cash mode is off by default. It would come close if cash mode went live with long gaps between backups. This is one failed attempt, not proof that no such chain exists.

## 6. New findings

### TS4-028 (HIGH, together with EV4-029): a restore silently cancels player protection and staff blocks
- **Where:** `tools/backup_db.py` restore; `casino/platform.py` start_session.
- **Ran:** after the backup I excluded one player for 365 days, suspended another for fraud with an open case, set a loss limit, closed an account and switched off an admin. After the official restore all of it was gone. The excluded player played SC and bought coins; the closed account played; the switched-off admin signed in with the old password. No alert mentions it. (The admin test ran without the second factor.)
- **The information exists:** the event files still hold the exclusion. Nothing reads them.
- **Impact:** excluded people can gamble again after a routine recovery. Legal class (2), counsel (5).
- **Remedy:** after a restore keep play and payouts closed. Rebuild exclusions, limits and closures from the event files; list staff changes and cases from the replaced database; open after a signed review.
- **Confidence:** high. Neither report had this.

### TS4-029 (MEDIUM): the second person for payouts past a compliance case can be avoided
- **Where:** `casino/platform.py` `_review` (about 537), `_execute` for `payout_override`; `casino/api.py` 915.
- **Ran, splitting:** three prizes of 1,000.00 for one player with an open case: one admin paid all three; the case was still open. The limit counts each payment, not the sum.
- **Ran over HTTP, reported case:** one admin marks a case "reported", is refused when releasing it ("same_person"), then pays 1,000.00 to that player. GUIDE says reported cases keep payouts on hold and "a different admin must release". For 2,500.00 a second admin was asked.
- **Ran, outdated approval:** a payout was waiting for the second admin because of a small case. A second case was opened and marked reported. The approval still paid 2,500.00, and its text did not mention the new case.
- **Impact:** up to the player's daily limit per day by one admin. Related to EV4-004, but no case has to be closed.
- **Remedy:** count payouts past a case per player over time; block all payouts while a case is "reported"; store the case numbers in the approval and refuse it when they changed.
- **Confidence:** high.

### TS4-030 (LOW): a referral reward is lost while the referrer is suspended
Ran: the friend qualified while the referrer was suspended. After reinstatement: no reward and no alert. It was paid only when the friend bought again. The code comment says "until staff look at it", but no list exists. Remedy: retry on reinstatement or show it to staff.

### TS4-031 (LOW): a round cancelled by a restore still counts as play-through
Ran: open round of 50 SC, restore, stake returned, but the played counter stayed at 50 of 100. The normal expiry corrects it; the restore path (`casino/games.py` start_session) does not.

### Addition to EV4-002
Ran: buy 100 SC, play them, get a full refund, buy again: the new 100 SC can be redeemed without play. A refund lowers the requirement but not the played counter.

### Looked at without a new defect
Jackpot ledger: 3,000 random rounds with 887 wins, 255 of them cut by the maximum: pool and ledger were equal every time and the booked win equalled the paid part. The wins were forced through the jackpot code, not drawn by the game. This closes part of my coverage gap.

## 7. Test mistake in this round
My first pipeline run after a restore stopped with a negative balance even in the control without a restore. The cause was my own set-up (coins issued without a jurisdiction). I corrected it and repeated the runs; the results above are from the corrected ones.

## 8. Remaining uncertainty
- A real provider may behave differently after a restore (EV4-029): UNVERIFIED.
- Restores of real, older versions and restores under load were not tried.
- TS4-009 and TS4-014 were accepted without a new run.
- Other browsers than Chromium were not run (TS4-001).

## 9. Remaining true disagreements
1. **EV4-029: HIGH (Tester) or MEDIUM (Evaluator, who calls HIGH arguable).** For the Tech Lead.
2. **EV4-007: the "Overview page as shipped" row** should be withdrawn. No effect on severity.
3. TS4-028 to TS4-031 have not been seen by the Evaluator yet.

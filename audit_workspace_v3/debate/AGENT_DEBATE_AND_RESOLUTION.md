# Debate record and resolution: Evaluator and Tester (cycle 3)

Compiled by a neutral clerk from the agents' files. Nothing here is the clerk's judgement: ratings, evidence and dispositions are the agents' own. "R1" to "R4" are the four debate rounds. All paths are relative to `/home/user/gluejobs/audit_workspace_v3/`; code paths are relative to `src/casino-demo/`.

## 1. Result

| Item | State |
|---|---|
| Ids | 106 (EV3-001 to 059, TS3-001 to 047), grouped into 78 distinct findings |
| Severity disagreements still open | None |
| Rejected or withdrawn findings | None. Several sub-claims were withdrawn (section 4) |
| The 17 financial questions | Both sides give the same 17 answers |
| Open item | **The condition for rating the combined chain CRITICAL: UNRESOLVED - TECH LEAD DECISION REQUIRED** (section 6) |

> ## ⚠ Independence incident
> - **What happened.** After writing its 43 findings, the Tester ran `pgrep -af` to check its own jobs. The output showed the command line of an Evaluator process, including the text of its experiment script.
> - **What was exposed.** The Tester says it saw parts of the experiments behind EV3-005, 012, 018, 023, 035, 043 and 045. It says no finding was added, removed or re-rated; it did edit four cross-references, one line number and the wording of one sentence after that moment.
> - **The validation was not blind.** The Tester had seen that text, and also read the Evaluator's report and some logs before testing, which the assignment allowed.
> - **The freeze came later.** The coordinator froze the Tester's findings by sha256 only after the Tester's hand-back (`tester_findings.frozen.sha256`, 02:04:22; the findings file was last changed at 02:04:00). The hash shows the file is unchanged since then. It cannot show what the file said before the incident.
> - **Read the agreement rate with this in mind.** 48 of 50 Evaluator findings were CONFIRMED, 2 PARTIALLY CONFIRMED, **none rejected**.
> - **EV3-012** is the one confirmation the Tester itself marks as not a blind check, crediting the Evaluator.
> - No debate round was blind on either side. Both agents say that agreement between them is not proof.

## 2. Timeline

Times are file modification times on 22 December 2026 (UTC).

| Phase | Who | What | Time |
|---|---|---|---|
| 1 | Tester | 43 findings (TS3-001 to 043), 77 own tests passed, 1 skipped | to 02:04, then frozen |
| 1 | Evaluator | 50 findings (EV3-001 to 050), report and summary | to 02:25, frozen 02:26 |
| 4 (the Tester's own label) | Tester | Validates the 50 Evaluator findings: 48 confirmed, 2 partly. Four severities disputed; four own ratings changed | to 02:38 |
| R1 | Evaluator | Concedes four severities, lowers two of its own, challenges TS3-014 and TS3-039, proposes a CRITICAL chain, adds EV3-051 to 053 | 02:47 |
| R2 | Tester | Accepts both challenges, reproduces the chain over HTTP, rates it HIGH, adds TS3-044 to 047 | 02:58 |
| R3 | Evaluator | Moves the chain to HIGH, challenges TS3-046, adds EV3-054 to 059, writes the 106-row table | 03:02 |
| R4 | Tester | Confirms EV3-054 to 059, lowers TS3-046, asks for changes to 22 rows, disputes the CRITICAL condition | 03:08 |

Both frozen reports still match their recorded sha256 (checked by the clerk).

## 3. Severity changes

| Finding | From | To | Changed by, when |
|---|---|---|---|
| EV3-006 | HIGH | MEDIUM | Evaluator, R1 (conceded) |
| EV3-009 | HIGH | MEDIUM | Evaluator, R1 (own decision); Tester moved from HIGH in R2 |
| EV3-014 | HIGH | MEDIUM | Evaluator, R1 (own decision); Tester moved from HIGH in R2 |
| EV3-024 | MEDIUM | HIGH | Evaluator, R1 (conceded) |
| EV3-038 | LOW | MEDIUM | Evaluator, R1 (conceded, for a different reason) |
| EV3-050 | INFORMATIONAL | LOW | Evaluator, R1 (conceded) |
| TS3-004 | HIGH | MEDIUM | Tester, validation |
| TS3-018 | MEDIUM | HIGH | Tester, validation |
| TS3-036 | LOW | MEDIUM | Tester, validation |
| TS3-038 (part a only) | LOW | MEDIUM | Tester, validation; the row stays LOW |
| TS3-014 | MEDIUM | LOW | Tester, R2 (conceded) |
| TS3-039 | LOW | MEDIUM | Tester, R2 (conceded, for a different reason) |
| TS3-046 | MEDIUM | LOW | Tester, R4 (conceded) |
| Combined chain | CRITICAL (conditional) | HIGH, absolute launch blocker | Evaluator, R3 |

## 4. Concessions and withdrawn sub-claims

**Evaluator conceded or corrected**
- EV3-001: "every game returns at least 94%" is false; the profit range was changed twice.
- EV3-003: a server restart is not required, `create_staff.py --list` is enough.
- EV3-004: "no restart needed" is wrong unless nothing is written afterwards.
- EV3-006: "the cancel result is ignored" was too strong.
- EV3-009: "nothing there can create a case" was too strong (R3).
- EV3-028: "a day with no rounds" does not stop the pipeline.
- EV3-045: Gold of the Titans' figure is not wrong at small stakes.
- EV3-047: four checks that cannot fail, not three.
- EV3-051: the condition needed "default packages and only sweepstakes accounts".
- Section 16 of its report: "the ledger check catches truncated tails" is false for TS3-023.
- "Cash is off in production" was too strong (TS3-046).
- Question 12: "two narrow gaps" was too few; the count is eight.
- Chain: "the reviewer sees nothing" was wrong; the argument for CRITICAL today was given up.
- TS3-039: the Tester's cause (abandoned rounds) is better than its own timing model.
- It had seen the Gold Coin effect of TS3-031 in Phase 1 and not reported it.

**Tester conceded or corrected**
- TS3-001: "about 28 packages" and "$110 a day" were wrong; upper bound raised to $4.69.
- TS3-004, 014, 018, 036, 038 (a), 039, 046: ratings changed (section 3).
- TS3-014: loss "for ever" is not right for the batch flags.
- TS3-022: **the tax-period claim is withdrawn.**
- TS3-028: the effect is worse than written.
- TS3-046: needs location checking off as well as leftover accounts.
- Controls "tampering without the key: detected", "no script ran" and "bad input gives no 5xx" were too broad.
- Question 4 PARTIAL to FAIL, question 16 PASS to PARTIAL, question 12 FAIL to PARTIAL.

## 5. Findings disputed, revised or raised by one side

"Evidence" is quoted from the author's own report. Script and log names are in the author's folders. An outcome of "AGREED" means the two agents agree, not that a third party has checked.


### 5.1 Severity disputed at some point (7 findings; all closed)

#### F06: EV3-006 / TS3-015: Payout grace period measured from the request

- **Evaluator:** HIGH at first; **conceded to MEDIUM** (R1). Also withdrew "the PSP cancel result is ignored" as too strong: an exception is respected, only a silent failure is not
- **Tester:** MEDIUM throughout, HIGH once a real PSP is planned
- **Evidence (author's text):** (EV3-006) e02_payments.py E3a: withdrawal approved two days after request, PSP timed out, resolver returned funds zero seconds later. E3b: with the PSP executing between lookup and cancel, the player had 100.00 back and the PSP had also paid out 90.00; (TS3-015) Redemption requested, approved 5 h later with a PSP timeout; resolved as 'failed' 0 seconds later and coins returned
- **Counterarguments:** Tester: double payment needs a timeout, late execution and a failed cancel together, and cannot happen with the mock. Evaluator R1: in production a second admin must also approve the resolution
- **Additional testing:** R1 r1_misc.log A: cancel honoured, late payout refused; an adapter that raises on a refused cancel leaves the row "paying" and stops the refund
- **Outcome:** AGREED: MEDIUM; must be fixed before any real PSP adapter
- **Remaining uncertainty:** Behaviour of the chosen PSP
- **Recommended disposition (agents):** (EV3-006) Store paying_at when entering 'paying' and measure from it; make cancel() return a definitive result and look up again after it; refuse to refund unless the PSP confirms cancellation. / (TS3-015) Store paying_at when the row enters 'paying' and measure from it.

#### F24: EV3-024 / TS3-009: Oversized game options fill the disk

- **Evaluator:** MEDIUM at first; **conceded to HIGH** (R1)
- **Tester:** HIGH throughout
- **Evidence (author's text):** (EV3-024) e04_api.py E12: 10 plays of 900 KB stored 12.5 MB; 5 roulette plays stored 15.2 MB; the player's /api/history response became 9 MB; (TS3-009) 10 rounds of 1.00 GC with a 900 kB note wrote 19.3 MB to the database and 9.0 MB to event files in 0.42 s; at the 600/min throttle that is about 1.7 GB/min for one free account. /api/history then returned 18 MB
- **Counterarguments:** Tester: same class as EV3-010 (HIGH) and the damage persists after the attack
- **Additional testing:** R1 r1_disk.log: a 60 MB volume filled in 23 rounds, then every play returned 500; ledger intact, login still worked, /healthz still OK, disk alert raised. The Tester read this log and did not repeat it
- **Outcome:** AGREED: HIGH
- **Remaining uncertainty:** Time on a real disk (about an hour per 100 GB, calculated)
- **Recommended disposition (agents):** (EV3-024) Validate options per game with a strict schema; store only known fields; small body limit on /api/play. / (TS3-009) Validate params per game with a strict schema (extra=forbid), rebuild bets from known fields, cap body size at a few kB for play.

#### F38: EV3-038 / TS3-022: Dates and jurisdiction unsigned; approvals rewritable

- **Evaluator:** LOW at first; **conceded to MEDIUM** for the merged finding (R1), but because approvals have no integrity protection, not because of REPLACE
- **Tester:** MEDIUM throughout; **withdrew the tax-period claim** (R2)
- **Evidence (author's text):** (EV3-038) e01_ledger.py E1c: both changed after dropping triggers; verify_chain() = []; (TS3-022) Without dropping a trigger or knowing the key: a deposit moved from JUR-A/2026 to JUR-B/2019 with verify_chain() clean; a decided approval's requester, approver and payload rewritten with verify_audit() true (the separate audit rows still hold the original approver)
- **Counterarguments:** Evaluator: whoever can write the file can also drop a trigger; Gold tables take dates from event files, so the edit does not move a reported tax period
- **Additional testing:** R1 r1_misc.log B (REPLACE reproduced). R2 r2_etl.log: deposit moved to JUR-B and 2019 in the database, regulator report unchanged
- **Outcome:** AGREED: MEDIUM
- **Remaining uncertainty:** None stated
- **Recommended disposition (agents):** (EV3-038) Add both to a v2 digest. / (TS3-022) PRAGMA recursive_triggers=ON plus BEFORE INSERT guards; sign created_at and jurisdiction; chain approvals.

#### F50: EV3-050 / TS3-037: Stale approvals; suspended player credited

- **Evaluator:** INFORMATIONAL at first; **conceded to LOW** (R1)
- **Tester:** LOW throughout
- **Evidence (author's text):** (EV3-050) e02_payments.py E39: suspended player credited 2,000.00 on approval; (TS3-037) 5,000.00 credited after suspension; 5.00 SC AMOE credited to a suspended player
- **Counterarguments:** Tester: crediting a player suspended for fraud is a control gap, not an observation
- **Additional testing:** None in the debate
- **Outcome:** AGREED: LOW
- **Remaining uncertainty:** None stated
- **Recommended disposition (agents):** (EV3-050) Expire requests; re-check at decision. / (TS3-037) Re-check at decision time.

#### F63: TS3-014: AML case lost in a crash

- **Evaluator:** **Challenged**: LOW (R1). "Silent" and "for ever" are not right
- **Tester:** MEDIUM in the frozen file; **revised to LOW** (R2)
- **Evidence (author's text):** SIGKILL at open_case: 3,000.00 credited, status completed, retry returns completed, no case (threshold 2,000.00).
- **Counterarguments:** Evaluator: the batch job recomputes it; milliseconds; only cash mode, off by default. Tester: the alert creates no case and the lost hold matters; "off in prod" is not fully right (TS3-046)
- **Additional testing:** R1 r1_etl.log (batch flags True). R2 r2_misc.log G: 1,000.00 paid automatically where a case would have held it
- **Outcome:** AGREED: LOW
- **Remaining uncertainty:** Whether anyone reads the batch output
- **Recommended disposition (agents):** Open the case inside the same atomic block.

#### F71: TS3-039: Open round blocks seed rotation

- **Evaluator:** **Challenged**: MEDIUM (R1), using a hand-timing model; R3 accepts the Tester's cause as better
- **Tester:** LOW in the frozen file; **revised to MEDIUM** (R2) for a different reason
- **Evidence (author's text):** Rotation refused on 5 consecutive days with one 1.00 round a day.
- **Counterarguments:** Tester: the 0.4% figure holds only if a hand is open 67% of the time; the strong cause is abandoned rounds, open for 24 h
- **Additional testing:** R1 r1_misc.log F, G. R2 rotation_model.log; r2_misc.log F (refused at 0 and 23 h, allowed at 25 h)
- **Outcome:** AGREED: MEDIUM
- **Remaining uncertainty:** Real abandonment rate; both models use assumed rates
- **Recommended disposition (agents):** Bind open rounds to their own seed id and allow rotation.

#### F77: TS3-046: Cash model live for old accounts in sweepstakes-only prod

- **Evaluator:** **Challenged**: LOW (R3); CONFIRMED only with location checking off. Accepts that "cash is off in production" was too strong
- **Tester:** MEDIUM (R2); **revised to LOW** (R4)
- **Evidence (author's text):** a cash account made in dev mode, then a production start with sweeps_only on the same folder: startup_problems() is empty, new cash sign-ups are refused, but the old account's deposit, play and withdrawal all return 201. `run.bat` (dev) and `run_trial.bat` (prod) use the same demo-data folder. README only advises a fresh folder.
- **Counterarguments:** Evaluator: cash licences allow only AA and BB, so a location header blocks all three calls. Both: becomes MEDIUM once a real licence is added
- **Additional testing:** R2 r2_misc.log C. R3 r3.log. R4 r4.log: geo_blocked for a US visitor and with the header missing; withdrawal blocked too
- **Outcome:** AGREED: LOW (the R3 table still says UNRESOLVED; R4 closes it)
- **Remaining uncertainty:** None stated
- **Recommended disposition (agents):** refuse cash routes when sweeps_only is set, and warn at start-up if cash accounts exist.

### 5.2 Wording, rating, scope or link revised without a severity dispute

#### F01: EV3-001 / TS3-001: $99.99 package pays more than it costs

- **Evaluator:** HIGH. Accepted the Tester's two text corrections, then raised the top of the range
- **Tester:** HIGH. Own first figure ("about 28 packages, $110 a day") **withdrawn** in the validation report; accepted the $4.69 upper bound (R2)
- **Evidence (author's text):** (EV3-001) e03b_ev.py: 400 independent accounts, 50 purchases of p9999 each (the default $5,000 daily limit), hedged 100-SC roulette spins through GameService: mean profit $98.82 per account-day (standard error $6.28), 326 of 400 accounts in profit; theory +$108.61. Two earlier 40-account runs with 500-SC spins gave $113.50 and $38.60, which shows how noisy small samples are. e03_sweeps.py E6c: one account paid the PSP $4,999.50 and was paid $5,250.00 the same day (a favourable single run, not the average), with no AML case and no monitor alert; (TS3-001) 600 simulated accounts through the real services, sign-up bonus switched off: mean player profit $3.81 +- 0.75 (95% CI) per package; exact expectation 105 x 0.98942 - 99.99 = +$3.90. The default purchase limit allows 50 packages a day; the $3,000 daily redemption limit allows about 28
- **Counterarguments:** "At least 94%" is false for baccarat tie (about 85.6%) and the pairs bet (93.89%); break-even return is 95.23%
- **Additional testing:** R1 r1_bj.py (exact solver, 6 million hands). R2 bj_solve.py (independent solver, -0.301% per unit wagered, 4 million hands)
- **Outcome:** AGREED: HIGH. Range **$2.17 to $4.69 per package, $109 to $235 per account per day**, before card fees
- **Remaining uncertainty:** Real players' game choice; the top figure needs perfect composition-dependent play
- **Recommended disposition (agents):** (EV3-001) Price packages so SC value x best achievable return x (1 - fee) is below price; exclude or down-weight low-edge and hedged bets from play-through; reject opposing roulette bets for play-through; add a validation rule to the packages setting. / (TS3-001) Reprice so sc x best game return < price less fees; exclude or weight low-edge games in play-through; add a start-up/setting check of price vs SC. README labels prices 'placeholders to confirm', but they are the shipped defaults.

#### F03: EV3-003: Ledger forged without the key, accepted after a start

- **Evaluator:** HIGH. Accepted the trigger correction and added that run_trial.bat L16 runs create_staff.py --list before every launch (read)
- **Tester:** HIGH
- **Evidence (author's text):** e01_ledger.py E1a: a 100.00 deposit was changed to 99,990.00 using only SQL and SHA-256 (the script never read ledger.key for the forgery). Before the restart verify_chains returned ['ledger_meta']; after it: verify_chain() = [], trial balance 0, balance 9,999,000, no critical monitor alert, and new postings kept verifying.
- **Counterarguments:** Tester: a server restart is not required, create_staff.py --list also re-signs the cutoff; the monitor may alert first if its check runs before the start
- **Additional testing:** test_v1 test_val_003_*
- **Outcome:** AGREED: HIGH
- **Remaining uncertainty:** Whether an operator would act on the alert before the next start
- **Recommended disposition (agents):** Refuse to start when ledger_meta is absent but keyed state ever existed (a marker outside the DB, e.g. next to the key); create the cutoff only through an explicit migration command; anchor heads externally.

#### F04: EV3-004: Audit log erased and re-chained

- **Evaluator:** HIGH. **Conceded** that "no restart needed" is wrong
- **Tester:** HIGH
- **Evidence (author's text):** e01_ledger.py E1b: the row recording a staff credit was deleted, the rest re-chained as hv=0, audit_head deleted: verify_audit() = True at once, no restart needed. E1e: after a normal restart the forged log keeps verifying as new rows are added.
- **Counterarguments:** Without a start, the next audit row exposes the forgery; the Evaluator's own log showed this and its report did not say so
- **Additional testing:** test_v1 test_val_004; e01_ledger.log E1b, E1e
- **Outcome:** AGREED: HIGH, with the start before the next audit row as a condition
- **Remaining uncertainty:** None on mechanism
- **Recommended disposition (agents):** Treat a missing head as failure whenever a key is configured; never auto-create it over existing rows.

#### F07: EV3-007 / TS3-018: Excluded or blocked players cannot redeem

- **Evaluator:** HIGH throughout
- **Tester:** MEDIUM in the frozen file; **moved to HIGH** at validation
- **Evidence (author's text):** (EV3-007) e03_sweeps.py E7: excluded player with 50 redeemable SC: 'self_excluded'; state newly added to blocked_states: 'region_blocked'. The same self-exclusion in cash mode: withdrawal accepted for review. The project's own check asserts this behaviour (tools/e2e_audit.py L457, L490), so it is deliberate; (TS3-018) 500.00 redeemable SC: self_excluded (up to 3,650 days) and region_blocked
- **Counterarguments:** Tester: it hits every excluded player holding SC, lasts up to 3,650 days, no staff function lifts it
- **Additional testing:** None in the debate
- **Outcome:** AGREED: HIGH
- **Remaining uncertainty:** Legal effect (counsel)
- **Recommended disposition (agents):** (EV3-007) Use a separate can_redeem gate (KYC, suspension, AML, geo) that ignores self-exclusion, and define a wind-down path for newly blocked states. / (TS3-018) Gate redemption on KYC, suspension and AML only.

#### F09: EV3-009: Compliance notes returned to the player

- **Evaluator:** HIGH at first; **self-downgraded to MEDIUM** (R1)
- **Tester:** HIGH at validation; agreed MEDIUM (R2) **but not the reasoning**
- **Evidence (author's text):** e04_api.py E10: /api/redeem and /api/redemptions returned hold_reason open_aml_case; /api/me returned suspended_reason 'suspected fraud ring, law enforcement request 123'; sign-up returned kyc_reason sanctions_match, which the UI prints.
- **Counterarguments:** Evaluator R1: open_aml_case cannot appear in default production because nothing can create a case. Tester R2: not strictly true (EV3-051), and suspension is the only tool staff have, so its reason text is where a suspicion is written. Evaluator R3 accepted: "too strong"; the staff note is the leak that matters
- **Additional testing:** test_v1 test_val_009; R2 r2_misc.log C, D
- **Outcome:** AGREED: MEDIUM. Evaluator: raise again if cash mode or a working AML rule goes live
- **Remaining uncertainty:** Whether tipping-off rules apply (counsel)
- **Recommended disposition (agents):** Return explicit player-facing DTOs with neutral status text; keep reasons staff-only.

#### F11: EV3-011 / TS3-005: No refund, chargeback or webhook

- **Evaluator:** HIGH
- **Tester:** HIGH
- **Evidence (author's text):** (EV3-011) Route list, schema dump (e10_misc.py) and text search show none. e07b_etl.py E19d: a chargeback row in the PSP file left the player's 1.65M GC untouched (no code path removes coins), was reported as 'direction_mismatch', and failed the pipeline; (TS3-005) Route enumeration finds no refund/chargeback/webhook/reversal/debit route; a negative credit returns 422
- **Counterarguments:** No dispute on rating. R4: the real-PSP precondition covers refunds and disputes only; the missing staff debit needs none
- **Additional testing:** test_t1 route enumeration; test_v3 028d
- **Outcome:** AGREED: HIGH
- **Remaining uncertainty:** None stated
- **Recommended disposition (agents):** (EV3-011) Add signed, replay-safe webhooks; refund and chargeback transactions as compensating entries; negative-balance policy; automatic suspension on dispute. / (TS3-005) Add compensating transactions with approval, SC claw-back / negative-balance policy, and a signed webhook with event-id de-duplication before real payments.

#### F14: EV3-014: Prod starts with a placeholder free-entry address

- **Evaluator:** HIGH at first; **self-downgraded to MEDIUM** (R1): one documented setting
- **Tester:** HIGH at validation; agreed MEDIUM (R2)
- **Evidence (author's text):** e03_sweeps.py E14: startup_problems() returned [] and the player was told to mail to 'SET THE MAILING ADDRESS IN BACK OFFICE > SWEEPSTAKES SETTINGS'. E13: per_day 0 accepted.
- **Counterarguments:** Tester: README and GUIDE lower the likelihood, not the impact
- **Additional testing:** test_v1 test_val_014
- **Outcome:** AGREED: MEDIUM; both keep it as a launch condition
- **Remaining uncertainty:** Counsel
- **Recommended disposition (agents):** Block start-up (or package sales) until a real address is set; require per_day >= 1 and sc > 0; monitor time-to-credit.

#### F16: EV3-016: PSP, KYC, sanctions and geo are mocks (launch condition)

- **Evaluator:** HIGH; R1: should sit in a list of launch conditions and not be counted as a defect
- **Tester:** HIGH; "a known, documented gap rather than a defect, but a correct launch blocker"; must stay on the blocking list (R2)
- **Evidence (author's text):** e04_api.py: an empty name and a birth date of 0001-01-01 were both accepted, the first shown as KYC 'verified'.
- **Counterarguments:** No dispute
- **Additional testing:** test_v1 041_042; test_t8 prod_fail_closed
- **Outcome:** AGREED: launch condition. Both still count it under HIGH in the 78; Tester R4 prefers "77 defects (13 HIGH) plus 1 launch condition"
- **Remaining uncertainty:** Everything behind the real vendors
- **Recommended disposition (agents):** Integrate certified vendors behind adapters, then re-test every payment finding against the real sandbox.

#### F17: EV3-017 / TS3-004: 'approved' payout stranded by a crash

- **Evaluator:** MEDIUM throughout
- **Tester:** HIGH in the frozen file; **moved to MEDIUM** at validation
- **Evidence (author's text):** (EV3-017) e02_payments.py E2a/E2b: after a simulated kill, status 'approved'; stuck list empty; resolve 'not_stuck'; approve and reject 'not_held'; no monitor alert; 90.00 and 5.00 SC left in the pending accounts; (TS3-004) Child process killed with SIGKILL at that boundary. After restart: row 'approved', 40.00 (cash) / 60.00 SC still in the pending account, not in the stuck list 3 days later, resolve -> not_stuck, approve/reject -> not_held/not_pending, client retry returns the same row, no monitor alert
- **Counterarguments:** Window of milliseconds, no value lost, row can be repaired by hand; no alert fires
- **Additional testing:** Evaluator raised an exception; Tester used SIGKILL; same result. R2 crash_sweep.log repeats it
- **Outcome:** AGREED: MEDIUM
- **Remaining uncertainty:** Frequency
- **Recommended disposition (agents):** (EV3-017) Include 'approved' in the stuck list, monitor and resolver, or combine approved->paying in one transaction. / (TS3-004) Claim held -> paying in one step, or treat old 'approved' rows as stuck (never sent to the PSP, so safe to resume or return).

#### F25: EV3-025: Staff and proxy login lock-outs

- **Evaluator:** MEDIUM throughout
- **Tester:** MEDIUM (its own overlapping item, TS3-038 a, was LOW; raised to MEDIUM for that part)
- **Evidence (author's text):** e04_api.py E11a: five correct passwords without a code from one address, then a correct password and code: 429 for 15 minutes. E11b: 30 bad logins by one client blocked a victim at another address. e03_sweeps.py E14: startup_problems() = [] for that configuration.
- **Counterarguments:** Tester had missed that mfa_required counts as a failure
- **Additional testing:** test_v1 test_val_025
- **Outcome:** AGREED: MEDIUM; precondition widened in R4
- **Remaining uncertainty:** None stated
- **Recommended disposition (agents):** Do not count mfa_required; reset on success; key by user plus address; refuse prod start when a geo header is set without trust_proxy.

#### F27: EV3-027 / TS3-036: VIP grants escape the ceiling; bad settings accepted

- **Evaluator:** MEDIUM throughout
- **Tester:** LOW in the frozen file; **moved to MEDIUM** at validation: an accepted setting breaks rewards for every player
- **Evidence (author's text):** (EV3-027) e03_sweeps.py E13: weekly_sc of 1,000,000 SC at tier 0 was accepted and claimed; tasks without 'title' gave KeyError in rewards(); vip=[1] gave AttributeError; packages with 1e9 SC units accepted; (TS3-036) weekly_sc for the first tier set to 1,000,000.00 SC and claimed by a new player. Needs two admins
- **Counterarguments:** No dispute
- **Additional testing:** test_v1 test_val_027
- **Outcome:** AGREED: MEDIUM
- **Remaining uncertainty:** None stated
- **Recommended disposition (agents):** (EV3-027) Apply caps to all vip rewards; validate titles and types; check package value against price. / (TS3-036) Apply caps to vip; warn on packages worth more than their price.

#### F28: EV3-028: Pipeline stops before the regulator report

- **Evaluator:** MEDIUM. **Conceded** that "a day with no rounds" is not a trigger
- **Tester:** MEDIUM; PARTIALLY CONFIRMED
- **Evidence (author's text):** e07b_etl.py: E19b 'data quality failure after recon_psp_settlement ... missing_in_ledger: 1', regulatory_daily not written. E19e deposits only: 'UNABLE_TO_INFER_SCHEMA'.
- **Counterarguments:** One of three triggers in the title is wrong: only a lake that never had a round fails. Impact understated: the previous report stays on disk with no marker
- **Additional testing:** test_v3 028a-d; R1 r1_etl.log
- **Outcome:** AGREED: MEDIUM, CONFIRMED as corrected (row change requested in R4)
- **Remaining uncertainty:** None stated
- **Recommended disposition (agents):** Write the report with a 'not reconciled' flag; surface breaks in the back office; read tables with explicit schemas.

#### F29: EV3-029 / TS3-028: Event ids reused after a restore

- **Evaluator:** MEDIUM
- **Tester:** MEDIUM
- **Evidence (author's text):** (EV3-029) e07b_etl.py E19c: after a restore, 20 rounds had been published but silver held 15, a mix of discarded and current ones, against 10 in the database; the GGR check failed. e05_games.py: 76 event lines, 44 distinct ids; (TS3-028) 2 event ids with different contents after restore; bronze_topic de-duplicates on event_id
- **Counterarguments:** Tester: "reporting stays blocked" is not always true; the pipeline can finish with no error on wrong data, which is worse
- **Additional testing:** test_v3 test_val_029
- **Outcome:** AGREED: MEDIUM
- **Remaining uncertainty:** How often the checks catch it
- **Recommended disposition (agents):** (EV3-029) Use UUID event ids stored in the outbox row, plus a database epoch. / (TS3-028) Store a UUID per outbox row. (Collision was executed; the dropped row follows from the dropDuplicates code.)

#### F44: EV3-044 / TS3-034: Round actions not idempotent; page sends no key

- **Evaluator:** LOW
- **Tester:** LOW
- **Evidence (author's text):** (EV3-044) e12_act.py: 2, 3, 4 cards after one hit and its retry. Search of index.html: no key on /api/play; (TS3-034) 409; SC/tails request answered with the GC/heads round; no key in either /api/play call
- **Counterarguments:** R4: link should read "(part)"; the 409 on a retry after doubling (TS3-034 a) is in no EV3 finding
- **Additional testing:** test_v1 044; test_t5
- **Outcome:** AGREED: LOW
- **Remaining uncertainty:** None stated
- **Recommended disposition (agents):** (EV3-044) Send an action sequence number and a play key. / (TS3-034) Store a hash of the original request; send a key from the page.

#### F45: EV3-045: Stated returns wrong for some games

- **Evaluator:** LOW. **Conceded** Gold of the Titans; Dragonfire Throne, Bingo Booster and Pairs stand
- **Tester:** LOW; PARTIALLY CONFIRMED
- **Evidence (author's text):** Pairs: exact value 292/311 = 93.89%, simulation 93.91% +/- 0.49. Dragonfire Throne 97.26% +/- 0.44; Bingo Booster 93.85% +/- 0.85; Gold of the Titans 94.19% +/- 0.43 at a 100.00 stake (2.4M rounds each, e06_rtp_2400k.log).
- **Counterarguments:** Gold of the Titans returns exactly 96.96% up to a 10.00 stake; the defect is the missing stake condition
- **Additional testing:** rtp.py; e06, e14 logs
- **Outcome:** AGREED: LOW, CONFIRMED as corrected
- **Remaining uncertainty:** Bingo Booster needs an exact figure
- **Recommended disposition (agents):** Correct the figures or the pays; add exact or large-sample tests for the bespoke engines.

#### F46: EV3-046 / TS3-042: Page text contradicts the server

- **Evaluator:** LOW
- **Tester:** LOW
- **Evidence (author's text):** (EV3-046) Read in source; server rules confirmed in platform.py, auth.py and sweeps.py; (TS3-042) (a) seen in the browser. (b)-(f) read only; the .bat files could not be run on Linux
- **Counterarguments:** R4: link should read "(part)"; unpinned requirements and the reset.bat message (TS3-042 e, f) are in no EV3 finding
- **Additional testing:** ui1.js, ui4.js
- **Outcome:** AGREED: LOW
- **Remaining uncertainty:** None stated
- **Recommended disposition (agents):** (EV3-046) Generate limits from /api/config. / (TS3-042) Correct texts; install from requirements.lock.txt.

#### F47: EV3-047: Docs and test tools drifted

- **Evaluator:** LOW. **Conceded** four checks that cannot fail, not three (L238 as well)
- **Tester:** LOW
- **Evidence (author's text):** e10_misc.py: signup with 'password1' = 422 weak_credentials.
- **Counterarguments:** Count correction only
- **Additional testing:** test_v1 test_val_047; the rest read
- **Outcome:** AGREED: LOW
- **Remaining uncertainty:** Browser tools not run
- **Recommended disposition (agents):** Run the tools in CI; remove vacuous checks; reject unknown options.

#### F51: EV3-051: Nobody can open an AML case

- **Evaluator:** MEDIUM (raised in R1); condition corrected in R3
- **Tester:** CONFIRMED, MEDIUM (R2)
- **Evidence (author's text):** caller search; route list in `r1_misc.log` H. The largest package is $99.99, so no caller can fire with default settings.
- **Counterarguments:** Two ways remain: a package of $2,000 or more, and existing cash accounts
- **Additional testing:** R2 r2_misc.log C, D; R3 r3.log (large_purchase)
- **Outcome:** AGREED: MEDIUM, worded "with default packages and only sweepstakes accounts"
- **Remaining uncertainty:** None stated
- **Recommended disposition (agents):** a staff "open case" action with reason and audit row; cumulative rules.

#### F54: EV3-054: Free-entry queue hides newer codes after 200

- **Evaluator:** MEDIUM (R3)
- **Tester:** CONFIRMED, MEDIUM (R4)
- **Evidence (author's text):** 200 players took a code and mailed nothing. The 201st code, whose card arrived, was not in the list (201 waiting, 200 shown).
- **Counterarguments:** A route exists through the API only (player profile, approve by id); the Prizes tab shows the true total of 201
- **Additional testing:** R4 r4.log
- **Outcome:** AGREED: MEDIUM
- **Remaining uncertainty:** Legal effect (counsel)
- **Recommended disposition (agents):** look up by code, add paging, expire old codes automatically.

#### F55: EV3-055: Tiny redemptions hide later requests by other players

- **Evaluator:** MEDIUM (R3)
- **Tester:** CONFIRMED, MEDIUM, narrower (R4)
- **Evidence (author's text):** 200 requests of 0.01 SC pushed an honest 50.00 SC request out of the queue. Separately, one pending approval disappeared after 100 newer decided ones.
- **Counterarguments:** Only requests made after the flood are hidden; the open count is shown; suspending the flooder does not help
- **Additional testing:** R4 r4.log (throttle windows counted, not waited)
- **Outcome:** AGREED: MEDIUM
- **Remaining uncertainty:** None stated
- **Recommended disposition (agents):** a minimum amount, a limit on open requests per player, paging, and pending items first.

#### F57: EV3-057: Partial settings change resets other fields

- **Evaluator:** LOW (R3): "the page normally sends the whole object"
- **Tester:** CONFIRMED, LOW (R4)
- **Evidence (author's text):** with a real address and 7 SC set, an approved change of only `per_day` restored the placeholder address and 5 SC. The approver saw only `{"per_day":2}` as the new value.
- **Counterarguments:** The page can cause it too: staff edit the JSON by hand (read)
- **Additional testing:** R4 r4.log: a 1,000 daily limit went back to 3,000, a 3% fee to 0
- **Outcome:** AGREED: LOW
- **Remaining uncertainty:** None stated
- **Recommended disposition (agents):** merge with the current value and show the full result.

#### F58: EV3-058: Prod starts with two-person control off or one admin

- **Evaluator:** LOW (R3)
- **Tester:** CONFIRMED, LOW (R4)
- **Evidence (author's text):** `two_person=False` with one staff account gave no problems. The count also accepts any role, so no admin is needed. Fix: warn, or require acknowledgement as for the mocks. Executed. Confidence: high.
- **Counterarguments:** The no-admin case needs no unusual setting
- **Additional testing:** R4 r4.log: started with one viewer and no admin
- **Outcome:** AGREED: LOW
- **Remaining uncertainty:** None stated
- **Recommended disposition (agents):** warn, or require acknowledgement as for the mocks.

#### F75: TS3-044: Deleted newest rows forgotten after a write

- **Evaluator:** CONFIRMED but narrower, MEDIUM (R3)
- **Tester:** MEDIUM (R2); narrowing accepted for bets, "too narrow in general" (R4)
- **Evidence (author's text):** (A) a 900.00 credit's audit row deleted: verify_audit() False, then **True after one staff login**. (B) a losing 50.00 bet deleted from the ledger and the balance cache corrected: chains broken, then **clean after one more bet**, trial balance 0, no critical alert, 50.00 back in the balance; still clean after a restart.
- **Counterarguments:** Evaluator: one later bet by another player leaves the house account broken, so the window on a busy site is seconds; traces remain. Tester: the limit is traffic on the accounts the deleted row touched; a deleted withdrawal request is caught later
- **Additional testing:** R3 r3.log. R4 r4.log: a staff credit erased after 100 bets by others left every chain clean
- **Outcome:** AGREED: MEDIUM; both accept "row still newest on every account it touched"
- **Remaining uncertainty:** Tested with one other player (E) or 100 bets (T), not real traffic
- **Recommended disposition (agents):** before appending, verify that the last row matches the signed head, and refuse to write otherwise.

#### F76: TS3-045: Staff action and audit row saved separately

- **Evaluator:** CONFIRMED, slightly wider, LOW (R3)
- **Tester:** LOW (R2)
- **Evidence (author's text):** `crash_sweep.log`. A stop between the two commits leaves a paid redemption, a credited free entry, a suspension or a cleared case with no audit row; for free entry the segregation row is lost too. `decided_by` on the payment row survives where it exists.
- **Counterarguments:** An ordinary write error is enough; no crash needed
- **Additional testing:** R3 r3.log; R4 r4.log with a real second connection (500, paid, no audit row, retry 409)
- **Outcome:** AGREED: LOW
- **Remaining uncertainty:** None stated
- **Recommended disposition (agents):** one transaction per staff action.

### 5.3 Raised only by the Evaluator, accepted without revision

#### F10: EV3-010: Repeated valid logins stall the site

- **Evaluator:** HIGH, not changed in the debate
- **Tester:** CONFIRMED, HIGH (validation)
- **Evidence (author's text):** e08_live.py against a real uvicorn server: median play time 3 to 4 ms at baseline and 2.3 to 3.0 s while one account logged in from 20 connections (two runs). About 500 logins were accepted per run, none refused.
- **Counterarguments:** None. Cause: first-come queue x hash time (292 ms here); 20 x 292 ms = 5.8 s, which matches. The Evaluator's 2.3-3.0 s fits a faster hash on the same machine. The slowdown stops with the attack.
- **Additional testing:** tests/v_login.py: median play 5.8 ms at baseline; 290 / 1,446 / 5,734 ms with 1 / 5 / 20 connections. 398 logins answered, all 200. test_v1: 60 logins, 61 session rows.
- **Outcome:** AGREED: HIGH
- **Remaining uncertainty:** Hash time on production hardware.
- **Recommended disposition (agents):** Hash outside the lock (thread pool with a concurrency cap), limit all login attempts per account and address, cap sessions per player.

#### F12: EV3-012: Paytable unchanged when the return is lowered

- **Evaluator:** HIGH, stated with its condition (R1)
- **Tester:** HIGH; **not a blind check**, credit given to the Evaluator
- **Evidence (author's text):** e05_games.py E9 at the 75% setting: on a 20.00 stake a 3xH line showed 5.70 and credited 4.4531, a 2xH line 1.90 and 1.4844 (ratio 0.7812). The scratch card showed 0.35x and paid 27.34 on 100.00. shooter_rtp is {} in config.
- **Counterarguments:** No effect at the default 96%; needs two admins to lower the setting
- **Additional testing:** test_v1 test_val_012
- **Outcome:** AGREED: HIGH
- **Remaining uncertainty:** None stated
- **Recommended disposition (agents):** Serve the scaled paytable (and scratch multipliers) for the active setting; decide RTP disclosure with counsel; correct the shooter text.

#### F18: EV3-018: Mismatched idempotency keys accepted

- **Evaluator:** MEDIUM, not changed in the debate
- **Tester:** CONFIRMED, MEDIUM (validation)
- **Evidence (author's text):** e02_payments.py E4: deposit 50.00 then 900.00 with one key returned 50.00 'completed'; a withdrawal with that key returned the deposit; p9999 returned the earlier p499. e05_games.py: a replay asking for SC returned a GC round.
- **Counterarguments:** None. I had missed the payment endpoints. No money moves twice.
- **Additional testing:** test_v1 test_val_018: all three payment mismatches reproduced, plus a redemption (20.00 answered with the 10.00 one).
- **Outcome:** AGREED: MEDIUM
- **Remaining uncertainty:** None.
- **Recommended disposition (agents):** Store a request fingerprint with the key and return 409 on mismatch; scope keys by operation.

#### F20: EV3-020: Rejecting one withdrawal clears another's AML case

- **Evaluator:** MEDIUM, not changed in the debate
- **Tester:** CONFIRMED, MEDIUM (validation)
- **Evidence (author's text):** e02_payments.py E15: two held withdrawals, one case; rejecting the first left 0 cases; the second was then paid with no override and 0.00 wagered.
- **Counterarguments:** Scope: only low_wagering cases are cleared; an unrelated open case survived a rejection. Cash model only, which is off by default in prod.
- **Additional testing:** test_v1 test_val_020 through the API with one finance user: approve second -> 403, reject first -> 200, approve second -> 200 'paid', wagered 0.
- **Outcome:** AGREED: MEDIUM
- **Remaining uncertainty:** None.
- **Recommended disposition (agents):** Link cases to payment ids and close only the matching one; re-evaluate holds at decision time.

#### F21: EV3-021: 'Reported' case releases funds; one person can do both steps

- **Evaluator:** MEDIUM, not changed in the debate
- **Tester:** CONFIRMED, MEDIUM (validation)
- **Evidence (author's text):** e03_sweeps.py: after outcome 'reported', the next withdrawal was paid automatically. e13_twoproc.py: one admin cleared the case and released the held withdrawal, two-person mode on. e10_misc.py: a 3,000.00 SC redemption was paid on one finance approval.
- **Counterarguments:** None.
- **Additional testing:** test_v1 test_val_021: 'reported' then paid by the same admin; a 3,000.00 SC redemption paid on one finance approval; no code sets 'escalated'.
- **Outcome:** AGREED: MEDIUM
- **Remaining uncertainty:** Whether funds must be held after a report: counsel.
- **Recommended disposition (agents):** Keep reported cases blocking until a separate release decision; add escalation; two-person release above a threshold.

#### F32: EV3-032: Mail-in codes expire on review date

- **Evaluator:** MEDIUM, not changed in the debate
- **Tester:** CONFIRMED, MEDIUM (validation)
- **Evidence (author's text):** e03_sweeps.py E57: card reviewed on day 15: 'code_expired: ... reject it or ask the player to request a new one'.
- **Counterarguments:** None.
- **Additional testing:** test_v1 test_val_032: review on day 15 -> code_expired; no receipt or postmark field.
- **Outcome:** AGREED: MEDIUM
- **Remaining uncertainty:** Counsel.
- **Recommended disposition (agents):** Record receipt date and test expiry against it; alert on queue age.

#### F34: EV3-034: Cash payouts automatic with no ceiling

- **Evaluator:** MEDIUM, not changed in the debate
- **Tester:** CONFIRMED, MEDIUM (validation)
- **Evidence (author's text):** e02_payments.py E36: over 90,000.00 paid with no hold after two hedged spins. The large balance was seeded by a direct ledger posting to imitate a win.
- **Counterarguments:** None. Cash mode is off by default in prod.
- **Additional testing:** test_v1 test_val_034: 90,000.00 paid at once, no case. The balance was seeded by a posting that imitates a win, as the Evaluator did.
- **Outcome:** AGREED: MEDIUM
- **Remaining uncertainty:** None.
- **Recommended disposition (agents):** Review tiers by amount and risk; daily payout ceiling; exclude hedged bets.

#### F36: EV3-036: RG, tax, privacy and recovery functions missing

- **Evaluator:** MEDIUM
- **Tester:** MEDIUM; "missing scope rather than a fault"
- **Evidence (author's text):** Schema dump and text search in e10_misc.py; index.html L3463; the sign-up checkbox (L862) is never sent to the server.
- **Counterarguments:** None on rating. R4: evidence is also executed (schema, route list)
- **Additional testing:** test_v1 test_val_036
- **Outcome:** AGREED: MEDIUM
- **Remaining uncertainty:** Counsel
- **Recommended disposition (agents):** Build per target jurisdiction; store consent with version and time.

#### F39: EV3-039: Broken audit chain raises no alert

- **Evaluator:** LOW, not changed in the debate
- **Tester:** CONFIRMED, LOW (validation)
- **Evidence (author's text):** e01_ledger.py E1d: verify_audit() False, alerts [].
- **Counterarguments:** None.
- **Additional testing:** test_v1 test_val_039: verify_audit() False, no critical alert.
- **Outcome:** AGREED: LOW
- **Remaining uncertainty:** None.
- **Recommended disposition (agents):** Check it in run_once and send a critical alert.

#### F40: EV3-040: Only 9 of 73 games have a two-sided check

- **Evaluator:** LOW, not changed in the debate
- **Tester:** CONFIRMED, LOW (validation)
- **Evidence (author's text):** e12_act.py: 9 of 73.
- **Counterarguments:** None.
- **Additional testing:** test_v1 test_val_040: 9 of 73.
- **Outcome:** AGREED: LOW
- **Remaining uncertainty:** None.
- **Recommended disposition (agents):** Generate expected values from the exact calculation and the active setting.

#### F41: EV3-041: Malformed Unicode gives 500

- **Evaluator:** LOW, not changed in the debate
- **Tester:** CONFIRMED, LOW (validation)
- **Evidence (author's text):** e04_api.py: both requests returned 500.
- **Counterarguments:** None. My bad-input control did not include lone surrogates.
- **Additional testing:** test_v1 test_val_041_042: login and sign-up both 500.
- **Outcome:** AGREED: LOW
- **Remaining uncertainty:** None.
- **Recommended disposition (agents):** Reject surrogates in the request model.

#### F42: EV3-042: Empty name and year-1 birth dates accepted

- **Evaluator:** LOW, not changed in the debate
- **Tester:** CONFIRMED, LOW (validation)
- **Evidence (author's text):** e04_api.py: empty name 'verified', 0001-01-01 accepted. e03_sweeps.py: rejected account holds 150,000 GC and 2 SC.
- **Counterarguments:** None.
- **Additional testing:** test_v1 041_042 and 009: empty name verified; the sanctions-rejected account holds 150,000 GC.
- **Outcome:** AGREED: LOW
- **Remaining uncertainty:** None.
- **Recommended disposition (agents):** Validate name and age range; credit only after KYC passes.

#### F48: EV3-048: Search text unescaped (self-inflicted only)

- **Evaluator:** LOW, read only
- **Tester:** LOW; executed in a browser
- **Evidence (author's text):** Read in source, not run in a browser. Headers captured in e08_live.py; 413 responses lack them.
- **Counterarguments:** Tester: any future feature that fills the box from a link would make it HIGH
- **Additional testing:** ui4.js
- **Outcome:** AGREED: LOW
- **Remaining uncertainty:** As stated by the Tester
- **Recommended disposition (agents):** Escape the search text; move scripts to files and use nonces; consider HttpOnly cookies.

#### F49: EV3-049: Grand jackpot share depends on stake

- **Evaluator:** INFORMATIONAL, not changed in the debate
- **Tester:** CONFIRMED, INFORMATIONAL (validation)
- **Evidence (author's text):** e14_grand.py: at the 5,000.00 seed the Grand adds 2.86 points of return at a 10.00 stake, 0.29 at 100.00 and 0.06 at 500.00. The page does say it pays in full at 10.00 or more.
- **Counterarguments:** None.
- **Additional testing:** Own exact calculation (rtp.py): 2.855 points up to 10.00, so 0.29 at 100.00 and 0.06 at 500.00.
- **Outcome:** AGREED: INFORMATIONAL
- **Remaining uncertainty:** None.
- **Recommended disposition (agents):** State return by stake in certified maths.

#### F52: EV3-052: Double-click sends two deposits or withdrawals

- **Evaluator:** LOW (R1)
- **Tester:** CONFIRMED, LOW (R2)
- **Evidence (author's text):** `ui.log`: two 100.00 deposits and two 50.00 withdrawals, all 201.
- **Counterarguments:** None
- **Additional testing:** R2 ui5.log: 201, 201 and 201, 201
- **Outcome:** AGREED: LOW
- **Remaining uncertainty:** None stated
- **Recommended disposition (agents):** one key per form, disable while pending.

#### F53: EV3-053: Payout reported on the request date

- **Evaluator:** LOW (R1)
- **Tester:** CONFIRMED, LOW (R2)
- **Evidence (author's text):** `r1_etl.log`: a withdrawal requested on 1 January and paid three days later changed the 1 January row from 0 to 50.00.
- **Counterarguments:** None
- **Additional testing:** R2 r2_etl.log
- **Outcome:** AGREED: LOW
- **Remaining uncertainty:** None stated
- **Recommended disposition (agents):** carry a paid date and report on it.

#### F56: EV3-056: No payout destination exists

- **Evaluator:** MEDIUM (R3)
- **Tester:** CONFIRMED, MEDIUM (R4)
- **Evidence (author's text):** no table holds a card, bank or account reference. The page says prizes are paid "to your verified payout account".
- **Counterarguments:** None; Tester would list it with the launch conditions as well
- **Additional testing:** R4 r4.log
- **Outcome:** AGREED: MEDIUM
- **Remaining uncertainty:** None stated
- **Recommended disposition (agents):** a verified payout method per player with change controls.

#### F59: EV3-059: Play replies expose the hidden return setting

- **Evaluator:** INFORMATIONAL (R3)
- **Tester:** CONFIRMED, INFORMATIONAL (R4)
- **Evidence (author's text):** `rtp_bp: 9600` in a normal reply. Decide on disclosure (EV3-012), then make the API match.
- **Counterarguments:** For the shooters, chance x prize in the reply also gives the return (0.96)
- **Additional testing:** R4 r4.log
- **Outcome:** AGREED: INFORMATIONAL
- **Remaining uncertainty:** None stated
- **Recommended disposition (agents):** Decide on disclosure (EV3-012), then make the API match.

### 5.4 Raised only by the Tester, accepted without revision

#### F60: TS3-010: Unconfirmed purchase shown as approved

- **Evaluator:** Agrees, MEDIUM
- **Tester:** MEDIUM
- **Evidence (author's text):** Browser run with a PSP that times out: first click 'could not confirm', second click 'Payment approved ... Added 1,500,000.00 GC and 105.00 SC'; GC change 0. Screenshot screens/false_payment_approved.png.
- **Counterarguments:** None. Page behaviour read by the Evaluator, browser run by the Tester
- **Additional testing:** R1 r1_misc.log I: 502, then 201 "pending", 0 coins
- **Outcome:** AGREED: MEDIUM
- **Remaining uncertainty:** None stated
- **Recommended disposition (agents):** Return 202/409 for non-completed replays and check r.status in the page.

#### F61: TS3-012: Regulator report overstates active players

- **Evaluator:** Agrees, MEDIUM
- **Tester:** MEDIUM
- **Evidence (author's text):** One registered player who played four games on SC is reported as active_players=4.
- **Counterarguments:** None
- **Additional testing:** R1 r1_etl.log: one player reported as 4
- **Outcome:** AGREED: MEDIUM
- **Remaining uncertainty:** None stated
- **Recommended disposition (agents):** Count distinct players from silver rounds at report grain.

#### F62: TS3-013: Sign-up bonus farming

- **Evaluator:** Agrees, MEDIUM; "follows from EV3-008; I had not quantified it"
- **Tester:** MEDIUM
- **Evidence (author's text):** 400 accounts with the same name and DOB: average 1.83-1.88 redeemable SC each, play-through 'met'.
- **Counterarguments:** None
- **Additional testing:** None by the Evaluator
- **Outcome:** AGREED: MEDIUM
- **Remaining uncertainty:** Not re-run by the Evaluator
- **Recommended disposition (agents):** Identity uniqueness before bonus; minimum redemption; play-through on bonus winnings.

#### F64: TS3-021: Wrong ledger key accepted at start

- **Evaluator:** Agrees, MEDIUM; easier to hit than stated (trailing newline)
- **Tester:** MEDIUM, maintained
- **Evidence (author's text):** One coin flip under the wrong key: 3 chains broken, still broken after the right key is restored; active seed hash no longer equals the one published in server_seeds.
- **Counterarguments:** None
- **Additional testing:** R1 r1_misc.log D. R2 r2_misc.log E: newline, space and carriage return all start and leave 2 chains broken
- **Outcome:** AGREED: MEDIUM
- **Remaining uncertainty:** None stated
- **Recommended disposition (agents):** At start-up verify the legacy_cutoff MAC and sha256(derived seed) == seed_hash; exit on mismatch.

#### F65: TS3-023: Rollback with old signed heads undetected

- **Evaluator:** Agrees, MEDIUM; **conceded** its own claim that the ledger check catches truncated tails
- **Tester:** MEDIUM
- **Evidence (author's text):** Deleted a 77.00 deposit, a staff credit and their audit rows, restored the older chain_heads, balances and audit_head: verify_chain() [], verify_audit() True, trial balance 0.
- **Counterarguments:** None
- **Additional testing:** R1 r1_misc.log C: still clean after a new audit row
- **Outcome:** AGREED: MEDIUM
- **Remaining uncertainty:** None stated
- **Recommended disposition (agents):** Send signed heads periodically to a separate append-only store and compare. PSP reconciliation would show the missing payment.

#### F66: TS3-030: Double-click credits twice

- **Evaluator:** Agrees, MEDIUM; found the player-side equivalent (EV3-052)
- **Tester:** MEDIUM
- **Evidence (author's text):** Two rapid clicks -> two 201 responses in the browser.
- **Counterarguments:** None
- **Additional testing:** R1 ui.log: 201 and 201
- **Outcome:** AGREED: MEDIUM
- **Remaining uncertainty:** None stated
- **Recommended disposition (agents):** One key per form opening; disable the button while pending.

#### F67: TS3-031: RG markers mix coins; limit hits unseen

- **Evaluator:** Agrees, MEDIUM; "I saw the GC effect in Phase 1 and failed to report it"
- **Tester:** MEDIUM
- **Evidence (author's text):** 5 SC then 500 GC -> escalation marker true; net_loss 1,301.90 is mostly GC. No payment.blocked topic after a refused purchase.
- **Counterarguments:** None
- **Additional testing:** R1 r1_etl.log (escalation True); r1_misc.log J (no payment.blocked topic)
- **Outcome:** AGREED: MEDIUM
- **Remaining uncertainty:** None stated
- **Recommended disposition (agents):** Group by currency; emit payment.blocked in purchase().

#### F68: TS3-032: False tamper alarm after an upgrade

- **Evaluator:** Agrees, LOW
- **Tester:** LOW
- **Evidence (author's text):** 4 untampered accounts flagged with a critical alert; reading each balance clears it.
- **Counterarguments:** Applies only to databases older than the balance cache; nobody has shown that one exists
- **Additional testing:** R1 r1_misc.log E: reading one account clears only that account
- **Outcome:** AGREED: LOW
- **Remaining uncertainty:** Whether such a database exists
- **Recommended disposition (agents):** Seed all balance rows at start-up.

#### F69: TS3-035: GC balance labelled SC

- **Evaluator:** Agrees, LOW, from reading; relies on the Tester's browser run
- **Tester:** LOW
- **Evidence (author's text):** True SC balance 2.00; header showed 146,032.87 SC (screens/coin_switch.png shows 149,963.68 SC). It corrects at the next balance refresh.
- **Counterarguments:** None
- **Additional testing:** None by the Evaluator
- **Outcome:** AGREED: LOW
- **Remaining uncertainty:** Not re-run by the Evaluator
- **Recommended disposition (agents):** Use r.coin to choose the balance and label.

#### F70: TS3-038: Operational security gaps (part a: MEDIUM)

- **Evaluator:** Agrees, LOW for b and d (read; /healthz seen in the disk test); part a MEDIUM
- **Tester:** LOW overall, part a MEDIUM
- **Evidence (author's text):** 429 for a correct login; audit row count unchanged; 500; healthz 200 while requests return 500; startup_problems() == [].
- **Counterarguments:** None
- **Additional testing:** r1_disk.log for /healthz
- **Outcome:** AGREED: LOW overall, part a MEDIUM
- **Remaining uncertainty:** Severity recorded per part, not per row
- **Recommended disposition (agents):** Address individually.

#### F72: TS3-040: Recorded return differs from actual

- **Evaluator:** Agrees, LOW (read)
- **Tester:** LOW
- **Evidence (author's text):** Independent enumeration, logs/rtp.log. The gap is documented as 'differs a little'.
- **Counterarguments:** None
- **Additional testing:** None by the Evaluator in the debate
- **Outcome:** AGREED: LOW
- **Remaining uncertainty:** None stated
- **Recommended disposition (agents):** Store the designed return per game and scale from it.

#### F73: TS3-041: No constraints or tamper evidence on other tables

- **Evaluator:** Agrees, LOW (read)
- **Tester:** LOW
- **Evidence (author's text):** All bad rows accepted; exclusion cleared, viewer made admin, wagering set to 1,000,000,000 with every integrity check green.
- **Counterarguments:** None
- **Additional testing:** None by the Evaluator
- **Outcome:** AGREED: LOW
- **Remaining uncertainty:** Not re-run by the Evaluator
- **Recommended disposition (agents):** Add constraints; log role and exclusion changes in the chained audit; book jackpot contributions to a liability account.

#### F74: TS3-043: Jackpot gives players an edge above a pool of about 10,318

- **Evaluator:** Agrees, INFORMATIONAL; own figure 10,315
- **Tester:** INFORMATIONAL; 10,318
- **Evidence (author's text):** Exact calculation from P(3+ orbs) = 0.0019035. Return at the seed pool: 96.96%.
- **Counterarguments:** None; contributions fund it, long-run return near 98% at a 10.00 stake (calculated)
- **Additional testing:** Evaluator calculation
- **Outcome:** AGREED: INFORMATIONAL
- **Remaining uncertainty:** None stated
- **Recommended disposition (agents):** Decide whether this is intended; model it before launch.

#### F78: TS3-047: Stale approval overwrites a newer setting

- **Evaluator:** CONFIRMED, LOW (R3)
- **Tester:** LOW (R2)
- **Evidence (author's text):** play-through 1 -> 5 and 1 -> 2 requested; the second approved first. Approving the first showed "1 -> 5" while the live value was 2, and set 5. Same family as EV3-050. Fix: refuse if the current value differs from the one shown in the request. Reproduced. Confidence: high.
- **Counterarguments:** The audit row records the true old value, so it can be traced afterwards
- **Additional testing:** R3 r3.log
- **Outcome:** AGREED: LOW
- **Remaining uncertainty:** None stated
- **Recommended disposition (agents):** refuse if the current value differs from the one shown in the request.

### 5.5 Not disputed, not revised, found by both

15 findings, listed so that nothing is dropped; details are in CONSOLIDATED_FINDINGS_FOR_TECH_LEAD.md.

- F02: EV3-002 / TS3-002: Play-through can be pre-paid. HIGH, agreed.
- F05: EV3-005 / TS3-003: Restore replays seen random numbers. HIGH, agreed.
- F08: EV3-008 / TS3-006: New account bypasses exclusion and per-person limits. HIGH, agreed.
- F13: EV3-013 / TS3-007: State is self-declared. HIGH, agreed.
- F15: EV3-015 / TS3-008 / TS3-011: AML rules inert in sweepstakes mode. HIGH, agreed.
- F19: EV3-019 / TS3-016: Redemption fee read at payout. MEDIUM, agreed.
- F22: EV3-022 / TS3-017: Excluded player can double. MEDIUM, agreed.
- F23: EV3-023 / TS3-019: Winning open rounds forfeited after 24 h. MEDIUM, agreed.
- F26: EV3-026 / TS3-025: Free-entry approvals uncapped, one person. MEDIUM, agreed.
- F30: EV3-030 / TS3-026 / TS3-029: Back office blind in sweepstakes mode. MEDIUM, agreed.
- F31: EV3-031 (the Tester has it inside TS3-007): Rewards, free entry and sign-up skip geo. MEDIUM, agreed.
- F33: EV3-033 / TS3-024: Staff tools can fork the audit chain. MEDIUM, agreed.
- F35: EV3-035 / TS3-020: Win cap undisclosed; takes jackpot money. MEDIUM, agreed.
- F37: EV3-037 / TS3-027: Integrity scans block play. MEDIUM, agreed.
- F43: EV3-043 / TS3-033: Double offered, then refused. LOW, agreed.

## 6. The combined chain

**Parts:** EV3-001/002 (profitable package) + EV3-008 (no identity link) + EV3-015/051 (no AML signal) + EV3-030 (reviewer not warned) + EV3-011 (disputes cannot be recorded).

| Measure | Evaluator, R1 (`r1_chain.log`) | Tester, R2 (`chain_http.log`) |
|---|---|---|
| Method | Purchases and play through services; sign-up and approval through the API | HTTP only, staff two-factor on |
| Accounts, one identity and address, one simulated day | 20 | 20 (the 21st sign-up that hour got 429) |
| Bought | $99,990 | $99,990 |
| Paid out | $102,526 | $101,934 |
| Arbitrage gain | $2,536 | $1,944 |
| AML cases, holds, alerts | 0, 0, 0 | 0, 0, 0 |

- **Not executed by anyone:** a card dispute. The loss of about $102,526 if every card is disputed is arithmetic.
- **For CRITICAL (both record it):** remote, no insider, default settings, scales with accounts, and the only human barrier gets no warning.
- **Against:** payments are a mock today; the arbitrage alone is 2 to 5% of turnover; the large loss depends on disputed or stolen cards and on a PSP that does not exist yet.
- **Where the Evaluator does not accept the Tester's argument (R3):** same-day payout of up to $7,000 per account, no stored linking data, no dispute state and a page showing deposits of 0 are also properties of this code.
- **Reviewer's view (Tester, accepted):** the Prizes tab totals, the staked and paid figures and a name search all give clues. None is shown as a warning.
- **Additional test, R4:** with the package repriced to 100 SC and fresh accounts, 10 accounts still took almost all their card spend out the same day with no AML case. The round 4 text says $49,100 (98.2%); **its log says $48,600 (97.2%)**. Nobody else has checked this run.

**Agreed:** HIGH, an absolute launch blocker, not counted in the severity totals. No real PSP may be connected while any of EV3-001, 002, 008, 011 or 015 is open.

> **UNRESOLVED - TECH LEAD DECISION REQUIRED (wording of the CRITICAL condition)**
>
> | Side | Rate the chain CRITICAL if a real PSP is connected while... |
> |---|---|
> | Evaluator (R3) | **any one** of EV3-001, 002, 008, 011 or 015 is open |
> | Tester (R4) | **EV3-011 is open together with EV3-008 or EV3-015** |
>
> - Tester's reason: with only EV3-001 or 002 open the loss is a few percent of turnover, which is HIGH; and neither is needed for the large loss.
> - R3 presents the Evaluator's wording as "agreed by both sides". R4 says it is not. The Evaluator has not answered R4.
> - The Tester notes that both readings give the same result for the code as it stands today.

## 7. The 17 questions: where the two sides differed

| Question | Evaluator | Tester | How it closed |
|---|---|---|---|
| 4, ledger cannot be silently changed | FAIL | PARTIAL, then FAIL (validation) | Agreed FAIL: EV3-003, TS3-021, 022, 023, 044 |
| 12, failures leave no partial state | PARTIAL | FAIL, then PARTIAL (R2) | Agreed PARTIAL. The Tester stopped 12 operations at every commit boundary; eight cases leave something behind, one strands money |
| 16, a redemption cannot be processed twice | PARTIAL | PASS, then PARTIAL (validation) | Agreed PARTIAL, because of EV3-006 |

The full table is in `CONSOLIDATED_FINDINGS_FOR_TECH_LEAD.md`, section 9.

## 8. What the agents leave open

1. The CRITICAL condition above.
2. Whether EV3-016 is counted as a HIGH finding or only as a launch condition. Both call it a launch condition and both count it in the 78.
3. Round 4 has had no reply: the 22 row changes, the narrower or corrected wording of EV3-054, 055, 057 and 058, and the repriced-package run. The Tester says "nobody has checked this round's results".
4. The remaining uncertainties listed per finding above.

Inconsistencies between the documents, wrong line references, coverage gaps and legal questions are in the consolidated file.

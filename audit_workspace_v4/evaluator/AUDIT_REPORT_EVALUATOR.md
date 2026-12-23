# WINDFALL audit round 4: Evaluator report

Date: 2026-12-22. Scope: `/home/user/gluejobs/audit_workspace_v4/src/casino-demo`, checksums equal to `src.sha256` before and after the work. All tests ran on a copy in `evaluator/sandbox`, with temporary data and localhost servers only.

**Result: 27 findings: 0 CRITICAL, 1 HIGH, 10 MEDIUM, 11 LOW, 5 INFORMATIONAL.** I found no way for a player or an outsider to create money or coins, and no way to make wallet and ledger differ. The platform is not ready for real money or prizes: the simulated vendors must be replaced (EV4-027), reporting stops after a jackpot round (EV4-001), and the payout and dispute controls EV4-002 to 011 need a decision or a fix. Items 006 and 011 matter only if cash mode is launched.

This is my own work and nobody has checked it yet. A code audit is not a legal opinion.

| ID | Severity | Title |
|---|---|---|
| EV4-001 | HIGH | ETL stops after any Gold of the Titans (progressive jackpot) round: no regulator report, no nightly AML/RG output, no reconciliation |
| EV4-002 | MEDIUM | Play-through is compared as lifetime totals: earlier play pays for coins bought later |
| EV4-003 | MEDIUM | The low-play AML rule is avoided by splitting a request, or by earlier play |
| EV4-004 | MEDIUM | One admin can release a large payout alone by first closing the compliance case |
| EV4-005 | MEDIUM | Provider messages that do not fit at arrival are consumed for ever and cannot be worked on |
| EV4-006 | MEDIUM | Cash chargebacks are never booked in the ledger |
| EV4-007 | MEDIUM | Any staff member, viewers included, can keep the monitor from checking the staff log and the outside record |
| EV4-008 | MEDIUM | Staff take-backs have no cumulative limit |
| EV4-009 | MEDIUM | Production starts without a trusted source for the player's state |
| EV4-010 | MEDIUM | Nightly AML findings become a case once per player and rule, for ever |
| EV4-011 | MEDIUM | Cash withdrawals ignore 'return to source' |
| EV4-012 | LOW | A crash between the start anchor and the commit makes the next start refuse |
| EV4-013 | LOW | Closed accounts cannot collect less than 10 SC |
| EV4-014 | LOW | Free-entry coins can be credited to a self-excluded player |
| EV4-015 | LOW | Referral reward stays after the friend's purchases are refunded |
| EV4-016 | LOW | Take-back without a grant reference uses today's play-through factor |
| EV4-017 | LOW | Tax list counts per account although it is titled per person |
| EV4-018 | LOW | Regulator report says 'reconciled' while payments are missing at the provider |
| EV4-019 | LOW | Pipeline page can hide responsible-gaming alerts |
| EV4-020 | LOW | Own-data file is incomplete; deletion is a manual decision |
| EV4-021 | LOW | Upgrade of a saved return can fall below the allowed minimum |
| EV4-022 | LOW | Tests and tools give weaker assurance than they suggest |
| EV4-023 | INFORMATIONAL | Support staff read the detail and reported status of compliance cases |
| EV4-024 | INFORMATIONAL | Players are not told the return of the games |
| EV4-025 | INFORMATIONAL | Self-exclusion can be as short as one day and never permanent |
| EV4-026 | INFORMATIONAL | One process, one lock, one SQLite file |
| EV4-027 | INFORMATIONAL | Launch conditions that are known and intended for now |

## 1. Repository
| Part | Content |
|---|---|
| casino/ | 24 Python modules: FastAPI app, wallet and ledger, payments, coins, sweepstakes, games, staff, AML, disputes, privacy, monitor, anchors |
| casino/web/ | index.html (3,624 lines, player), backoffice.html (345 lines, staff) |
| etl/ | runner, common, 11 PySpark jobs |
| tools/, simulator/, tests/ | operations scripts, traffic simulation, 18 test files |

Existing suite: **664 passed** in 770 s (`out/pytest_all.txt`). `tools/e2e_audit.py`: 291/291 (two of these cannot fail, EV4-022). `tools/sweeps_pipeline_check.py`: failed once, then passed.

## 2. Architecture
One FastAPI process holds one SQLite database (WAL). A global lock serialises requests; password hashing and long checks run outside it. Each money operation is one BEGIN IMMEDIATE transaction that also writes its event to an outbox; the relay appends to JSONL files, which the Spark jobs read. The monitor reads through its own connection. A second server on the same folder is refused (executed). Limits: no failover and no horizontal scaling (EV4-026).

## 3. Gaming functionality
- 73 games per jurisdiction file. Outcomes come from HMAC-SHA256 over purpose, player, client seed and nonce with unambiguous encoding. The seed hash is published first and the seed revealed on rotation.
- I recomputed the exact return of all 47 blitz-engine slots with the repository's enumeration method: 0 differences from returns.py.
- Seven bespoke slots, 60,000 rounds each at stakes 1.00 and 10.00 (`out/rtp_sim.txt`): 13 of 14 samples lie within two standard errors of the documented range. The other, vault-breaker at 10.00, measured 90.7% with a standard error of 2.2 against a range from 95.7%; the 1.00 sample measured 98.4%. This neither confirms nor refutes the table.
- Multi-step rounds: another player's action was refused, a repeated move returned the same answer, a different move with the same number was refused.
- Return disclosure: EV4-024. Jackpot: ledger correct, report broken (EV4-001).

## 4. Sweepstakes assessment (assumption: US operator, 18+, sweepstakes model, states set by the operator)
| Topic | Observation | Class |
|---|---|---|
| No purchase necessary | Mail-in entry exists, cannot be switched off, and the store stays closed with real payments until an address is set | 5 |
| Free versus bought entry | 5 SC per card and one request a day against up to 100 SC per package; equal treatment is a legal question | 4, 5 |
| State restrictions | Self-declared unless the region header is set (EV4-009) | 1, 4 |
| Age and identity | Birth date and mock check | 3 |
| Official rules | Draft summary in the page; play-through text differs from behaviour (EV4-002) | 2, 5 |
| Prizes | Minimum, limits, review, payout account, waiting period and return to card work; EV4-013 | 2 |
| Tax list | EV4-017 | 4, 5 |

## 5. Cash gaming assessment (assumption: fictional licences JUR-A and JUR-B; off by default in production)
Deposits, limits, exclusion, wagering rule and holds work in the simulation. Not ready: chargebacks, refunds and returned payouts are not booked (EV4-006), return to source is missing (EV4-011), earlier play covers later deposits (EV4-002), returns are not shown (EV4-024). No real licence rules were available (class 3).

## 6. Monetary lifecycles
| Operation | Entry -> service | Records | Atomic / retry | Result |
|---|---|---|---|---|
| Deposit (cash) | /api/deposit -> payments.deposit | payments; clearing -> cash | pending row, provider, settle; key per player | OK |
| Authorisation, capture | one mock charge call | - | - | not separate; UNVERIFIED with a real provider |
| Purchase | /api/store/purchase -> sweeps.purchase | sweeps_purchases, coin_grants; sales, GC, SC | same; a declined key can be reused with another card | OK (executed) |
| Bonus credit | claim, amoe_review, admin_credit | claims, amoe, staff_credits | keyed; staff cap | OK; 014, 015 |
| Wager, settlement, prize | /api/play, /api/act -> games | game_rounds; bet, win, jackpot | one transaction; round key and move number | OK |
| Redemption request | /api/redeem | SC -> pending | limits inside the transaction | OK; 002, 003 |
| Approval, payment | staff review -> _pay | approved -> paying -> paid | compare-and-set; 'paying' saved before the call | OK; 004 |
| Refund | bo_refund | sweeps_reversals, compensating entries | coins held first; two people | OK for purchases |
| Chargeback | signed message | reversal, suspension, case, debt | once per event id | OK when it fits; 005, 006 |
| Failed payment | resolve_stuck | provider asked, cancelled, then returned | compare-and-set | OK (existing tests) |
| Duplicate message | receive | psp_events | 'duplicate' | OK; 005 |
| Manual adjustment | bo_credit, bo_debit | audit log, ledger | keyed; approval above the limit | 008, 016 |

## 7. Wallet and ledger
- Double entry in integer minor units; one currency per transaction; append-only triggers; keyed hash chain per account with signed heads; cached balances compared with postings.
- Two processes made 240 mixed operations with colliding keys on one database (`scripts/race.py`): trial balance 0, chains intact, no negative balance, no drift, one row per key.
- Available, bonus and pending coins are separate accounts. GC, SC and USD never mix.
- Every experiment that I checked for it ended with trial balance 0 and intact chains.
- Weak points: EV4-006, 007, 012. Somebody who controls the host, the key and the anchor file can rewrite history (documented; separate them before launch).

## 8. Security
- Another player's round could not be used. Roles: viewer refused on cases, audit, tax and free entry; viewer answers contained no name, birth date or reason. 300 badly signed provider messages all got 401 (no rate limit on that route).
- Both pages: values that a user or a setting can influence are escaped where I read them; no eval. Tokens live in browser storage and travel in a header, so classic CSRF does not apply; an XSS would expose them.
- Insider paths are the main exposure: EV4-004, 007, 008.
- Backup while running, refused restore while running, restore, forced sign-out and refusal of a plain old copy: all executed and correct (`scripts/exp6.py`).

## 9. Database integrity and reconciliation
Unique keys, status changes by compare-and-set, checks at start. Wallet and lake balances agree in the pipeline runs that finish. Provider reconciliation finds unknown, duplicate and missing movements. Gaps: EV4-001, 018 and the unmatched messages of EV4-005.

## 10. Legal and regulatory risk register
| Risk | Class | Jurisdiction / assumption | Reference |
|---|---|---|---|
| Model lawful in each state | 4, 5 | US states | EV4-027 |
| Location is self-declared | 1, 2 | US states | EV4-009 |
| AML programme, thresholds, reports | 2, 4, 5 | US or licence state | EV4-002, 003, 004, 010, 023 |
| Regulator report not produced or misleading | 1, 4 | cash licence | EV4-001, 018 |
| Rules text, 'purchases are final' | 2, 5 | US consumer law | EV4-002, 022 |
| Tax reporting and withholding | 4, 5 | US | EV4-017 |
| Privacy access and deletion | 4, 5 | US state laws | EV4-020 |
| Exclusion periods and inducements | 4 | per licence | EV4-014, 025 |
| Return disclosure, certified maths | 3, 4 | cash licence | EV4-024, 027 |

## 11. Missing functionality
Real payment, identity, sanctions and location vendors; password reset and e-mail verification; work queue for provider messages; cash refunds, chargebacks and returned payouts; automatic retention and deletion; permanent exclusion; failover; laboratory certification.

## 12. Critical defect register
No CRITICAL defect found. The HIGH defect is EV4-001.

## 13. Findings
### EV4-001 ETL stops after any Gold of the Titans (progressive jackpot) round: no regulator report, no nightly AML/RG output, no reconciliation
- **Severity:** HIGH
- **Module:** ETL / jackpot ledger
- **File path:** etl/jobs/gold_ggr.py; casino/games.py; etl/run_pipeline.py
- **Function / lines:** gold_ggr.run lines 28-32; book_jackpot lines 875-882; run_all
- **Description:** The jackpot pool is now a ledger account of its own. Every olympus-gold round moves the seed, the 1% contribution, wins and restarts between house:game_revenue and house:jackpot_pool. gold_ggr still requires SUM(game_revenue postings) to equal stakes minus payouts. The first jackpot round breaks that equality permanently (the lake keeps all history), the check is 'critical', and run_all raises straight after gold_ggr, also with strict=False (the back-office button).
- **Technical evidence:** scripts/etl_jackpot.py. Expected: same result for both games. Actual: cherry-spark-5 passes 21 rules and writes 10 gold outputs; 3 GC rounds of olympus-gold give 'GGR equals ledger game_revenue movement ... ledger=-497180 report=2850' and only gold/ggr_daily is written. Ledger itself balanced (0, no broken chain). The repository's 664 tests do not include an ETL run with a jackpot round.
- **Business impact:** All batch reporting stops from the first day on which one player plays one round of one catalogue game.
- **Financial impact:** PSP breaks and liabilities are no longer reported; no direct loss of player funds.
- **Security impact:** Batch AML findings (rapid deposits, structuring, low wagering) stop becoming cases.
- **Legal / compliance:** (1) confirmed technical failure of the reporting control; (4) reporting duties depend on the licence.
- **Reproduction:** Run scripts/etl_jackpot.py.
- **Recommended remediation:** Include jackpot_pool movements in the comparison (game_revenue + jackpot_pool = stakes - payouts), report the pool as a liability, and add a jackpot round to the end-to-end ETL test.
- **Verification status:** CONFIRMED BY EXECUTION
- **Confidence:** High

### EV4-002 Play-through is compared as lifetime totals: earlier play pays for coins bought later
- **Severity:** MEDIUM
- **Module:** Sweepstakes redemption; cash withdrawals
- **File path:** casino/sweeps.py; casino/payments.py; casino/coins.py
- **Function / lines:** SweepsService.overview 320-332; PaymentService._low_wagering 275-280
- **Description:** sc_required and sc_wagered are lifetime counters and 'met' is wagered >= required. Everything wagered beyond the requirement (recycled winnings, bonus coins) is a credit against future purchases. New Sweeps Coins can then be redeemed with no play at all, although the published rule says that Sweeps Coins must be played 1x before redemption. The cash withdrawal rule works in the same way.
- **Technical evidence:** scripts/exp1.py: required 10 SC, played 400 SC; buys p9999 (100 SC) and at once requests 100 SC: status pending_review, no case. scripts/exp7.py (cash): earlier play, then a second 500.00 deposit is withdrawn in full without a bet: status 'paid', hold_reason None, automatically.
- **Business impact:** Published rule and behaviour differ.
- **Financial impact:** p9999 costs $99.99 and returns 100 SC = $100, so card money can be cycled at no cost apart from processing fees. In sweepstakes mode production adds staff review, a 14-day wait and return to card; cash mode paid automatically in the test configuration (production defaults add the waiting period and a verified payout account there too).
- **Security impact:** Weakens a control against cash-out of stolen cards.
- **Legal / compliance:** (2) potential exposure under AML and card-scheme rules; (5) counsel to confirm the rule text.
- **Reproduction:** Run scripts/exp1.py section 2 and scripts/exp7.py section 1.
- **Recommended remediation:** Keep the outstanding requirement per grant (first in, first out), consumed only by stakes after the grant; or change the published rule and accept the risk in writing.
- **Verification status:** CONFIRMED BY EXECUTION. A lifetime rule may be the intended design; the published text says otherwise.
- **Confidence:** High on behaviour, medium on intent

### EV4-003 The low-play AML rule is avoided by splitting a request, or by earlier play
- **Severity:** MEDIUM
- **Module:** AML rules
- **File path:** casino/aml.py; casino/sweeps.py
- **Function / lines:** CoinRules.before_redemption 57-71; _redeem_request
- **Description:** The rule looks at one request at a time (amount >= low_play_min_usd, 200.00) and at lifetime SC played.
- **Technical evidence:** scripts/exp1.py section 3: 400 SC bought, 1x played. One request of 398 SC: held, case low_play_redemption. Two requests of 199 SC: both pending_review, no case.
- **Business impact:** The control works only against people who do not know the threshold.
- **Financial impact:** Up to 5 open requests of 199 SC each go to ordinary review.
- **Security impact:** Known-threshold evasion.
- **Legal / compliance:** (2) structuring is a standard AML pattern; the programme must be set by the compliance officer.
- **Reproduction:** Run scripts/exp1.py section 3.
- **Recommended remediation:** Sum the requests in the window, compare with play since the first purchase in the window.
- **Verification status:** CONFIRMED BY EXECUTION
- **Confidence:** High

### EV4-004 One admin can release a large payout alone by first closing the compliance case
- **Severity:** MEDIUM
- **Module:** Back office / payouts
- **File path:** casino/platform.py; casino/compliance.py
- **Function / lines:** _review 537-546; bo_resolve_aml_case 639-646
- **Description:** A payout above 1,000.00 past an open case needs a second admin. The same admin may close the case alone ('cleared') and then approve. For a request whose status is pending_review (case opened after the request) no second person is asked. A request that is already 'held' keeps the second-person rule, but can be rejected and requested again.
- **Technical evidence:** scripts/exp8.py: 2,500 SC request, case opened, override returns pending_approval; the same admin clears the case and approves: ('paid', 250000, 'adm1'). Control: scripts/exp1.py section 4 shows that a 'held' request still asks for a second person after clearing.
- **Business impact:** The two-person rule on compliance payouts is not a real barrier for an insider.
- **Financial impact:** Up to the daily limit of the player (3,000.00 plus 2,000.00 per VIP tier) per decision.
- **Security impact:** Insider collusion with one player needs one admin only.
- **Legal / compliance:** (1) the documented control does not hold in this path; (2) segregation of duties.
- **Reproduction:** Run scripts/exp8.py.
- **Recommended remediation:** Require that the person who cleared a case in the last N days is not the one who pays, and require two people to clear a case while a payout above the threshold is waiting.
- **Verification status:** CONFIRMED BY EXECUTION
- **Confidence:** High

### EV4-005 Provider messages that do not fit at arrival are consumed for ever and cannot be worked on
- **Severity:** MEDIUM
- **Module:** Disputes / webhooks
- **File path:** casino/disputes.py; casino/monitor.py; casino/web/backoffice.html
- **Function / lines:** DisputeService.receive 279-307, _dispute 210-250; monitor 208, 413-422
- **Description:** An unmatched message is stored under its event id, so redelivery answers 'duplicate' and is never applied. There is no screen or endpoint to read, retry or close psp_events (searched: only the monitor's counter reads the table). A dispute for the full price of a partly refunded purchase is unmatched, and so is a dispute that arrives while the purchase is pending. The player is not suspended, no case is opened, the chargeback is not booked. The warning never clears, and further messages send no notification for up to six hours.
- **Technical evidence:** scripts/exp2.py 7a: 50.00 of 99.99 refunded, dispute.opened and dispute.lost for 99.99 both 'unmatched', redelivery 'duplicate', suspended None, no case, 50 SC still redeemable. 7b: dispute while pending, then redelivered after completion: 'duplicate', no suspension. scripts/exp8.py: three unmatched messages, one notification. Control 7c: ordinary dispute opened, won and lost all correct with a balanced ledger.
- **Business impact:** Finance has to query the database by hand.
- **Financial impact:** The loss is the disputed amount plus prizes paid from its coins; the books keep showing the sale.
- **Security impact:** None beyond fraud exposure.
- **Legal / compliance:** (2) card-scheme dispute handling.
- **Reproduction:** Run scripts/exp2.py sections 7a and 7b.
- **Recommended remediation:** Return a retryable status or re-process unmatched events after each state change; cap a dispute at the unrefunded rest and still suspend and open a case; add a work queue with retry and close.
- **Verification status:** CONFIRMED BY EXECUTION
- **Confidence:** High

### EV4-006 Cash chargebacks are never booked in the ledger
- **Severity:** MEDIUM
- **Module:** Cash payments
- **File path:** casino/disputes.py
- **Function / lines:** _dispute 214-226
- **Description:** For cash deposits the code suspends the player and opens a case, returns 'unmatched' and leaves the booking to finance 'by hand'. No function books a cash chargeback: a staff debit posts to admin_adjustments, not to psp_clearing. Cash payouts returned by the bank and cash refunds have no path either.
- **Technical evidence:** scripts/exp7.py: dispute.lost on a 500.00 deposit gives 'unmatched', player suspended, no chargeback posting among the house accounts.
- **Business impact:** Cash mode cannot be reconciled after the first chargeback.
- **Financial impact:** Ledger overstates provider funds by each chargeback.
- **Security impact:** None.
- **Legal / compliance:** (3) missing evidence that cash gaming is ready; relevant only if cash mode is launched.
- **Reproduction:** Run scripts/exp7.py section 2.
- **Recommended remediation:** Implement chargeback, refund and payout return for payments as was done for purchases, or keep cash mode switched off.
- **Verification status:** CONFIRMED BY EXECUTION (dispute); returned payout and refund by reading
- **Confidence:** High

### EV4-007 Any staff member, viewers included, can keep the monitor from checking the staff log and the outside record
- **Severity:** MEDIUM
- **Module:** Monitoring
- **File path:** casino/monitor.py; casino/api.py
- **Function / lines:** chain_status 178-185; _ledger 302-311; api.py 803
- **Description:** The summary endpoint runs the hash-chain check through chain_status() and resets the shared timer. The staff-log check, the anchor comparison and the writing of a new anchor run only when that timer is older than 300 s in the monitor's own loop. A read that comes after the 300 s but before the monitor's next 60 s tick therefore cancels all three for another five minutes; polling the summary every few seconds does so nearly every time.
- **Technical evidence:** scripts/exp3.py section 5: staff log altered; with a summary read at each 5-minute mark there are no alerts over five cycles, without it the next cycle reports audit_chain. New money with the read: anchors 1 -> 1; without: 1 -> 2. The page itself polls /health and not /summary, so ordinary use only delays the checks now and then.
- **Business impact:** Tampering can go unnoticed; the anchors get old.
- **Financial impact:** A stale anchor also accepts an older database copy (loss of the latest transactions unnoticed).
- **Security impact:** The lowest role can disable a detection control.
- **Legal / compliance:** (2) record-integrity controls.
- **Reproduction:** Run scripts/exp3.py section 5.
- **Recommended remediation:** Use separate timers for the three checks, or have chain_status run the full set.
- **Verification status:** CONFIRMED BY EXECUTION at service level; endpoint mapping by reading
- **Confidence:** High

### EV4-008 Staff take-backs have no cumulative limit
- **Severity:** MEDIUM
- **Module:** Back office adjustments
- **File path:** casino/platform.py
- **Function / lines:** bo_debit 580-595
- **Description:** Credits have a 24-hour cumulative cap per person. Take-backs are checked one by one against 1,000.00, so one finance user can empty any account in steps.
- **Technical evidence:** scripts/exp1.py section 6: five debits of 1,000.00 SC by one person, no approval, balance 5,002 -> 2 SC. Control: the second credit of 600.00 needs approval.
- **Business impact:** Player disputes; visible in the audit log only afterwards.
- **Financial impact:** Whole player balances.
- **Security impact:** Insider or stolen finance session can destroy player value (audited, compensating entries, reversible by a credit).
- **Legal / compliance:** (2) segregation of duties.
- **Reproduction:** Run scripts/exp1.py section 6.
- **Recommended remediation:** Apply the cumulative cap of credits to debits as well, per staff member and per player.
- **Verification status:** CONFIRMED BY EXECUTION
- **Confidence:** High

### EV4-009 Production starts without a trusted source for the player's state
- **Severity:** MEDIUM
- **Module:** Geolocation / start-up checks
- **File path:** casino/platform.py
- **Function / lines:** Config.startup_problems 92-128
- **Description:** Blocked states are the main location control of the sweepstakes model. The state comes from the sign-up form unless CASINO_GEO_REGION_HEADER is set. The start-up check demands the country header but says nothing about the region header.
- **Technical evidence:** scripts/exp7.py last section: env=prod, country header and proxy set, mocks accepted, region header unset: problems []. The same with CASINO_SWEEPS_ONLY=0 on the fictional jurisdictions.
- **Business impact:** The operator may believe that location is verified.
- **Financial impact:** None direct.
- **Security impact:** A resident of a blocked state picks another state.
- **Legal / compliance:** (1) missing safeguard; (4) state restrictions depend on the jurisdiction.
- **Reproduction:** Run scripts/exp7.py.
- **Recommended remediation:** Refuse to start (or require an explicit override) when sweepstakes play is on and no region source is set; same for cash mode with demo jurisdictions.
- **Verification status:** CONFIRMED BY EXECUTION
- **Confidence:** High

### EV4-010 Nightly AML findings become a case once per player and rule, for ever
- **Severity:** MEDIUM
- **Module:** AML
- **File path:** casino/platform.py
- **Function / lines:** import_batch_alerts 628-637
- **Description:** Any earlier case with the same batch rule, also one cleared long ago, stops new cases.
- **Technical evidence:** scripts/exp9.py: case cleared, 60 days later the same flag: 0 new cases, 0 open. An existing repository test asserts this behaviour for the same finding, so part of it is intended.
- **Business impact:** New suspicious behaviour is only visible to somebody who reads the pipeline page.
- **Financial impact:** Payouts are not held.
- **Security impact:** None.
- **Legal / compliance:** (2) ongoing monitoring duty; the compliance officer must decide.
- **Reproduction:** Run scripts/exp9.py.
- **Recommended remediation:** Compare with the closing date of the last case and count only later behaviour, as the real-time rules do.
- **Verification status:** CONFIRMED BY EXECUTION
- **Confidence:** High

### EV4-011 Cash withdrawals ignore 'return to source'
- **Severity:** MEDIUM
- **Module:** Cash payouts
- **File path:** casino/payments.py; casino/payouts.py
- **Function / lines:** request_withdrawal 228-272
- **Description:** The setting CASINO_RETURN_TO_SOURCE only affects prize redemptions. Cash deposits keep no card reference, and withdrawals go to the bank account.
- **Technical evidence:** scripts/exp7.py: return_to_source=True, card deposit, withdrawal paid with dest_kind None (no payout account was required in this configuration). With an account required, dest_kind is 'bank' (line 267, by reading).
- **Business impact:** README statement is wrong for cash mode.
- **Financial impact:** Card money can leave to another instrument.
- **Security impact:** Stolen-card cash-out path.
- **Legal / compliance:** (2) card-scheme and AML expectations; only if cash mode is launched.
- **Reproduction:** Run scripts/exp7.py.
- **Recommended remediation:** Store the card reference of a deposit and use the same split as for prizes.
- **Verification status:** PARTLY CONFIRMED BY EXECUTION, rest by reading
- **Confidence:** Medium

### EV4-012 A crash between the start anchor and the commit makes the next start refuse
- **Severity:** LOW
- **Module:** Anchors / start-up
- **File path:** casino/platform.py
- **Function / lines:** start_session 218-230
- **Description:** The anchor is written and synced before the transaction commits. If expire_open_rounds has added postings and the process dies or the commit fails, the anchor describes rows that do not exist.
- **Technical evidence:** scripts/exp4.py: abandoned gem-mines round, simulated failure right after the anchor: next start 'Refusing to start ... older than, or different from, the state recorded'.
- **Business impact:** Outage that needs manual repair of the signed file; no documented procedure.
- **Financial impact:** None.
- **Security impact:** Encourages switching the check off.
- **Legal / compliance:** None.
- **Reproduction:** Run scripts/exp4.py.
- **Recommended remediation:** Write the ordinary start anchor after the commit; keep the present order only for a restore.
- **Verification status:** CONFIRMED BY EXECUTION with an injected failure
- **Confidence:** High

### EV4-013 Closed accounts cannot collect less than 10 SC
- **Severity:** LOW
- **Module:** Prizes
- **File path:** casino/sweeps.py
- **Function / lines:** _winding_down 688-693; _redeem_request
- **Description:** Excluded players and players of closed states are exempt from the minimum, players who closed their account are not. max_open also applies to people who leave.
- **Technical evidence:** scripts/exp3.py section 13: 5 SC, account closed, redeem: below_minimum. The page tells players to request prizes first, which such a player cannot do either.
- **Business impact:** Complaints.
- **Financial impact:** Under $10 per player.
- **Security impact:** None.
- **Legal / compliance:** (2) consumer protection.
- **Reproduction:** Run scripts/exp3.py.
- **Recommended remediation:** Treat a closed account as winding down.
- **Verification status:** CONFIRMED BY EXECUTION
- **Confidence:** High

### EV4-014 Free-entry coins can be credited to a self-excluded player
- **Severity:** LOW
- **Module:** Free entry / responsible gaming
- **File path:** casino/sweeps.py
- **Function / lines:** amoe_check 618-637
- **Description:** Suspension is checked, self-exclusion and closure are not.
- **Technical evidence:** scripts/exp1.py section 17: 180-day exclusion, card approved, +5 SC (then 10 SC, which includes the 5 SC of the preceding step).
- **Business impact:** Inducement to an excluded player; staff get no warning.
- **Financial impact:** 5 SC per card.
- **Security impact:** None.
- **Legal / compliance:** (4) depends on the exclusion rules; counsel may prefer to honour cards mailed before the exclusion.
- **Reproduction:** Run scripts/exp1.py section 17.
- **Recommended remediation:** Warn or hold until the exclusion ends.
- **Verification status:** CONFIRMED BY EXECUTION
- **Confidence:** High

### EV4-015 Referral reward stays after the friend's purchases are refunded
- **Severity:** LOW
- **Module:** Promotions
- **File path:** casino/sweeps.py; casino/disputes.py
- **Function / lines:** check_referral 578; refund path
- **Description:** Refunds and chargebacks do not reverse the 25 SC reward (nor the first-purchase task).
- **Technical evidence:** scripts/exp5.py: eleven purchases, reward 25 SC, all eleven refunded, referrer keeps 27 SC in total.
- **Business impact:** Promotion abuse.
- **Financial impact:** $25 per friend; needs refunds approved by staff or successful chargebacks.
- **Security impact:** Collusion.
- **Legal / compliance:** None.
- **Reproduction:** Run scripts/exp5.py.
- **Recommended remediation:** Take the reward back when net purchases fall below the condition, or pay it after the dispute period.
- **Verification status:** CONFIRMED BY EXECUTION
- **Confidence:** High

### EV4-016 Take-back without a grant reference uses today's play-through factor
- **Severity:** LOW
- **Module:** Coins
- **File path:** casino/coins.py
- **Function / lines:** take 117 ff.
- **Description:** After a change of playthrough_x, a staff take-back lowers the requirement by the new factor instead of the one of the coins.
- **Technical evidence:** scripts/exp3.py section 18: 100 SC bought at 1x, rule set to 3x, 50 SC taken back: requirement 100 -> 0; the remaining 50 SC are free to redeem unplayed.
- **Business impact:** Rule applied wrongly after a change.
- **Financial impact:** Small.
- **Security impact:** None.
- **Legal / compliance:** None.
- **Reproduction:** Run scripts/exp3.py.
- **Recommended remediation:** Consume grants newest first with their own factor.
- **Verification status:** CONFIRMED BY EXECUTION
- **Confidence:** High

### EV4-017 Tax list counts per account although it is titled per person
- **Severity:** LOW
- **Module:** Tax report
- **File path:** casino/privacy.py
- **Function / lines:** tax_report 108 ff.
- **Description:** Two accounts of one person (same name and birth date) are not added up.
- **Technical evidence:** scripts/exp7.py: two accounts, 400.00 each, threshold 600.00: both over_threshold False. Production refuses a second account by default, so this concerns older data and the setting switched off.
- **Business impact:** Under-reporting.
- **Financial impact:** None direct.
- **Security impact:** None.
- **Legal / compliance:** (4)(5) US information reporting thresholds: tax adviser.
- **Reproduction:** Run scripts/exp7.py.
- **Recommended remediation:** Group with identity.accounts_of.
- **Verification status:** CONFIRMED BY EXECUTION
- **Confidence:** High

### EV4-018 Regulator report says 'reconciled' while payments are missing at the provider
- **Severity:** LOW
- **Module:** ETL
- **File path:** etl/jobs/gold_regulatory_report.py
- **Function / lines:** run, line with break_type <> 'missing_at_psp'
- **Description:** Movements we booked but the provider does not list are left out of the flag, with no age limit.
- **Technical evidence:** scripts/etl_more.py: two missing_at_psp breaks (chargeback, returned payout), reconciled = True.
- **Business impact:** False comfort for whoever files the report.
- **Financial impact:** A credited deposit that the provider never settled stays 'reconciled'.
- **Security impact:** None.
- **Legal / compliance:** (4) report content.
- **Reproduction:** Run scripts/etl_more.py.
- **Recommended remediation:** Treat such breaks as open after a few days. Add the other movements to the mock settlement file.
- **Verification status:** CONFIRMED BY EXECUTION
- **Confidence:** High

### EV4-019 Pipeline page can hide responsible-gaming alerts
- **Severity:** LOW
- **Module:** Back office API
- **File path:** casino/api.py
- **Function / lines:** bo_pipeline 1017-1024
- **Description:** read() takes the first 200 rows and rg_alert is filtered afterwards; break lists are cut at 200 without a note.
- **Technical evidence:** Code: read = ... .limit(200); [r for r in read('rg_features') if r['rg_alert']].
- **Business impact:** Alerts are lost once there are more than 200 player days.
- **Financial impact:** None.
- **Security impact:** None.
- **Legal / compliance:** (2) responsible gaming.
- **Reproduction:** Create more than 200 rg_features rows with the alert after row 200.
- **Recommended remediation:** Filter first, then limit, and show the total.
- **Verification status:** CONFIRMED BY READING, NOT EXECUTED
- **Confidence:** High

### EV4-020 Own-data file is incomplete; deletion is a manual decision
- **Severity:** LOW
- **Module:** Privacy
- **File path:** casino/privacy.py
- **Function / lines:** export 86-105
- **Description:** The file lacks the US state, referral data, free-entry requests, reward claims, declined payment attempts and privacy requests. Deletion only records the request (documented).
- **Technical evidence:** scripts/exp5.py: keys profile, terms, ledger, rounds, purchases, redemptions, payments, payout_account. Missing items by reading.
- **Business impact:** Incomplete answers to access requests.
- **Financial impact:** None.
- **Security impact:** None.
- **Legal / compliance:** (4)(5) state privacy laws.
- **Reproduction:** GET /api/my-data.
- **Recommended remediation:** Add the missing tables; define a retention schedule.
- **Verification status:** PARTLY CONFIRMED BY EXECUTION, rest by reading
- **Confidence:** Medium

### EV4-021 Upgrade of a saved return can fall below the allowed minimum
- **Severity:** LOW
- **Module:** Games
- **File path:** casino/games.py
- **Function / lines:** _migrate 349-356
- **Description:** The one-time conversion multiplies a saved setting by designed/9600 without a limit: 7500 on blue-dragon becomes 7352, under the 75% minimum. The payout itself does not change.
- **Technical evidence:** Calculation from the code: 7500 x 9410 / 9600 = 7351.6.
- **Business impact:** The page refuses to save the shown value again.
- **Financial impact:** None.
- **Security impact:** None.
- **Legal / compliance:** (4) a minimum return may be a licence term.
- **Reproduction:** Upgrade a database with a 75% setting.
- **Recommended remediation:** Clamp or flag for staff.
- **Verification status:** CONFIRMED BY READING, NOT EXECUTED
- **Confidence:** Medium

### EV4-022 Tests and tools give weaker assurance than they suggest
- **Severity:** LOW
- **Module:** Tests / docs
- **File path:** tools/e2e_audit.py; tools/sweeps_pipeline_check.py; GUIDE.md; README.md
- **Function / lines:** e2e_audit.py 202, 238
- **Description:** Two e2e checks end in 'or True' and cannot fail. sweeps_pipeline_check.py depends on random player ids and fails when the player loses too much. GUIDE.md says both 'back it up by copying' and 'do not copy casino.db by hand'. README still speaks of 100 tests and nine games. The checkout says 'Purchases are final' while refunds exist.
- **Technical evidence:** grep for 'or True'; first run of sweeps_pipeline_check.py ended with KeyError 'status', a second run printed PASS.
- **Business impact:** False alarms and false comfort.
- **Financial impact:** None.
- **Security impact:** None.
- **Legal / compliance:** Purchase wording: (5) counsel.
- **Reproduction:** Run the tool several times.
- **Recommended remediation:** Remove 'or True', fix the seed, correct the texts.
- **Verification status:** CONFIRMED BY EXECUTION / READING; cause of the flaky run INFERRED
- **Confidence:** Medium

### EV4-023 Support staff read the detail and reported status of compliance cases
- **Severity:** INFORMATIONAL
- **Module:** Roles
- **File path:** casino/platform.py; backoffice.html
- **Function / lines:** player profile; viewer_profile 756
- **Description:** Support sees rule, detail and status, including 'reported'. Viewers see only a count per player.
- **Technical evidence:** scripts/exp5.py: support response contains the case detail; viewer response contains only open_aml_case_count.
- **Business impact:** More people than needed know about reports.
- **Financial impact:** None.
- **Security impact:** Tipping-off risk.
- **Legal / compliance:** (5) confidentiality of suspicious-activity reports.
- **Reproduction:** Run scripts/exp5.py.
- **Recommended remediation:** Limit reported status and details to finance and admin.
- **Verification status:** CONFIRMED BY EXECUTION
- **Confidence:** High

### EV4-024 Players are not told the return of the games
- **Severity:** INFORMATIONAL
- **Module:** Player information
- **File path:** casino/web/index.html; GUIDE.md
- **Function / lines:** stage headers; RTP tab text
- **Description:** The back office states 'Players are not shown these figures'. Only 'Provably fair' is shown, and the operator can lower slots to 75%.
- **Technical evidence:** backoffice.html RTP tab, GUIDE.md section 4.
- **Business impact:** Trust.
- **Financial impact:** None.
- **Security impact:** None.
- **Legal / compliance:** (4) many cash-gaming licences require disclosure; (5) consumer-protection view for sweepstakes.
- **Reproduction:** Open any game.
- **Recommended remediation:** Show the current return in the game information.
- **Verification status:** CONFIRMED BY READING
- **Confidence:** High

### EV4-025 Self-exclusion can be as short as one day and never permanent
- **Severity:** INFORMATIONAL
- **Module:** Responsible gaming
- **File path:** casino/api.py; casino/compliance.py
- **Function / lines:** ExclusionIn; _exclude_account
- **Description:** Accepted range is 1 to 3650 days.
- **Technical evidence:** scripts/exp5.py: 1 -> 200, 0 and 36500 -> 422.
- **Business impact:** None.
- **Financial impact:** None.
- **Security impact:** None.
- **Legal / compliance:** (4) minimum periods are set by the jurisdiction.
- **Reproduction:** POST /api/self-exclusion.
- **Recommended remediation:** Make the periods a jurisdiction setting; offer a permanent option.
- **Verification status:** CONFIRMED BY EXECUTION
- **Confidence:** High

### EV4-026 One process, one lock, one SQLite file
- **Severity:** INFORMATIONAL
- **Module:** Architecture
- **File path:** casino/api.py; casino/infra.py
- **Function / lines:** request middleware
- **Description:** Requests are serialised by one lock; the pipeline and a large own-data export hold it (the page warns about the pipeline). There is no failover. Ledger key and anchors lie next to the database by default (documented).
- **Technical evidence:** A second server process on the same folder was refused (scripts/exp6.py).
- **Business impact:** Limits growth and availability.
- **Financial impact:** None.
- **Security impact:** Whoever controls the host can rewrite database, key and anchors.
- **Legal / compliance:** (2) recordkeeping and continuity.
- **Reproduction:** Start two servers.
- **Recommended remediation:** Planned move to a server database; keep key and anchors on another system before launch.
- **Verification status:** CONFIRMED BY EXECUTION / READING
- **Confidence:** High

### EV4-027 Launch conditions that are known and intended for now
- **Severity:** INFORMATIONAL
- **Module:** Integrations
- **File path:** casino/payments.py; casino/compliance.py; config/jurisdictions.json
- **Function / lines:** MockPSP, KYC, geo
- **Description:** Payment provider, identity check, sanctions list and location are simulated; jurisdictions are examples; rules text, blocked states and mailing address are drafts; no password reset or e-mail check; game maths not certified by a laboratory.
- **Technical evidence:** GUIDE.md section 5, README, code.
- **Business impact:** No launch with real money or prizes before these are replaced.
- **Financial impact:** -
- **Security impact:** -
- **Legal / compliance:** (3) missing evidence; (5) counsel.
- **Reproduction:** -
- **Recommended remediation:** Replace each and repeat the payment, identity and location tests against the real sandbox of the vendor.
- **Verification status:** CONFIRMED BY READING
- **Confidence:** High

## 14. The 17 questions
| # | Question | Answer | Evidence |
|---|---|---|---|
| 1 | Unique id per transaction | PASS | txn_id and unique idempotency key; race.py |
| 2 | Idempotent operations | PASS | race.py, exp5.py; existing key tests |
| 3 | Traceable wallet mutations | PASS | postings only through wallet.post; no drift |
| 4 | No silent change of the ledger | PARTIAL | triggers, chains and anchors work, but EV4-007 can hold back the anchor and staff-log checks; host control defeats all |
| 5 | Reversals are compensating entries | PARTIAL | purchases yes (exp2 7c); cash chargebacks not booked (EV4-006) |
| 6 | Concurrency safe | PASS | race.py, two processes |
| 7 | Decimal-safe | PASS | integers in minor units; strict request types |
| 8 | Promotional separate from redeemable | PARTIAL | sc_locked is separate; play-through carries over (EV4-002) |
| 9 | Cash separate from non-cash | PASS | accounts per coin; single currency per transaction |
| 10 | Pending not available | PASS | sc_pending and pending withdrawal accounts |
| 11 | Provider records reconcilable | PARTIAL | works until a jackpot round (EV4-001); 005, 006, 018 |
| 12 | No partial state after failure | PASS | one transaction per step, stuck-payment resolution; edge case EV4-012 |
| 13 | Messages authenticated and replay-safe | PASS | HMAC, time window, event id; losing unmatched ones is EV4-005 |
| 14 | Adjustments authorised and auditable | PARTIAL | audited; EV4-004, 008 |
| 15 | Outcomes cannot create credits | PASS | server-side outcomes, win cap, settlement in one transaction |
| 16 | Redemption not processed twice | PASS | compare-and-set, provider key; existing race tests |
| 17 | Complete audit trail | PARTIAL | staff actions and money yes; staff views of player data are not logged (by reading); EV4-007 |

## 15. Verified strengths
Executed by me: concurrent ledger use, dispute opened/won/lost and payout returned, single-server lock, backup and restore, refusal of an old copy, replay protection of moves, role separation for viewers, credit cap, exact returns of 47 slots. Covered by the existing suite, which I ran but did not write: approvals signing and expiry, login limits, two-factor sign-in, return to card, refunds.

## 16. Coverage log
| Files | Read | Method |
|---|---|---|
| casino/*.py (24 modules, with slots.py and table_games.py) | all | read in full, parts executed |
| etl/ (common, runner, 11 jobs), config, launchers, requirements, README | all; the 73 game lists were only counted | read; pipeline executed 4 times with own data |
| GUIDE.md, backoffice.html, simulator/simulate.py | all | read |
| tools: backup_db, create_staff, verify_round, stress_test, lag_probe, sweeps_pipeline_check | all | read; backup_db and sweeps_pipeline_check executed |
| tools/e2e_audit.py | about 1-500 of 535 (long lines cut) | read, executed |
| tools/browser_* (7 files) | first 60 lines of browser_smoke.py | **not read otherwise, not executed** |
| tests/ (18 files, about 6,100 lines) | all test names; bodies of test_preproduction_payments (nearly all) and test_preproduction_reports, parts of six others | **most bodies not read**; whole suite executed |
| index.html | lines 1335-1645, 2530-2580, 2885-3090, 3225-3624 (long lines cut at 330-1,500 characters) and every innerHTML line (cut at 260) | read |
| index.html | **not read: 1-1334 (style and markup), 1646-2529, 2581-2884, 3091-3224** except the innerHTML lines | - |

## 17. Limitations
- No browser was run: button locks, page retry and layout were judged by reading only.
- Payment, identity and location were tested against the simulation only.
- Some service tests set database fields directly to reach a state (for example a pending purchase); each script shows where.
- My context was compacted once during the work; early reading notes come from my own summary.
- I did not see the Tester's folder or earlier audit material. The project notes ask to read files from an earlier audit after a compaction; following the brief, I did not.
- No load test beyond two processes, no mutation test, no long-run test, no Windows run of the launchers.

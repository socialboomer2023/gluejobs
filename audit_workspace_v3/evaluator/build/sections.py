HEAD="""# WINDFALL: independent evaluation for production readiness (Evaluator)

Date: 2026-12-22. Subject: `/home/user/gluejobs/audit_workspace_v3/src/casino-demo` (read-only). All experiments ran on the Evaluator's sandbox copy, with temporary data and localhost servers.
Paths below are relative to the source root. Script and log names refer to `evaluator/experiments/` and `evaluator/evidence/`.

## 1. Conclusion

**Not ready for real money or real prizes.** I found no CRITICAL defect, {H} HIGH, {M} MEDIUM, {L} LOW and {I} INFORMATIONAL.

The basic wallet mechanics are sound: double entry, atomic bet and win, no overdraft, one winner per payout decision. The blocking problems are around it:

1. **The economics lose money by default.** The $99.99 package can be cashed out for more than it cost (EV3-001), and play-through can be pre-paid (EV3-002).
2. **The tamper evidence can be defeated without the key**, for the ledger and the staff audit log (EV3-003, EV3-004).
3. **Recovery is unsafe.** Restoring a backup makes games predictable (EV3-005) and corrupts the data lake (EV3-029).
4. **Payouts can be paid twice** when the payment provider is slow, because the added waiting period does not apply on the default path (EV3-006).
5. **Compliance controls are missing or point the wrong way**: exclusion is bypassed by a new account and traps funds, AML rules are inert for sweepstakes, AML holds are shown to the customer, state blocking is self-declared, and free entry has no address (EV3-007 to 009, 013 to 015).
6. **One account can stall the whole site** (EV3-010), and chargebacks and refunds do not exist (EV3-011).

Why nothing is CRITICAL: the ledger forgery needs write access to the database file, the replay needs a restore, and the package loss is a few percent per purchase. Combining EV3-001, 008, 011 and 015 could still be costly at scale, so a reviewer may reasonably grade that combination higher.

**Not a legal opinion.** Legal points are classified in section 11; none is a finding that the platform is legal or illegal.
"""
ARCH="""## 2. Repository and architecture

| Part | What it is | Size read |
|---|---|---|
| `casino/` | FastAPI app, one process, SQLite (WAL), one global asyncio lock | 18 files, 6,170 lines of Python |
| `casino/web/` | Player page and staff page, inline script and style | 3,773 lines |
| `etl/` | 11 PySpark jobs over JSONL event files | 740 lines |
| `simulator/`, `tools/`, `tests/` | Traffic simulator, operator tools, 368 passing tests | 5,215 lines |

**Good structure:** clear services, one ledger writer (`Wallet.post`), one RNG derivation module, one place that moves stakes and wins, outbox events in the same transaction as the money.

**Limits:**
- One process and one lock by design. A slow request stops everyone (EV3-010, EV3-037). The writer lock is honest about this, and it works.
- SQLite with ad-hoc `ALTER TABLE` upgrades; no schema version, no downgrade path, no restore procedure. `payments`, `game_rounds`, `sweeps_*` have no foreign keys and no CHECK constraints on status or amount.
- `settings()` deep-copies and decodes every setting on each call; `/api/config` calls it six times.
- Configuration comes from environment variables with a good fail-closed default (`prod`). The start-up check misses two dangerous states (EV3-014, EV3-025).
- `run_trial.bat` runs `prod` with staff two-factor off and mocks on. It says so in a comment; it must not become the production launcher.

## 3. Gaming functionality

- 73 games. All outcomes are decided on the server; hidden cards and mines are not sent to the browser while a round is open (checked for mines and blackjack).
- RNG: HMAC-SHA256 over a length-prefixed message; per-player entropy; nonce per player and seed. I found no message collision and no way to preview a round, except after a restore (EV3-005). Rounds are verifiable after a seed is revealed. Seeds are only revealed by a manual staff rotation, so verification depends on staff.
- The operator holds the seed key and could predict outcomes. That is inherent in this design; it needs key custody controls and a test-lab review.
- Returns: exact calculation for the 47 blitz and fruit slots gives 94.10% to 97.47%. Simulation of the bespoke engines is below. None of the games checked exceeded 100%. Gold of the Titans depends on stake (EV3-049); the figure below is for 100.00.

{RTP}

- Rule problems: EV3-012 (paytable), EV3-023 (forfeits), EV3-035 (cap and jackpot), EV3-043 (double), EV3-045 (stated returns).
"""
SWEEP="""## 4. Sweepstakes assessment

| Topic | State | Reference |
|---|---|---|
| Onboarding | Name, birth date, self-declared state, username, password. No email, phone or address | EV3-008, 036 |
| Identity, age | Mock; anyone passes. Server enforces 18 on the typed date | EV3-016 |
| Location | Country header optional; state never checked; rewards and free entry skip it | EV3-013, 031 |
| Coins | GC, redeemable SC, locked bonus SC and pending SC are separate ledger accounts; SC is not sold on its own | Verified |
| Promotional value | Locked bonus returns to the locked bucket; only winnings become redeemable | Verified in code and tests |
| Play-through | Enforced, but as a lifetime counter | EV3-002 |
| Package value | Positive expected value for the buyer | EV3-001 |
| Free entry | Works mechanically; placeholder address, review-date expiry, single approver | EV3-014, 026, 032 |
| Redemption | Request, review, payout with compare-and-set; limits by tier; blocked for excluded players | EV3-006, 007, 017, 019 |
| Fraud | No device, address or identity linking | EV3-008 |
| Rules page | Plain-language draft, says counsel must replace it; omits RTP, max win, round expiry, sponsor details | EV3-012, 023, 035 |

## 5. Cash gaming assessment

| Topic | State | Reference |
|---|---|---|
| Availability | Off by default in `prod` (`CASINO_SWEEPS_ONLY=1`) | Verified in code |
| Deposits | Daily limit including pending deposits; limit cuts are instant, rises wait 24 or 72 h | Verified by tests and code |
| Card data | API takes no token for cash deposits; `tok_visa` is hard-coded | EV3-016 |
| Withdrawals | Held for AML case, low wagering or suspension; otherwise paid at once with no ceiling | EV3-034 |
| Wagering rule | 1x of deposits plus staff credits; hedged roulette satisfies it | EV3-034 |
| Self-exclusion | Blocks play and deposits, still allows withdrawal (correct) | EV3-022 for doubling |
| Responsible gaming | Deposit limit and exclusion only | EV3-036 |
| Licence rules | Fictional jurisdictions; tax rates and limits are placeholders | EV3-016 |
"""
LIFE="""## 6. Monetary lifecycles

| Step | Entry point | Service and rows | Ledger legs | Atomic | Retry safe | Gap |
|---|---|---|---|---|---|---|
| Deposit | POST /api/deposit | PaymentService.deposit; `payments` pending, completed | psp_clearing -, player cash + | Intent, then PSP, then one transaction | Yes per key; mismatch ignored | EV3-018 |
| Authorization and capture | none (single charge) | MockPSP.charge | none | n/a | Merchant ref | No separate auth or capture |
| Coin purchase | POST /api/store/purchase | `sweeps_purchases` | psp_clearing -, sales + (USD); issuance -, player + (GC, SC) | Yes | Yes per key | EV3-001, 018 |
| Bonus credit | signup, claims, referral | `sweeps_claims` primary key | issuance -, player sc / sc_locked / gc + | Yes | Yes | EV3-008, 027 |
| Free entry | staff review | `sweeps_amoe` | sc_issuance -, player sc + | Yes | Yes (key per request) | EV3-026, 032 |
| Wager | POST /api/play, /api/act | `game_rounds`, `open_rounds` | player -, game_revenue + | Bet, win, round, event together | Key optional; none for actions | EV3-044 |
| Settlement, prize | same | same | game_revenue -, player + | Yes | `win:` key | EV3-023, 035 |
| Withdrawal request | POST /api/withdraw | `payments` held or approved | cash -, pending + | Yes | Yes per key | EV3-018 |
| Redemption request | POST /api/redeem | `sweeps_redemptions` | sc -, sc_pending + | Yes, checks inside | Yes per key | EV3-002, 007 |
| Approval | staff review | compare-and-set | none | Yes | One winner | EV3-017, 020 |
| Payment execution | _payout, _pay | status paying, paid | pending -, clearing + (SC: sc_redeemed +; USD: prize_payouts -, clearing +) | PSP outside, booking atomic | Same ledger keys | EV3-006, 017, 019 |
| Failed payment | exception path | pending / paying kept; `payment_attempts` | none | Yes | Resolver | EV3-006 |
| Reversal | reject or resolver | rejected, failed | pending -, balance + | Yes | Key per payment | none |
| Refund | not implemented | - | - | - | - | EV3-011 |
| Chargeback | not implemented | - | - | - | - | EV3-011 |
| Duplicate webhook | no webhooks | - | - | - | - | EV3-011 |
| Manual adjustment | POST /api/backoffice/credit | `staff_credits`, `approvals`, `audit_log` | admin_adjustments or issuance -, player + | Yes | Key required | Credits only; no debit exists |

There is no way to correct a wrong credit: `admin_credit` accepts only positive amounts, and no debit function exists.

## 7. Wallet and ledger audit

**Model:** integers in minor units; each transaction's legs sum to zero; balances cached and checked against postings; per-account hash chain keyed with a secret outside the database; signed chain heads; append-only triggers.

| Question | Result |
|---|---|
| Can wallet and ledger diverge? | Not through the application in my tests. Direct edits to the cached balance are detected. Every balance matched its postings after two processes ran 300 bets at the same account with the lock overridden (e13_twoproc.py) |
| Overdraft under concurrency? | No. Lowest running balance was 0 in that test |
| Can anyone create value? | Player: only through priced value (EV3-001) or replay after a restore (EV3-005). Staff: finance up to 1,000 a day alone, uncapped through free entry (EV3-026), two admins without a ceiling through VIP settings (EV3-027). Database writer: yes, undetected after restart (EV3-003) |
| Can anyone destroy value? | Approved-but-unpaid rows freeze it (EV3-017); jackpot difference vanishes (EV3-035) |
| Promo vs redeemable | Separate accounts; the play-through link is weak (EV3-002) |
| Cash vs non-cash | Separate currencies; cross-currency posting refused |
| Pending vs available | Separate accounts; pending cannot be wagered |
| Rounding | Payouts floored to whole units; minimum stake 1.00 keeps the effect small |
| Redemption liability | `sc_liability` = redeemable + pending; correct in the Prizes tab, absent from the Money tab (EV3-030) |
| Ordering, gaps | Sequence per account, unique, gap detected by the chain |
| Metadata cover | Date and jurisdiction not covered (EV3-038) |
"""
SEC="""## 8. Security

| Area | Result |
|---|---|
| Staff authorization | 17 routes x 6 callers (none, player, four roles): every result matched the documented roles (e04_api.py) |
| Player isolation | Another player's round could not be acted on; ids come from the token |
| SQL injection | Parameterised throughout; f-strings only build placeholders or fixed column names |
| XSS | User text is escaped on both pages; staff inline handlers use JSON plus attribute escaping. One unescaped field, the lobby search box, affects only the person typing (EV3-048) |
| CSRF | Bearer tokens in a header, no cookies |
| SSRF | Only the operator-set alert URL |
| Passwords and sessions | PBKDF2 600k, token hashes stored, sessions expire; no breach or strength check beyond length |
| Staff two-factor | TOTP matches the RFC vectors in the test suite; codes work once; lockout side effects in EV3-025 |
| Secrets | Ledger key file 0600 beside the database by default, so a copy of the folder holds both. Set `CASINO_LEDGER_KEY` |
| Fuzzing | 416 odd game-option requests gave no 500; malformed Unicode did (EV3-041) |
| Denial of service | EV3-010, 024, 037 |
| Webhooks | None exist (EV3-011) |

## 9. Database integrity

- Triggers block UPDATE and DELETE on postings, transactions, audit log and approvals (existing tests pass). They stop accidents, not someone who can run DDL.
- `payments`, `sweeps_*`, `aml_cases`, `players`, `game_rounds`, `staff_credits` can be edited freely and are not hashed. A changed payment status or game result is not detected.
- Backup uses SQLite's online API and checks integrity. There is no restore tool or drill, and restoring has side effects (EV3-005, EV3-029).

## 10. Reconciliation

- PSP file against payments finds missing, unknown, duplicate, wrong amount, currency and direction. Sweepstakes purchases and redemptions are included, despite README L335.
- It runs only when an admin presses a button, pausing play. Nothing is scheduled.
- A serious break stops the run before the regulatory report (EV3-028).
- It compares the event lake, not the ledger account `psp_clearing`, with the PSP. Events come from the same transaction, so they agree unless the lake is damaged.
- PSP fees and net settlement are not modelled.
"""
LEGAL="""## 11. Legal and regulatory risk register

Assumptions: a US operator offering the sweepstakes model to US residents; cash mode offered only under a licence. Categories: 1 confirmed technical noncompliance with the platform's own rules, 2 potential legal exposure, 3 missing evidence, 4 jurisdiction-dependent question, 5 matter for qualified counsel.

| Topic | Observation | Category | Finding |
|---|---|---|---|
| Play-through rule in the published rules | Not enforced per grant | 1, 2 | EV3-002 |
| Exclusion promise | Defeated by a new account | 1, 4 | EV3-008 |
| Displayed paytable | Differs from pays when the setting is lowered | 1, 2, 5 | EV3-012 |
| No purchase necessary | Placeholder address; free entry slower and can expire in the operator's queue | 2, 5 | EV3-014, 032 |
| Value of SC in packages | SC worth more than the price may weaken the claim that players buy GC | 2, 5 | EV3-001 |
| State restrictions | Self-declared; the list needs legal review; state age rules may exceed 18 | 2, 4, 5 | EV3-013 |
| Official rules | Draft; sponsor, odds, tax and dispute terms absent; consent not recorded | 3, 5 | EV3-036 |
| AML programme | Not effective for sweepstakes; whether duties apply is open | 2, 4, 5 | EV3-015, 021 |
| Tipping off | Customer sees AML hold and staff notes | 2, 5 | EV3-009 |
| Sanctions, KYC, age | Mock | 3 | EV3-016 |
| Customer funds | Excluded or blocked players cannot redeem | 2, 4, 5 | EV3-007 |
| Consumer refunds, card rules | No refund or dispute process | 2, 5 | EV3-011 |
| Tax reporting on prizes | None | 3, 4, 5 | EV3-036 |
| Privacy | No retention, export or deletion; rejected minors' details are kept in cash mode | 3, 4, 5 | EV3-036, 042 |
| Gaming approval | RNG and maths not certified (stated in README) | 3, 4 | EV3-016 |
| Marketing | 'Provably fair' is shown while return settings are hidden and adjustable | 2, 5 | EV3-012 |
| Records | Tamper evidence can be defeated | 3 | EV3-003, 004 |

## 12. Missing functionality

PSP webhooks, refunds, chargebacks; debit adjustments; real PSP, KYC, sanctions and geolocation; identity matching; state location; loss, time and wager limits, reality checks; tax forms; email or phone, password reset, player two-factor; consent records; privacy requests and retention; AML case queue, escalation and stuck-payment screen; scheduled reconciliation; restore procedure and drill; schema versioning; CI for browser and stress tools; coin expiry (README says not built).
"""
Q=[("Unique id per monetary transaction","PASS","UUID transaction ids and unique idempotency keys (`transactions` schema); payment, purchase and redemption ids are UUIDs"),
("Idempotent operations","PARTIAL","True replays are safe; a mismatched reuse is silently accepted (EV3-018), round actions have no key (EV3-044)"),
("Wallet mutations traceable","PASS","Every balance change comes from postings with type and reference; balances equalled postings in all runs. Jackpot pools sit outside the ledger (EV3-035)"),
("Ledger cannot be silently modified or deleted","FAIL","Forged without the key and accepted after a restart (EV3-003)"),
("Reversals are compensating entries","PARTIAL","Yes for withdrawals and redemptions; none exist for deposits, purchases or wrong credits (EV3-011)"),
("Concurrency cannot create inconsistent balances","PASS","Writer lock refused a second server; two processes with the lock overridden stayed consistent (e13_twoproc.py). Audit log is the exception (EV3-033)"),
("Decimal-safe values","PASS","Integer amounts, strict input types, exact scaling. Slot sums use floats and are floored with a tolerance; no error seen"),
("Promo separated from redeemable","PARTIAL","Separate accounts, but play-through is pooled over a lifetime (EV3-002)"),
("Cash separated from non-cash","PASS","Separate accounts and currencies; mixing refused. Dashboard totals do mix them (EV3-030)"),
("Pending not treated as available","PASS","Pending funds are in separate accounts and cannot be wagered"),
("PSP records reconcilable","PARTIAL","Good break detection; manual run, blocks the report, no refunds or chargebacks (EV3-011, 028)"),
("Failures leave no partial state","PARTIAL","Bets and sign-up roll back fully; an interrupted approval strands funds (EV3-017)"),
("Webhooks authenticated and replay-safe","FAIL","No webhooks exist, so asynchronous results cannot be received (EV3-011)"),
("Admin adjustments authorized and auditable","PARTIAL","Roles, caps and approvals work; free entry escapes them (EV3-026) and the log can be rewritten (EV3-004)"),
("Game outcomes cannot create unauthorized credits","PARTIAL","No path found in normal running; predictable after a restore (EV3-005)"),
("A redemption cannot be processed twice","PARTIAL","Two approvals cannot both win; the resolver can refund while the PSP pays (EV3-006)"),
("Complete audit trail","PARTIAL","Broad coverage; erasable (EV3-004), can be forked by tools (EV3-033), player ledger hidden from staff in sweepstakes mode (EV3-030)")]
STR="""## 16. Strengths I verified

- 368 of 368 existing tests passed in my sandbox (12 min 26 s), including the Spark end-to-end tests.
- Bet, win, round record and event commit together; an overdraft was never possible in my runs.
- Only one of several competing payout decisions succeeds, even across database connections.
- A second server on the same data folder is refused.
- All 17 staff routes I called enforced the right role.
- Self-exclusion can only be extended; limit rises wait out the cooling-off period.
- `prod` is the default and refuses to start until each mock is acknowledged.
- Declined payments are kept as records; card numbers never reach the server.
- The ledger check catches edited amounts, truncated tails, forged heads and drifted balances. The gap is the missing-metadata case.
- No SQL injection, stored XSS or cross-player access found.

## 17. Coverage log

| Files | Lines read | Method |
|---|---|---|
| casino/*.py (all 18 files) | All | Read in full; executed |
| config/jurisdictions.json | All | Read; executed |
| etl/common.py, run_pipeline.py, all 11 jobs | All | Read; pipeline run on 6 data sets |
| simulator/simulate.py | All | Read; run through the test suite |
| casino/web/backoffice.html | 1-5 and 30-279 | Read. **Not read: 6-29 (CSS)** |
| casino/web/index.html | 822-1025, 1220-1762, 2070-3494 | Read; some long lines cut at 600 to 2,500 characters |
| casino/web/index.html, **not read** | 1-821 (CSS), 1026-1219 (sound), 1763-2069 (slot art and theme definitions) | Searched for money, escaping and API calls only |
| tests/test_audit_fixes, test_security_ops, test_sweeps, test_recon, test_end_to_end, test_ui_flow, test_slot_rtp_exact, test_more_games, test_video_slots, conftest, wallet, games, compliance | All lines | Read; long lines cut at 150 to 230 characters; all executed |
| tools/create_staff, backup_db, verify_round, sweeps_pipeline_check, stress_test, lag_probe | All | Read; create_staff executed |
| tools/e2e_audit.py | All; long lines cut at 110 to 260 characters | Read; **not run** |
| tools/browser_*.py | All of checkout, redeem, scratch, fruit, sweeps, smoke; long lines cut | Read; **not run** |
| Launchers, Makefile, requirements, .gitignore | All | Read; **Windows .bat files not run** |
| README.md, GUIDE.md | All | Read |

## 18. Limitations

- No browser was driven. UI findings come from reading the page and calling the API.
- The PSP is a mock. EV3-006 shows how our code reacts to simulated PSP behaviour; a real provider may differ.
- Crashes were simulated by raising an exception at the chosen point, not by killing the process.
- Latency was measured on a 4-core machine shared with other work. The ratio matters more than the absolute figures.
- Returns for the bespoke games are simulations with sampling error, using a standard pseudo-random generator in place of the HMAC stream. The RNG was not put through a statistical test suite. The exact slot returns come from the project's own test calculator, cross-checked by my simulation. I did not simulate blackjack, video poker, mines or hi-lo returns.
- Dependencies were not checked against vulnerability databases. Windows behaviour, TLS, proxy and cloud deployment were not tested.
- Some rows were seeded directly in the database or ledger to reach a state quickly (stated in the finding).
- Severity is my judgement. I did not see the Tester's work, earlier audits or git history. Comments in the code naming earlier findings were treated as claims.
"""

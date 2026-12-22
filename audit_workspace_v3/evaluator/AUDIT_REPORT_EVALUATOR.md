# WINDFALL: independent evaluation for production readiness (Evaluator)

Date: 2026-12-22. Subject: `/home/user/gluejobs/audit_workspace_v3/src/casino-demo` (read-only). All experiments ran on the Evaluator's sandbox copy, with temporary data and localhost servers.
Paths below are relative to the source root. Script and log names refer to `evaluator/experiments/` and `evaluator/evidence/`.

## 1. Conclusion

**Not ready for real money or real prizes.** I found no CRITICAL defect, 16 HIGH, 21 MEDIUM, 11 LOW and 2 INFORMATIONAL.

The basic wallet mechanics are sound: double entry, atomic bet and win, no overdraft, one winner per payout decision. The blocking problems are around it:

1. **The economics lose money by default.** The $99.99 package can be cashed out for more than it cost (EV3-001), and play-through can be pre-paid (EV3-002).
2. **The tamper evidence can be defeated without the key**, for the ledger and the staff audit log (EV3-003, EV3-004).
3. **Recovery is unsafe.** Restoring a backup makes games predictable (EV3-005) and corrupts the data lake (EV3-029).
4. **Payouts can be paid twice** when the payment provider is slow, because the added waiting period does not apply on the default path (EV3-006).
5. **Compliance controls are missing or point the wrong way**: exclusion is bypassed by a new account and traps funds, AML rules are inert for sweepstakes, AML holds are shown to the customer, state blocking is self-declared, and free entry has no address (EV3-007 to 009, 013 to 015).
6. **One account can stall the whole site** (EV3-010), and chargebacks and refunds do not exist (EV3-011).

Why nothing is CRITICAL: the ledger forgery needs write access to the database file, the replay needs a restore, and the package loss is a few percent per purchase. Combining EV3-001, 008, 011 and 015 could still be costly at scale, so a reviewer may reasonably grade that combination higher.

**Not a legal opinion.** Legal points are classified in section 11; none is a finding that the platform is legal or illegal.

## 2. Repository and architecture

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

| Bespoke game | Stated | Simulated, 2.4M rounds (95% interval) |
|---|---|---|
| dragon-throne | ~96% | 97.26% ± 0.44 |
| bingo-boost | ~96% (page) | 93.85% ± 0.85 |
| abyss-treasure | ~94.5% | 94.99% ± 1.49 |
| vault-breaker | ~96% | 96.71% ± 1.03 |
| solar-scarab | ~95% | 95.37% ± 0.70 |
| olympus-gold | ~96% | 94.19% ± 0.43 |
| bingo-reels | ~95% | 94.97% ± 0.65 |

- Rule problems: EV3-012 (paytable), EV3-023 (forfeits), EV3-035 (cap and jackpot), EV3-043 (double), EV3-045 (stated returns).

## 4. Sweepstakes assessment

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

## 6. Monetary lifecycles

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

## 8. Security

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

## 11. Legal and regulatory risk register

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

## 13. Critical defect register

No CRITICAL findings. These HIGH findings block any real-money or real-prize launch:

| ID | Title | Evidence |
|---|---|---|
| EV3-001 | The $99.99 package (and the $49.99 one) can be turned into a cash profit after 1x play-through | CONFIRMED BY EXECUTION (own sandbox) |
| EV3-002 | Play-through is a lifetime counter, so earlier SC wagering pre-pays later purchases | CONFIRMED BY EXECUTION (own sandbox) |
| EV3-003 | The ledger can be rewritten without the ledger key and passes verification after a restart | CONFIRMED BY EXECUTION (own sandbox) |
| EV3-004 | The staff audit log can be erased and re-chained without the key; verify_audit still says intact | CONFIRMED BY EXECUTION (own sandbox) |
| EV3-005 | Restoring a database backup replays the same random numbers: outcomes already seen can be bet on | CONFIRMED BY EXECUTION (own sandbox) |
| EV3-006 | The 'grace period' before concluding a payout failed is measured from the request date, and the PSP cancel result is ignored | CONFIRMED BY EXECUTION (own sandbox); PSP behaviour simulated |
| EV3-007 | Self-excluded players, and players whose state becomes blocked, cannot redeem Sweeps Coins they already own | CONFIRMED BY EXECUTION (own sandbox) |
| EV3-008 | No duplicate-identity control: self-exclusion, per-person limits and bonuses are bypassed by registering again | CONFIRMED BY EXECUTION (own sandbox) |
| EV3-009 | Compliance internals are shown to the customer: AML hold reason, sanctions match, staff suspension notes | CONFIRMED BY EXECUTION (own sandbox) |
| EV3-010 | One valid account can freeze the site: successful logins are not rate limited and hash passwords under the global lock | CONFIRMED BY EXECUTION (own sandbox) |
| EV3-011 | No refund, chargeback, reversal or PSP-webhook handling anywhere | CONFIRMED BY EXECUTION (own sandbox) |
| EV3-012 | Lowering a slot's return to 75% leaves the published paytable unchanged, and players are not told | CONFIRMED BY EXECUTION (own sandbox) |
| EV3-013 | State restrictions rest on a self-declared state; no state-level location check exists | CONFIRMED BY EXECUTION (own sandbox) |
| EV3-014 | Production starts with a free-entry (AMOE) address of 'SET THE MAILING ADDRESS...' | CONFIRMED BY EXECUTION (own sandbox) |
| EV3-015 | Real-time AML controls do nothing in sweepstakes mode | CONFIRMED BY EXECUTION (own sandbox) |
| EV3-016 | Payments, KYC, age, sanctions and geolocation are mocks | CONFIRMED BY EXECUTION (own sandbox) |

## 14. Findings

| ID | Severity | Title |
|---|---|---|
| EV3-001 | HIGH | The $99.99 package (and the $49.99 one) can be turned into a cash profit after 1x play-through |
| EV3-002 | HIGH | Play-through is a lifetime counter, so earlier SC wagering pre-pays later purchases |
| EV3-003 | HIGH | The ledger can be rewritten without the ledger key and passes verification after a restart |
| EV3-004 | HIGH | The staff audit log can be erased and re-chained without the key; verify_audit still says intact |
| EV3-005 | HIGH | Restoring a database backup replays the same random numbers: outcomes already seen can be bet on |
| EV3-006 | HIGH | The 'grace period' before concluding a payout failed is measured from the request date, and the PSP cancel result is ignored |
| EV3-007 | HIGH | Self-excluded players, and players whose state becomes blocked, cannot redeem Sweeps Coins they already own |
| EV3-008 | HIGH | No duplicate-identity control: self-exclusion, per-person limits and bonuses are bypassed by registering again |
| EV3-009 | HIGH | Compliance internals are shown to the customer: AML hold reason, sanctions match, staff suspension notes |
| EV3-010 | HIGH | One valid account can freeze the site: successful logins are not rate limited and hash passwords under the global lock |
| EV3-011 | HIGH | No refund, chargeback, reversal or PSP-webhook handling anywhere |
| EV3-012 | HIGH | Lowering a slot's return to 75% leaves the published paytable unchanged, and players are not told |
| EV3-013 | HIGH | State restrictions rest on a self-declared state; no state-level location check exists |
| EV3-014 | HIGH | Production starts with a free-entry (AMOE) address of 'SET THE MAILING ADDRESS...' |
| EV3-015 | HIGH | Real-time AML controls do nothing in sweepstakes mode |
| EV3-016 | HIGH | Payments, KYC, age, sanctions and geolocation are mocks |
| EV3-017 | MEDIUM | A crash between 'approved' and 'paying' strands the payout: nobody can resolve, reject or see it |
| EV3-018 | MEDIUM | Idempotency keys are not checked against the request: a different amount, package or operation returns the old result |
| EV3-019 | MEDIUM | The redemption fee is read at payout time, not fixed at request time |
| EV3-020 | MEDIUM | Rejecting one withdrawal clears the AML case that is holding another |
| EV3-021 | MEDIUM | Marking an AML case 'reported' releases the player's funds, and one admin can both clear a case and pay |
| EV3-022 | MEDIUM | Self-excluded players can still add new stake by doubling an open hand |
| EV3-023 | MEDIUM | Abandoned rounds are forfeited after 24 hours even when they have a cash-out value |
| EV3-024 | MEDIUM | Oversized, unvalidated game options are stored three times per round |
| EV3-025 | MEDIUM | The staff login limiter locks out correct logins, and behind a proxy one attacker can lock out everyone |
| EV3-026 | MEDIUM | Free-entry approvals mint redeemable SC with no cap, no evidence and no second person |
| EV3-027 | MEDIUM | VIP rewards escape the grant ceiling, and accepted settings can break the rewards page |
| EV3-028 | MEDIUM | One stuck deposit, a chargeback, or a day with no rounds stops the pipeline before the regulatory report |
| EV3-029 | MEDIUM | After a database restore, event ids repeat and the data lake drops new events |
| EV3-030 | MEDIUM | The back office is largely blind in sweepstakes mode |
| EV3-031 | MEDIUM | Rewards, free entry and sign-up ignore the location check |
| EV3-032 | MEDIUM | Mail-in codes expire by the date staff review them, not the date they were mailed or received |
| EV3-033 | MEDIUM | Staff command-line tools bypass the single-writer lock and can fork the audit chain |
| EV3-034 | MEDIUM | Cash withdrawals are paid automatically with no upper limit once 1x is wagered |
| EV3-035 | MEDIUM | The maximum-win cap is undisclosed, takes the progressive jackpot, and jackpot pools are not in the ledger |
| EV3-036 | MEDIUM | Responsible-gaming, tax, privacy and account-recovery functions are missing |
| EV3-037 | MEDIUM | Integrity checks run inside requests under the global lock and grow with history |
| EV3-038 | LOW | Transaction date and jurisdiction are outside the ledger hash |
| EV3-039 | LOW | A broken audit chain raises no alert |
| EV3-040 | LOW | Only 9 of 73 games have a two-sided return check |
| EV3-041 | LOW | Malformed Unicode in login or sign-up returns a server error |
| EV3-042 | LOW | Sign-up accepts an empty name and year-0001 birth dates; rejected applicants still get the bonus |
| EV3-043 | LOW | Double is offered but refused when the stake is above half the maximum |
| EV3-044 | LOW | Actions in open rounds are not idempotent, and the page never sends the play key |
| EV3-045 | LOW | Stated returns are wrong for several games |
| EV3-046 | LOW | Player and staff text that contradicts the server |
| EV3-047 | LOW | Documentation and test tools have drifted |
| EV3-048 | LOW | Lobby search text is written to the page unescaped; tokens sit in localStorage and the CSP allows inline script |
| EV3-049 | INFORMATIONAL | The Grand jackpot's share of the return shrinks as stakes rise above 10.00 |
| EV3-050 | INFORMATIONAL | Pending approvals never expire and cannot be withdrawn; a credit is approved even if the player was suspended meanwhile |

### EV3-001: The $99.99 package (and the $49.99 one) can be turned into a cash profit after 1x play-through

- **Severity:** HIGH
- **Module:** Sweepstakes store / redemption
- **File path:** casino/sweeps.py, casino/coins.py, casino/table_games.py
- **Function / lines:** DEFAULTS['packages'] L48-55; SweepsService.overview L268-276; play_roulette L67-90
- **Description:** p9999 costs $99.99 and carries 105 SC, redeemable at $1 each after being staked once. Every game listed returns at least 94%, several 97-99%, and roulette lets one round cover red and black together, so the 105 SC can be staked at an expected cost of 2.7%. Expected redeemable value is $102.16 (hedged roulette) or $103.89 (baccarat banker), above the price paid. p4999 (51 SC) is also positive on baccarat (+$0.47).
- **Technical evidence:** e03b_ev.py: 400 independent accounts, 50 purchases of p9999 each (the default $5,000 daily limit), hedged 100-SC roulette spins through GameService: mean profit $98.82 per account-day (standard error $6.28), 326 of 400 accounts in profit; theory +$108.61. Two earlier 40-account runs with 500-SC spins gave $113.50 and $38.60, which shows how noisy small samples are. e03_sweeps.py E6c: one account paid the PSP $4,999.50 and was paid $5,250.00 the same day (a favourable single run, not the average), with no AML case and no monitor alert.
- **Business impact:** The headline package loses money on every rational buyer; bots and multi-accounting scale it.
- **Financial impact:** About $2.2 to $3.9 expected loss per $99.99 sold to an optimising player, before card fees and Gold Coin value. 50 purchases per account per day by default.
- **Security impact:** Also a cheap card cash-out / laundering route: about 97-102% of card value returned as a payout.
- **Legal / compliance:** Potential legal exposure (AML, card-scheme rules on cash-out). Jurisdiction-dependent.
- **Reproduction:** Buy p9999, stake SC on red+black equally until play-through is met, redeem.
- **Recommended remediation:** Price packages so SC value x best achievable return x (1 - fee) is below price; exclude or down-weight low-edge and hedged bets from play-through; reject opposing roulette bets for play-through; add a validation rule to the packages setting.
- **Verification status:** CONFIRMED BY EXECUTION (own sandbox)
- **Confidence:** High (maths and simulation agree). README L334 calls package values placeholders.

### EV3-002: Play-through is a lifetime counter, so earlier SC wagering pre-pays later purchases

- **Severity:** HIGH
- **Module:** Sweepstakes redemption
- **File path:** casino/coins.py, casino/sweeps.py
- **Function / lines:** CoinBook.debit L118-122 (sc_wagered), add_required L76-78; SweepsService.overview L268-276; _redeem_request L587-590
- **Description:** The rule compares lifetime sc_wagered with lifetime sc_required. Re-staking winnings keeps increasing sc_wagered, so a player with surplus wagering can buy a package and redeem its SC at once without staking any of it.
- **Technical evidence:** e03_sweeps.py E6a: after wagering 600 SC against 105 required, the player bought p9999 and immediately got a redemption request accepted for 105.00 SC with none of it played.
- **Business impact:** The published rule ('Sweeps Coins must be played through 1x before they can be redeemed') is not what the code enforces.
- **Financial impact:** $99.99 in, $105.00 out, no wagering, repeatable while surplus lasts: each purchase uses 105 SC of surplus.
- **Security impact:** Removes the only behavioural control between a card charge and a payout.
- **Legal / compliance:** Confirmed technical deviation from the platform's own rules text (index.html L3475). Legal effect: matter for counsel.
- **Reproduction:** See e03_sweeps.py E6a.
- **Recommended remediation:** Track play-through per grant (or reset surplus to zero whenever new SC is granted: required = wagered_now + grant).
- **Verification status:** CONFIRMED BY EXECUTION (own sandbox)
- **Confidence:** High

### EV3-003: The ledger can be rewritten without the ledger key and passes verification after a restart

- **Severity:** HIGH
- **Module:** Ledger integrity
- **File path:** casino/wallet.py
- **Function / lines:** Wallet.__init__ L200-204; _verify_snapshot L126-170
- **Description:** If the signed `legacy_cutoff` row is missing, start-up silently creates and signs a new one at the current MAX(rowid). Someone with database write access can drop the triggers, change amounts, re-chain every account in the unkeyed hv=0 format, delete chain_heads and ledger_meta, and wait for the next restart: the application itself then certifies the forged history as 'legacy'.
- **Technical evidence:** e01_ledger.py E1a: a 100.00 deposit was changed to 99,990.00 using only SQL and SHA-256 (the script never read ledger.key for the forgery). Before the restart verify_chains returned ['ledger_meta']; after it: verify_chain() = [], trial balance 0, balance 9,999,000, no critical monitor alert, and new postings kept verifying.
- **Business impact:** The tamper evidence the platform relies on fails in the scenario it was built for (database write access without the key).
- **Financial impact:** Undetected creation or destruction of player balances by a database-level insider; PSP reconciliation could still expose a mismatch.
- **Security impact:** Bypass of a detective control. Needs DB write access and a restart before the 5-minute chain check is acted on. Not CRITICAL because of that precondition.
- **Legal / compliance:** Recordkeeping integrity; missing evidence for a regulator.
- **Reproduction:** Run e01_ledger.py.
- **Recommended remediation:** Refuse to start when ledger_meta is absent but keyed state ever existed (a marker outside the DB, e.g. next to the key); create the cutoff only through an explicit migration command; anchor heads externally.
- **Verification status:** CONFIRMED BY EXECUTION (own sandbox)
- **Confidence:** High

### EV3-004: The staff audit log can be erased and re-chained without the key; verify_audit still says intact

- **Severity:** HIGH
- **Module:** Back office audit trail
- **File path:** casino/staff.py
- **Function / lines:** StaffService.__init__ L111-115; verify_audit L239-257
- **Description:** verify_audit() treats a missing audit_head row as acceptable (`if self._key and head and not ...`), and start-up re-creates and re-signs the head at whatever the last row is.
- **Technical evidence:** e01_ledger.py E1b: the row recording a staff credit was deleted, the rest re-chained as hv=0, audit_head deleted: verify_audit() = True at once, no restart needed. E1e: after a normal restart the forged log keeps verifying as new rows are added.
- **Business impact:** Evidence of who credited, approved or paid can be removed.
- **Financial impact:** Hides manual-credit fraud. The ledger entry itself remains unless EV3-003 is also used.
- **Security impact:** Bypass of a tamper-evidence control; needs DB write access.
- **Legal / compliance:** Audit-trail and segregation-of-duties evidence.
- **Reproduction:** Run e01_ledger.py.
- **Recommended remediation:** Treat a missing head as failure whenever a key is configured; never auto-create it over existing rows.
- **Verification status:** CONFIRMED BY EXECUTION (own sandbox)
- **Confidence:** High

### EV3-005: Restoring a database backup replays the same random numbers: outcomes already seen can be bet on

- **Severity:** HIGH
- **Module:** RNG / disaster recovery
- **File path:** casino/games.py, tools/backup_db.py
- **Function / lines:** _load_seed L267-284; _next_nonce L353-361; backup_db.py L1-45
- **Description:** Outcomes are a function of (server seed, player, client seed, nonce). A restore rolls the nonce back but keeps the active seed, so a player who repeats the same games in the same order with the same client seed gets the same outcomes (the page never sets one, so the default 'demo' is always used). Neither the backup tool, README nor start-up says the seed must be rotated after a restore.
- **Technical evidence:** e05_games.py E46: 12 roulette numbers seen after the backup (Gold Coins) were identical after the restore; betting them straight-up with 1 SC each won 420 SC. Repeated in two runs. verify_chain() was clean.
- **Business impact:** The documented recovery procedure opens a window of perfectly predictable games.
- **Financial impact:** Bounded only by stake and redemption limits: a 500-SC straight bet returns 18,000 SC.
- **Security impact:** Any player active between backup and failure can exploit it from their own memory or history.
- **Legal / compliance:** Game-integrity / RNG standards (GLI-19 style): matter for test lab and counsel.
- **Reproduction:** Run e05_games.py, section E46.
- **Recommended remediation:** Rotate the seed automatically when a restore is detected (e.g. compare a monotonic epoch stored outside the DB) and make rotation a mandatory step in the backup tool.
- **Verification status:** CONFIRMED BY EXECUTION (own sandbox)
- **Confidence:** High on mechanism; exposure depends on a restore happening

### EV3-006: The 'grace period' before concluding a payout failed is measured from the request date, and the PSP cancel result is ignored

- **Severity:** HIGH
- **Module:** Stuck-payment resolvers
- **File path:** casino/payments.py, casino/sweeps.py
- **Function / lines:** resolve_stuck L326-363, assert_old_enough L316-319, MockPSP.cancel L105-108; sweeps.resolve_stuck L690-718
- **Description:** The 15-minute wait uses created_at. Redemptions wait for staff review by default, and held withdrawals always do, so by the time the PSP is called the row is normally older than 15 minutes and the wait never applies. The resolver then calls lookup(), then cancel(), which returns nothing, and refunds without checking again.
- **Technical evidence:** e02_payments.py E3a: withdrawal approved two days after request, PSP timed out, resolver returned funds zero seconds later. E3b: with the PSP executing between lookup and cancel, the player had 100.00 back and the PSP had also paid out 90.00.
- **Business impact:** The control added to prevent double payment does not operate on the default path.
- **Financial impact:** Double payment of a payout (up to the full daily limit) when a real PSP times out and executes late or cannot cancel.
- **Security impact:** None beyond fraud by timing.
- **Legal / compliance:** Payments / safeguarding: potential exposure.
- **Reproduction:** Run e02_payments.py, E3a and E3b.
- **Recommended remediation:** Store paying_at when entering 'paying' and measure from it; make cancel() return a definitive result and look up again after it; refuse to refund unless the PSP confirms cancellation.
- **Verification status:** CONFIRMED BY EXECUTION (own sandbox); PSP behaviour simulated
- **Confidence:** High on the grace-period defect; medium on real-world frequency

### EV3-007: Self-excluded players, and players whose state becomes blocked, cannot redeem Sweeps Coins they already own

- **Severity:** HIGH
- **Module:** Responsible gaming / redemption
- **File path:** casino/sweeps.py, casino/compliance.py
- **Function / lines:** _redeem_request L580; assert_can_play L129-143
- **Description:** redeem() uses the gate for playing. Self-exclusion lasts up to 3,650 days, can only be extended, and no staff function lifts it. The cash model does the opposite and lets excluded players withdraw.
- **Technical evidence:** e03_sweeps.py E7: excluded player with 50 redeemable SC: 'self_excluded'; state newly added to blocked_states: 'region_blocked'. The same self-exclusion in cash mode: withdrawal accepted for review. The project's own check asserts this behaviour (tools/e2e_audit.py L457, L490), so it is deliberate.
- **Business impact:** Punishes players for using a safer-gambling tool and strands customer balances.
- **Financial impact:** Prize liability is withheld for up to ten years; disputes and chargebacks.
- **Security impact:** None.
- **Legal / compliance:** Potential legal exposure (consumer protection, unclaimed property). Jurisdiction-dependent.
- **Reproduction:** Run e03_sweeps.py, E7.
- **Recommended remediation:** Use a separate can_redeem gate (KYC, suspension, AML, geo) that ignores self-exclusion, and define a wind-down path for newly blocked states.
- **Verification status:** CONFIRMED BY EXECUTION (own sandbox)
- **Confidence:** High

### EV3-008: No duplicate-identity control: self-exclusion, per-person limits and bonuses are bypassed by registering again

- **Severity:** HIGH
- **Module:** Onboarding / responsible gaming
- **File path:** casino/compliance.py, casino/api.py, casino/web/index.html
- **Function / lines:** PlayerService.register L84-106; signup L383-402; index.html L1011
- **Description:** Name and date of birth are stored but never compared with existing or excluded players. The player page itself tells excluded users: 'On this demo you would need a new account to keep playing.'
- **Technical evidence:** e03_sweeps.py E7: identical name and DOB registered while excluded for 3,650 days, was verified, received the bonus and played. E7b: five same-name accounts each got a mail-in code. E27: a second account of the same person earned the 25 SC referral reward.
- **Business impact:** Self-exclusion is not effective; bonus, AMOE, purchase and redemption limits are per account, not per person.
- **Financial impact:** Multiplies EV3-001 and every free grant.
- **Security impact:** Fraud / bonus abuse at scale (20 sign-ups per hour per address).
- **Legal / compliance:** Confirmed technical gap against the platform's own exclusion promise; regulatory effect is jurisdiction-dependent.
- **Reproduction:** Run e03_sweeps.py.
- **Recommended remediation:** Match on verified identity (vendor person id, or normalised name + DOB + address) at sign-up; carry exclusions across accounts; remove the UI sentence.
- **Verification status:** CONFIRMED BY EXECUTION (own sandbox)
- **Confidence:** High

### EV3-009: Compliance internals are shown to the customer: AML hold reason, sanctions match, staff suspension notes

- **Severity:** HIGH
- **Module:** API / AML confidentiality
- **File path:** casino/api.py, casino/payments.py, casino/sweeps.py, casino/web/index.html
- **Function / lines:** get_me L444-456; ui_withdraw L466; ui_redeem L532; ui_redemptions L538; signup L402; index.html L1353, L1429
- **Description:** Player endpoints return whole database rows. They include hold_reason='open_aml_case', kyc_reason='sanctions_match' and the free text staff typed as the suspension reason.
- **Technical evidence:** e04_api.py E10: /api/redeem and /api/redemptions returned hold_reason open_aml_case; /api/me returned suspended_reason 'suspected fraud ring, law enforcement request 123'; sign-up returned kyc_reason sanctions_match, which the UI prints.
- **Business impact:** Alerts the person under investigation.
- **Financial impact:** Suspects can move funds or accounts.
- **Security impact:** Information disclosure; helps sanctions-list probing.
- **Legal / compliance:** Potential legal exposure: 'tipping off' and SAR-confidentiality rules (assumes a US or UK/EU regulated operator). Matter for counsel.
- **Reproduction:** Run e04_api.py, E10.
- **Recommended remediation:** Return explicit player-facing DTOs with neutral status text; keep reasons staff-only.
- **Verification status:** CONFIRMED BY EXECUTION (own sandbox)
- **Confidence:** High

### EV3-010: One valid account can freeze the site: successful logins are not rate limited and hash passwords under the global lock

- **Severity:** HIGH
- **Module:** Authentication / availability
- **File path:** casino/api.py, casino/auth.py
- **Function / lines:** serialize L231-284; login L404-421; AuthService.login L74-90
- **Description:** Every request runs one at a time under a single lock. Login does 600,000 PBKDF2 rounds inside it. Only failed logins are counted, so correct credentials can be replayed without limit; each also adds a session row.
- **Technical evidence:** e08_live.py against a real uvicorn server: median play time 3 to 4 ms at baseline and 2.3 to 3.0 s while one account logged in from 20 connections (two runs). About 500 logins were accepted per run, none refused.
- **Business impact:** A single hostile player stops play for everyone.
- **Financial impact:** Lost revenue; interrupted payments.
- **Security impact:** Authenticated denial of service with trivial resources.
- **Legal / compliance:** Availability obligations depend on licence.
- **Reproduction:** Run e08_live.py.
- **Recommended remediation:** Hash outside the lock (thread pool with a concurrency cap), limit all login attempts per account and address, cap sessions per player.
- **Verification status:** CONFIRMED BY EXECUTION (own sandbox)
- **Confidence:** High

### EV3-011: No refund, chargeback, reversal or PSP-webhook handling anywhere

- **Severity:** HIGH
- **Module:** Payments
- **File path:** casino/payments.py, casino/sweeps.py, etl/jobs/recon_psp_settlement.py
- **Function / lines:** whole modules; no route in casino/api.py
- **Description:** The lifecycle ends at 'completed' or 'paid'. There is no inbound webhook, no refund operation, no chargeback state, and no way to claw back coins. (A withdrawal or redemption rejected or failed does get a compensating entry.)
- **Technical evidence:** Route list, schema dump (e10_misc.py) and text search show none. e07b_etl.py E19d: a chargeback row in the PSP file left the player's 1.65M GC untouched (no code path removes coins), was reported as 'direction_mismatch', and failed the pipeline.
- **Business impact:** Card disputes are certain in this business and cannot be processed.
- **Financial impact:** Buy, redeem, then dispute the card: the operator loses both sides.
- **Security impact:** Friendly-fraud exposure; asynchronous PSP results cannot be received.
- **Legal / compliance:** Card-scheme and consumer-refund duties: matter for counsel and PSP.
- **Reproduction:** Inspect routes; run e07b_etl.py E19d.
- **Recommended remediation:** Add signed, replay-safe webhooks; refund and chargeback transactions as compensating entries; negative-balance policy; automatic suspension on dispute.
- **Verification status:** CONFIRMED BY EXECUTION (own sandbox)
- **Confidence:** High

### EV3-012: Lowering a slot's return to 75% leaves the published paytable unchanged, and players are not told

- **Severity:** HIGH
- **Module:** Game integrity / disclosure
- **File path:** casino/slots.py, casino/games.py, casino/api.py, casino/web/index.html
- **Function / lines:** slot_specs L728-743; play_game L456-472; config L359-376; index.html L2156-2163, L1658, L2789
- **Description:** The return setting multiplies every slot and scratch pay, but /api/config still publishes the designed paytable and the page prints pays from it. The shooter help says the percentage is 'shown on the game card'; it is not shown anywhere.
- **Technical evidence:** e05_games.py E9 at the 75% setting: on a 20.00 stake a 3xH line showed 5.70 and credited 4.4531, a 2xH line 1.90 and 1.4844 (ratio 0.7812). The scratch card showed 0.35x and paid 27.34 on 100.00. shooter_rtp is {} in config.
- **Business impact:** The game pays less than its own rules screen says.
- **Financial impact:** Players underpaid up to 21.9% against the displayed table; refund and dispute exposure.
- **Security impact:** None.
- **Legal / compliance:** Potential legal exposure: deceptive practice / inaccurate game rules in most regulated markets. Default setting is 96%, where display and pay agree.
- **Reproduction:** Set @slots to 7500 and compare spin wins with the paytable.
- **Recommended remediation:** Serve the scaled paytable (and scratch multipliers) for the active setting; decide RTP disclosure with counsel; correct the shooter text.
- **Verification status:** CONFIRMED BY EXECUTION (own sandbox)
- **Confidence:** High

### EV3-013: State restrictions rest on a self-declared state; no state-level location check exists

- **Severity:** HIGH
- **Module:** Geolocation / eligibility
- **File path:** casino/sweeps.py, casino/api.py, config/jurisdictions.json
- **Function / lines:** check_state L212-218, _gate L207-210; where L310-319
- **Description:** The blocked-state list is compared only with the state chosen at sign-up. The trusted header carries a country, never a state, and is optional (CASINO_ALLOW_NO_GEO). A resident of a blocked state picks another state and plays.
- **Technical evidence:** e10_misc.py: a sign-up with a foreign country header and state TX was accepted and stored as TX. README L332 says 'this is not hard enforcement'.
- **Business impact:** The main legal control of the sweepstakes model is an honour system.
- **Financial impact:** Prizes paid into prohibited states; possible disgorgement.
- **Security impact:** Trivial bypass.
- **Legal / compliance:** Potential legal exposure; which states prohibit the model is a matter for counsel.
- **Reproduction:** Sign up from anywhere with state=TX.
- **Recommended remediation:** Licensed geolocation at sign-up, purchase, play and redemption; compare with verified address; keep evidence per transaction.
- **Verification status:** CONFIRMED BY EXECUTION (own sandbox)
- **Confidence:** High. Disclosed by the owner's documents.

### EV3-014: Production starts with a free-entry (AMOE) address of 'SET THE MAILING ADDRESS...'

- **Severity:** HIGH
- **Module:** Sweepstakes compliance
- **File path:** casino/platform.py, casino/sweeps.py
- **Function / lines:** Config.startup_problems L65-85; DEFAULTS['amoe'] L59-60
- **Description:** The start-up check covers mocks, geo, MFA and staff, but not the free-entry address, so the store can sell packages with free SC while the no-purchase route cannot be used. The amoe setting also accepts per_day=0, which switches free entry off.
- **Technical evidence:** e03_sweeps.py E14: startup_problems() returned [] and the player was told to mail to 'SET THE MAILING ADDRESS IN BACK OFFICE > SWEEPSTAKES SETTINGS'. E13: per_day 0 accepted.
- **Business impact:** The 'no purchase necessary' claim would be untrue at launch.
- **Financial impact:** Prize and purchase liabilities if the promotion is challenged.
- **Security impact:** None.
- **Legal / compliance:** Potential legal exposure: a working free method of entry is generally what separates a sweepstakes from a lottery. Matter for counsel.
- **Reproduction:** Run e03_sweeps.py E14.
- **Recommended remediation:** Block start-up (or package sales) until a real address is set; require per_day >= 1 and sc > 0; monitor time-to-credit.
- **Verification status:** CONFIRMED BY EXECUTION (own sandbox)
- **Confidence:** High. GUIDE.md L109 warns the operator in prose.

### EV3-015: Real-time AML controls do nothing in sweepstakes mode

- **Severity:** HIGH
- **Module:** AML
- **File path:** casino/sweeps.py, casino/payments.py, etl/jobs/gold_aml_features.py, config/jurisdictions.json
- **Function / lines:** _complete_purchase L352-353; gold_aml_features L13-14, L47-66; US-SWEEPS threshold L191
- **Description:** A case opens only when one purchase reaches $2,000, but the largest package is $99.99. No cumulative, velocity or redemption rule exists. In the batch job, the structuring band starts at $1,600 and cannot match; the low-wagering flag counts only cash stakes, so wagered is always 0 and every player who redeems is flagged. Batch alerts never reach aml_cases.
- **Technical evidence:** e03_sweeps.py E6c: $4,999.50 bought and $5,250 redeemed in one day, zero cases. e07_etl.py E19a: a player who wagered 60 SC on 20 SC bought got flag_low_wagering=True; 50 x $99.99 in a day got flag_structuring=False (only the batch rapid-deposit flag fired); rows written to aml_cases: 0.
- **Business impact:** Staff see no signal for the obvious abuse pattern, and the one that fires is noise.
- **Financial impact:** Unmonitored flow up to $5,000 in per account per day and redemption limits up to $17,000 per day.
- **Security impact:** Laundering and card-cash-out route.
- **Legal / compliance:** Potential legal exposure; whether AML programme duties apply is for counsel.
- **Reproduction:** Run e03_sweeps.py and e07_etl.py.
- **Recommended remediation:** Cumulative and velocity rules on purchases and redemptions, purchase-to-redemption ratio, SC-aware wagering, and a feed from batch alerts into case management.
- **Verification status:** CONFIRMED BY EXECUTION (own sandbox)
- **Confidence:** High

### EV3-016: Payments, KYC, age, sanctions and geolocation are mocks

- **Severity:** HIGH
- **Module:** Integrations
- **File path:** casino/payments.py, casino/compliance.py
- **Function / lines:** MockPSP L69-138; _kyc_check L108-115; SANCTIONS_LIST L43
- **Description:** No money moves, any name and birth date is 'verified', and the sanctions list has two invented names. Cash deposits always use the hard-coded token tok_visa. Start-up refuses prod until each mock is acknowledged, which is a good guard, not a substitute.
- **Technical evidence:** e04_api.py: an empty name and a birth date of 0001-01-01 were both accepted, the first shown as KYC 'verified'.
- **Business impact:** The platform cannot run with real money or prizes as built.
- **Financial impact:** Total: no settlement.
- **Security impact:** No identity assurance.
- **Legal / compliance:** Missing evidence for every identity, age, sanctions and payment control.
- **Reproduction:** Read the modules.
- **Recommended remediation:** Integrate certified vendors behind adapters, then re-test every payment finding against the real sandbox.
- **Verification status:** CONFIRMED BY EXECUTION (own sandbox)
- **Confidence:** High. Openly disclosed in README and GUIDE.

### EV3-017: A crash between 'approved' and 'paying' strands the payout: nobody can resolve, reject or see it

- **Severity:** MEDIUM
- **Module:** Payout state machine
- **File path:** casino/payments.py, casino/sweeps.py, casino/monitor.py
- **Function / lines:** review_withdrawal L266-270, _payout L288-294, stuck L321-324, resolve_stuck L333; sweeps.review_redemption L630-635, stuck_redemptions L685-688; monitor L170-172
- **Description:** Approval commits before the move to 'paying'. The resolvers, the stuck lists and the monitor look only at pending/paying, and review accepts only held/pending_review.
- **Technical evidence:** e02_payments.py E2a/E2b: after a simulated kill, status 'approved'; stuck list empty; resolve 'not_stuck'; approve and reject 'not_held'; no monitor alert; 90.00 and 5.00 SC left in the pending accounts.
- **Business impact:** Manual database repair is the only way out, on an append-only ledger.
- **Financial impact:** Player funds locked; no loss of value.
- **Security impact:** None.
- **Legal / compliance:** Late payment complaints.
- **Reproduction:** Run e02_payments.py.
- **Recommended remediation:** Include 'approved' in the stuck list, monitor and resolver, or combine approved->paying in one transaction.
- **Verification status:** CONFIRMED BY EXECUTION (own sandbox); crash simulated
- **Confidence:** High; the window is short

### EV3-018: Idempotency keys are not checked against the request: a different amount, package or operation returns the old result

- **Severity:** MEDIUM
- **Module:** Payments API
- **File path:** casino/payments.py, casino/sweeps.py, casino/games.py
- **Function / lines:** deposit L155-157, request_withdrawal L212-214, _by_key L408-410; purchase L290-293; _redeem_request L573-576; _stored_round L536-555
- **Description:** Only wallet.post() detects a mismatched reuse. The payment entry points return any earlier row for the key, even one from the other direction. Rounds compare game and stake but not options or coin.
- **Technical evidence:** e02_payments.py E4: deposit 50.00 then 900.00 with one key returned 50.00 'completed'; a withdrawal with that key returned the deposit; p9999 returned the earlier p499. e05_games.py: a replay asking for SC returned a GC round.
- **Business impact:** A client bug silently reports success for something that did not happen.
- **Financial impact:** No double movement; the risk is a payment believed made.
- **Security impact:** None.
- **Legal / compliance:** None specific.
- **Reproduction:** Run e02_payments.py E4.
- **Recommended remediation:** Store a request fingerprint with the key and return 409 on mismatch; scope keys by operation.
- **Verification status:** CONFIRMED BY EXECUTION (own sandbox)
- **Confidence:** High

### EV3-019: The redemption fee is read at payout time, not fixed at request time

- **Severity:** MEDIUM
- **Module:** Redemptions
- **File path:** casino/sweeps.py
- **Function / lines:** _pay L659-660; resolve_stuck L696-702
- **Description:** The confirmation screen shows the fee in force when the player asks. A later change applies to requests already queued, and makes a paid-but-unconfirmed redemption impossible to resolve.
- **Technical evidence:** e02_payments.py E5: 100.00 requested at 0% fee was paid 50.00 after the setting changed. With a payout the PSP had made, a fee change produced 'psp_mismatch' and the row stayed 'paying'.
- **Business impact:** The player gets less than the screen promised.
- **Financial impact:** Up to 50% of the prize per request.
- **Security impact:** None.
- **Legal / compliance:** Potential consumer-protection exposure.
- **Reproduction:** Run e02_payments.py E5.
- **Recommended remediation:** Store fee_pct and usd_amount on the redemption row.
- **Verification status:** CONFIRMED BY EXECUTION (own sandbox)
- **Confidence:** High. Default fee is 0.

### EV3-020: Rejecting one withdrawal clears the AML case that is holding another

- **Severity:** MEDIUM
- **Module:** AML holds
- **File path:** casino/payments.py
- **Function / lines:** review_withdrawal L281-285; request_withdrawal L224-250
- **Description:** Rejection closes every open low_wagering case of the player. A second held withdrawal keeps status 'held' but no longer has a case, so a finance user can approve it without the admin override, and the ratio is not re-checked.
- **Technical evidence:** e02_payments.py E15: two held withdrawals, one case; rejecting the first left 0 cases; the second was then paid with no override and 0.00 wagered.
- **Business impact:** Defeats the admin-only release rule.
- **Financial impact:** Unwagered deposits paid out.
- **Security impact:** One finance user can do both steps.
- **Legal / compliance:** AML control weakness.
- **Reproduction:** Run e02_payments.py E15.
- **Recommended remediation:** Link cases to payment ids and close only the matching one; re-evaluate holds at decision time.
- **Verification status:** CONFIRMED BY EXECUTION (own sandbox)
- **Confidence:** High

### EV3-021: Marking an AML case 'reported' releases the player's funds, and one admin can both clear a case and pay

- **Severity:** MEDIUM
- **Module:** AML case management
- **File path:** casino/compliance.py, casino/platform.py
- **Function / lines:** open_cases L216-220, resolve_case L228-237; bo_resolve_aml_case L386-393
- **Description:** 'reported' takes the case out of the open set just like 'cleared', so payouts resume. The 'escalated' status is honoured but no code can set it. Neither resolving a case nor a payout has a second-person step or an amount tier.
- **Technical evidence:** e03_sweeps.py: after outcome 'reported', the next withdrawal was paid automatically. e13_twoproc.py: one admin cleared the case and released the held withdrawal, two-person mode on. e10_misc.py: a 3,000.00 SC redemption was paid on one finance approval.
- **Business impact:** The strongest outcome has the weakest effect.
- **Financial impact:** Suspicious funds paid out.
- **Security impact:** Single-person control.
- **Legal / compliance:** Potential legal exposure; whether to hold after a report is for counsel.
- **Reproduction:** Run e03_sweeps.py.
- **Recommended remediation:** Keep reported cases blocking until a separate release decision; add escalation; two-person release above a threshold.
- **Verification status:** CONFIRMED BY EXECUTION (own sandbox)
- **Confidence:** High

### EV3-022: Self-excluded players can still add new stake by doubling an open hand

- **Severity:** MEDIUM
- **Module:** Responsible gaming
- **File path:** casino/games.py, casino/compliance.py
- **Function / lines:** act L615-633; assert_can_play L129-139
- **Description:** Finishing an open round skips the exclusion check, and 'double' takes a new bet.
- **Technical evidence:** e03_sweeps.py E8: player excluded for 3,650 days, then doubled: stake rose from 5.00 to 10.00 SC and 500 units were newly wagered.
- **Business impact:** Exclusion is not complete.
- **Financial impact:** One extra stake per open round.
- **Security impact:** None.
- **Legal / compliance:** Jurisdiction-dependent.
- **Reproduction:** Run e03_sweeps.py E8.
- **Recommended remediation:** When excluded, refuse any action with extra stake and allow only stand, draw, cash-out or surrender.
- **Verification status:** CONFIRMED BY EXECUTION (own sandbox)
- **Confidence:** High

### EV3-023: Abandoned rounds are forfeited after 24 hours even when they have a cash-out value

- **Severity:** MEDIUM
- **Module:** Game rules
- **File path:** casino/games.py
- **Function / lines:** expire_open_rounds L309-322; _start_multi L594
- **Description:** The sweep settles any old open round at zero, including mines or hi-lo rounds with an earned multiplier and video-poker hands already holding a winning rank. It runs when any player starts a table game. A player suspended mid-round cannot act and is then forfeited. The rule is not in the game help.
- **Technical evidence:** e05_games.py E16: a mines round at 17.16x on a 100.00 stake (value 1,716.00) was settled at 0 when another player dealt a hand 25 hours later.
- **Business impact:** Players lose earned value through a disconnect or a staff suspension.
- **Financial impact:** The full cash-out value per case.
- **Security impact:** None.
- **Legal / compliance:** Potential unfair-terms exposure.
- **Reproduction:** Run e05_games.py E16.
- **Recommended remediation:** Settle at the current cash-out value (or best automatic action), refund where the operator blocked the player, and publish the rule.
- **Verification status:** CONFIRMED BY EXECUTION (own sandbox)
- **Confidence:** High

### EV3-024: Oversized, unvalidated game options are stored three times per round

- **Severity:** MEDIUM
- **Module:** API / storage
- **File path:** casino/api.py, casino/games.py, casino/table_games.py
- **Function / lines:** PlayIn.params L165; play_game L486-497; play_roulette L88
- **Description:** Only slot games reject unknown options. Other games persist the whole params object, roulette copies extra bet fields into the outcome and the event, and bodies up to 1 MB are accepted 600 times a minute on free Gold Coins.
- **Technical evidence:** e04_api.py E12: 10 plays of 900 KB stored 12.5 MB; 5 roulette plays stored 15.2 MB; the player's /api/history response became 9 MB.
- **Business impact:** One free account can fill the disk and slow the single lock.
- **Financial impact:** None direct.
- **Security impact:** Authenticated resource exhaustion: roughly 0.7 to 1.8 GB a minute at the default play limit (calculated, not run).
- **Legal / compliance:** None.
- **Reproduction:** Run e04_api.py E12.
- **Recommended remediation:** Validate options per game with a strict schema; store only known fields; small body limit on /api/play.
- **Verification status:** CONFIRMED BY EXECUTION (own sandbox)
- **Confidence:** High

### EV3-025: The staff login limiter locks out correct logins, and behind a proxy one attacker can lock out everyone

- **Severity:** MEDIUM
- **Module:** Authentication
- **File path:** casino/api.py, casino/platform.py, casino/security.py
- **Function / lines:** staff_login L555-568; login L404-421; client_ip L216-226; Config.startup_problems L65-85
- **Description:** 'mfa_required' (right password, code not yet given) counts as a failure, success never resets the counters, and the limit is five per address, shared by an office. With CASINO_GEO_HEADER set (a proxy is present) but CASINO_TRUST_PROXY left off, every user shares the proxy's address; start-up does not warn.
- **Technical evidence:** e04_api.py E11a: five correct passwords without a code from one address, then a correct password and code: 429 for 15 minutes. E11b: 30 bad logins by one client blocked a victim at another address. e03_sweeps.py E14: startup_problems() = [] for that configuration.
- **Business impact:** Staff cannot reach the back office during an incident.
- **Financial impact:** Delayed payouts.
- **Security impact:** Denial of service against staff and players.
- **Legal / compliance:** None.
- **Reproduction:** Run e04_api.py E11.
- **Recommended remediation:** Do not count mfa_required; reset on success; key by user plus address; refuse prod start when a geo header is set without trust_proxy.
- **Verification status:** CONFIRMED BY EXECUTION (own sandbox)
- **Confidence:** High

### EV3-026: Free-entry approvals mint redeemable SC with no cap, no evidence and no second person

- **Severity:** MEDIUM
- **Module:** Segregation of duties
- **File path:** casino/platform.py, casino/sweeps.py
- **Function / lines:** bo_review_amoe L429-436; _unapproved_credit_total L261-270
- **Description:** AMOE approvals are deliberately left out of the 24-hour credit cap. One finance user can approve any number of codes for any number of accounts without recording a card, a postmark or a note.
- **Technical evidence:** e10_misc.py: 300 approvals by one finance user minted 1,500 SC with two-person mode on; cap used 0 of 1,000; no pending approval.
- **Business impact:** A quiet route around the staff-credit limit.
- **Financial impact:** 5 SC per account per day times unlimited accounts. A different person must still approve each redemption.
- **Security impact:** Insider fraud with ghost accounts.
- **Legal / compliance:** Free-entry records are weak evidence of a genuine AMOE process.
- **Reproduction:** Run e10_misc.py.
- **Recommended remediation:** Per-staff daily AMOE cap, required evidence (scan or mail log id), sampling by a second person, and an alert on volume.
- **Verification status:** CONFIRMED BY EXECUTION (own sandbox)
- **Confidence:** High

### EV3-027: VIP rewards escape the grant ceiling, and accepted settings can break the rewards page

- **Severity:** MEDIUM
- **Module:** Settings validation
- **File path:** casino/sweeps.py
- **Function / lines:** _validate L124-189 (vip L143-150, tasks L168-179); rewards L436
- **Description:** MAX_SC_GRANT is described as a ceiling on any single free grant, but the vip branch never applies it and package SC has no sanity limit. A task without a title is accepted and then every rewards call fails. vip=[1] raises an unhandled error.
- **Technical evidence:** e03_sweeps.py E13: weekly_sc of 1,000,000 SC at tier 0 was accepted and claimed; tasks without 'title' gave KeyError in rewards(); vip=[1] gave AttributeError; packages with 1e9 SC units accepted.
- **Business impact:** A typo by two admins can mint unlimited SC or disable rewards.
- **Financial impact:** Unbounded; needs two admins.
- **Security impact:** Insider or mistake, not external.
- **Legal / compliance:** None.
- **Reproduction:** Run e03_sweeps.py E13.
- **Recommended remediation:** Apply caps to all vip rewards; validate titles and types; check package value against price.
- **Verification status:** CONFIRMED BY EXECUTION (own sandbox)
- **Confidence:** High

### EV3-028: One stuck deposit, a chargeback, or a day with no rounds stops the pipeline before the regulatory report

- **Severity:** MEDIUM
- **Module:** ETL
- **File path:** etl/run_pipeline.py, etl/jobs/recon_psp_settlement.py, etl/jobs/silver_games.py, etl/common.py, casino/api.py
- **Function / lines:** run_all L17-41; recon L42-45; write_table L70-79; bo_pipeline L742-761
- **Description:** Reconciliation breaks are critical and run before gold_regulatory_report, so a deposit the PSP charged but we have not resolved blocks the regulator output. With no game rounds, the empty partitioned table cannot be read back. The back office shows only a server error, not the breaks.
- **Technical evidence:** e07b_etl.py: E19b 'data quality failure after recon_psp_settlement ... missing_in_ledger: 1', regulatory_daily not written. E19e deposits only: 'UNABLE_TO_INFER_SCHEMA'.
- **Business impact:** Reports go missing exactly when something is wrong.
- **Financial impact:** Late duty or regulatory returns.
- **Security impact:** None.
- **Legal / compliance:** Regulatory reporting deadlines are jurisdiction-dependent.
- **Reproduction:** Run e07b_etl.py.
- **Recommended remediation:** Write the report with a 'not reconciled' flag; surface breaks in the back office; read tables with explicit schemas.
- **Verification status:** CONFIRMED BY EXECUTION (own sandbox)
- **Confidence:** High

### EV3-029: After a database restore, event ids repeat and the data lake drops new events

- **Severity:** MEDIUM
- **Module:** Event outbox / ETL
- **File path:** casino/wallet.py, etl/common.py
- **Function / lines:** flush_outbox L241-252 (ob-<id>); bronze_topic L117-121
- **Description:** Event ids come from the database's autoincrement counter. A restore rewinds it while the lake keeps the old events, so dropDuplicates(event_id) keeps one of two different events.
- **Technical evidence:** e07b_etl.py E19c: after a restore, 20 rounds had been published but silver held 15, a mix of discarded and current ones, against 10 in the database; the GGR check failed. e05_games.py: 76 event lines, 44 distinct ids.
- **Business impact:** Reporting stays blocked until the lake is rebuilt by hand.
- **Financial impact:** Wrong GGR and liability figures if checks are bypassed.
- **Security impact:** None.
- **Legal / compliance:** Recordkeeping.
- **Reproduction:** Run e07b_etl.py E19c.
- **Recommended remediation:** Use UUID event ids stored in the outbox row, plus a database epoch.
- **Verification status:** CONFIRMED BY EXECUTION (own sandbox)
- **Confidence:** High

### EV3-030: The back office is largely blind in sweepstakes mode

- **Severity:** MEDIUM
- **Module:** Back office reporting
- **File path:** casino/platform.py, casino/monitor.py, casino/web/backoffice.html
- **Function / lines:** player_profile L443-463; HealthMonitor._money L290-304; backoffice.html L127-160
- **Description:** The player page reads the ledger only from the cash account. The Money tab counts only the cash payments table, and GGR adds GC, SC and cash units together. Stuck payments have an API but no screen, and AML cases appear only as totals.
- **Technical evidence:** e04_api.py E32: a sweepstakes player with a $99.99 purchase and 4 postings showed 0 ledger rows and deposits 0; the Money tab showed deposits 0 and player liability 0; stakes of 500.00 GC + 1.00 SC were shown as 501.00. Search of backoffice.html for 'stuck': none.
- **Business impact:** Staff cannot answer a dispute or see liability on the main dashboard. (The Prizes tab does show SC totals correctly.)
- **Financial impact:** Misread revenue and liability.
- **Security impact:** Weak oversight.
- **Legal / compliance:** Dispute handling and recordkeeping.
- **Reproduction:** Run e04_api.py E32.
- **Recommended remediation:** Show GC/SC postings and purchases per player; separate figures by currency; add stuck-payment and AML case queues.
- **Verification status:** CONFIRMED BY EXECUTION (own sandbox)
- **Confidence:** High

### EV3-031: Rewards, free entry and sign-up ignore the location check

- **Severity:** MEDIUM
- **Module:** Geolocation
- **File path:** casino/api.py, casino/sweeps.py
- **Function / lines:** signup L383-402; ui_claim L518; ui_amoe_new L528; _claim L386-388; amoe_request L516-519
- **Description:** These paths pass the licence's home country to the geo check instead of the request's.
- **Technical evidence:** e10_misc.py with a geo header configured: country KP could sign up (bonus credited), claim the wheel and get a mail-in code, while play returned geo_blocked.
- **Business impact:** Value is granted to people the operator says it excludes.
- **Financial impact:** Small per account.
- **Security impact:** Farming from abroad.
- **Legal / compliance:** Sanctioned-country exposure: matter for counsel.
- **Reproduction:** Run e10_misc.py.
- **Recommended remediation:** Apply where() to every player POST route.
- **Verification status:** CONFIRMED BY EXECUTION (own sandbox)
- **Confidence:** High

### EV3-032: Mail-in codes expire by the date staff review them, not the date they were mailed or received

- **Severity:** MEDIUM
- **Module:** Free entry
- **File path:** casino/sweeps.py
- **Function / lines:** amoe_review L545-547
- **Description:** A valid card is refused when the operator's own queue is slower than 14 days, and there is no field for postmark or receipt date.
- **Technical evidence:** e03_sweeps.py E57: card reviewed on day 15: 'code_expired: ... reject it or ask the player to request a new one'.
- **Business impact:** Free entrants lose entries through operator delay; buyers are credited instantly.
- **Financial impact:** Small.
- **Security impact:** None.
- **Legal / compliance:** Potential legal exposure: free entry should not be disadvantaged. Matter for counsel.
- **Reproduction:** Run e03_sweeps.py E57.
- **Recommended remediation:** Record receipt date and test expiry against it; alert on queue age.
- **Verification status:** CONFIRMED BY EXECUTION (own sandbox)
- **Confidence:** High

### EV3-033: Staff command-line tools bypass the single-writer lock and can fork the audit chain

- **Severity:** MEDIUM
- **Module:** Operations
- **File path:** tools/create_staff.py, casino/staff.py, casino/platform.py
- **Function / lines:** create_staff.py L37, L49; StaffService.audit L223-237; _acquire_writer_lock L129-146
- **Description:** The tool builds a Platform without the lock while the server runs. audit() reads the last hash and inserts without a transaction, protected only by an in-process lock.
- **Technical evidence:** e08_live.py: the tool opened the live folder while a second server was refused. Two processes each writing 300 audit rows: verify_audit() = False in both runs, with 1 to 2 forked rows.
- **Business impact:** A false 'CHAIN BROKEN' that can never be repaired and hides real tampering.
- **Financial impact:** None direct.
- **Security impact:** Loss of audit evidence value.
- **Legal / compliance:** Audit trail.
- **Reproduction:** Run e08_live.py.
- **Recommended remediation:** Put audit() in BEGIN IMMEDIATE; have tools take the lock or call an admin API.
- **Verification status:** CONFIRMED BY EXECUTION (own sandbox); race forced with a tight loop
- **Confidence:** High on mechanism; low likelihood per tool run

### EV3-034: Cash withdrawals are paid automatically with no upper limit once 1x is wagered

- **Severity:** MEDIUM
- **Module:** Cash withdrawals
- **File path:** casino/payments.py
- **Function / lines:** request_withdrawal L224-253
- **Description:** No amount, velocity or first-withdrawal rule exists, and red+black roulette satisfies the wagering at a 2.7% cost.
- **Technical evidence:** e02_payments.py E36: over 90,000.00 paid with no hold after two hedged spins. The large balance was seeded by a direct ledger posting to imitate a win.
- **Business impact:** A game or account compromise is cashed out before anyone looks.
- **Financial impact:** Unbounded per request.
- **Security impact:** No circuit breaker.
- **Legal / compliance:** AML and safeguarding expectations are jurisdiction-dependent.
- **Reproduction:** Run e02_payments.py E36.
- **Recommended remediation:** Review tiers by amount and risk; daily payout ceiling; exclude hedged bets.
- **Verification status:** CONFIRMED BY EXECUTION (own sandbox)
- **Confidence:** High. Cash mode is off by default in prod.

### EV3-035: The maximum-win cap is undisclosed, takes the progressive jackpot, and jackpot pools are not in the ledger

- **Severity:** MEDIUM
- **Module:** Game rules / accounting
- **File path:** casino/games.py, casino/slots.py, casino/web/index.html
- **Function / lines:** _cap_payout L557-565; _JackpotCtx L668-698; TitanGold.extra L248-264
- **Description:** Wins are cut at 200x the maximum stake (100,000.00). The cap is applied after the jackpot pool has been reduced by the full prize, so the difference vanishes. The pool, funded by 1% of player stakes, is only a number in the jackpots table. The page animates the uncapped prize.
- **Technical evidence:** e05_games.py E20: a 300,000.00 pool pays 100,000.00 and the pool resets to 5,000.00; no jackpot account exists in the ledger; no max-win text in the page.
- **Business impact:** Advertised jackpot may not be paid in full.
- **Financial impact:** Player-funded jackpot liability is not recognised.
- **Security impact:** None.
- **Legal / compliance:** Potential consumer and accounting exposure.
- **Reproduction:** Run e05_games.py E20.
- **Recommended remediation:** Exempt or disclose the cap; deduct only what is paid; carry pools as a ledger liability.
- **Verification status:** CONFIRMED BY EXECUTION (own sandbox) (pool set by hand)
- **Confidence:** High; a pool above 100,000.00 needs very large play volume

### EV3-036: Responsible-gaming, tax, privacy and account-recovery functions are missing

- **Severity:** MEDIUM
- **Module:** Compliance scope
- **File path:** casino/compliance.py, casino/auth.py, casino/api.py
- **Function / lines:** whole modules
- **Description:** Not present: loss, wager and time limits, reality checks, session limits, winnings tax forms or withholding, data export, erasure or retention rules, email or phone on the account, password reset, terms acceptance records. The page promises 'We will email you' although no email is collected.
- **Technical evidence:** Schema dump and text search in e10_misc.py; index.html L3463; the sign-up checkbox (L862) is never sent to the server.
- **Business impact:** Cannot meet common operating requirements.
- **Financial impact:** Tax-reporting penalties; support cost.
- **Security impact:** Locked-out users have no recovery path.
- **Legal / compliance:** Missing evidence; jurisdiction-dependent; matter for counsel.
- **Reproduction:** Inspect schema.
- **Recommended remediation:** Build per target jurisdiction; store consent with version and time.
- **Verification status:** CONFIRMED BY CODE READING
- **Confidence:** High

### EV3-037: Integrity checks run inside requests under the global lock and grow with history

- **Severity:** MEDIUM
- **Module:** Performance
- **File path:** casino/api.py, casino/wallet.py, casino/staff.py
- **Function / lines:** ledger_health L737-740; bo_health L598-604; verify_chains L109-170
- **Description:** Any viewer can call the full-chain verification on the main connection while all play waits. Every overview refresh (15 s) also re-verifies the whole audit log.
- **Technical evidence:** e09_scale.py: GET /api/backoffice/ledger took about 0.6 s at 60,000 postings and 2.1 s at 180,000: linear.
- **Business impact:** Site-wide pauses that grow each week.
- **Financial impact:** None direct.
- **Security impact:** Low-privilege denial of service.
- **Legal / compliance:** None.
- **Reproduction:** Run e09_scale.py.
- **Recommended remediation:** Serve cached results from the monitor; verify incrementally on a read-only connection.
- **Verification status:** CONFIRMED BY EXECUTION (own sandbox)
- **Confidence:** High

### EV3-038: Transaction date and jurisdiction are outside the ledger hash

- **Severity:** LOW
- **Module:** Ledger integrity
- **File path:** casino/wallet.py
- **Function / lines:** chain_digest L94-98, post L343-344
- **Description:** The keyed hash covers type, currency, reference, player and key, but not created_at or jurisdiction.
- **Technical evidence:** e01_ledger.py E1c: both changed after dropping triggers; verify_chain() = [].
- **Business impact:** Back-dating is undetectable.
- **Financial impact:** Tax period and limit evidence.
- **Security impact:** Needs DB write access.
- **Legal / compliance:** Recordkeeping.
- **Reproduction:** Run e01_ledger.py.
- **Recommended remediation:** Add both to a v2 digest.
- **Verification status:** CONFIRMED BY EXECUTION (own sandbox)
- **Confidence:** High

### EV3-039: A broken audit chain raises no alert

- **Severity:** LOW
- **Module:** Monitoring
- **File path:** casino/monitor.py, casino/api.py
- **Function / lines:** run_once L158-201; bo_health L603
- **Description:** The background monitor never checks the audit chain; it only shows when someone opens the page.
- **Technical evidence:** e01_ledger.py E1d: verify_audit() False, alerts [].
- **Business impact:** Late discovery.
- **Financial impact:** None.
- **Security impact:** Weak detection.
- **Legal / compliance:** Audit trail.
- **Reproduction:** Run e01_ledger.py.
- **Recommended remediation:** Check it in run_once and send a critical alert.
- **Verification status:** CONFIRMED BY EXECUTION (own sandbox)
- **Confidence:** High

### EV3-040: Only 9 of 73 games have a two-sided return check

- **Severity:** LOW
- **Module:** Monitoring
- **File path:** casino/monitor.py
- **Function / lines:** EXPECTED_RTP L25-27, _games L258-288
- **Description:** Slots, cards and jackpot games are only flagged above 100%. A game paying far too little, or 99% instead of 95%, is not noticed.
- **Technical evidence:** e12_act.py: 9 of 73.
- **Business impact:** Mis-set games go unseen.
- **Financial impact:** Slow leakage.
- **Security impact:** None.
- **Legal / compliance:** Fairness monitoring.
- **Reproduction:** Read EXPECTED_RTP.
- **Recommended remediation:** Generate expected values from the exact calculation and the active setting.
- **Verification status:** CONFIRMED BY EXECUTION (own sandbox)
- **Confidence:** High

### EV3-041: Malformed Unicode in login or sign-up returns a server error

- **Severity:** LOW
- **Module:** API
- **File path:** casino/auth.py, casino/api.py
- **Function / lines:** _hash L36-37; login L404
- **Description:** A lone surrogate reaches encode() and raises.
- **Technical evidence:** e04_api.py: both requests returned 500.
- **Business impact:** Noise in error alerts.
- **Financial impact:** None.
- **Security impact:** Can trigger the error-spike alert.
- **Legal / compliance:** None.
- **Reproduction:** Send \ud800 in a JSON password.
- **Recommended remediation:** Reject surrogates in the request model.
- **Verification status:** CONFIRMED BY EXECUTION (own sandbox)
- **Confidence:** High

### EV3-042: Sign-up accepts an empty name and year-0001 birth dates; rejected applicants still get the bonus

- **Severity:** LOW
- **Module:** Onboarding
- **File path:** casino/api.py, casino/platform.py, casino/compliance.py
- **Function / lines:** SignupIn L112-119; register L190-194
- **Description:** No plausibility checks. A sanctions-rejected sweepstakes account is still enrolled and credited.
- **Technical evidence:** e04_api.py: empty name 'verified', 0001-01-01 accepted. e03_sweeps.py: rejected account holds 150,000 GC and 2 SC.
- **Business impact:** Bad data.
- **Financial impact:** Phantom balances.
- **Security impact:** None.
- **Legal / compliance:** Holding data of rejected people needs a retention rule.
- **Reproduction:** Run e04_api.py.
- **Recommended remediation:** Validate name and age range; credit only after KYC passes.
- **Verification status:** CONFIRMED BY EXECUTION (own sandbox)
- **Confidence:** High

### EV3-043: Double is offered but refused when the stake is above half the maximum

- **Severity:** LOW
- **Module:** Game rules
- **File path:** casino/games.py, casino/table_games.py
- **Function / lines:** act L630-632; Blackjack.view L227-233
- **Description:** The view lists 'double' without checking the stake limit.
- **Technical evidence:** e05_games.py E17b: actions included 'double'; result stake_out_of_range.
- **Business impact:** Player cannot make the move the game offers.
- **Financial impact:** Slightly worse return for high stakes.
- **Security impact:** None.
- **Legal / compliance:** Fairness of rules.
- **Reproduction:** Run e05_games.py.
- **Recommended remediation:** Allow doubling to 2x the maximum, or hide the action and say why.
- **Verification status:** CONFIRMED BY EXECUTION (own sandbox)
- **Confidence:** High

### EV3-044: Actions in open rounds are not idempotent, and the page never sends the play key

- **Severity:** LOW
- **Module:** Game API
- **File path:** casino/api.py, casino/web/index.html
- **Function / lines:** ui_act L484-488; index.html L3168, L2878, L3237
- **Description:** A retried 'hit' after a lost response draws again. The API supports a key for new rounds but the page does not use it.
- **Technical evidence:** e12_act.py: 2, 3, 4 cards after one hit and its retry. Search of index.html: no key on /api/play.
- **Business impact:** Unwanted moves on bad networks.
- **Financial impact:** One stake.
- **Security impact:** None.
- **Legal / compliance:** Disputes.
- **Reproduction:** Run e12_act.py.
- **Recommended remediation:** Send an action sequence number and a play key.
- **Verification status:** CONFIRMED BY EXECUTION (own sandbox)
- **Confidence:** High

### EV3-045: Stated returns are wrong for several games

- **Severity:** LOW
- **Module:** Game maths
- **File path:** casino/table_games.py, casino/games.py, casino/slots.py, README.md, casino/web/index.html
- **Function / lines:** table_games.py L15-16; games.py L16-21; README L136, L238; index.html L2693
- **Description:** Documentation gives about 95.9% for the Pairs side bet and about 96% for Dragonfire Throne, Gold of the Titans and Bingo Big Spin Booster.
- **Technical evidence:** Pairs: exact value 292/311 = 93.89%, simulation 93.91% +/- 0.49. Dragonfire Throne 97.26% +/- 0.44; Bingo Booster 93.85% +/- 0.85; Gold of the Titans 94.19% +/- 0.43 at a 100.00 stake (2.4M rounds each, e06_rtp_2400k.log).
- **Business impact:** Wrong figures in documentation; the exact-return test excludes the bespoke engines.
- **Financial impact:** None.
- **Security impact:** None.
- **Legal / compliance:** Disclosure accuracy.
- **Reproduction:** Run e05_games.py and e06_rtp.py.
- **Recommended remediation:** Correct the figures or the pays; add exact or large-sample tests for the bespoke engines.
- **Verification status:** CONFIRMED BY EXECUTION (own sandbox)
- **Confidence:** High

### EV3-046: Player and staff text that contradicts the server

- **Severity:** LOW
- **Module:** UI
- **File path:** casino/web/index.html, casino/web/backoffice.html
- **Function / lines:** index.html L892, L1338, L1518, L3463; backoffice.html L214, L221
- **Description:** Static text shows the literal '${GAME_COUNT}' in cash mode; the page allows 8-character passwords (server 10); stake buttons go down to 0.10 (minimum 1.00); staff help says fee 0-100 (server 0-50) and calls age_min 'Reserved' although platform.py L188 uses it.
- **Technical evidence:** Read in source; server rules confirmed in platform.py, auth.py and sweeps.py.
- **Business impact:** Confusion.
- **Financial impact:** None.
- **Security impact:** None.
- **Legal / compliance:** None.
- **Reproduction:** Read the lines.
- **Recommended remediation:** Generate limits from /api/config.
- **Verification status:** CONFIRMED BY CODE READING
- **Confidence:** High

### EV3-047: Documentation and test tools have drifted

- **Severity:** LOW
- **Module:** Docs / tests
- **File path:** README.md, tools/stress_test.py, tools/browser_smoke.py, tools/e2e_audit.py, tests/
- **Function / lines:** README L67, L212, L335 vs L373; stress_test.py L45; browser_smoke.py L139-140; e2e_audit.py L202, L339, L516
- **Description:** stress_test.py uses a 9-character password the server refuses, although README tells operators to run it before inviting people. browser_smoke.py expects shooter_rtp values that are now always empty. README contradicts itself on sweepstakes reconciliation. Three e2e checks cannot fail ('or True', literal True). Several tests send option 'side', which coin-flip ignores.
- **Technical evidence:** e10_misc.py: signup with 'password1' = 422 weak_credentials.
- **Business impact:** False confidence.
- **Financial impact:** None.
- **Security impact:** None.
- **Legal / compliance:** None.
- **Reproduction:** Run e10_misc.py.
- **Recommended remediation:** Run the tools in CI; remove vacuous checks; reject unknown options.
- **Verification status:** CONFIRMED BY EXECUTION (own sandbox) for stress_test.py; others by reading
- **Confidence:** High

### EV3-048: Lobby search text is written to the page unescaped; tokens sit in localStorage and the CSP allows inline script

- **Severity:** LOW
- **Module:** Web security
- **File path:** casino/web/index.html, casino/api.py
- **Function / lines:** index.html L3088-3096 (search), L1267 (token); api.py L276-279
- **Description:** The search box value goes into innerHTML without escH. Only the person typing can trigger it, because no link or stored value fills the box, so it is self-inflicted today. It would run, because inline script is allowed, and could read the 12-hour token. All other user text I traced is escaped.
- **Technical evidence:** Read in source, not run in a browser. Headers captured in e08_live.py; 413 responses lack them.
- **Business impact:** None today.
- **Financial impact:** Account takeover if an XSS appears.
- **Security impact:** Defence in depth.
- **Legal / compliance:** None.
- **Reproduction:** Inspect headers.
- **Recommended remediation:** Escape the search text; move scripts to files and use nonces; consider HttpOnly cookies.
- **Verification status:** CONFIRMED BY CODE READING
- **Confidence:** High

### EV3-049: The Grand jackpot's share of the return shrinks as stakes rise above 10.00

- **Severity:** INFORMATIONAL
- **Module:** Game maths
- **File path:** casino/slots.py
- **Function / lines:** TitanGold L233-264
- **Description:** The Grand pays in full from a 10.00 stake, so its share of the return shrinks as stakes rise above that.
- **Technical evidence:** e14_grand.py: at the 5,000.00 seed the Grand adds 2.86 points of return at a 10.00 stake, 0.29 at 100.00 and 0.06 at 500.00. The page does say it pays in full at 10.00 or more.
- **Business impact:** None.
- **Financial impact:** None.
- **Security impact:** None.
- **Legal / compliance:** Disclosure choice.
- **Reproduction:** Read code.
- **Recommended remediation:** State return by stake in certified maths.
- **Verification status:** CONFIRMED BY EXECUTION (own sandbox)
- **Confidence:** High

### EV3-050: Pending approvals never expire and cannot be withdrawn; a credit is approved even if the player was suspended meanwhile

- **Severity:** INFORMATIONAL
- **Module:** Back office
- **File path:** casino/platform.py, casino/staff.py
- **Function / lines:** bo_decide L345-373
- **Description:** Old requests stay executable, and decision-time state is not re-checked for credits.
- **Technical evidence:** e02_payments.py E39: suspended player credited 2,000.00 on approval.
- **Business impact:** Stale decisions.
- **Financial impact:** Funds remain unwithdrawable while suspended.
- **Security impact:** None.
- **Legal / compliance:** None.
- **Reproduction:** Run e02_payments.py E39.
- **Recommended remediation:** Expire requests; re-check at decision.
- **Verification status:** CONFIRMED BY EXECUTION (own sandbox)
- **Confidence:** High

## 15. The 17 financial questions

| # | Question | Answer | Evidence |
|---|---|---|---|
| 1 | Unique id per monetary transaction | **PASS** | UUID transaction ids and unique idempotency keys (`transactions` schema); payment, purchase and redemption ids are UUIDs |
| 2 | Idempotent operations | **PARTIAL** | True replays are safe; a mismatched reuse is silently accepted (EV3-018), round actions have no key (EV3-044) |
| 3 | Wallet mutations traceable | **PASS** | Every balance change comes from postings with type and reference; balances equalled postings in all runs. Jackpot pools sit outside the ledger (EV3-035) |
| 4 | Ledger cannot be silently modified or deleted | **FAIL** | Forged without the key and accepted after a restart (EV3-003) |
| 5 | Reversals are compensating entries | **PARTIAL** | Yes for withdrawals and redemptions; none exist for deposits, purchases or wrong credits (EV3-011) |
| 6 | Concurrency cannot create inconsistent balances | **PASS** | Writer lock refused a second server; two processes with the lock overridden stayed consistent (e13_twoproc.py). Audit log is the exception (EV3-033) |
| 7 | Decimal-safe values | **PASS** | Integer amounts, strict input types, exact scaling. Slot sums use floats and are floored with a tolerance; no error seen |
| 8 | Promo separated from redeemable | **PARTIAL** | Separate accounts, but play-through is pooled over a lifetime (EV3-002) |
| 9 | Cash separated from non-cash | **PASS** | Separate accounts and currencies; mixing refused. Dashboard totals do mix them (EV3-030) |
| 10 | Pending not treated as available | **PASS** | Pending funds are in separate accounts and cannot be wagered |
| 11 | PSP records reconcilable | **PARTIAL** | Good break detection; manual run, blocks the report, no refunds or chargebacks (EV3-011, 028) |
| 12 | Failures leave no partial state | **PARTIAL** | Bets and sign-up roll back fully; an interrupted approval strands funds (EV3-017) |
| 13 | Webhooks authenticated and replay-safe | **FAIL** | No webhooks exist, so asynchronous results cannot be received (EV3-011) |
| 14 | Admin adjustments authorized and auditable | **PARTIAL** | Roles, caps and approvals work; free entry escapes them (EV3-026) and the log can be rewritten (EV3-004) |
| 15 | Game outcomes cannot create unauthorized credits | **PARTIAL** | No path found in normal running; predictable after a restore (EV3-005) |
| 16 | A redemption cannot be processed twice | **PARTIAL** | Two approvals cannot both win; the resolver can refund while the PSP pays (EV3-006) |
| 17 | Complete audit trail | **PARTIAL** | Broad coverage; erasable (EV3-004), can be forked by tools (EV3-033), player ledger hidden from staff in sweepstakes mode (EV3-030) |

Total: 6 PASS, 9 PARTIAL, 2 FAIL.

## 16. Strengths I verified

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

# Debate round 3: Evaluator, final position

Scripts and logs: `debate/evaluator_r3/`. "Read" means not executed. Both Phase 1 reports are unchanged. I read the Tester's round 2 file before testing, so nothing here is blind.

## 1. Summary

- **The Tester's four new findings are all real.** I narrow TS3-044 and lower TS3-046 to LOW.
- **Combined chain: I revise to HIGH plus an absolute launch blocker.** That closes the last severity dispute from round 2.
- **One unresolved item:** TS3-046, LOW against MEDIUM.
- **Six new findings, EV3-054 to EV3-059.** Three are MEDIUM. The Tester has not checked them.
- **All 17 answers match.**

## 2. The Tester's new findings

| ID | Tried to refute with | Result | My severity |
|---|---|---|---|
| TS3-044 deleted newest rows are forgotten | Another player betting between the target row and the deletion; looking for traces | **CONFIRMED, but narrower than written** | MEDIUM, agreed |
| TS3-045 action and audit row saved separately | Checking whether only a crash can cause it | **CONFIRMED, slightly wider** | LOW, agreed |
| TS3-046 cash model live in sweepstakes-only production | The launchers' real settings; a production start with location checking on | **CONFIRMED only with location checking off** | **LOW, not agreed** |
| TS3-047 stale approval overwrites a newer setting | Looking for a trace or warning | **CONFIRMED** | LOW, agreed |

**TS3-044** (`r3.log`)
- Audit log: after the newest row was deleted, `verify_audit()` went False, then True after one write.
- Ledger: a losing bet was removed and the next bet cleaned both chains, **when nobody else had played**. With **one** later bet by another player, the house account stayed broken, because the deleted row was no longer its newest.
- So on a busy site the ledger half has a window of seconds. The audit log also has one shared chain, but far fewer writes.
- Traces remain: a gap in the audit row ids, and stakes in `game_rounds` that exceed the ledger's by the deleted bet. Nothing compares either today.
- Not to be confused with EV3-004: there the head is deleted too, and the next write exposes it.

**TS3-045**
- An ordinary error is enough. With the audit write failing as "database is locked", the API returned 500 while the redemption was **paid**, with no audit row. `decided_by` did record the approver.
- With a failed audit write the segregation row for free entry survived. It is lost only if the process stops earlier, as the Tester found.

**TS3-046**
- `run.bat` runs dev mode, where cash sign-up is open, and `run_trial.bat` runs production mode on the same `demo-data` folder. I reproduced 201 for deposit, play and withdrawal using those settings.
- `run_trial.bat` also sets `CASINO_ALLOW_NO_GEO=1`. With a location header configured, the same account got `geo_blocked` on all three calls, because the cash licences allow only the fictional countries AA and BB.
- It therefore needs leftover accounts **and** location checking off, which is the acknowledged closed-trial setup with a mock PSP. README tells operators to use a fresh folder.
- LOW. It becomes MEDIUM once a real licence is added to `jurisdictions.json`.
- I accept the main point: "cash is off in production" was too strong, in my reports as well.

**TS3-047**
- The approver saw "1 -> 5" while the live value was 2, and 5 was applied. The audit row does record the true old value (2), so it can be traced afterwards.

## 3. The combined chain: CRITICAL or HIGH?

**I revise to HIGH, absolute launch blocker.** Reasons:

1. **Consistency.** I lowered EV3-006 to MEDIUM because its loss depends on a real PSP misbehaving. The six-figure loss here depends on real cards being disputed. I cannot apply one rule there and another here.
2. **What was executed** is the arbitrage: $2,536 in my run and $1,944 in the Tester's, on about $100,000 of purchases. The larger figure is arithmetic on an event nobody could run.
3. **BRIEF.md asks for severity based on evidence and actual platform context.** Today that is a mock PSP that acknowledges itself at start-up.

**Where I do not accept the Tester's argument.** "Only the 2 to 5% is a property of this code" is too narrow. These are also properties of this code, and they turn an ordinary dispute risk into a full loss of principal:
- cash out on the day of purchase, up to $7,000 per account, with no cooling period or velocity rule;
- no stored card, address or person key, so accounts cannot be linked before or after;
- no dispute state, so coins and payouts stay as they are;
- a reviewer's player page showing deposits 0 for someone who spent $5,000.

I concede that "the reviewer sees nothing" was wrong. The Prizes tab totals, the staked and paid figures, and a name search all give clues. None is shown as a warning.

**Condition, agreed by both sides:** if a real PSP is connected while EV3-001, 002, 008, 011 or 015 is open, the chain should be rated **CRITICAL**.

## 4. Corrections I accept

| Item | Correction |
|---|---|
| Question 12 | I said two narrow gaps. The Tester's sweep shows **eight** rows that leave something behind. I reproduced five of them my own way: 4 of 48 returns changed, streak paid but not counted, a rejection leaving its case open, a credit left pending (approving again did not pay twice), and a missing audit row. The answer stays PARTIAL |
| EV3-009 reasoning | "Nothing there can create a case" was too strong. MEDIUM stands, and the staff note is the leak that matters, since suspension is the only tool staff have |
| EV3-051 condition | A $2,000 package does open a case (`r3.log`). The correct wording is "with default packages and only sweepstakes accounts" |
| TS3-039 cause | Abandoned rounds are a better explanation than my hand-timing model |

## 5. New findings from the final sweep

**EV3-054 [MEDIUM] The free-entry queue hides newer codes once 200 are waiting**
- Location: `casino/sweeps.py` amoe_queue L557-560 (oldest first, LIMIT 200); `casino/web/backoffice.html` L200-203 (no search or paging).
- Evidence: 200 players took a code and mailed nothing. The 201st code, whose card arrived, was not in the list (201 waiting, 200 shown).
- Impact: codes never close by themselves, so normal use fills the list. Staff must reject older codes, some still valid, to reach a card in hand. Codes also expire on the review date (EV3-032). This is the no-purchase route, so it is a potential legal exposure for counsel.
- Fix: look up by code, add paging, expire old codes automatically. Executed at service level; page read. Confidence: high.

**EV3-055 [MEDIUM] Tiny redemption requests can hide other players' redemptions**
- Location: `casino/sweeps.py` redemption_queue L724-729 (LIMIT 200), minimum 0 by default; same pattern in `casino/staff.py` list_approvals L277-282 (latest 100 of any status).
- Evidence: 200 requests of 0.01 SC pushed an honest 50.00 SC request out of the queue. Separately, one pending approval disappeared after 100 newer decided ones.
- Impact: one player with 2.00 redeemable SC, returned on rejection, can keep refilling the list at 20 requests a minute. Staff need one click per item.
- Fix: a minimum amount, a limit on open requests per player, paging, and pending items first. Executed at service level. Confidence: high.

**EV3-056 [MEDIUM] No payout destination exists**
- Location: `casino/payments.py` MockPSP.payout L81 (amount, currency, reference only); `casino/web/index.html` L3437, L3457.
- Evidence: no table holds a card, bank or account reference. The page says prizes are paid "to your verified payout account".
- Impact: payouts cannot be addressed, checked against the player's name, or limited to the funding card. A real adapter needs new data, screens and checks, not just a swap.
- Fix: a verified payout method per player with change controls. Schema executed; text read. Confidence: high.

**EV3-057 [LOW] Changing one field of a setting resets the others to factory values**
- Location: `casino/sweeps.py` _validate L157 (`{**base, **v}` with base = defaults).
- Evidence: with a real address and 7 SC set, an approved change of only `per_day` restored the placeholder address and 5 SC. The approver saw only `{"per_day":2}` as the new value.
- LOW because the page normally sends the whole object. Fix: merge with the current value and show the full result. Executed. Confidence: high.

**EV3-058 [LOW] Production starts with two-person control switched off, or with a single admin**
- Location: `casino/platform.py` startup_problems L65-85.
- Evidence: `two_person=False` with one staff account gave no problems. The count also accepts any role, so no admin is needed.
- Fix: warn, or require acknowledgement as for the mocks. Executed. Confidence: high.

**EV3-059 [INFORMATIONAL] Play replies expose the return setting the owner says is hidden**
- Location: `casino/games.py` L462, L468, L472. Evidence: `rtp_bp: 9600` in a normal reply. Decide on disclosure (EV3-012), then make the API match.

**Tried and held:** 600 play requests dropped by the client mid-request, mixed with 600 normal ones on a live server: all 1,200 rounds stored, chains valid, no repeated nonce (`r3_abort.log`).

## 6. The 17 questions

No differences remain. PASS: 1, 3, 6, 7, 9, 10. PARTIAL: 2, 5, 8, 11, 12, 14, 15, 16, 17. FAIL: 4, 13.

## 7. Final disposition

| Id | Title | Duplicate / related | My final | Tester current | Status | Agreement | Evidence | Preconditions |
|---|---|---|---|---|---|---|---|---|
| EV3-001 | $99.99 package pays more than it costs | dup TS3-001 | HIGH | HIGH | CONFIRMED | Agreed | executed, calculated | Default prices and limits; staff approve payout |
| EV3-002 | Play-through can be pre-paid | dup TS3-002 | HIGH | HIGH | CONFIRMED | Agreed | executed | Surplus SC wagering |
| EV3-003 | Ledger forged without the key, accepted after a start | rel TS3-022, 023, 044 | HIGH | HIGH | CONFIRMED | Agreed | executed | Database write access; a later app or tool start |
| EV3-004 | Audit log erased and re-chained | rel TS3-023, 044 | HIGH | HIGH | CONFIRMED | Agreed | executed | Database write access; a start before the next audit row |
| EV3-005 | Restore replays seen random numbers | dup TS3-003; rel TS3-039 | HIGH | HIGH | CONFIRMED | Agreed | executed | Restore with the seed still active |
| EV3-006 | Payout grace period measured from the request | dup TS3-015 | MEDIUM | MEDIUM | CONFIRMED | Agreed | executed, PSP simulated | PSP timeout, late execution, cancel wrongly reported as done |
| EV3-007 | Excluded or blocked players cannot redeem | dup TS3-018 | HIGH | HIGH | CONFIRMED | Agreed | executed | Player holds redeemable SC |
| EV3-008 | New account bypasses exclusion and per-person limits | dup TS3-006; rel TS3-013 | HIGH | HIGH | CONFIRMED | Agreed | executed | None |
| EV3-009 | Compliance notes returned to the player | rel EV3-051 | MEDIUM | MEDIUM | CONFIRMED | Agreed | executed | Suspended or rejected player; AML text needs an existing case |
| EV3-010 | Repeated valid logins stall the site | rel TS3-027 | HIGH | HIGH | CONFIRMED | Agreed | executed | One valid account |
| EV3-011 | No refund, chargeback or webhook | dup TS3-005 | HIGH | HIGH | CONFIRMED | Agreed | read, executed | Real PSP |
| EV3-012 | Paytable unchanged when the return is lowered | rel TS3-040 | HIGH | HIGH | CONFIRMED | Agreed | executed | Two admins lower the setting; no effect at 96% |
| EV3-013 | State is self-declared | dup TS3-007 (part) | HIGH | HIGH | CONFIRMED | Agreed | executed | None |
| EV3-014 | Prod starts with a placeholder free-entry address | rel EV3-054, 057 | MEDIUM | MEDIUM | CONFIRMED | Agreed | executed | Operator skips the documented step |
| EV3-015 | AML rules inert in sweepstakes mode | dup TS3-008, TS3-011 | HIGH | HIGH | CONFIRMED | Agreed | executed | Default packages |
| EV3-016 | PSP, KYC, sanctions and geo are mocks (launch condition) | - | HIGH | HIGH | CONFIRMED, launch condition | Agreed | read, executed | Known and acknowledged at start-up |
| EV3-017 | 'approved' payout stranded by a crash | dup TS3-004 | MEDIUM | MEDIUM | CONFIRMED | Agreed | executed | Crash in a millisecond window |
| EV3-018 | Mismatched idempotency keys accepted | rel TS3-010, 034 | MEDIUM | MEDIUM | CONFIRMED | Agreed | executed | Client reuses a key |
| EV3-019 | Redemption fee read at payout | dup TS3-016 | MEDIUM | MEDIUM | CONFIRMED | Agreed | executed | Fee changed while a request is open |
| EV3-020 | Rejecting one withdrawal clears another's AML case | - | MEDIUM | MEDIUM | CONFIRMED | Agreed | executed | Cash account, two held withdrawals |
| EV3-021 | 'Reported' case releases funds; one person can do both steps | - | MEDIUM | MEDIUM | CONFIRMED | Agreed | executed | An AML case exists |
| EV3-022 | Excluded player can double | dup TS3-017 | MEDIUM | MEDIUM | CONFIRMED | Agreed | executed | Open round at exclusion |
| EV3-023 | Winning open rounds forfeited after 24 h | dup TS3-019 | MEDIUM | MEDIUM | CONFIRMED | Agreed | executed | Round left open or player suspended |
| EV3-024 | Oversized game options fill the disk | dup TS3-009 | HIGH | HIGH | CONFIRMED | Agreed | executed on a 60 MB volume | One free account |
| EV3-025 | Staff and proxy login lock-outs | rel TS3-038 a, e | MEDIUM | MEDIUM | CONFIRMED | Agreed | executed | Shared address, or proxy header not trusted |
| EV3-026 | Free-entry approvals uncapped, one person | dup TS3-025 | MEDIUM | MEDIUM | CONFIRMED | Agreed | executed | Finance role; a second person pays out |
| EV3-027 | VIP grants escape the ceiling; bad settings accepted | dup TS3-036; rel TS3-038 c | MEDIUM | MEDIUM | CONFIRMED | Agreed | executed | Two admins approve |
| EV3-028 | Pipeline stops before the regulator report | - | MEDIUM | MEDIUM | CONFIRMED | Agreed | executed | Open PSP break, chargeback row, or no round ever |
| EV3-029 | Event ids reused after a restore | dup TS3-028 | MEDIUM | MEDIUM | CONFIRMED | Agreed | executed | Restore with the lake kept |
| EV3-030 | Back office blind in sweepstakes mode | dup TS3-026, TS3-029 | MEDIUM | MEDIUM | CONFIRMED | Agreed | executed | Sweepstakes mode |
| EV3-031 | Rewards, free entry and sign-up skip geo | dup TS3-007 (part) | MEDIUM | MEDIUM | CONFIRMED | Agreed | executed | Geo header configured |
| EV3-032 | Mail-in codes expire on review date | rel EV3-054 | MEDIUM | MEDIUM | CONFIRMED | Agreed | executed | Review later than 14 days |
| EV3-033 | Staff tools can fork the audit chain | dup TS3-024 | MEDIUM | MEDIUM | CONFIRMED | Agreed | executed, race forced | Tool and server write together |
| EV3-034 | Cash payouts automatic with no ceiling | - | MEDIUM | MEDIUM | CONFIRMED | Agreed | executed, balance seeded | Cash account, 1x wagered |
| EV3-035 | Win cap undisclosed; takes jackpot money | dup TS3-020; rel TS3-041 | MEDIUM | MEDIUM | CONFIRMED | Agreed | executed, pool set by hand | Win above 100,000.00 |
| EV3-036 | RG, tax, privacy and recovery functions missing | - | MEDIUM | MEDIUM | CONFIRMED | Agreed | read | None |
| EV3-037 | Integrity scans block play | dup TS3-027 | MEDIUM | MEDIUM | CONFIRMED | Agreed | executed | Viewer role; long history |
| EV3-038 | Dates and jurisdiction unsigned; approvals rewritable | dup TS3-022 | MEDIUM | MEDIUM | CONFIRMED | Agreed | executed | Database write access |
| EV3-039 | Broken audit chain raises no alert | rel TS3-044 | LOW | LOW | CONFIRMED | Agreed | executed | Tampering or a fork |
| EV3-040 | Only 9 of 73 games have a two-sided check | - | LOW | LOW | CONFIRMED | Agreed | executed | None |
| EV3-041 | Malformed Unicode gives 500 | - | LOW | LOW | CONFIRMED | Agreed | executed | None |
| EV3-042 | Empty name and year-1 birth dates accepted | - | LOW | LOW | CONFIRMED | Agreed | executed | None |
| EV3-043 | Double offered, then refused | dup TS3-033 | LOW | LOW | CONFIRMED | Agreed | executed | Stake above half the maximum |
| EV3-044 | Round actions not idempotent; page sends no key | dup TS3-034 | LOW | LOW | CONFIRMED | Agreed | executed, read | Lost reply |
| EV3-045 | Stated returns wrong for some games | rel TS3-040 | LOW | LOW | CONFIRMED | Agreed | calculated, simulated | None |
| EV3-046 | Page text contradicts the server | dup TS3-042 | LOW | LOW | CONFIRMED | Agreed | read; part in a browser | None |
| EV3-047 | Docs and test tools drifted | rel TS3-042 | LOW | LOW | CONFIRMED | Agreed | executed, read | None |
| EV3-048 | Search text unescaped (self-inflicted only) | - | LOW | LOW | CONFIRMED | Agreed | executed by Tester, read by me | User types the markup |
| EV3-049 | Grand jackpot share depends on stake | rel TS3-043 | INFORMATIONAL | INFORMATIONAL | CONFIRMED | Agreed | calculated | Stake above 10.00 |
| EV3-050 | Stale approvals; suspended player credited | dup TS3-037; rel TS3-047 | LOW | LOW | CONFIRMED | Agreed | executed | Old or outdated request |
| EV3-051 | Nobody can open an AML case | rel EV3-015 | MEDIUM | MEDIUM | CONFIRMED | Agreed | read, executed | Default packages and only sweepstakes accounts |
| EV3-052 | Double-click sends two deposits or withdrawals | rel TS3-030 | LOW | LOW | CONFIRMED | Agreed | executed in a browser | Cash account |
| EV3-053 | Payout reported on the request date | - | LOW | LOW | CONFIRMED | Agreed | executed | Cash withdrawal held, then paid |
| EV3-054 | Free-entry queue hides newer codes after 200 | rel EV3-032 | MEDIUM | none | NEW, UNCHECKED BY TESTER | Awaiting Tester's check | executed | 200 older codes still issued |
| EV3-055 | Tiny redemptions hide other players' requests | - | MEDIUM | none | NEW, UNCHECKED BY TESTER | Awaiting Tester's check | executed | 2.00 redeemable SC |
| EV3-056 | No payout destination exists | rel EV3-011, 016 | MEDIUM | none | NEW, UNCHECKED BY TESTER | Awaiting Tester's check | read, executed | Real PSP |
| EV3-057 | Partial settings change resets other fields | rel EV3-014 | LOW | none | NEW, UNCHECKED BY TESTER | Awaiting Tester's check | executed | Change sent through the API with missing fields |
| EV3-058 | Prod starts with two-person control off or one admin | - | LOW | none | NEW, UNCHECKED BY TESTER | Awaiting Tester's check | executed | Operator setting |
| EV3-059 | Play replies expose the hidden return setting | rel EV3-012 | INFORMATIONAL | none | NEW, UNCHECKED BY TESTER | Awaiting Tester's check | executed | None |
| TS3-001 | $99.99 package pays more than it costs | dup EV3-001 | HIGH | HIGH | CONFIRMED | Agreed | executed, calculated | As EV3-001 |
| TS3-002 | Play-through banked | dup EV3-002 | HIGH | HIGH | CONFIRMED | Agreed | executed | As EV3-002 |
| TS3-003 | Restore replays random numbers | dup EV3-005 | HIGH | HIGH | CONFIRMED | Agreed | executed | As EV3-005 |
| TS3-004 | 'approved' payout stranded | dup EV3-017 | MEDIUM | MEDIUM | CONFIRMED | Agreed | executed | As EV3-017 |
| TS3-005 | No refund, chargeback or debit path | dup EV3-011 | HIGH | HIGH | CONFIRMED | Agreed | read, executed | Real PSP |
| TS3-006 | Exclusion bypassed by a new account | dup EV3-008 | HIGH | HIGH | CONFIRMED | Agreed | executed | None |
| TS3-007 | State self-declared; geo skipped | dup EV3-013, EV3-031 | HIGH | HIGH | CONFIRMED | Agreed | executed | None |
| TS3-008 | No real-time AML rule can fire | dup EV3-015 | HIGH | HIGH | CONFIRMED | Agreed | executed | Default packages |
| TS3-009 | Any player can fill the disk | dup EV3-024 | HIGH | HIGH | CONFIRMED | Agreed | executed | One free account |
| TS3-010 | Unconfirmed purchase shown as approved | rel EV3-018 | MEDIUM | MEDIUM | CONFIRMED | Agreed | executed (API by me, browser by Tester) | PSP timeout, then retry |
| TS3-011 | Batch AML flags every redeemer | dup EV3-015 (part) | MEDIUM | MEDIUM | CONFIRMED | Agreed | executed | Sweepstakes mode |
| TS3-012 | Regulator report overstates active players | - | MEDIUM | MEDIUM | CONFIRMED | Agreed | executed | Player uses more than one game |
| TS3-013 | Sign-up bonus farming | rel EV3-008 | MEDIUM | MEDIUM | CONFIRMED | Agreed | executed by Tester | Many accounts; staff approve payouts |
| TS3-014 | AML case lost in a crash | rel EV3-017 | LOW | LOW | CONFIRMED | Agreed | executed | Crash in a millisecond window; cash account |
| TS3-015 | Grace period from request date | dup EV3-006 | MEDIUM | MEDIUM | CONFIRMED | Agreed | executed | As EV3-006 |
| TS3-016 | Redemption fee not stored | dup EV3-019 | MEDIUM | MEDIUM | CONFIRMED | Agreed | executed | As EV3-019 |
| TS3-017 | Excluded player can double | dup EV3-022 | MEDIUM | MEDIUM | CONFIRMED | Agreed | executed | As EV3-022 |
| TS3-018 | Excluded players cannot redeem | dup EV3-007 | HIGH | HIGH | CONFIRMED | Agreed | executed | As EV3-007 |
| TS3-019 | Winning open rounds forfeited | dup EV3-023 | MEDIUM | MEDIUM | CONFIRMED | Agreed | executed | As EV3-023 |
| TS3-020 | Win cap undisclosed | dup EV3-035 | MEDIUM | MEDIUM | CONFIRMED | Agreed | executed | As EV3-035 |
| TS3-021 | Wrong ledger key accepted at start | - | MEDIUM | MEDIUM | CONFIRMED | Agreed | executed | Mistyped key or trailing whitespace |
| TS3-022 | INSERT OR REPLACE bypass; unsigned fields | dup EV3-038 | MEDIUM | MEDIUM | CONFIRMED | Agreed | executed | Database write access |
| TS3-023 | Rollback with old signed heads undetected | rel EV3-003, 004, TS3-044 | MEDIUM | MEDIUM | CONFIRMED | Agreed | executed | Write access and an older copy |
| TS3-024 | Staff tool can fork the audit chain | dup EV3-033 | MEDIUM | MEDIUM | CONFIRMED | Agreed | executed, race forced | As EV3-033 |
| TS3-025 | Free-entry approvals uncapped | dup EV3-026 | MEDIUM | MEDIUM | CONFIRMED | Agreed | executed | As EV3-026 |
| TS3-026 | Money figures empty or mixed | dup EV3-030 | MEDIUM | MEDIUM | CONFIRMED | Agreed | executed | Sweepstakes mode |
| TS3-027 | Back-office pages freeze play | dup EV3-037 | MEDIUM | MEDIUM | CONFIRMED | Agreed | executed | As EV3-037 |
| TS3-028 | Event ids reused after a restore | dup EV3-029 | MEDIUM | MEDIUM | CONFIRMED | Agreed | executed | As EV3-029 |
| TS3-029 | No screen for stuck payments | dup EV3-030 (part) | MEDIUM | MEDIUM | CONFIRMED | Agreed | read; browser by Tester | A stuck payment |
| TS3-030 | Double-click credits twice | rel EV3-052 | MEDIUM | MEDIUM | CONFIRMED | Agreed | executed in a browser | Finance user double-clicks |
| TS3-031 | RG markers mix coins; limit hits unseen | rel EV3-015 | MEDIUM | MEDIUM | CONFIRMED | Agreed | executed | Sweepstakes mode |
| TS3-032 | False tamper alarm after an upgrade | - | LOW | LOW | CONFIRMED | Agreed | executed | Database older than the balance cache |
| TS3-033 | Double offered, then refused | dup EV3-043 | LOW | LOW | CONFIRMED | Agreed | executed | As EV3-043 |
| TS3-034 | Play idempotency incomplete | dup EV3-044; rel EV3-018 | LOW | LOW | CONFIRMED | Agreed | executed, read | Retry |
| TS3-035 | GC balance labelled SC | - | LOW | LOW | CONFIRMED | Agreed | read; browser by Tester | Coin switched with a round open |
| TS3-036 | VIP grants outside the ceiling | dup EV3-027 | MEDIUM | MEDIUM | CONFIRMED | Agreed | executed | Two admins |
| TS3-037 | Suspended players receive credits | dup EV3-050 | LOW | LOW | CONFIRMED | Agreed | executed (credit); read (free entry) | Suspension after the request |
| TS3-038 | Operational security gaps (part a: MEDIUM) | rel EV3-025, 027 | LOW | LOW | CONFIRMED | Agreed | executed in part, read | Varies by part |
| TS3-039 | Open round blocks seed rotation | rel EV3-005 | MEDIUM | MEDIUM | CONFIRMED | Agreed | executed, modelled | Any open table round |
| TS3-040 | Recorded return differs from actual | rel EV3-012, 045 | LOW | LOW | CONFIRMED | Agreed | calculated | None |
| TS3-041 | No constraints or tamper evidence on other tables | rel EV3-035 | LOW | LOW | CONFIRMED | Agreed | read; executed by Tester | Database write access |
| TS3-042 | Wrong messages and launcher details | dup EV3-046; rel EV3-047 | LOW | LOW | CONFIRMED | Agreed | read; part in a browser | None |
| TS3-043 | Jackpot gives players an edge above a pool of about 10,318 | rel EV3-049 | INFORMATIONAL | INFORMATIONAL | CONFIRMED | Agreed | calculated | Pool above the threshold |
| TS3-044 | Deleted newest rows forgotten after a write | rel EV3-003, 004, 039 | MEDIUM | MEDIUM | CONFIRMED | Agreed | executed | Write access; row still newest on every account it touched |
| TS3-045 | Staff action and audit row saved separately | rel EV3-017 | LOW | LOW | CONFIRMED | Agreed | executed | Crash or audit write error |
| TS3-046 | Cash model live for old accounts in sweepstakes-only prod | rel EV3-034 | LOW | MEDIUM | CONFIRMED | **UNRESOLVED - TECH LEAD DECISION REQUIRED** | executed | Leftover cash accounts AND location checking off |
| TS3-047 | Stale approval overwrites a newer setting | rel EV3-050 | LOW | LOW | CONFIRMED | Agreed | executed | Two overlapping requests |

**Script check** (`evaluator_r3/table.py`): 106 rows, EV3-001 to 059 and TS3-001 to 047, none missing.

| Ratings (mine) | HIGH | MEDIUM | LOW | INFORMATIONAL |
|---|---|---|---|---|
| EV3 (59) | 14 | 28 | 15 | 2 |
| TS3 (47) | 9 | 24 | 13 | 1 |
| Distinct findings (78) | 14 | 37 | 24 | 3 |

28 Tester findings are marked as duplicates of an EV3 finding and are left out of the last row. EV3-016 is counted under HIGH although both sides call it a launch condition. The chain in section 3 is not counted.

## 8. Limits

- Nobody has checked EV3-054 to 059.
- TS3-044 was tested with one other player, not under real traffic.
- The launcher files were read; I reproduced their settings on Linux and did not run them on Windows.
- "Executed by Tester" marks results I did not repeat.
- We used similar tools and read each other's work. Shared blind spots are likely, and legal effects are for counsel.

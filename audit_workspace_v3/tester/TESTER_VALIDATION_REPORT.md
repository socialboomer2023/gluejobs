# Tester: validation of the Evaluator's findings (Phase 4)

## 1. Result

| Status | Count |
|---|---|
| CONFIRMED | 48 |
| PARTIALLY CONFIRMED | 2 |
| REJECTED | 0 |
| UNVERIFIED | 0 |
| DUPLICATE | 0 |
| NEEDS FURTHER INVESTIGATION | 0 |

I found no false finding among the 50. Two are only partly right (EV3-028, EV3-045). Four severities remain disputed (section 5). On four others I moved to the Evaluator's rating (EV3-007, 017, 025, 027).

**This validation is not blind.** In Phase 1, after my findings were written, I ran `pgrep -af` to check my own jobs, and it printed an Evaluator process's command line with its experiment script. I had therefore seen parts of the experiments behind EV3-005, 012, 018, 023, 035, 043 and 045 before this phase. No finding of mine was added or changed because of it. In this phase I also read the Evaluator's full report and some logs before writing my tests, as the assignment allows. I tracked only my own process ids.

**How I worked.** I read the cited code in Phase 1 and rechecked specific points now. Evidence comes from my own scripts; I ran none of the Evaluator's. Overlap with a TS3 finding is shown as a cross-reference, not as DUPLICATE: no EV3 finding fully repeats another EV3 finding. Where a sub-claim was only read or not run, the entry says so. Test paths are under `tester/tests/`.

## 2. EV3-001 against TS3-001: which figure is right?

Both are right; they measure different things. The Evaluator gives profit per **account per day** (50 packages) with hedged red/black roulette. I gave profit per **package** with baccarat banker.

New run, real engines, 2,000 account-days per strategy, 50 x $99.99, 5,250 SC staked once in 100-SC rounds, no sign-up bonus:

| Play | Per package, theory | Per day, theory | Per day, simulated (95% CI) | Profitable days |
|---|---|---|---|---|
| Red + black roulette | $2.17 | $108.61 | $103.85 +-5.29 | 82% |
| Baccarat banker | $3.90 | $194.96 | $170.14 +-29.64 | 58% |
| Blackjack, basic strategy | not calculated | not calculated | $205.40 +-33.62 (about $4.11 per package) | 62% |

The Evaluator's $98.82 (standard error $6.28) is consistent with $108.61.

**Correct statement:** expected player profit is about **$2.2 to $4.1 per $99.99 package**, or about **$109 (lowest variance; 82% of simulated days in profit) to $205 per account per day**, before card fees. Assumptions: the default $5,000 daily purchase limit (50 packages), 1x play-through, default prices, no banked play-through (EV3-002 removes even the game cost and gives $5.01 a package), and staff approval of the redemption.

**My error:** TS3-001 said the $3,000 daily redemption limit allows only about 28 packages, or $110 a day. That is wrong. Staking 5,250 SC lifts the player to Silver, whose limit is $7,000 a day and $35,000 a week, so all 50 fit. I ran it: 5,150 SC redeemed and paid the same day, with no AML case (test_v2_ev_caps.py). The purchase limit binds, not the redemption limit.

## 3. EV3-003 and EV3-004: exactly what works

All attacks need **write access to the database file**. None is possible through the application, and none needs the ledger key.

| Attack | Also needs | Result | Does anything alert? |
|---|---|---|---|
| Change an amount | nothing | **Detected**, also after a restart | Yes, critical |
| Change an amount, re-chain every account unkeyed, delete `chain_heads` and `ledger_meta` | any later start of the application or of `create_staff.py` | Detected as `ledger_meta` until that start, then **accepted for good** | Critical alert only if the server's chain check (about every 5 minutes) runs before that start. None if done while the server is down |
| Delete an audit row, re-chain, delete `audit_head` | a start before the next audit row | **Accepted for good** | Never: the monitor does not check this chain (EV3-039) |
| The same, without a start | nothing | Passes only until the next audit row, e.g. any staff login; then shows broken | No alert; visible on the overview page |
| Restore older signed heads and delete the tail (TS3-023) | an older copy of the database | **Accepted**, no start needed | No |
| `INSERT OR REPLACE` on dates, jurisdiction or approvals (TS3-022) | nothing, not even dropping a trigger | **Accepted** | No |

**Correction to my position.** My control 'tampering without the key: detected' is true only for the first row. I answered question 4 ('ledger cannot be silently modified') PARTIAL; the right answer is **FAIL**, as the Evaluator says. Outside evidence remains: in my forgery the `payments` row and the PSP record still said 100.00, so a comparison of ledger, payments and PSP would expose it, but no such comparison of the ledger itself runs today.

**Remediation.** Refusing to start when `ledger_meta` or `audit_head` is missing over existing rows closes both. It does not close TS3-022 or TS3-023; those need signed dates, `recursive_triggers`, and heads kept outside the database.

## 4. Other points I was asked to check

- **EV3-005 and TS3-003:** same defect, found separately, same mechanism and rating.
- **EV3-006:** the late-execution scenario is realistic for a real PSP but impossible with the mock. Grace-period defect confirmed; severity disputed.
- **EV3-010:** confirmed and larger on my run (5.7 s with 20 connections). Cause: password hashing inside the one-at-a-time queue.
- **EV3-012:** confirmed at the 75% setting only; displayed and paid amounts agree at the default 96%.
- **EV3-017 and TS3-004:** same defect. My evidence is stronger (real SIGKILL); the Evaluator's MEDIUM is the better rating.
- **EV3-020:** confirmed with a single finance user through the API.
- **EV3-028:** partly right; see the entry.

## 5. Open severity disagreements (UNRESOLVED - TECH LEAD DECISION REQUIRED)

| Finding | Evaluator | Tester | Reason |
|---|---|---|---|
| EV3-006 / TS3-015 | HIGH | MEDIUM now, HIGH once a real PSP is planned | Needs a timeout, late execution and a failed cancel together |
| EV3-024 / TS3-009 | MEDIUM | HIGH | Same class as EV3-010 (HIGH), and the damage persists |
| EV3-038 / TS3-022 | LOW | MEDIUM | Works without touching a trigger, and covers approvals |
| EV3-050 / TS3-037 | INFORMATIONAL | LOW | Suspended player is credited |

## 6. Corrections to my own findings (the frozen file is unchanged)

1. **TS3-001:** the redemption-cap statement and '$110 a day' are wrong; see section 2.
2. **Question 4:** PARTIAL becomes FAIL. **Question 16** (redemption processed twice): PASS becomes PARTIAL, because of EV3-006.
3. **TS3-004:** HIGH becomes MEDIUM. **TS3-018:** MEDIUM becomes HIGH. **TS3-036:** LOW becomes MEDIUM. **TS3-038 (a):** the staff lockout becomes MEDIUM, because correct logins without a code count as failures.
4. **Control 'XSS: no script ran':** true for the stored fields I tested, but I had not tested the lobby search box, which does run typed markup (EV3-048).
5. **Control 'bad input gives no 5xx':** I had not tried malformed Unicode (EV3-041) or tasks without a title (EV3-027).
6. **TS3-028:** the effect is worse than I wrote: the pipeline can finish without an error on the wrong data.
7. **Severity totals with these changes:** HIGH 9, MEDIUM 23, LOW 10, INFORMATIONAL 1, counting TS3-038 as LOW overall.

## 7. What each of us missed

**In my findings, not in the Evaluator's:** TS3-010 (false 'Payment approved' after an unconfirmed purchase), TS3-012 (regulator report multiplies active players), TS3-014 (crash loses the AML case), TS3-021 (wrong ledger key accepted at start-up), TS3-022 (REPLACE bypass, approvals rewritten), TS3-023 (rollback with old signed heads; the Evaluator lists truncated tails as detected, which fails for this variant), TS3-030 (double-click credits twice), TS3-031 (responsible-gaming markers mix coins), TS3-032 (false tamper alarm after an upgrade), TS3-035 (Gold Coin balance shown as SC), TS3-039 (one open round blocks seed rotation), TS3-043 (jackpot edge above a pool of about 10,318). TS3-041 is covered only in the Evaluator's section 9, and TS3-038 (b) and (d) are absent.

**In the Evaluator's findings, missed by me:** EV3-003, 004, 009, 012, 014, 020, 021, 028, 032, 034, 039, 040, 041, 042, 048; the exploit in EV3-010; the payment half of EV3-018; the action half of EV3-044; mfa_required in EV3-025. EV3-016 I listed only as a limitation. Most important: 003, 004, 009, 010, 012 and 014.

## 8. Finding by finding

### EV3-001: The $99.99 package (and the $49.99 one) can be turned into a cash profit after 1x play-through

- **Status:** CONFIRMED
- **Severity:** Evaluator HIGH; Tester HIGH
- **Cross-reference:** TS3-001
- **My evidence:** tests/v_ev.py, 2,000 account-days per strategy on the real engines; test_v2_ev_caps.py through the services. See section 2.
- **Disagreement or correction:** Two corrections to the text: 'every game listed returns at least 94%' is true of the slots only (baccarat tie is about 85.6%, the pairs side bet 93.9%); and the profit exists only on games returning more than 95.23%, so typical slots near 95% roughly break even. Fix is sufficient if it also covers blackjack.
- **Remaining uncertainty:** Real players' game choice.

### EV3-002: Play-through is a lifetime counter, so earlier SC wagering pre-pays later purchases

- **Status:** CONFIRMED
- **Severity:** Evaluator HIGH; Tester HIGH
- **Cross-reference:** TS3-002
- **My evidence:** test_t4 test_repro_banked_playthrough_means_zero_play: 10 packages bought and 1,050 SC redeemed with no bet.
- **Disagreement or correction:** None. Prefer a per-grant or outstanding-balance counter; 'required = wagered_now + grant' as written would drop an unmet older requirement unless the larger of the two is kept.
- **Remaining uncertainty:** None.

### EV3-003: The ledger can be rewritten without the ledger key and passes verification after a restart

- **Status:** CONFIRMED
- **Severity:** Evaluator HIGH; Tester HIGH
- **Cross-reference:** TS3-022, 023 (different attacks)
- **My evidence:** test_v1 test_val_003_*: my own SQL + SHA-256 forgery turned a 100.00 deposit into 99,990.00. See section 3.
- **Disagreement or correction:** A server restart is not required: running tools/create_staff.py --list while the server is live also re-signs the cutoff and clears the alarm.
- **Remaining uncertainty:** Whether an operator would act on the alert before the next start.

### EV3-004: The staff audit log can be erased and re-chained without the key; verify_audit still says intact

- **Status:** CONFIRMED
- **Severity:** Evaluator HIGH; Tester HIGH
- **Cross-reference:** TS3-022, 023 (different attacks)
- **My evidence:** test_v1 test_val_004: with a restart before the next audit row, the forged log verifies for good.
- **Disagreement or correction:** 'No restart needed' holds only until the next audit row. Without a restart, the next staff login wrote a row and verify_audit() became False. The Evaluator's own e01 log shows this ('after further audit writes: False'), but the report does not say it.
- **Remaining uncertainty:** None on mechanism.

### EV3-005: Restoring a database backup replays the same random numbers: outcomes already seen can be bet on

- **Status:** CONFIRMED
- **Severity:** Evaluator HIGH; Tester HIGH
- **Cross-reference:** TS3-003
- **My evidence:** test_t1 test_repro_restored_backup_repeats_rng: 20 of 20 numbers predicted, +350,000.00. index.html contains no 'client_seed', so 'demo' is always used.
- **Disagreement or correction:** None. The two tests were written separately and agree.
- **Remaining uncertainty:** Likelihood of a restore.

### EV3-006: The 'grace period' before concluding a payout failed is measured from the request date, and the PSP cancel result is ignored

- **Status:** CONFIRMED
- **Severity:** Evaluator HIGH; Tester MEDIUM
- **Cross-reference:** TS3-015
- **My evidence:** test_v1 test_val_006: (A) if the PSP honours the cancel, a late payout is refused and nothing is paid twice; (B) if the payout completes while the cancel is processed, the player keeps 90.00 and the PSP also pays 90.00.
- **Disagreement or correction:** Severity. A timeout followed by late execution is realistic for a real PSP, but cannot happen with the mock, where each call finishes at once under one lock. Double payment needs a timeout, late execution AND a cancel that fails or loses the race. I would make it HIGH, and a blocker, as soon as a real adapter is planned. '100.00 back' in the report is 90.00 returned plus 10.00 never withdrawn.
- **Remaining uncertainty:** Behaviour of the chosen PSP.

### EV3-007: Self-excluded players, and players whose state becomes blocked, cannot redeem Sweeps Coins they already own

- **Status:** CONFIRMED
- **Severity:** Evaluator HIGH; Tester HIGH (I had MEDIUM)
- **Cross-reference:** TS3-018
- **My evidence:** test_t4 test_repro_self_excluded_or_state_blocked_cannot_redeem.
- **Disagreement or correction:** I accept HIGH: it hits every excluded player who holds SC, lasts up to 3,650 days and no staff function lifts it.
- **Remaining uncertainty:** Legal effect is for counsel.

### EV3-008: No duplicate-identity control: self-exclusion, per-person limits and bonuses are bypassed by registering again

- **Status:** CONFIRMED
- **Severity:** Evaluator HIGH; Tester HIGH
- **Cross-reference:** TS3-006, 013
- **My evidence:** test_t4 test_repro_self_excluded_person_reregisters_at_once; UI sentence read in a browser. The sign-up bonus averaged about 1.8 redeemable SC per account.
- **Disagreement or correction:** None. I did not run the referral and five-mail-code sub-claims; they follow from the missing identity check.
- **Remaining uncertainty:** None.

### EV3-009: Compliance internals are shown to the customer: AML hold reason, sanctions match, staff suspension notes

- **Status:** CONFIRMED
- **Severity:** Evaluator HIGH; Tester HIGH
- **Cross-reference:** none (missed)
- **My evidence:** test_v1 test_val_009: open_aml_case in /api/redeem and /api/redemptions, the staff note in /api/me, sanctions_match in the sign-up reply.
- **Disagreement or correction:** None. The page also says 'on hold for a compliance check', so neutral API fields alone are not enough; change that text too.
- **Remaining uncertainty:** Whether tipping-off rules apply: counsel.

### EV3-010: One valid account can freeze the site: successful logins are not rate limited and hash passwords under the global lock

- **Status:** CONFIRMED
- **Severity:** Evaluator HIGH; Tester HIGH
- **Cross-reference:** TS3-027 (cause noted, exploit missed)
- **My evidence:** tests/v_login.py: median play 5.8 ms at baseline; 290 / 1,446 / 5,734 ms with 1 / 5 / 20 connections. 398 logins answered, all 200. test_v1: 60 logins, 61 session rows.
- **Disagreement or correction:** None. Cause: first-come queue x hash time (292 ms here); 20 x 292 ms = 5.8 s, which matches. The Evaluator's 2.3-3.0 s fits a faster hash on the same machine. The slowdown stops with the attack.
- **Remaining uncertainty:** Hash time on production hardware.

### EV3-011: No refund, chargeback, reversal or PSP-webhook handling anywhere

- **Status:** CONFIRMED
- **Severity:** Evaluator HIGH; Tester HIGH
- **Cross-reference:** TS3-005
- **My evidence:** test_t1 route enumeration; test_v3 028d: a chargeback row in the PSP file changed no balance and stopped the pipeline as direction_mismatch.
- **Disagreement or correction:** None.
- **Remaining uncertainty:** None.

### EV3-012: Lowering a slot's return to 75% leaves the published paytable unchanged, and players are not told

- **Status:** CONFIRMED
- **Severity:** Evaluator HIGH; Tester HIGH
- **Cross-reference:** none (missed)
- **My evidence:** test_v1 test_val_012: at the 75% setting every line win in 300 neon-sevens rounds paid 0.781 of the published table; at 96% the ratio was 1.0. /api/config unchanged.
- **Disagreement or correction:** None. Condition to state: it needs a lowered setting, which takes two admins. NOT a blind check: I saw this experiment's text in the process-listing incident and left the topic out of my findings for that reason. Credit is the Evaluator's.
- **Remaining uncertainty:** None.

### EV3-013: State restrictions rest on a self-declared state; no state-level location check exists

- **Status:** CONFIRMED
- **Severity:** Evaluator HIGH; Tester HIGH
- **Cross-reference:** TS3-007
- **My evidence:** test_t3 test_repro_state_is_self_declared_and_never_checked.
- **Disagreement or correction:** None. Openly documented in the README.
- **Remaining uncertainty:** Which states matter: counsel.

### EV3-014: Production starts with a free-entry (AMOE) address of 'SET THE MAILING ADDRESS...'

- **Status:** CONFIRMED
- **Severity:** Evaluator HIGH; Tester HIGH
- **Cross-reference:** none (missed)
- **My evidence:** test_v1 test_val_014: startup_problems() == [] in prod with the placeholder; the player is told to mail to it; per_day=0 accepted.
- **Disagreement or correction:** None. README and GUIDE tell the operator to set it, which lowers likelihood, not impact.
- **Remaining uncertainty:** Counsel.

### EV3-015: Real-time AML controls do nothing in sweepstakes mode

- **Status:** CONFIRMED
- **Severity:** Evaluator HIGH; Tester HIGH
- **Cross-reference:** TS3-008, 011
- **My evidence:** test_t4 (50 purchases, no case); test_t7 (false low-wagering flag); test_v3 test_val_015: 50 x $99.99 gives rapid-deposits True, structuring False, 0 aml_cases rows.
- **Disagreement or correction:** None. $17,000 a day is correct for the top tier (3,000 + 7 x 2,000).
- **Remaining uncertainty:** Counsel.

### EV3-016: Payments, KYC, age, sanctions and geolocation are mocks

- **Status:** CONFIRMED
- **Severity:** Evaluator HIGH; Tester HIGH
- **Cross-reference:** none (listed as a coverage limit)
- **My evidence:** Read MockPSP, _kyc_check and SANCTIONS_LIST; test_v1 041_042: empty name born 0001-01-01 is 'verified'; test_t8: prod refuses to start until each mock is acknowledged.
- **Disagreement or correction:** It is a known, documented gap rather than a defect, but a correct launch blocker.
- **Remaining uncertainty:** Everything behind the real vendors.

### EV3-017: A crash between 'approved' and 'paying' strands the payout: nobody can resolve, reject or see it

- **Status:** CONFIRMED
- **Severity:** Evaluator MEDIUM; Tester MEDIUM (I had HIGH)
- **Cross-reference:** TS3-004
- **My evidence:** test_t1: SIGKILL between the two commits, for withdrawals and redemptions. The Evaluator raised an exception instead; same result.
- **Disagreement or correction:** I accept MEDIUM: the window is a few milliseconds, no value is lost, and the payment row (unlike the ledger) can be repaired by hand. It still needs fixing, because no alert fires.
- **Remaining uncertainty:** Frequency.

### EV3-018: Idempotency keys are not checked against the request: a different amount, package or operation returns the old result

- **Status:** CONFIRMED
- **Severity:** Evaluator MEDIUM; Tester MEDIUM
- **Cross-reference:** TS3-034 (plays only), 010
- **My evidence:** test_v1 test_val_018: all three payment mismatches reproduced, plus a redemption (20.00 answered with the 10.00 one).
- **Disagreement or correction:** None. I had missed the payment endpoints. No money moves twice.
- **Remaining uncertainty:** None.

### EV3-019: The redemption fee is read at payout time, not fixed at request time

- **Status:** CONFIRMED
- **Severity:** Evaluator MEDIUM; Tester MEDIUM
- **Cross-reference:** TS3-016
- **My evidence:** test_t1, two tests.
- **Disagreement or correction:** None. Also: the dashboard then overstates cash paid (60.00 shown, 30.00 paid).
- **Remaining uncertainty:** None.

### EV3-020: Rejecting one withdrawal clears the AML case that is holding another

- **Status:** CONFIRMED
- **Severity:** Evaluator MEDIUM; Tester MEDIUM
- **Cross-reference:** none (missed)
- **My evidence:** test_v1 test_val_020 through the API with one finance user: approve second -> 403, reject first -> 200, approve second -> 200 'paid', wagered 0.
- **Disagreement or correction:** Scope: only low_wagering cases are cleared; an unrelated open case survived a rejection. Cash model only, which is off by default in prod.
- **Remaining uncertainty:** None.

### EV3-021: Marking an AML case 'reported' releases the player's funds, and one admin can both clear a case and pay

- **Status:** CONFIRMED
- **Severity:** Evaluator MEDIUM; Tester MEDIUM
- **Cross-reference:** none (missed)
- **My evidence:** test_v1 test_val_021: 'reported' then paid by the same admin; a 3,000.00 SC redemption paid on one finance approval; no code sets 'escalated'.
- **Disagreement or correction:** None.
- **Remaining uncertainty:** Whether funds must be held after a report: counsel.

### EV3-022: Self-excluded players can still add new stake by doubling an open hand

- **Status:** CONFIRMED
- **Severity:** Evaluator MEDIUM; Tester MEDIUM
- **Cross-reference:** TS3-017
- **My evidence:** test_t4 test_repro_self_excluded_can_place_new_wager_by_doubling.
- **Disagreement or correction:** None.
- **Remaining uncertainty:** None.

### EV3-023: Abandoned rounds are forfeited after 24 hours even when they have a cash-out value

- **Status:** CONFIRMED
- **Severity:** Evaluator MEDIUM; Tester MEDIUM
- **Cross-reference:** TS3-019
- **My evidence:** test_t4: 245.00 position settled at 0, including the suspended-player path.
- **Disagreement or correction:** None.
- **Remaining uncertainty:** None.

### EV3-024: Oversized, unvalidated game options are stored three times per round

- **Status:** CONFIRMED
- **Severity:** Evaluator MEDIUM; Tester HIGH
- **Cross-reference:** TS3-009
- **My evidence:** test_t3 test_repro_oversized_params_stored_forever: 28.3 MB for 10 rounds, about 1.7 GB a minute.
- **Disagreement or correction:** Severity. It is an authenticated denial of service like EV3-010, which is rated HIGH, and the damage stays after the attack ends. The Evaluator's 0.7-1.8 GB range agrees with mine.
- **Remaining uncertainty:** Neither of us filled a disk.

### EV3-025: The staff login limiter locks out correct logins, and behind a proxy one attacker can lock out everyone

- **Status:** CONFIRMED
- **Severity:** Evaluator MEDIUM; Tester MEDIUM
- **Cross-reference:** TS3-038 a, e
- **My evidence:** test_v1 test_val_025: five mfa_required replies, then a correct code -> 429; 30 bad logins from one address blocked another because the proxy header was not trusted.
- **Disagreement or correction:** None. I had missed that mfa_required counts as a failure, which makes this likely in normal use; I would no longer call it LOW.
- **Remaining uncertainty:** None.

### EV3-026: Free-entry approvals mint redeemable SC with no cap, no evidence and no second person

- **Status:** CONFIRMED
- **Severity:** Evaluator MEDIUM; Tester MEDIUM
- **Cross-reference:** TS3-025
- **My evidence:** test_t8: 300 approvals, 1,500 SC, no second person.
- **Disagreement or correction:** None.
- **Remaining uncertainty:** None.

### EV3-027: VIP rewards escape the grant ceiling, and accepted settings can break the rewards page

- **Status:** CONFIRMED
- **Severity:** Evaluator MEDIUM; Tester MEDIUM (I had LOW)
- **Cross-reference:** TS3-036, 038 c
- **My evidence:** test_t4 (1,000,000 SC claimed); test_v1 test_val_027: a task without a title makes /api/rewards return 500; test_t3: vip=[1] returns 500.
- **Disagreement or correction:** I accept MEDIUM because an accepted setting breaks rewards for every player.
- **Remaining uncertainty:** None.

### EV3-028: One stuck deposit, a chargeback, or a day with no rounds stops the pipeline before the regulatory report

- **Status:** PARTIALLY CONFIRMED
- **Severity:** Evaluator MEDIUM; Tester MEDIUM
- **Cross-reference:** none (missed)
- **My evidence:** test_v3: (a) one unresolved deposit stops the run; (b) a later day with no rounds runs normally; (c) a lake with no rounds at all fails with UNABLE_TO_INFER_SCHEMA; (d) a chargeback row stops the run.
- **Disagreement or correction:** The title is wrong on one of three triggers: 'a day with no rounds' does not stop the pipeline, only a lake that has never had a round. The impact is understated on another point: the previous regulatory_daily stays on disk with no marker, so an old report can be mistaken for the current one.
- **Remaining uncertainty:** None.

### EV3-029: After a database restore, event ids repeat and the data lake drops new events

- **Status:** CONFIRMED
- **Severity:** Evaluator MEDIUM; Tester MEDIUM
- **Cross-reference:** TS3-028
- **My evidence:** test_v3 test_val_029: 10 rounds in the database, 5 of them in silver, plus 5 rounds that no longer exist.
- **Disagreement or correction:** 'Reporting stays blocked' is not always true. In my run the pipeline finished with no error on this wrong data, which is worse than a stop.
- **Remaining uncertainty:** How often the checks catch it.

### EV3-030: The back office is largely blind in sweepstakes mode

- **Status:** CONFIRMED
- **Severity:** Evaluator MEDIUM; Tester MEDIUM
- **Cross-reference:** TS3-026, 029
- **My evidence:** test_t4 test_repro_profile_hides_coin_ledger; browser: ledger 'none', no stuck-payment screen.
- **Disagreement or correction:** None.
- **Remaining uncertainty:** None.

### EV3-031: Rewards, free entry and sign-up ignore the location check

- **Status:** CONFIRMED
- **Severity:** Evaluator MEDIUM; Tester MEDIUM
- **Cross-reference:** TS3-007 (part)
- **My evidence:** test_t3 test_repro_geo_not_applied_to_signup_claims_amoe: 201 for sign-up, wheel, streak and AMOE; 403 for play.
- **Disagreement or correction:** None. I had merged it with the state gap; separating them is clearer.
- **Remaining uncertainty:** None.

### EV3-032: Mail-in codes expire by the date staff review them, not the date they were mailed or received

- **Status:** CONFIRMED
- **Severity:** Evaluator MEDIUM; Tester MEDIUM
- **Cross-reference:** none (missed)
- **My evidence:** test_v1 test_val_032: review on day 15 -> code_expired; no receipt or postmark field.
- **Disagreement or correction:** None.
- **Remaining uncertainty:** Counsel.

### EV3-033: Staff command-line tools bypass the single-writer lock and can fork the audit chain

- **Status:** CONFIRMED
- **Severity:** Evaluator MEDIUM; Tester MEDIUM
- **Cross-reference:** TS3-024
- **My evidence:** test_t2: 3 processes x 150 rows broke the chain. test_v1 003: the tool opens a live folder.
- **Disagreement or correction:** None. The same tool also re-signs a deleted ledger cutoff (EV3-003), so the lock matters more than stated.
- **Remaining uncertainty:** Likelihood in one normal tool run is low.

### EV3-034: Cash withdrawals are paid automatically with no upper limit once 1x is wagered

- **Status:** CONFIRMED
- **Severity:** Evaluator MEDIUM; Tester MEDIUM
- **Cross-reference:** none (missed)
- **My evidence:** test_v1 test_val_034: 90,000.00 paid at once, no case. The balance was seeded by a posting that imitates a win, as the Evaluator did.
- **Disagreement or correction:** None. Cash mode is off by default in prod.
- **Remaining uncertainty:** None.

### EV3-035: The maximum-win cap is undisclosed, takes the progressive jackpot, and jackpot pools are not in the ledger

- **Status:** CONFIRMED
- **Severity:** Evaluator MEDIUM; Tester MEDIUM
- **Cross-reference:** TS3-020, 041
- **My evidence:** test_t5: 1,441,225.95 shown and 100,000.00 paid; a 150,000.00 pool reset to 5,000.00.
- **Disagreement or correction:** None. Ordinary table wins hit the cap too, so it is not only a jackpot problem. The 'page animates the uncapped prize' part I only read.
- **Remaining uncertainty:** None.

### EV3-036: Responsible-gaming, tax, privacy and account-recovery functions are missing

- **Status:** CONFIRMED
- **Severity:** Evaluator MEDIUM; Tester MEDIUM
- **Cross-reference:** TS3-042 b (part)
- **My evidence:** test_v1 test_val_036: no such columns or routes in the live schema and route list. The consent box and the e-mail text I only read.
- **Disagreement or correction:** None. It is missing scope rather than a fault.
- **Remaining uncertainty:** Counsel.

### EV3-037: Integrity checks run inside requests under the global lock and grow with history

- **Status:** CONFIRMED
- **Severity:** Evaluator MEDIUM; Tester MEDIUM
- **Cross-reference:** TS3-027
- **My evidence:** tests/perf.py: 1.2 s at 120,000 postings, between the Evaluator's 0.6 s at 60,000 and 2.1 s at 180,000.
- **Disagreement or correction:** None.
- **Remaining uncertainty:** Production hardware.

### EV3-038: Transaction date and jurisdiction are outside the ledger hash

- **Status:** CONFIRMED
- **Severity:** Evaluator LOW; Tester MEDIUM
- **Cross-reference:** TS3-022
- **My evidence:** test_t6: date and jurisdiction changed, chain clean.
- **Disagreement or correction:** Severity. The Evaluator dropped triggers first; INSERT OR REPLACE needs no trigger change at all, so plain write access is enough. Signing both fields is needed but does not close the REPLACE gap.
- **Remaining uncertainty:** None.

### EV3-039: A broken audit chain raises no alert

- **Status:** CONFIRMED
- **Severity:** Evaluator LOW; Tester LOW
- **Cross-reference:** none (missed)
- **My evidence:** test_v1 test_val_039: verify_audit() False, no critical alert.
- **Disagreement or correction:** None.
- **Remaining uncertainty:** None.

### EV3-040: Only 9 of 73 games have a two-sided return check

- **Status:** CONFIRMED
- **Severity:** Evaluator LOW; Tester LOW
- **Cross-reference:** none (missed)
- **My evidence:** test_v1 test_val_040: 9 of 73.
- **Disagreement or correction:** None.
- **Remaining uncertainty:** None.

### EV3-041: Malformed Unicode in login or sign-up returns a server error

- **Status:** CONFIRMED
- **Severity:** Evaluator LOW; Tester LOW
- **Cross-reference:** none (missed)
- **My evidence:** test_v1 test_val_041_042: login and sign-up both 500.
- **Disagreement or correction:** None. My bad-input control did not include lone surrogates.
- **Remaining uncertainty:** None.

### EV3-042: Sign-up accepts an empty name and year-0001 birth dates; rejected applicants still get the bonus

- **Status:** CONFIRMED
- **Severity:** Evaluator LOW; Tester LOW
- **Cross-reference:** none (missed)
- **My evidence:** test_v1 041_042 and 009: empty name verified; the sanctions-rejected account holds 150,000 GC.
- **Disagreement or correction:** None.
- **Remaining uncertainty:** None.

### EV3-043: Double is offered but refused when the stake is above half the maximum

- **Status:** CONFIRMED
- **Severity:** Evaluator LOW; Tester LOW
- **Cross-reference:** TS3-033
- **My evidence:** test_t5 and a browser run: message 'Stake is outside the allowed range'.
- **Disagreement or correction:** None.
- **Remaining uncertainty:** None.

### EV3-044: Actions in open rounds are not idempotent, and the page never sends the play key

- **Status:** CONFIRMED
- **Severity:** Evaluator LOW; Tester LOW
- **Cross-reference:** TS3-034 c
- **My evidence:** test_v1 test_val_044: 2, 3, 4 cards. No key in either /api/play call of the page (text search).
- **Disagreement or correction:** None. I had missed the action half.
- **Remaining uncertainty:** None.

### EV3-045: Stated returns are wrong for several games

- **Status:** PARTIALLY CONFIRMED
- **Severity:** Evaluator LOW; Tester LOW
- **Cross-reference:** TS3-040
- **My evidence:** test_v1 test_val_045: pairs exactly 292/311 = 93.89%. tests/rtp.py: Dragonfire Throne exactly 97.29%; Bingo Booster 93.3% +-2.3 (simulation).
- **Disagreement or correction:** Gold of the Titans is not wrong at small stakes: it returns exactly 96.96% up to 10.00, matching 'about 96%', and falls to about 94.4% at 100.00. The error is that the documents do not say the figure depends on stake.
- **Remaining uncertainty:** Bingo Booster needs an exact figure.

### EV3-046: Player and staff text that contradicts the server

- **Status:** CONFIRMED
- **Severity:** Evaluator LOW; Tester LOW
- **Cross-reference:** TS3-042 a, c
- **My evidence:** Browser (tests/ui4.js): the cash-mode heading reads '${GAME_COUNT} original games'. ui1.js: 8-character password refused. Fee, age_min and the 0.10 stake step I only read.
- **Disagreement or correction:** None.
- **Remaining uncertainty:** None.

### EV3-047: Documentation and test tools have drifted

- **Status:** CONFIRMED
- **Severity:** Evaluator LOW; Tester LOW
- **Cross-reference:** TS3-042 d (part)
- **My evidence:** test_v1 test_val_047: the tool's password gets 422. The rest I only read.
- **Disagreement or correction:** There are four checks that cannot fail in e2e_audit.py, not three (L202, 238, 339, 516).
- **Remaining uncertainty:** Browser tools not run.

### EV3-048: Lobby search text is written to the page unescaped; tokens sit in localStorage and the CSP allows inline script

- **Status:** CONFIRMED
- **Severity:** Evaluator LOW; Tester LOW
- **Cross-reference:** none (missed)
- **My evidence:** tests/ui4.js: markup typed in the lobby search box ran and read the token in localStorage. The Evaluator had only read this. A link with q= or #search= did not fill the box.
- **Disagreement or correction:** None.
- **Remaining uncertainty:** Any future feature that fills the box from a link would make it HIGH.

### EV3-049: The Grand jackpot's share of the return shrinks as stakes rise above 10.00

- **Status:** CONFIRMED
- **Severity:** Evaluator INFORMATIONAL; Tester INFORMATIONAL
- **Cross-reference:** TS3-043 (related)
- **My evidence:** Own exact calculation (rtp.py): 2.855 points up to 10.00, so 0.29 at 100.00 and 0.06 at 500.00.
- **Disagreement or correction:** None.
- **Remaining uncertainty:** None.

### EV3-050: Pending approvals never expire and cannot be withdrawn; a credit is approved even if the player was suspended meanwhile

- **Status:** CONFIRMED
- **Severity:** Evaluator INFORMATIONAL; Tester LOW
- **Cross-reference:** TS3-037
- **My evidence:** test_v1 test_val_050: a 900-day-old request still paid; the requester cannot withdraw it (same_person). test_t8: a suspended player was credited.
- **Disagreement or correction:** Minor: crediting a player suspended for fraud is a control gap, so LOW.
- **Remaining uncertainty:** None.

## 9. Limits of this validation

- Not blind (section 1), and both agents may share the same blind spots.
- The PSP is a mock; EV3-006 part B simulates provider behaviour.
- Legal effects were not assessed; 'counsel' marks them.
- Simulations use normal-approximation intervals. Blackjack uses a simple basic strategy.
- Timings come from a shared 4-core machine.
- Corrections to my own findings have not been checked by anyone else.

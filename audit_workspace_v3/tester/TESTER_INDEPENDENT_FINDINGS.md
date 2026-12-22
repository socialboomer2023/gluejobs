# Tester: independent findings (TS3)

Scope: source copy `src/casino-demo`; tests run in `tester/sandbox`. Paths below are relative to the project; test paths are relative to `/home/user/gluejobs/audit_workspace_v3/tester/`.
Convention: `test_repro_*` passes when the defect is REPRODUCED; `test_control_*` passes when a control HELD. Run: `cd sandbox && <venv>/python -m pytest audit_tests -s`.
**Independence incident.** After this list of 43 findings was written, a process listing (`pgrep -af`) I ran to check my own jobs printed the command line of an Evaluator process, including the text of its experiment script. I did not open its folder. The only edits to this file after that moment are four corrected cross-references, one line-number correction, the wording of the 'No CRITICAL' sentence and this paragraph; no finding was added, removed or re-rated. TEST_EXECUTION_RESULTS.md and TESTER_COVERAGE_GAPS.md were written afterwards, from my own logs. My later validation work cannot be treated as blind.

These are my own results. Nobody else has checked them, and severities are my proposal.

Method notes that limit individual results: PSP failures are simulated by replacing MockPSP methods; kill tests use SIGKILL on a child process; concurrency tests use separate OS processes, which the production single-writer lock normally prevents; tamper tests assume write access to the database file.

## Counts

| Severity | Count |
|---|---|
| CRITICAL | 0 |
| HIGH | 9 |
| MEDIUM | 22 |
| LOW | 11 |
| INFORMATIONAL | 1 |

No CRITICAL: the only remote way I found to gain value without a purchase, a restore event, staff access or file access is farming the small sign-up bonus (TS3-013).

## Index

| ID | Severity | Title |
|---|---|---|
| TS3-001 | HIGH | The $99.99 package is worth more in cash prizes than it costs (player-positive with 1x play-through) |
| TS3-002 | HIGH | Lifetime wagering is 'banked': coins bought later can be redeemed with no play at all |
| TS3-003 | HIGH | Restoring a backup replays the random numbers players have already seen |
| TS3-004 | HIGH | A crash between 'approved' and 'paying' strands a withdrawal or redemption for good |
| TS3-005 | HIGH | No refund, chargeback, PSP-notification or staff-debit path exists |
| TS3-006 | HIGH | Self-exclusion and suspension are bypassed by opening another account; the page itself says so |
| TS3-007 | HIGH | State restrictions rest on self-declaration, and location is not checked at sign-up, reward claims or free entry |
| TS3-008 | HIGH | No real-time AML rule can fire in sweepstakes mode |
| TS3-009 | HIGH | Any player can fill the server's disk: unlimited extra data is stored with each round |
| TS3-010 | MEDIUM | Retrying an unconfirmed purchase shows 'Payment approved' and coins that were never credited |
| TS3-011 | MEDIUM | The AML batch job flags every sweepstakes player who redeems |
| TS3-012 | MEDIUM | The regulator report overstates active players |
| TS3-013 | MEDIUM | Sign-up bonus can be farmed: about 1.8 redeemable SC per free account |
| TS3-014 | MEDIUM | Crash after a large deposit is booked loses the AML case for ever |
| TS3-015 | MEDIUM | The 15-minute 'is the payout really missing?' wait is measured from the request, not from the PSP call |
| TS3-016 | MEDIUM | The redemption fee is not stored: later changes alter the prize and make a paid redemption unresolvable |
| TS3-017 | MEDIUM | A self-excluded player can still place a new wager by doubling |
| TS3-018 | MEDIUM | Excluded players and players in newly blocked states cannot redeem Sweeps Coins they already own |
| TS3-019 | MEDIUM | Open rounds expire after 24 h with the whole position forfeited, even when winning, and this is not disclosed |
| TS3-020 | MEDIUM | The maximum-win cap is undisclosed, contradicts amounts on screen, and destroys capped jackpot money |
| TS3-021 | MEDIUM | A wrong ledger key is accepted at start-up and permanently corrupts the evidence chain |
| TS3-022 | MEDIUM | 'Append-only' tables can be rewritten with INSERT OR REPLACE, and transaction date and jurisdiction are not signed |
| TS3-023 | MEDIUM | Removing recent history is undetected if the matching old signed heads are put back |
| TS3-024 | MEDIUM | Running a staff tool while the server is up can break the audit chain permanently |
| TS3-025 | MEDIUM | One finance user can mint unlimited redeemable SC through free-entry approvals |
| TS3-026 | MEDIUM | Back-office money figures and player ledger are empty or mixed in sweepstakes mode |
| TS3-027 | MEDIUM | Opening a back-office page freezes all play, for longer as history grows |
| TS3-028 | MEDIUM | After a restore, new events reuse old event ids and the pipeline drops one of them |
| TS3-029 | MEDIUM | No screen for stuck payments |
| TS3-030 | MEDIUM | Double-clicking 'Credit' credits the player twice |
| TS3-031 | MEDIUM | Responsible-gaming markers mix Gold and Sweeps Coins and never see purchase-limit hits |
| TS3-032 | LOW | Upgrading a database from before the balance cache raises a false 'hash chain is broken' critical alarm |
| TS3-033 | LOW | 'Double' is offered and then refused above half the maximum stake |
| TS3-034 | LOW | Play idempotency is incomplete |
| TS3-035 | LOW | Changing coin with a round open shows the Gold Coin balance as Sweeps Coins |
| TS3-036 | LOW | VIP and package grants are outside the 'hard ceiling' on grants, and play-through can be set to 0 |
| TS3-037 | LOW | Suspended players can receive approved credits and free-entry SC |
| TS3-038 | LOW | Operational security gaps |
| TS3-039 | LOW | One open table round blocks seed rotation |
| TS3-040 | LOW | Actual slot returns differ from the 96% setting and exceed the stated 96% maximum |
| TS3-041 | LOW | Database accepts orphan, negative and nonsense payment, redemption and round rows; eligibility and role data have no tamper evidence |
| TS3-042 | LOW | Misleading or wrong messages and launcher details |
| TS3-043 | INFORMATIONAL | Progressive Grand gives players an edge once the public pool passes about 10,318 |

## TS3-001 [HIGH] The $99.99 package is worth more in cash prizes than it costs (player-positive with 1x play-through)

- **Module:** Sweepstakes economy
- **Location (file, function, lines):** casino/sweeps.py DEFAULTS['packages'] line 54, playthrough_x line 56; _redeem_request 572-612
- **Description:** $99.99 buys 105 redeemable SC (1 SC = $1). Playing them once on baccarat banker (exact 98.94% return) or blackjack (about 99-100% measured) leaves more than $99.99.
- **Technical evidence:** 600 simulated accounts through the real services, sign-up bonus switched off: mean player profit $3.81 +- 0.75 (95% CI) per package; exact expectation 105 x 0.98942 - 99.99 = +$3.90. The default purchase limit allows 50 packages a day; the $3,000 daily redemption limit allows about 28.
- **Expected:** Expected redemption value after the minimum play-through is below the price for every package.
- **Actual:** Positive player expectation on p9999.
- **Business impact:** The operator loses money on its best-selling tier to anyone who does the arithmetic.
- **Financial impact:** About $3.90 per $99.99, i.e. roughly $110 a day per account at the redemption cap, before payment fees; scales with accounts (see TS3-006, TS3-013).
- **Security impact:** Bonus-arbitrage target for organised groups.
- **Legal/compliance implications:** A cash-equivalent return above the price also weakens the 'free gift' characterisation of SC (potential legal exposure; US counsel).
- **Reproduction / test file:** tests/test_t4_economy_rg.py::test_repro_top_package_is_profitable_for_the_player
- **Recommended remediation:** Reprice so sc x best game return < price less fees; exclude or weight low-edge games in play-through; add a start-up/setting check of price vs SC. README labels prices 'placeholders to confirm', but they are the shipped defaults.
- **Verification status:** REPRODUCED · **Confidence:** High

## TS3-002 [HIGH] Lifetime wagering is 'banked': coins bought later can be redeemed with no play at all

- **Module:** Sweepstakes play-through
- **Location (file, function, lines):** casino/coins.py state/add_required 72-78, debit 122; casino/sweeps.py overview 265-276, _redeem_request 587-590
- **Description:** Play-through compares lifetime sc_wagered with lifetime sc_required x N. Any surplus (recycled winnings, locked bonus play) is credit for future purchases.
- **Technical evidence:** After a surplus existed: bought 10 x p9999 for $999.90, placed no bet, redeemed 1,050.00 SC; staff approval paid it and no AML case existed.
- **Expected:** Each grant must itself be played once.
- **Actual:** Zero play after purchase.
- **Business impact:** The advertised 1x rule is not enforced for active players.
- **Financial impact:** $50.10 riskless gain per $999.90, repeatable to the redemption limits; also a card-to-cash-out channel.
- **Security impact:** Stolen-card cash-out without play.
- **Legal/compliance implications:** Money-laundering typology (deposit and withdraw without play); rules text says SC 'must be played through 1x before they can be redeemed', which is untrue here.
- **Reproduction / test file:** tests/test_t4_economy_rg.py::test_repro_banked_playthrough_means_zero_play
- **Recommended remediation:** Track the outstanding requirement as a balance that falls with play and never goes below zero, so a surplus cannot be stored.
- **Verification status:** REPRODUCED · **Confidence:** High

## TS3-003 [HIGH] Restoring a backup replays the random numbers players have already seen

- **Module:** RNG / disaster recovery
- **Location (file, function, lines):** casino/games.py _load_seed 267-284, _next_nonce 353-356, _bump_nonce 358-361; tools/backup_db.py
- **Description:** Outcomes are a pure function of (server seed, player id, client seed, nonce). A restored database has the same active seed and an older nonce, so each player's next rounds repeat outcomes they already saw. Nothing rotates the seed on restore and no document warns about it.
- **Technical evidence:** Backup taken, 20 roulette spins at 1.00, database + key restored: betting 500.00 on the numbers already seen won 20 of 20 spins, profit 350,000.00.
- **Expected:** No (seed, nonce) pair is ever used twice.
- **Actual:** 20/20 predicted.
- **Business impact:** The normal recovery procedure opens an unlimited-value exploit.
- **Financial impact:** 18,000.00 per spin at maximum stake, for every round played between backup and restore.
- **Security impact:** Fully predictable outcomes for any player with a round history (/api/history).
- **Legal/compliance implications:** Fairness / RNG integrity failure.
- **Reproduction / test file:** tests/test_t1_payments_crash.py::test_repro_restored_backup_repeats_rng
- **Recommended remediation:** Force seed rotation when a database is opened after restore (for example compare a monotonic epoch kept with the key), and document it in the restore procedure.
- **Verification status:** REPRODUCED · **Confidence:** High

## TS3-004 [HIGH] A crash between 'approved' and 'paying' strands a withdrawal or redemption for good

- **Module:** Payments / redemptions
- **Location (file, function, lines):** casino/payments.py request_withdrawal 237-252, review_withdrawal 268-270, stuck 321-324, resolve_stuck 333; casino/sweeps.py redeem 566-569, review_redemption 634-635, stuck_redemptions 685-688, resolve_stuck 694; casino/monitor.py 170-172
- **Description:** 'approved' is committed before _payout/_pay moves the row to 'paying'. The stuck list, the resolver and the monitor look only at pending/paying, and the review functions accept only held/pending_review.
- **Technical evidence:** Child process killed with SIGKILL at that boundary. After restart: row 'approved', 40.00 (cash) / 60.00 SC still in the pending account, not in the stuck list 3 days later, resolve -> not_stuck, approve/reject -> not_held/not_pending, client retry returns the same row, no monitor alert.
- **Expected:** Every non-final state is listed and recoverable.
- **Actual:** 'approved' is a dead end.
- **Business impact:** Player money disappears from view with no supported way to return or pay it.
- **Financial impact:** Full amount of each affected payout.
- **Security impact:** -
- **Legal/compliance implications:** Failure to pay a due withdrawal; player-funds protection.
- **Reproduction / test file:** tests/test_t1_payments_crash.py::test_repro_kill_between_approved_and_paying_strands_withdrawal, ..._redemption
- **Recommended remediation:** Claim held -> paying in one step, or treat old 'approved' rows as stuck (never sent to the PSP, so safe to resume or return).
- **Verification status:** REPRODUCED · **Confidence:** High

## TS3-005 [HIGH] No refund, chargeback, PSP-notification or staff-debit path exists

- **Module:** Payments
- **Location (file, function, lines):** casino/api.py routes 459-740; casino/payments.py; casino/platform.py admin_credit 207
- **Description:** There is no endpoint or service for a card refund, a chargeback, an inbound PSP notification/webhook or a negative staff adjustment. A disputed purchase cannot be reflected in the ledger, its GC/SC cannot be clawed back, and a mistaken staff credit cannot be reversed in the application.
- **Technical evidence:** Route enumeration finds no refund/chargeback/webhook/reversal/debit route; a negative credit returns 422.
- **Expected:** Compensating-entry flows for refund, chargeback and correction, and authenticated replay-safe notifications.
- **Actual:** None exist (missing function, not a broken one).
- **Business impact:** Disputes and errors need manual database work on an append-only ledger.
- **Financial impact:** Chargebacks after redemption are an unbooked loss; PSP and ledger diverge.
- **Security impact:** Buy -> redeem -> dispute fraud has no counter-measure.
- **Legal/compliance implications:** Consumer refund rights and card-scheme dispute rules (jurisdiction-dependent).
- **Reproduction / test file:** tests/test_t1_payments_crash.py::test_repro_no_refund_chargeback_or_debit_path
- **Recommended remediation:** Add compensating transactions with approval, SC claw-back / negative-balance policy, and a signed webhook with event-id de-duplication before real payments.
- **Verification status:** REPRODUCED · **Confidence:** High

## TS3-006 [HIGH] Self-exclusion and suspension are bypassed by opening another account; the page itself says so

- **Module:** Responsible gaming / identity
- **Location (file, function, lines):** casino/platform.py register 173-195; casino/compliance.py register 84-106; casino/web/index.html line 1011
- **Description:** Nothing compares a new registration with existing people. An excluded or suspended person re-registers with the same name and date of birth and plays and buys at once. The self-exclusion panel tells the player: 'On this demo you would need a new account to keep playing.'
- **Technical evidence:** Excluded for 180 days, then the same name + DOB: sign-up 201, SC play 201, $99.99 purchase 201. The UI sentence was read back in a real browser (logs/ui3.log).
- **Expected:** A match on verified identity blocks or holds the new account.
- **Actual:** Accepted; no flag or case.
- **Business impact:** Self-exclusion has no practical effect.
- **Financial impact:** Losses/refund claims from excluded players.
- **Security impact:** Banned fraudsters return freely.
- **Legal/compliance implications:** Major responsible-gaming control gap in both the cash and sweepstakes models.
- **Reproduction / test file:** tests/test_t4_economy_rg.py::test_repro_self_excluded_person_reregisters_at_once, test_repro_suspended_and_sanctioned_no_identity_link; tests/ui3.js
- **Recommended remediation:** Unique person key from verified KYC, checked against exclusion/suspension; remove the sentence from the page.
- **Verification status:** REPRODUCED · **Confidence:** High

## TS3-007 [HIGH] State restrictions rest on self-declaration, and location is not checked at sign-up, reward claims or free entry

- **Module:** Geolocation / eligibility
- **Location (file, function, lines):** casino/api.py where 310-319, signup 384-402, ui_claim 519-522, ui_amoe_new 529-530; casino/sweeps.py check_state 212-218, _claim 388, amoe_request 519
- **Description:** Only country is taken from the trusted header; state is whatever the player picked once. Sign-up, _claim and amoe_request substitute the allowed country instead of the observed one.
- **Technical evidence:** With CASINO_GEO_HEADER on: 'CA' refused, the same visitor choosing 'TX' accepted and playing SC. With header FR: sign-up 201, wheel 201, streak 201, AMOE 201, only play 403.
- **Expected:** Observed state and country gate every value-creating action.
- **Actual:** Not checked.
- **Business impact:** The banned-state list does not keep banned-state residents out.
- **Financial impact:** Fines / voided prizes (unquantified).
- **Security impact:** Trivial bypass.
- **Legal/compliance implications:** Confirmed technical gap against the platform's own blocked-state rule; legal effect is for counsel. README admits it is 'not hard enforcement'.
- **Reproduction / test file:** tests/test_t3_security.py::test_repro_state_is_self_declared_and_never_checked, test_repro_geo_not_applied_to_signup_claims_amoe
- **Recommended remediation:** Licensed geolocation at state level; pass the observed location to signup, claim and AMOE.
- **Verification status:** REPRODUCED · **Confidence:** High

## TS3-008 [HIGH] No real-time AML rule can fire in sweepstakes mode

- **Module:** AML
- **Location (file, function, lines):** casino/sweeps.py _complete_purchase 352-353; config/jurisdictions.json US-SWEEPS aml_large_deposit_threshold=200000; casino/sweeps.py DEFAULTS packages 48-55
- **Description:** The only purchase rule is price >= $2,000 for one purchase, but the dearest package is $99.99. There is no cumulative, velocity or structuring rule, and redemption has no wagering-pattern rule.
- **Technical evidence:** 50 purchases, $4,999.50 in one day: zero AML cases.
- **Expected:** Aggregated spend above the threshold opens a case.
- **Actual:** None.
- **Business impact:** 'Open AML case holds redemption' is a control that never triggers on its own in the default production mode.
- **Financial impact:** -
- **Security impact:** Card testing / laundering go unnoticed until someone runs the batch job, whose sweepstakes flag is itself wrong (TS3-011).
- **Legal/compliance implications:** Major compliance-control gap; whether BSA/AML duties apply is a question for counsel.
- **Reproduction / test file:** tests/test_t4_economy_rg.py::test_repro_no_realtime_aml_rule_can_fire_in_sweepstakes
- **Recommended remediation:** Evaluate rolling 24 h / 7 d totals, counts and purchase-to-redemption speed at purchase and redemption time.
- **Verification status:** REPRODUCED · **Confidence:** High

## TS3-009 [HIGH] Any player can fill the server's disk: unlimited extra data is stored with each round

- **Module:** API validation / availability
- **Location (file, function, lines):** casino/api.py PlayIn.params 165, MAX_BODY_BYTES 228; casino/table_games.py play_roulette 72-90 ({**b}); casino/games.py _record_round 502-508, emit 497
- **Description:** params is an unrestricted dict. Unknown keys (e.g. inside a roulette bet) are stored in params, echoed into outcome, and written again to the event file. Only the 1 MB body limit applies.
- **Technical evidence:** 10 rounds of 1.00 GC with a 900 kB note wrote 19.3 MB to the database and 9.0 MB to event files in 0.42 s; at the 600/min throttle that is about 1.7 GB/min for one free account. /api/history then returned 18 MB.
- **Expected:** Unknown keys rejected; small bounded parameters.
- **Actual:** Stored three times.
- **Business impact:** A free account can stop the whole casino, ledger included, within about an hour on a typical disk; ledger rows cannot be deleted and round rows are kept forever.
- **Financial impact:** Outage; interrupted payouts.
- **Security impact:** Authenticated denial of service.
- **Legal/compliance implications:** -
- **Reproduction / test file:** tests/test_t3_security.py::test_repro_oversized_params_stored_forever
- **Recommended remediation:** Validate params per game with a strict schema (extra=forbid), rebuild bets from known fields, cap body size at a few kB for play.
- **Verification status:** REPRODUCED · **Confidence:** High

## TS3-010 [MEDIUM] Retrying an unconfirmed purchase shows 'Payment approved' and coins that were never credited

- **Module:** Store checkout
- **Location (file, function, lines):** casino/web/index.html openCheckout ckPay handler (3386-3389); casino/sweeps.py purchase 291-293; casino/api.py ui_purchase 508-512
- **Description:** The idempotent replay returns the existing row whatever its status with HTTP 201; the page treats any 201 as success.
- **Technical evidence:** Browser run with a PSP that times out: first click 'could not confirm', second click 'Payment approved ... Added 1,500,000.00 GC and 105.00 SC'; GC change 0. Screenshot screens/false_payment_approved.png.
- **Expected:** 'Pending' shown for a pending purchase.
- **Actual:** 'Payment approved'.
- **Business impact:** False purchase confirmation; disputes.
- **Financial impact:** Customer believes $99.99 was charged and delivered.
- **Security impact:** -
- **Legal/compliance implications:** Misleading consumer payment message.
- **Reproduction / test file:** tests/test_t1_payments_crash.py::test_repro_retry_after_unconfirmed_purchase_returns_success; tests/ui2.js
- **Recommended remediation:** Return 202/409 for non-completed replays and check r.status in the page.
- **Verification status:** REPRODUCED · **Confidence:** High

## TS3-011 [MEDIUM] The AML batch job flags every sweepstakes player who redeems

- **Module:** ETL AML
- **Location (file, function, lines):** etl/jobs/gold_aml_features.py wager 68-72, flag_low_wagering 86-87
- **Description:** GC and SC rounds are excluded from 'wagered' (the change described as audit FM-030) while sweepstakes purchases still count as deposits, so the ratio is 0 for all of them.
- **Technical evidence:** Player with 108.00 SC wagered on a $99.99 purchase: wagered=0, ratio=0.0, flag_low_wagering=True, aml_alert=True.
- **Expected:** No flag when play-through is met.
- **Actual:** Flagged.
- **Business impact:** 100% false positives hide real cases.
- **Financial impact:** -
- **Security impact:** -
- **Legal/compliance implications:** AML monitoring not fit for the default mode.
- **Reproduction / test file:** tests/test_t7_etl.py::test_repro_every_redeeming_sweeps_player_is_flagged_low_wagering
- **Recommended remediation:** Compare SC wagered with SC issued for sweepstakes players.
- **Verification status:** REPRODUCED · **Confidence:** High

## TS3-012 [MEDIUM] The regulator report overstates active players

- **Module:** ETL regulatory
- **Location (file, function, lines):** etl/jobs/gold_regulatory_report.py 32 (sum of active_players); etl/jobs/gold_ggr.py 22-23
- **Description:** Distinct players are counted per game and then summed.
- **Technical evidence:** One registered player who played four games on SC is reported as active_players=4.
- **Expected:** 1
- **Actual:** 4
- **Business impact:** Wrong regulatory figure.
- **Financial impact:** -
- **Security impact:** -
- **Legal/compliance implications:** Inaccurate regulatory return.
- **Reproduction / test file:** tests/test_t7_etl.py::test_repro_regulator_report_multiplies_active_players
- **Recommended remediation:** Count distinct players from silver rounds at report grain.
- **Verification status:** REPRODUCED · **Confidence:** High

## TS3-013 [MEDIUM] Sign-up bonus can be farmed: about 1.8 redeemable SC per free account

- **Module:** Bonus abuse
- **Location (file, function, lines):** casino/platform.py register 173-195; casino/coins.py credit 124-144; casino/platform.py signups_per_hour 39
- **Description:** No duplicate-person check; the 2.00 locked SC convert into redeemable winnings with a few 1.00 bets and require no further play.
- **Technical evidence:** 400 accounts with the same name and DOB: average 1.83-1.88 redeemable SC each, play-through 'met'.
- **Expected:** Second account of the same person gets no bonus.
- **Actual:** Unlimited.
- **Business impact:** Promo budget drained.
- **Financial impact:** About $36/hour per address at 20 sign-ups/hour; more with several addresses.
- **Security impact:** Multi-accounting.
- **Legal/compliance implications:** One-entry-per-person promotion rules.
- **Reproduction / test file:** tests/test_t4_economy_rg.py::test_repro_signup_bonus_farm
- **Recommended remediation:** Identity uniqueness before bonus; minimum redemption; play-through on bonus winnings.
- **Verification status:** REPRODUCED · **Confidence:** High

## TS3-014 [MEDIUM] Crash after a large deposit is booked loses the AML case for ever

- **Module:** Payments / AML
- **Location (file, function, lines):** casino/payments.py _complete_deposit 194-208; casino/sweeps.py _complete_purchase 352-354
- **Description:** open_case() runs after the ledger transaction commits, and an idempotent retry returns early.
- **Technical evidence:** SIGKILL at open_case: 3,000.00 credited, status completed, retry returns completed, no case (threshold 2,000.00).
- **Expected:** Case committed with the deposit.
- **Actual:** Lost.
- **Business impact:** Silent AML miss.
- **Financial impact:** -
- **Security impact:** -
- **Legal/compliance implications:** Incomplete AML record.
- **Reproduction / test file:** tests/test_t1_payments_crash.py::test_repro_kill_after_ledger_commit_loses_the_aml_case
- **Recommended remediation:** Open the case inside the same atomic block.
- **Verification status:** REPRODUCED · **Confidence:** High

## TS3-015 [MEDIUM] The 15-minute 'is the payout really missing?' wait is measured from the request, not from the PSP call

- **Module:** Stuck payments
- **Location (file, function, lines):** casino/payments.py assert_old_enough 316-319, resolve_stuck 345; casino/sweeps.py resolve_stuck 706
- **Description:** Payouts are reviewed by staff hours after the request, so the grace period has always expired when the PSP call is made.
- **Technical evidence:** Redemption requested, approved 5 h later with a PSP timeout; resolved as 'failed' 0 seconds later and coins returned.
- **Expected:** Refused with too_recent.
- **Actual:** Accepted at once.
- **Business impact:** Player may be paid and refunded.
- **Financial impact:** Double payment if a real PSP's cancel is late or unsupported; with the mock PSP the cancel record prevents it.
- **Security impact:** -
- **Legal/compliance implications:** -
- **Reproduction / test file:** tests/test_t1_payments_crash.py::test_repro_grace_period_counts_from_request_not_from_payout
- **Recommended remediation:** Store paying_at when the row enters 'paying' and measure from it.
- **Verification status:** REPRODUCED · **Confidence:** High

## TS3-016 [MEDIUM] The redemption fee is not stored: later changes alter the prize and make a paid redemption unresolvable

- **Module:** Redemptions
- **Location (file, function, lines):** casino/sweeps.py _pay 659-660, resolve_stuck 696-702, summary 737
- **Description:** The fee is read from current settings at payment and again at resolution.
- **Technical evidence:** (a) Request shown as $60.00, fee set to 50% before approval, PSP paid $30.00 and the dashboard still reports $60.00 paid. (b) Crash after the PSP paid, fee changed: resolver answers psp_mismatch for ever and SC stay pending.
- **Expected:** Terms fixed at request time.
- **Actual:** Current settings used.
- **Business impact:** Player paid less than confirmed; stuck cases.
- **Financial impact:** Up to 50% of a redemption.
- **Security impact:** -
- **Legal/compliance implications:** The prize differs from the confirmed terms.
- **Reproduction / test file:** tests/test_t1_payments_crash.py::test_repro_fee_changes_between_request_and_payment, test_repro_fee_change_makes_stuck_paid_redemption_unresolvable
- **Recommended remediation:** Store fee_pct and usd on the redemption row.
- **Verification status:** REPRODUCED · **Confidence:** High

## TS3-017 [MEDIUM] A self-excluded player can still place a new wager by doubling

- **Module:** Responsible gaming
- **Location (file, function, lines):** casino/games.py act 615-634 (extra stake); casino/compliance.py assert_can_play finishing_round 129-139
- **Description:** finishing_round=True lets an open round finish but also accepts extra stakes.
- **Technical evidence:** After a 180-day exclusion, 'double' posted a second bet (10.00 -> 20.00).
- **Expected:** Only stake-free actions allowed.
- **Actual:** Extra bet taken.
- **Business impact:** Exclusion leak.
- **Financial impact:** One extra stake per open round.
- **Security impact:** -
- **Legal/compliance implications:** New wager accepted during exclusion.
- **Reproduction / test file:** tests/test_t4_economy_rg.py::test_repro_self_excluded_can_place_new_wager_by_doubling
- **Recommended remediation:** Refuse actions with extra > 0 when excluded or blocked.
- **Verification status:** REPRODUCED · **Confidence:** High

## TS3-018 [MEDIUM] Excluded players and players in newly blocked states cannot redeem Sweeps Coins they already own

- **Module:** Redemptions
- **Location (file, function, lines):** casino/sweeps.py _redeem_request 580, _gate 207-210; compare casino/payments.py request_withdrawal 217-220
- **Description:** redeem() uses the same gate as play. The cash model deliberately allows withdrawal during exclusion; the sweepstakes model does not.
- **Technical evidence:** 500.00 redeemable SC: self_excluded (up to 3,650 days) and region_blocked.
- **Expected:** Redemption stays possible.
- **Actual:** Refused.
- **Business impact:** Balances trapped by a protective choice or a law change.
- **Financial impact:** Whole redeemable balance.
- **Security impact:** -
- **Legal/compliance implications:** Player-funds access / unfair-terms question (counsel).
- **Reproduction / test file:** tests/test_t4_economy_rg.py::test_repro_self_excluded_or_state_blocked_cannot_redeem
- **Recommended remediation:** Gate redemption on KYC, suspension and AML only.
- **Verification status:** REPRODUCED · **Confidence:** High

## TS3-019 [MEDIUM] Open rounds expire after 24 h with the whole position forfeited, even when winning, and this is not disclosed

- **Module:** Games
- **Location (file, function, lines):** casino/games.py expire_open_rounds 309-322, act 618
- **Description:** Expired rounds settle at 0. A suspended player cannot act, so a suspension longer than a day forfeits the position. Expiry is triggered by any other player starting a table round.
- **Technical evidence:** Gem Mines at 4.90x on 50.00 (worth 245.00), suspended for a routine check, settled at 0 after 25 h; the page has no mention of expiry.
- **Expected:** Auto cash-out / stand, or refund.
- **Actual:** 0.00
- **Business impact:** Complaints and disputes.
- **Financial impact:** Stake plus accrued win.
- **Security impact:** -
- **Legal/compliance implications:** Undisclosed forfeiture term.
- **Reproduction / test file:** tests/test_t4_economy_rg.py::test_repro_expiry_forfeits_a_winning_position_and_suspension_forces_it
- **Recommended remediation:** Settle at the current cash-out value or the neutral action; exempt suspended players; publish the rule.
- **Verification status:** REPRODUCED · **Confidence:** High

## TS3-020 [MEDIUM] The maximum-win cap is undisclosed, contradicts amounts on screen, and destroys capped jackpot money

- **Module:** Games / UI
- **Location (file, function, lines):** casino/games.py _cap_payout 557-565, play_game 478-485, _JackpotCtx.jackpot_reset 686-690; casino/web/index.html primaryLabel (gem-mines, mob-hilo), video-poker paytable; casino/api.py config 365-368
- **Description:** Payouts are cut to 200x the jurisdiction's maximum stake, but the paytables, cash-out button, rules and /api/config never mention it. When a jackpot is capped the pool is still reset to its seed.
- **Technical evidence:** Gem Mines button value 'Cash out 1,441,225.95', paid 100,000.00. A 150,000.00 pool (set by hand, win forced) paid 100,000.00 and reset to 5,000.00. At a 500.00 stake a royal flush shows 400,000.00 but would pay 100,000.00.
- **Expected:** Cap shown and applied to displayed values.
- **Actual:** Silent.
- **Business impact:** Disputes over the largest wins.
- **Financial impact:** Up to the difference on each capped win.
- **Security impact:** -
- **Legal/compliance implications:** Misleading prize representation.
- **Reproduction / test file:** tests/test_t5_games.py::test_repro_win_cap_contradicts_displayed_amounts, test_repro_capped_jackpot_destroys_the_excess
- **Recommended remediation:** Publish max_win in config and rules, show capped values, deduct only the amount paid from the pool.
- **Verification status:** REPRODUCED · **Confidence:** High

## TS3-021 [MEDIUM] A wrong ledger key is accepted at start-up and permanently corrupts the evidence chain

- **Module:** Configuration / ledger
- **Location (file, function, lines):** casino/platform.py _ledger_key 148-171; casino/wallet.py 200-204; casino/games.py _load_seed 283-284
- **Description:** Only a missing key file is refused. A mistyped CASINO_LEDGER_KEY signs new rows with another key and silently changes the active server seed away from its published hash.
- **Technical evidence:** One coin flip under the wrong key: 3 chains broken, still broken after the right key is restored; active seed hash no longer equals the one published in server_seeds.
- **Expected:** Refuse to start.
- **Actual:** Starts and writes.
- **Business impact:** One typo makes the append-only ledger unverifiable for ever.
- **Financial impact:** -
- **Security impact:** Tamper evidence lost.
- **Legal/compliance implications:** Rounds cannot be verified against the commitment.
- **Reproduction / test file:** tests/test_t6_db_tamper.py::test_repro_wrong_ledger_key_is_accepted_at_startup
- **Recommended remediation:** At start-up verify the legacy_cutoff MAC and sha256(derived seed) == seed_hash; exit on mismatch.
- **Verification status:** REPRODUCED · **Confidence:** High

## TS3-022 [MEDIUM] 'Append-only' tables can be rewritten with INSERT OR REPLACE, and transaction date and jurisdiction are not signed

- **Module:** Ledger / audit
- **Location (file, function, lines):** casino/wallet.py triggers 81-84, chain_digest meta 343-344; casino/staff.py AUDIT_TRIGGERS 82-92
- **Description:** SQLite does not run DELETE triggers for REPLACE unless recursive_triggers is on. created_at and jurisdiction are outside the hash, and approvals have no chain.
- **Technical evidence:** Without dropping a trigger or knowing the key: a deposit moved from JUR-A/2026 to JUR-B/2019 with verify_chain() clean; a decided approval's requester, approver and payload rewritten with verify_audit() true (the separate audit rows still hold the original approver).
- **Expected:** Blocked or detected.
- **Actual:** Neither.
- **Business impact:** Ledger dates and jurisdiction can be falsified by anyone with database write access.
- **Financial impact:** Tax/regulatory period shifting.
- **Security impact:** Needs file access.
- **Legal/compliance implications:** Recordkeeping integrity.
- **Reproduction / test file:** tests/test_t6_db_tamper.py::test_repro_replace_bypasses_append_only_and_created_at_not_signed, test_repro_decided_approval_rewritten_with_replace
- **Recommended remediation:** PRAGMA recursive_triggers=ON plus BEFORE INSERT guards; sign created_at and jurisdiction; chain approvals.
- **Verification status:** REPRODUCED · **Confidence:** High

## TS3-023 [MEDIUM] Removing recent history is undetected if the matching old signed heads are put back

- **Module:** Ledger / audit
- **Location (file, function, lines):** casino/wallet.py _verify_snapshot 160-167; casino/staff.py verify_audit 239-257
- **Description:** Head signatures prove authenticity, not freshness. Old heads can be copied from any earlier snapshot of the database.
- **Technical evidence:** Deleted a 77.00 deposit, a staff credit and their audit rows, restored the older chain_heads, balances and audit_head: verify_chain() [], verify_audit() True, trial balance 0.
- **Expected:** Detected.
- **Actual:** Clean.
- **Business impact:** A tail of transactions plus staff actions can vanish.
- **Financial impact:** Any recent transactions (all-or-nothing from a point in time).
- **Security impact:** Needs file access and an older copy, not the key.
- **Legal/compliance implications:** -
- **Reproduction / test file:** tests/test_t6_db_tamper.py::test_repro_rollback_with_old_signed_heads_is_undetected
- **Recommended remediation:** Send signed heads periodically to a separate append-only store and compare. PSP reconciliation would show the missing payment.
- **Verification status:** REPRODUCED · **Confidence:** High

## TS3-024 [MEDIUM] Running a staff tool while the server is up can break the audit chain permanently

- **Module:** Audit log
- **Location (file, function, lines):** casino/staff.py audit 223-237; tools/create_staff.py 51
- **Description:** audit() reads the last hash and inserts without a database transaction; the lock is per process, and create_staff.py opens the live database (it takes no writer lock).
- **Technical evidence:** 3 processes writing 150 entries each: verify_audit() False; rows cannot be corrected because the table is append-only. A single tool run is a much smaller window than this stress test.
- **Expected:** Chain stays valid.
- **Actual:** Forked.
- **Business impact:** A permanent 'CHAIN BROKEN' alarm that then hides real tampering.
- **Financial impact:** -
- **Security impact:** -
- **Legal/compliance implications:** Audit trail reliability.
- **Reproduction / test file:** tests/test_t2_concurrency.py::test_repro_audit_chain_forks_with_second_process
- **Recommended remediation:** Wrap read + insert in BEGIN IMMEDIATE.
- **Verification status:** REPRODUCED · **Confidence:** High

## TS3-025 [MEDIUM] One finance user can mint unlimited redeemable SC through free-entry approvals

- **Module:** Segregation of duties
- **Location (file, function, lines):** casino/platform.py _unapproved_credit_total 261-270 (kind='credit'), bo_review_amoe 429-436; casino/api.py 678-680
- **Description:** AMOE approvals are deliberately outside the cumulative cap and never need a second person or evidence of a received card.
- **Technical evidence:** 300 approvals by one user = 1,500.00 SC in a day against a 1,000.00 threshold; no approval request.
- **Expected:** Cap or second approval.
- **Actual:** None.
- **Business impact:** Insider plus fake accounts creates value.
- **Financial impact:** 5 SC per account per day; the payout still needs a different person.
- **Security impact:** Insider fraud.
- **Legal/compliance implications:** AMOE integrity.
- **Reproduction / test file:** tests/test_t8_misc.py::test_repro_finance_alone_mints_redeemable_sc_through_amoe
- **Recommended remediation:** Volume cap/alert per approver, sample review, mandatory receipt reference.
- **Verification status:** REPRODUCED · **Confidence:** High

## TS3-026 [MEDIUM] Back-office money figures and player ledger are empty or mixed in sweepstakes mode

- **Module:** Back office
- **Location (file, function, lines):** casino/platform.py player_profile 443-463 (ledger 457-459); casino/monitor.py _money 290-304, _games 258-288; casino/api.py bo_summary 588
- **Description:** The Money tab and player page read only cash tables; stakes, payouts and GGR add worthless GC to SC and cash.
- **Technical evidence:** After a $9.99 purchase: ledger rows 0, deposits 0, player liability 0, staff credits 0; stakes = 1 SC + 500 GC = 501.00. Confirmed in the browser ('Ledger (last 50) none').
- **Expected:** Coin ledger and per-coin totals.
- **Actual:** Empty / mixed.
- **Business impact:** Support cannot trace a disputed coin balance; management sees wrong GGR.
- **Financial impact:** Misstated.
- **Security impact:** -
- **Legal/compliance implications:** Admin oversight / disputes.
- **Reproduction / test file:** tests/test_t4_economy_rg.py::test_repro_profile_hides_coin_ledger; tests/ui3.js
- **Recommended remediation:** Show gc/sc/sc_locked/sc_pending postings; split every total by coin.
- **Verification status:** REPRODUCED · **Confidence:** High

## TS3-027 [MEDIUM] Opening a back-office page freezes all play, for longer as history grows

- **Module:** Performance
- **Location (file, function, lines):** casino/api.py serialize 232-269 (global lock), bo_summary 586, ledger_health 740; casino/wallet.py verify_chains
- **Description:** Full-ledger scans run inside the global request lock. Password hashing (about 0.14 s) does too.
- **Technical evidence:** Summary: 311 ms at 30k postings, 1,262 ms at 120k (linear); /ledger the same. Machine was under load, so read the trend rather than the absolute values.
- **Expected:** Reads do not block play.
- **Actual:** Linear stall.
- **Business impact:** Pauses for every player whenever a viewer opens a tab (every 5 min for summary's chain check; every call for /ledger).
- **Financial impact:** -
- **Security impact:** Any viewer account can stall the site.
- **Legal/compliance implications:** -
- **Reproduction / test file:** tests/perf.py 40000 (logs/perf.log)
- **Recommended remediation:** Serve these from the monitor's read-only connection; verify incrementally from a checkpoint.
- **Verification status:** REPRODUCED · **Confidence:** High

## TS3-028 [MEDIUM] After a restore, new events reuse old event ids and the pipeline drops one of them

- **Module:** Outbox / ETL
- **Location (file, function, lines):** casino/wallet.py flush_outbox 241-252 (event_id ob-<id>); etl/common.py bronze_topic
- **Description:** Ids come from the outbox counter, which goes back with the database while the lake does not.
- **Technical evidence:** 2 event ids with different contents after restore; bronze_topic de-duplicates on event_id.
- **Expected:** Globally unique ids.
- **Actual:** Collision.
- **Business impact:** Missing deposits or wrong totals in GGR/reconciliation after recovery.
- **Financial impact:** Reporting error.
- **Security impact:** -
- **Legal/compliance implications:** Regulatory figures.
- **Reproduction / test file:** tests/test_t1_payments_crash.py::test_repro_restored_backup_reuses_event_ids
- **Recommended remediation:** Store a UUID per outbox row. (Collision was executed; the dropped row follows from the dropDuplicates code.)
- **Verification status:** REPRODUCED · **Confidence:** High

## TS3-029 [MEDIUM] No screen for stuck payments

- **Module:** Back office UI
- **Location (file, function, lines):** casino/web/backoffice.html (no 'stuck' text); casino/api.py 692-700
- **Description:** The monitor alerts on stuck payments, but the back office has no list or resolve button although the API exists.
- **Technical evidence:** String search of the page source and of the rendered tabs: absent.
- **Expected:** List and resolve action.
- **Actual:** None.
- **Business impact:** Staff must hand-craft API calls to release player money.
- **Financial impact:** Delay.
- **Security impact:** -
- **Legal/compliance implications:** -
- **Reproduction / test file:** tests/ui3.js (logs/ui3.log)
- **Recommended remediation:** Add the queue to 'Withdrawals & approvals'.
- **Verification status:** REPRODUCED · **Confidence:** High

## TS3-030 [MEDIUM] Double-clicking 'Credit' credits the player twice

- **Module:** Back office UI
- **Location (file, function, lines):** casino/web/backoffice.html credit() 168-173
- **Description:** A new idempotency key is generated per click and the button is not disabled.
- **Technical evidence:** Two rapid clicks -> two 201 responses in the browser.
- **Expected:** One credit.
- **Actual:** Two.
- **Business impact:** Duplicate staff credits, with no debit function to undo them (TS3-005).
- **Financial impact:** Up to the approval threshold.
- **Security impact:** -
- **Legal/compliance implications:** -
- **Reproduction / test file:** tests/ui3.js (logs/ui3.log)
- **Recommended remediation:** One key per form opening; disable the button while pending.
- **Verification status:** REPRODUCED · **Confidence:** High

## TS3-031 [MEDIUM] Responsible-gaming markers mix Gold and Sweeps Coins and never see purchase-limit hits

- **Module:** ETL RG
- **Location (file, function, lines):** etl/jobs/gold_rg_features.py 30-35, 57-60; casino/sweeps.py purchase 308-309 (no payment.blocked event)
- **Description:** Stake escalation and net loss combine GC (no value) with SC. A sweepstakes purchase refused by the daily limit emits nothing, so limit_hits is always 0.
- **Technical evidence:** 5 SC then 500 GC -> escalation marker true; net_loss 1,301.90 is mostly GC. No payment.blocked topic after a refused purchase.
- **Expected:** Per-coin markers and limit events.
- **Actual:** Mixed / absent.
- **Business impact:** False alerts, and real limit-chasing missed.
- **Financial impact:** -
- **Security impact:** -
- **Legal/compliance implications:** RG monitoring.
- **Reproduction / test file:** tests/test_t7_etl.py::test_repro_rg_markers_mix_gold_and_sweeps_coins; tests/test_t4_economy_rg.py::test_repro_no_realtime_aml_rule_can_fire_in_sweepstakes
- **Recommended remediation:** Group by currency; emit payment.blocked in purchase().
- **Verification status:** REPRODUCED · **Confidence:** High

## TS3-032 [LOW] Upgrading a database from before the balance cache raises a false 'hash chain is broken' critical alarm

- **Module:** Upgrade
- **Location (file, function, lines):** casino/wallet.py _verify_snapshot 166-167; _ensure_balance_row 266-273
- **Description:** Missing cache rows are treated as drift.
- **Technical evidence:** 4 untampered accounts flagged with a critical alert; reading each balance clears it.
- **Expected:** Clean.
- **Actual:** Flagged.
- **Business impact:** False alarm; accounts nobody touches stay flagged.
- **Financial impact:** -
- **Security impact:** -
- **Legal/compliance implications:** -
- **Reproduction / test file:** tests/test_t8_misc.py::test_repro_upgrade_without_balance_cache_raises_false_tamper_alarm
- **Recommended remediation:** Seed all balance rows at start-up.
- **Verification status:** REPRODUCED · **Confidence:** High

## TS3-033 [LOW] 'Double' is offered and then refused above half the maximum stake

- **Module:** Games / UI
- **Location (file, function, lines):** casino/games.py act 631-632; casino/table_games.py view 231, 421
- **Description:** The available actions ignore the stake limit.
- **Technical evidence:** 300.00 stake: button shown, reply 'Stake is outside the allowed range'.
- **Expected:** Not offered, or allowed.
- **Actual:** Refused.
- **Business impact:** Player loses a favourable option mid-hand.
- **Financial impact:** Small.
- **Security impact:** -
- **Legal/compliance implications:** -
- **Reproduction / test file:** tests/test_t5_games.py::test_repro_double_offered_then_refused_above_half_max_stake; tests/ui3.js
- **Recommended remediation:** Filter actions, or cap the opening stake at half the maximum.
- **Verification status:** REPRODUCED · **Confidence:** High

## TS3-034 [LOW] Play idempotency is incomplete

- **Module:** Games API
- **Location (file, function, lines):** casino/games.py _stored_round 536-555; casino/web/index.html 2878, 3168
- **Description:** (a) A retry after a double conflicts (409) because the stored stake doubled; (b) the same key with another coin or pick returns the old round as if accepted; (c) the page never sends a key, so a lost reply followed by another click is a second paid round.
- **Technical evidence:** 409; SC/tails request answered with the GC/heads round; no key in either /api/play call.
- **Expected:** Same request -> same round; different -> 409.
- **Actual:** As described.
- **Business impact:** Confusing retries.
- **Financial impact:** One stake per lost reply.
- **Security impact:** -
- **Legal/compliance implications:** -
- **Reproduction / test file:** tests/test_t5_games.py::test_repro_retry_after_double_conflicts, test_repro_idempotency_ignores_coin_and_params; tests/test_t8_misc.py::test_repro_ui_never_sends_play_idempotency_key
- **Recommended remediation:** Store a hash of the original request; send a key from the page.
- **Verification status:** REPRODUCED · **Confidence:** High

## TS3-035 [LOW] Changing coin with a round open shows the Gold Coin balance as Sweeps Coins

- **Module:** Player UI
- **Location (file, function, lines):** casino/web/index.html actRound, setBalance, coinSeg handler
- **Description:** The round settles in its own coin but is displayed under the selected one.
- **Technical evidence:** True SC balance 2.00; header showed 146,032.87 SC (screens/coin_switch.png shows 149,963.68 SC). It corrects at the next balance refresh.
- **Expected:** SC balance.
- **Actual:** GC amount labelled SC.
- **Business impact:** Player may believe they hold $149,000.
- **Financial impact:** Display only.
- **Security impact:** -
- **Legal/compliance implications:** Misleading balance.
- **Reproduction / test file:** tests/ui3.js
- **Recommended remediation:** Use r.coin to choose the balance and label.
- **Verification status:** REPRODUCED · **Confidence:** High

## TS3-036 [LOW] VIP and package grants are outside the 'hard ceiling' on grants, and play-through can be set to 0

- **Module:** Settings
- **Location (file, function, lines):** casino/sweeps.py _validate 143-150, 180-187; comment 75-78
- **Description:** MAX_SC_GRANT is not applied to vip fields.
- **Technical evidence:** weekly_sc for the first tier set to 1,000,000.00 SC and claimed by a new player. Needs two admins.
- **Expected:** Rejected.
- **Actual:** Accepted.
- **Business impact:** A typo mints large liabilities.
- **Financial impact:** Unbounded.
- **Security impact:** -
- **Legal/compliance implications:** -
- **Reproduction / test file:** tests/test_t4_economy_rg.py::test_repro_vip_and_package_grants_escape_the_hard_cap
- **Recommended remediation:** Apply caps to vip; warn on packages worth more than their price.
- **Verification status:** REPRODUCED · **Confidence:** High

## TS3-037 [LOW] Suspended players can receive approved credits and free-entry SC

- **Module:** Back office
- **Location (file, function, lines):** casino/platform.py bo_decide 356-359; casino/sweeps.py amoe_review 539-555
- **Description:** Status is checked at request time only, or not at all.
- **Technical evidence:** 5,000.00 credited after suspension; 5.00 SC AMOE credited to a suspended player.
- **Expected:** Refused.
- **Actual:** Credited.
- **Business impact:** Control gap; payout stays blocked while suspended.
- **Financial impact:** -
- **Security impact:** -
- **Legal/compliance implications:** -
- **Reproduction / test file:** tests/test_t8_misc.py::test_repro_approved_credit_ignores_later_suspension; tests/test_t4_economy_rg.py::test_repro_amoe_can_be_credited_to_suspended_or_excluded
- **Recommended remediation:** Re-check at decision time.
- **Verification status:** REPRODUCED · **Confidence:** High

## TS3-038 [LOW] Operational security gaps

- **Module:** Security
- **Location (file, function, lines):** casino/api.py 555-568, 340-342, 652-655; casino/platform.py startup_problems 65-85; casino/sweeps.py 145
- **Description:** (a) 5 failures lock every staff member at that address; (b) failed staff logins are not in the audit log; (c) malformed vip setting -> 500; (d) /healthz is OK with a dead database; (e) no start-up warning when a geo header is set but CASINO_TRUST_PROXY is not, so all visitors share one rate-limit address.
- **Technical evidence:** 429 for a correct login; audit row count unchanged; 500; healthz 200 while requests return 500; startup_problems() == [].
- **Expected:** -
- **Actual:** -
- **Business impact:** Lock-outs, blind spots.
- **Financial impact:** -
- **Security impact:** Low.
- **Legal/compliance implications:** -
- **Reproduction / test file:** tests/test_t3_security.py (test_repro_staff_ip_lockout_shared, _failed_staff_logins_leave_no_audit, _settings_validation_500); tests/test_t8_misc.py (_no_startup_warning..., _healthz...)
- **Recommended remediation:** Address individually.
- **Verification status:** REPRODUCED · **Confidence:** High

## TS3-039 [LOW] One open table round blocks seed rotation

- **Module:** Fairness
- **Location (file, function, lines):** casino/games.py rotate_seed 324-338
- **Description:** A single player who keeps a round open prevents rotation, so players cannot get the seed revealed.
- **Technical evidence:** Rotation refused on 5 consecutive days with one 1.00 round a day.
- **Expected:** Rotation possible.
- **Actual:** Refused.
- **Business impact:** Rounds stay unverifiable.
- **Financial impact:** -
- **Security impact:** -
- **Legal/compliance implications:** -
- **Reproduction / test file:** tests/test_t4_economy_rg.py::test_repro_one_open_round_blocks_seed_rotation
- **Recommended remediation:** Bind open rounds to their own seed id and allow rotation.
- **Verification status:** REPRODUCED · **Confidence:** High

## TS3-040 [LOW] Actual slot returns differ from the 96% setting and exceed the stated 96% maximum

- **Module:** Game maths
- **Location (file, function, lines):** casino/slots.py paytables; casino/games.py RTP_MAX_BP 128, outcome['rtp_bp'] 462
- **Description:** At the default setting the exact returns run from 94.10% (blue-dragon) to 97.48% (diamond-dash), yet every round is recorded as 9600.
- **Technical evidence:** Independent enumeration, logs/rtp.log. The gap is documented as 'differs a little'.
- **Expected:** Recorded = actual.
- **Actual:** Up to 1.9 points apart.
- **Business impact:** Recorded figure is inaccurate.
- **Financial impact:** Up to 1.5 points.
- **Security impact:** -
- **Legal/compliance implications:** Certified maths needed.
- **Reproduction / test file:** tests/rtp.py
- **Recommended remediation:** Store the designed return per game and scale from it.
- **Verification status:** REPRODUCED · **Confidence:** High

## TS3-041 [LOW] Database accepts orphan, negative and nonsense payment, redemption and round rows; eligibility and role data have no tamper evidence

- **Module:** Database
- **Location (file, function, lines):** casino/payments.py SCHEMA 21-58; casino/sweeps.py 85-104; casino/games.py SCHEMA 45-102; casino/compliance.py SCHEMA 14-40
- **Description:** No CHECK or foreign keys outside postings. Exclusions, staff roles, play-through and jackpot pools can be edited unnoticed; the jackpot liability is not in the ledger.
- **Technical evidence:** All bad rows accepted; exclusion cleared, viewer made admin, wagering set to 1,000,000,000 with every integrity check green.
- **Expected:** Rejected / detected.
- **Actual:** Accepted.
- **Business impact:** Weak last line of defence.
- **Financial impact:** -
- **Security impact:** Needs file access.
- **Legal/compliance implications:** -
- **Reproduction / test file:** tests/test_t6_db_tamper.py::test_repro_missing_constraints, test_repro_eligibility_state_has_no_integrity_protection; tests/test_t5_games.py::test_repro_jackpot_pool_is_not_in_the_ledger_and_unprotected
- **Recommended remediation:** Add constraints; log role and exclusion changes in the chained audit; book jackpot contributions to a liability account.
- **Verification status:** REPRODUCED · **Confidence:** High

## TS3-042 [LOW] Misleading or wrong messages and launcher details

- **Module:** UI / docs
- **Location (file, function, lines):** casino/web/index.html validateSignup, 3463; casino/web/backoffice.html 214, 221; README.md; run.bat, run_trial.bat, reset.bat, Makefile
- **Description:** (a) Page accepts 8-character passwords, server needs 10; (b) 'We will email you', but no email is collected; (c) help says fee 0-100 (server 0-50) and calls age_min 'Reserved' although register() uses it; (d) README says cannon bets start at 0.10 (minimum 1.00) and '100 tests, 1-2 minutes' (368); (e) launchers install unpinned requirements.txt, not the lock file; (f) reset.bat prints 'removed' even if deletion failed.
- **Technical evidence:** (a) seen in the browser. (b)-(f) read only; the .bat files could not be run on Linux.
- **Expected:** -
- **Actual:** -
- **Business impact:** Confusion.
- **Financial impact:** -
- **Security impact:** -
- **Legal/compliance implications:** -
- **Reproduction / test file:** tests/ui1.js for (a)
- **Recommended remediation:** Correct texts; install from requirements.lock.txt.
- **Verification status:** (a) REPRODUCED, rest CODE-READING-ONLY · **Confidence:** Medium

## TS3-043 [INFORMATIONAL] Progressive Grand gives players an edge once the public pool passes about 10,318

- **Module:** Jackpot economics
- **Location (file, function, lines):** casino/slots.py TitanGold 233-264
- **Description:** Up to a 10.00 stake the return is 94.11% + pool x 5.71e-5 / 10.00. The Grand hits about once in 17,511 spins whatever the stake, so high stakes fill the pool faster than it empties.
- **Technical evidence:** Exact calculation from P(3+ orbs) = 0.0019035. Return at the seed pool: 96.96%.
- **Expected:** -
- **Actual:** -
- **Business impact:** Advantage play; still funded by contributions, not a defect in itself.
- **Financial impact:** -
- **Security impact:** -
- **Legal/compliance implications:** -
- **Reproduction / test file:** tests/rtp.py
- **Recommended remediation:** Decide whether this is intended; model it before launch.
- **Verification status:** CALCULATED FROM CODE · **Confidence:** Medium

## The 17 financial questions (tester's view)

| # | Question | Answer | Basis |
|---|---|---|---|
| 1 | Unique id per monetary transaction | PASS | UUID + unique idempotency key; process races |
| 2 | Idempotent operations | PARTIAL | Deposit/purchase/redeem hold; play retry gaps (TS3-034), false success on replay (TS3-010) |
| 3 | Traceable wallet mutations | PASS | Every balance change is a posting; the back office does not show coin postings (TS3-026) |
| 4 | Ledger cannot be silently modified/deleted | PARTIAL | Amount edits detected; dates/jurisdiction and rollback are not (TS3-022, 023) |
| 5 | Reversals are compensating entries | PARTIAL | Rejections and failed payouts yes; no refund/chargeback/correction (TS3-005) |
| 6 | Concurrency cannot create inconsistent balances | PASS | Thread and process races held |
| 7 | Decimal-safe values | PASS | Integers + Decimal |
| 8 | Promo separated from redeemable | PARTIAL | Separate accounts hold; play-through can be banked (TS3-002) |
| 9 | Cash separated from non-cash | PASS | In the ledger; not in reports (TS3-026, 031) |
| 10 | Pending not treated as available | PASS | Overdraw and double redeem refused |
| 11 | PSP records reconcilable | PARTIAL | Job works on a small data set; mock PSP only; event-id reuse (TS3-028) |
| 12 | Failures leave no partial state | FAIL | 'approved' dead end (TS3-004), lost AML case (TS3-014) |
| 13 | Webhooks authenticated and replay-safe | FAIL | None exist (TS3-005) |
| 14 | Admin adjustments authorized and auditable | PARTIAL | Role matrix and approvals held; AMOE gap (TS3-025), double click on Credit (TS3-030) |
| 15 | Game outcomes cannot create unauthorized credits | PARTIAL | No live exploit found; restore replay (TS3-003) |
| 16 | A redemption cannot be processed twice | PASS | Process race paid once; see TS3-015 for a real PSP |
| 17 | Complete audit trail | PARTIAL | Failed staff logins missing; chain can fork (TS3-024, 038) |

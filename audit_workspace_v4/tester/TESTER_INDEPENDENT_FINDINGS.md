# Tester: independent findings (audit round 4)

Author: Tester. This is the tester's own work; nobody has checked it yet. Source tested: a copy of `/home/user/gluejobs/audit_workspace_v4/src/casino-demo`. Test files: `/home/user/gluejobs/audit_workspace_v4/tester/tests/`.

Counts: CRITICAL 0, HIGH 2, MEDIUM 12, LOW 11, INFORMATIONAL 2. No CRITICAL finding was reproduced.

| ID | Severity | Status | Title |
|---|---|---|---|
| TS4-001 | HIGH | REPRODUCED | A differently typed date of birth defeats self-exclusion, suspension and one-account-per-person |
| TS4-002 | HIGH | REPRODUCED | Names in non-Latin letters, blank names and '-' never match, so exclusion, duplicate and sanctions checks do nothing |
| TS4-003 | MEDIUM | REPRODUCED | A bank return or dispute that arrives while the payment is still unconfirmed is lost for good |
| TS4-004 | MEDIUM | REPRODUCED | A charge confirmed after the purchase was marked failed is ignored without an alert |
| TS4-005 | MEDIUM | REPRODUCED | A prize returned by a closed card is sent to the same card every time |
| TS4-006 | MEDIUM | REPRODUCED | The debt of a lost dispute can never be settled |
| TS4-007 | MEDIUM | REPRODUCED | Deleting the newest ledger or staff-log rows and restoring the old signed heads is not detected |
| TS4-008 | MEDIUM | REPRODUCED | Role, payout-account and play-through edits in the database raise no alarm |
| TS4-009 | MEDIUM | REPRODUCED | A self-excluded player can put more money at risk in an open blackjack hand |
| TS4-010 | MEDIUM | REPRODUCED | The win limit of 200 x maximum stake lowers the return sharply at high stakes |
| TS4-011 | MEDIUM | REPRODUCED | 'Delete my data' requests can be marked done although nothing is deleted |
| TS4-012 | MEDIUM | REPRODUCED | Failed staff sign-ins leave no trace |
| TS4-013 | MEDIUM | REPRODUCED | After a restore the event lake keeps transactions the ledger no longer has |
| TS4-014 | MEDIUM | REPRODUCED | Events relayed late are reported on the day they were relayed |
| TS4-015 | LOW | REPRODUCED | AML rules are skipped if the process stops right after a payment is booked |
| TS4-016 | LOW | REPRODUCED | The waiting period ignores card purchases made after the prize request |
| TS4-017 | LOW | REPRODUCED | A partly lost dispute removes the whole sale from the summary |
| TS4-018 | LOW | REPRODUCED | A refund confirmation with another amount is booked at our amount |
| TS4-019 | LOW | REPRODUCED | An interrupted database upgrade publishes the seed of a round that is still open |
| TS4-020 | LOW | REPRODUCED | X-Forwarded-For is trusted from local connections even when proxy trust is off |
| TS4-021 | LOW | REPRODUCED | Replacing a staff authenticator secret reuses the same mask |
| TS4-022 | LOW | REPRODUCED | Different people are refused as the same person |
| TS4-023 | LOW | REPRODUCED | A huge offset gives a server error on two staff lists |
| TS4-024 | LOW | REPRODUCED | Players receive the operator's return setting |
| TS4-025 | LOW | REPRODUCED | Closing an account needs no password |
| TS4-026 | INFORMATIONAL | CODE-READING-ONLY | The hourly reality check exists only in the page's memory |
| TS4-027 | INFORMATIONAL | KNOWN CONDITION | Launch condition: payment, identity and location vendors are simulated |

## TS4-001: A differently typed date of birth defeats self-exclusion, suspension and one-account-per-person

- **Severity:** HIGH
- **Module:** Player protection / identity
- **File:** casino/compliance.py, casino/identity.py
- **Function / lines:** PlayerService.register (92-115), _assert_new_person (117), accounts_of (31)
- **Description:** The check looks for the normalised date (`date.fromisoformat(dob).isoformat()`), but the INSERT stores the date exactly as typed. Python 3.11+ accepts `19900101`, `1990-W01-1` and `1990W011`, so a player stored in another spelling is never found by `WHERE dob=?`.
- **Evidence (actual result):** Over HTTP `POST /api/signup`: 19900101 -> 201; self-exclusion 365 days -> 200; 1990-W01-1 -> 201; 1990-01-01 -> 201. Three accounts of one person with one_account_per_person on. Six sign-ups in a row with the same compact date 19900101 were all accepted, so the number of accounts is not limited. Expected: refused with account_not_available. Control that held: a player excluded on an account with a normal ISO date is refused in any spelling.
- **Business impact:** The main exclusion promise can be bypassed. The page's date field sends the ISO form, so the account that is later excluded must have been opened through a direct API call. A player who signed up normally cannot use this bypass after excluding.
- **Financial impact:** Repeated welcome bonuses, referral rewards and daily limits per person.
- **Security impact:** No account takeover; control bypass.
- **Legal / compliance:** (1) confirmed failure of the platform's own control; (2) exposure under self-exclusion and AML duties; (4) depends on the jurisdiction.
- **Reproduction (test file):** tests/t10_cash_http.py http_identity; tests/t11_dob_unlimited.py; tests/t1_identity_payments.py dob_format_bypass
- **Recommendation:** Store the normalised date; accept only YYYY-MM-DD at the API; normalise existing rows and add a CHECK constraint.
- **Verification status:** REPRODUCED
- **Confidence:** High

## TS4-002: Names in non-Latin letters, blank names and '-' never match, so exclusion, duplicate and sanctions checks do nothing

- **Severity:** HIGH
- **Module:** Player protection / identity
- **File:** casino/compliance.py, casino/identity.py, casino/api.py
- **Function / lines:** _name_key, name_parts (12), same_name (17), _kyc_check, sign-up body
- **Description:** The name key keeps only Latin characters. For other scripts it is empty and `same_name` returns False. The sanctions check uses the same key. The server also accepts an empty name, which the simulated KYC marks 'verified'.
- **Evidence (actual result):** Li Wei in Chinese characters, a Cyrillic name, ' ' and '-' could each register twice with the same date of birth. The excluded player with the Chinese name registered again ('ok'). Empty name over HTTP: 201.
- **Business impact:** Self-exclusion does not follow these players.
- **Financial impact:** Repeated bonuses.
- **Security impact:** Control bypass.
- **Legal / compliance:** As TS4-001; also (2) sanctions-screening exposure. A real identity vendor would reduce this, but the local check is described as the safeguard until then.
- **Reproduction (test file):** tests/t1_identity_payments.py dob_format_bypass; tests/t4_http.py misc
- **Recommendation:** Compare a Unicode-normalised, case-folded form; refuse names without letters; when no key can be made, send the sign-up to review instead of accepting it.
- **Verification status:** REPRODUCED
- **Confidence:** High

## TS4-003: A bank return or dispute that arrives while the payment is still unconfirmed is lost for good

- **Severity:** MEDIUM
- **Module:** Payments / webhooks
- **File:** casino/disputes.py
- **Function / lines:** receive (279-307), _payout_returned (248), _dispute (210-226)
- **Description:** The message is stored as 'unmatched' and answered normally. When the provider repeats it after the payment has been resolved, the event id is known, so it is answered 'duplicate' and never applied.
- **Evidence (actual result):** payout.returned while 'paying': unmatched. resolve_stuck: paid. Same message again: duplicate. Redemption stays 'paid', the player's 50.00 SC are gone although the bank sent the money back. dispute.opened on a pending purchase: unmatched, then duplicate; player keeps 50.00 SC and is not suspended.
- **Business impact:** Staff see a permanent 'unmatched' alert but have no screen or function to apply the message.
- **Financial impact:** Player loses a returned payout, or the house keeps paying a disputing player. Limited to unconfirmed payments.
- **Security impact:** none found
- **Legal / compliance:** (2) player funds owed but not returned.
- **Reproduction (test file):** tests/t1_identity_payments.py returned_before_paid, dispute_before_booking
- **Recommendation:** Allow 'unmatched' messages to be processed again (on repeat, after resolve, and by a staff button).
- **Verification status:** REPRODUCED
- **Confidence:** High

## TS4-004: A charge confirmed after the purchase was marked failed is ignored without an alert

- **Severity:** MEDIUM
- **Module:** Payments / webhooks
- **File:** casino/disputes.py
- **Function / lines:** _apply (309-346)
- **Description:** `charge.succeeded` for a purchase in status 'failed' returns 'ignored'. No alert is raised.
- **Evidence (actual result):** Purchase resolved to failed, then charge.succeeded: {'result': 'ignored'}, alerts []. By reading, `payout.paid` for a failed redemption behaves the same (not run).
- **Business impact:** Customer paid and received nothing; support is not told.
- **Financial impact:** One purchase per event. The daily settlement comparison should find it later if the pipeline runs with a real settlement file.
- **Security impact:** none found
- **Legal / compliance:** (2) consumer-payment exposure.
- **Reproduction (test file):** tests/t1_identity_payments.py late_messages
- **Recommendation:** Book the purchase or refund it automatically; at least raise a critical alert.
- **Verification status:** REPRODUCED
- **Confidence:** High

## TS4-005: A prize returned by a closed card is sent to the same card every time

- **Severity:** MEDIUM
- **Module:** Payouts
- **File:** casino/payouts.py
- **Function / lines:** owed_to_cards (90-102), split (104)
- **Description:** Payouts with status 'returned' do not count as money given back to the card, so the next request is split to the same card again. Staff cannot choose another destination.
- **Evidence (actual result):** Three requests in a row: [('card','returned'), ('card','returned'), ('card','returned')].
- **Business impact:** Player cannot be paid until the return-to-source period (180 days) ends.
- **Financial impact:** Delayed payout; provider fees.
- **Security impact:** none found
- **Legal / compliance:** (2) prize-fulfilment exposure.
- **Reproduction (test file):** tests/t1_identity_payments.py closed_card
- **Recommendation:** After a card return, use the verified bank account for that amount, or give staff an audited override.
- **Verification status:** REPRODUCED
- **Confidence:** High

## TS4-006: The debt of a lost dispute can never be settled

- **Severity:** MEDIUM
- **Module:** Disputes
- **File:** casino/disputes.py
- **Function / lines:** debt (78), _due (83), _undo (113)
- **Description:** Debt is computed from the disputes only. Coins taken back later, or money repaid, do not reduce it.
- **Evidence (actual result):** Debt 5000 after a lost dispute; staff debit of 50.00 SC; debt still 5000.
- **Business impact:** The account stays held for ever, or the player pays twice.
- **Financial impact:** Up to the disputed amount per player.
- **Security impact:** none found
- **Legal / compliance:** (2) consumer exposure.
- **Reproduction (test file):** tests/t1_identity_payments.py debts
- **Recommendation:** Add a settlement entry for the debt (ledger-backed, two people) and link staff debits to it.
- **Verification status:** REPRODUCED
- **Confidence:** High

## TS4-007: Deleting the newest ledger or staff-log rows and restoring the old signed heads is not detected

- **Severity:** MEDIUM
- **Module:** Ledger integrity
- **File:** casino/wallet.py, casino/staff.py, casino/anchors.py, casino/monitor.py
- **Function / lines:** verify_chains (wallet 115), _verify_audit (staff 343), snapshot/problem (anchors 25, 82)
- **Description:** Requires write access to casino.db but NOT the key. Old rows of chain_heads / audit_head are validly signed, so they can be put back. The anchor file checks only the row at the newest anchored position. If other accounts wrote later rows, deleting a quiet account's rows is invisible.
- **Evidence (actual result):** The transaction 'redemption request 100.00 SC' was deleted and the old heads put back: verify_chain [], trial balance 0, no anchor problem, no alert, restart accepted. The coins were back AND the redemption could still be paid (sc_pending -100.00). Only a gap in rowids shows it (24 rows, highest 26). Same for the staff log before the next anchor: verify_audit True.
- **Business impact:** The tamper-evidence claim holds for changes in the middle, not for the newest rows per account.
- **Financial impact:** An insider with file access can duplicate the value of recent transactions. No remote path was found.
- **Security impact:** Insider / host compromise only.
- **Legal / compliance:** (1) the control does not fully do what it claims; (3) evidence value of the ledger.
- **Reproduction (test file):** tests/t2_tamper_play.py ledger_delete_with_old_heads, audit_tail
- **Recommendation:** Keep one signed global counter and hash over all postings, and anchor counts and that hash; alert on rowid gaps and on redemptions without a ledger entry; send anchors to another machine.
- **Verification status:** REPRODUCED
- **Confidence:** High

## TS4-008: Role, payout-account and play-through edits in the database raise no alarm

- **Severity:** MEDIUM
- **Module:** Database / security
- **File:** casino/staff.py, casino/payouts.py, casino/coins.py
- **Function / lines:** staff_users.role, payout_methods.token, coin_state.sc_wagered
- **Description:** These values are not signed or checked. Approvals and the ledger are.
- **Evidence (actual result):** viewer set to admin by SQL: next sign-in returns role admin; payout token changed; sc_wagered raised; alerts [].
- **Business impact:** An insider with file access gets round the signed approvals.
- **Financial impact:** Payouts can be diverted.
- **Security impact:** Insider / host compromise only.
- **Legal / compliance:** (3) evidence of access control.
- **Reproduction (test file):** tests/t2_tamper_play.py unsigned_tables
- **Recommendation:** Sign these rows with the ledger key, or reconcile them against the staff log and the ledger in the health check.
- **Verification status:** REPRODUCED
- **Confidence:** High

## TS4-009: A self-excluded player can put more money at risk in an open blackjack hand

- **Severity:** MEDIUM
- **Module:** Player protection
- **File:** casino/games.py
- **Function / lines:** GameService.act (805-815), assert_can_play(finishing_round=True)
- **Description:** Finishing a round is allowed on purpose. 'double' is not finishing: it takes a second stake.
- **Evidence (actual result):** Stake 1.00, self-exclusion for 30 days, action double: accepted, stake 2.00. By reading, split/double in the multi-hand games use the same path (not run).
- **Business impact:** New wagering after exclusion.
- **Financial impact:** One extra stake per open round (up to the maximum stake).
- **Security impact:** none found
- **Legal / compliance:** (1) the platform's own rule is not kept; (4) jurisdiction-dependent.
- **Reproduction (test file):** tests/t2_tamper_play.py excluded_play
- **Recommendation:** Refuse actions that take a new stake while the player is excluded or suspended.
- **Verification status:** REPRODUCED
- **Confidence:** High

## TS4-010: The win limit of 200 x maximum stake lowers the return sharply at high stakes

- **Severity:** MEDIUM
- **Module:** Games
- **File:** casino/games.py, casino/returns.py, casino/table_games.py
- **Function / lines:** _cap_payout (741)
- **Description:** The cap is a fixed 100,000.00, so at high stakes it cuts wins the published return includes. The back office shows the uncapped return.
- **Evidence (actual result):** Same simulated rounds, stake 500.00: abyss-treasure 0.8592 (design 0.935-0.965), bingo-boost 0.9160 (0.930-0.947), vault-breaker 0.9229 (0.957-0.978), solar-scarab 0.9342, bingo-reels 0.9338. Mines, exact: clearing 12 or 13 mines returns 1.9% at 1.00 and 0.0038% at 500.00; 23 of 300 options are capped at 1.00 and 103 of 300 at 500.00. `next_multiplier` keeps showing amounts that cannot be paid and the round is not cashed out at the cap.
- **Business impact:** Players at high stakes get a worse game than the published figure.
- **Financial impact:** In favour of the house; dispute risk.
- **Security impact:** none found
- **Legal / compliance:** (2) and (4) return disclosure. The rules page and game info do mention the largest win.
- **Reproduction (test file):** tests/t3_rtp.py (no arguments = exact; `<game> <n>` = simulation)
- **Recommendation:** Limit the stake per game so the top prize fits under the cap, or publish the return per stake; stop Mines at the cap.
- **Verification status:** REPRODUCED
- **Confidence:** High for Mines (exact); medium for slots (simulation, wide intervals)

## TS4-011: 'Delete my data' requests can be marked done although nothing is deleted

- **Severity:** MEDIUM
- **Module:** Privacy
- **File:** casino/privacy.py
- **Function / lines:** close (58), decide (76)
- **Description:** No function or tool erases or masks personal data. Marking the request done only changes its status.
- **Evidence (actual result):** After 'done': name 'Dana Test', dob 1990-01-01 still stored.
- **Business impact:** Staff may believe the duty is fulfilled.
- **Financial impact:** none found
- **Security impact:** Personal data kept longer than promised.
- **Legal / compliance:** (1) the function does not do what the page says ('delete ... as far as the law allows'); (4), (5) retention duties for counsel.
- **Reproduction (test file):** tests/t4_http.py misc
- **Recommendation:** Add a masking step that keeps legally required records, and show staff what was erased.
- **Verification status:** REPRODUCED
- **Confidence:** High

## TS4-012: Failed staff sign-ins leave no trace

- **Severity:** MEDIUM
- **Module:** Security
- **File:** casino/staff.py, casino/api.py
- **Function / lines:** login (253), /api/staff/login (api 765)
- **Description:** Only successful sign-ins are written to the staff log.
- **Evidence (actual result):** Several wrong sign-ins: staff log 12 rows before, 12 after; no alert.
- **Business impact:** Password guessing against staff goes unnoticed.
- **Financial impact:** none found
- **Security impact:** Detection gap. Guessing itself is limited (5 tries, then 429).
- **Legal / compliance:** (3) missing audit evidence.
- **Reproduction (test file):** tests/t4_http.py misc
- **Recommendation:** Log failures (throttled) and alert on repeated failures.
- **Verification status:** REPRODUCED
- **Confidence:** High

## TS4-013: After a restore the event lake keeps transactions the ledger no longer has

- **Severity:** MEDIUM
- **Module:** Backup / ETL
- **File:** tools/backup_db.py, casino/platform.py
- **Function / lines:** restore path
- **Description:** The database is restored, the lake is not touched, and nothing compares the two.
- **Evidence (actual result):** One purchase after the backup, then restore: lake 2 purchases, ledger 1, alerts [].
- **Business impact:** Regulatory and revenue figures include events that no longer exist in the books.
- **Financial impact:** Wrong totals for the period between backup and restore.
- **Security impact:** none found
- **Legal / compliance:** (2) reporting accuracy.
- **Reproduction (test file):** tests/t6_ops.py all_
- **Recommendation:** Write a restore marker with the last valid event and let the pipeline drop later ones; add a ledger-to-lake count check.
- **Verification status:** REPRODUCED
- **Confidence:** High for the mismatch; the pipeline output after a restore was not run

## TS4-014: Events relayed late are reported on the day they were relayed

- **Severity:** MEDIUM
- **Module:** ETL / reporting
- **File:** casino/infra.py, casino/wallet.py
- **Function / lines:** EventBus.publish, flush_outbox (273)
- **Description:** `event_ts` is set when the event is written to the lake, not when the business event happened. The pipeline derives report days from it.
- **Evidence (actual result):** Round at 2026-03-31 23:59:59, disk full, relayed 30 minutes later: filed under event_date=2026-04-01 (the round row says 03-31).
- **Business impact:** Daily, monthly and tax-period figures shift after an outage near midnight.
- **Financial impact:** Period shift, not a loss.
- **Security impact:** none found
- **Legal / compliance:** (2) regulatory report accuracy.
- **Reproduction (test file):** tests/t6_ops.py mid_night
- **Recommendation:** Store the business time in the outbox and use it as event_ts; keep the relay time separately.
- **Verification status:** REPRODUCED
- **Confidence:** High

## TS4-015: AML rules are skipped if the process stops right after a payment is booked

- **Severity:** LOW
- **Module:** AML
- **File:** casino/sweeps.py, casino/payments.py
- **Function / lines:** _complete_purchase (410), _complete_deposit (211-226)
- **Description:** The rule runs after the commit and is not repeated on retry.
- **Evidence (actual result):** Sweepstakes purchase: completed, 0 cases. Cash deposit 2,500.00 above the threshold, crash, retry with the same key: completed, 0 cases.
- **Business impact:** A missing case only in a very short time window.
- **Financial impact:** none found
- **Security impact:** none found
- **Legal / compliance:** (2) monitoring gap.
- **Reproduction (test file):** tests/t5_races.py aml_gap; tests/t10_cash_http.py cash_aml_gap
- **Recommendation:** Open the case in the same transaction, or have the health check re-run the rules over recent payments.
- **Verification status:** REPRODUCED
- **Confidence:** High

## TS4-016: The waiting period ignores card purchases made after the prize request

- **Severity:** LOW
- **Module:** Payouts
- **File:** casino/payouts.py
- **Function / lines:** hold_until (122), assert_hold_over (134)
- **Description:** The hold date is fixed at the request.
- **Evidence (actual result):** Redemption requested, then a card purchase, then approval: allowed at once (hold None).
- **Business impact:** A later chargeback is not covered.
- **Financial impact:** One purchase per case.
- **Security impact:** none found
- **Legal / compliance:** none
- **Reproduction (test file):** tests/t1_identity_payments.py hold_ignores_pending
- **Recommendation:** Recompute the hold when staff approve.
- **Verification status:** REPRODUCED
- **Confidence:** High

## TS4-017: A partly lost dispute removes the whole sale from the summary

- **Severity:** LOW
- **Module:** Reporting
- **File:** casino/disputes.py, casino/platform.py
- **Function / lines:** _dispute, summary
- **Description:** The purchase becomes 'charged_back' whatever the amount.
- **Evidence (actual result):** Dispute of 10.00 on 99.99: ledger sales 89.99, summary 0.00.
- **Business impact:** Wrong management figures; the ledger is right.
- **Financial impact:** Display only.
- **Security impact:** none found
- **Legal / compliance:** none
- **Reproduction (test file):** tests/t1_identity_payments.py partial_lost
- **Recommendation:** Count by ledger or by the refunded amount.
- **Verification status:** REPRODUCED
- **Confidence:** High

## TS4-018: A refund confirmation with another amount is booked at our amount

- **Severity:** LOW
- **Module:** Payments / webhooks
- **File:** casino/disputes.py
- **Function / lines:** _apply (309-346), _refund_done (168)
- **Description:** The amount in the message is not compared.
- **Evidence (actual result):** Refund of 99.99 pending, message says 5.00: applied, completed at 99.99.
- **Business impact:** A difference is found only by the settlement comparison.
- **Financial impact:** Up to one refund.
- **Security impact:** none found
- **Legal / compliance:** none
- **Reproduction (test file):** tests/t1_identity_payments.py refund_amount
- **Recommendation:** Refuse and alert when amount or currency differ.
- **Verification status:** REPRODUCED
- **Confidence:** High

## TS4-019: An interrupted database upgrade publishes the seed of a round that is still open

- **Severity:** LOW
- **Module:** Migration / fairness
- **File:** casino/games.py
- **Function / lines:** _migrate (361-362), _reveal_retired (416)
- **Description:** ALTER and UPDATE of open_rounds.seed_id are two separate commits. If the process stops between them, seed_id stays empty, and the next start reveals the seed.
- **Evidence (actual result):** An older-shaped database was killed at each of 117 write statements: only statement 78 leaves an open round without seed_id. With that state the old seed is listed in fairness() while a Mines round is open and still playable.
- **Business impact:** A player could compute the mine positions.
- **Financial impact:** One open round per player; needs a crash at one exact statement during one upgrade.
- **Security impact:** Outcome prediction in that case.
- **Legal / compliance:** none
- **Reproduction (test file):** tests/t8_mfa_rng_mig.py old_db, mig_seed
- **Recommendation:** Do both in one transaction; treat an empty seed_id as 'do not reveal'.
- **Verification status:** REPRODUCED
- **Confidence:** High

## TS4-020: X-Forwarded-For is trusted from local connections even when proxy trust is off

- **Severity:** LOW
- **Module:** Security
- **File:** run.bat, run_trial.bat, Makefile, casino/api.py
- **Function / lines:** client_ip (api 282); uvicorn default --proxy-headers
- **Description:** uvicorn itself rewrites the client address for connections from 127.0.0.1.
- **Evidence (actual result):** Nine wrong sign-ins without header: 5 x 401, then 429. Nine with a changing header: all 401. With --no-proxy-headers: 429 throughout.
- **Business impact:** Per-address limits can be avoided by local clients or behind a local tunnel that passes the header on unchanged.
- **Financial impact:** none found
- **Security impact:** Weakens guessing limits; the per-user limit remains.
- **Legal / compliance:** none
- **Reproduction (test file):** tests/t9_xff_etl.py
- **Recommendation:** Start uvicorn with --no-proxy-headers.
- **Verification status:** REPRODUCED
- **Confidence:** High

## TS4-021: Replacing a staff authenticator secret reuses the same mask

- **Severity:** LOW
- **Module:** Security
- **File:** casino/staff.py
- **Function / lines:** _mask (199), enroll_mfa (202)
- **Description:** The stored value is secret XOR a fixed mask per user name.
- **Evidence (actual result):** Old secret plus the old and the new stored value give the new secret without the key.
- **Business impact:** Re-enrolment after a leaked phone secret does not help if the database leaks too.
- **Financial impact:** none found
- **Security impact:** Needs two database copies and the old secret.
- **Legal / compliance:** none
- **Reproduction (test file):** tests/t8_mfa_rng_mig.py mfa
- **Recommendation:** Use authenticated encryption with a random nonce.
- **Verification status:** REPRODUCED
- **Confidence:** High

## TS4-022: Different people are refused as the same person

- **Severity:** LOW
- **Module:** Identity
- **File:** casino/identity.py
- **Function / lines:** same_name (17)
- **Description:** Names that are 75-88% alike count as equal.
- **Evidence (actual result):** Joan Smith refused because John Smith has the same date of birth.
- **Business impact:** Real customers are turned away and told to contact support.
- **Financial impact:** Lost customers.
- **Security impact:** none found
- **Legal / compliance:** none
- **Reproduction (test file):** tests/t1_identity_payments.py dob_format_bypass
- **Recommendation:** Send near matches to review.
- **Verification status:** REPRODUCED
- **Confidence:** High

## TS4-023: A huge offset gives a server error on two staff lists

- **Severity:** LOW
- **Module:** API
- **File:** casino/api.py, casino/sweeps.py
- **Function / lines:** bo_redemptions (911), bo_amoe (926)
- **Description:** No upper limit on `offset`.
- **Evidence (actual result):** offset=10^30: 500 on /api/backoffice/redemptions and /amoe. No other input of the fuzz run gave a 500.
- **Business impact:** Staff only.
- **Financial impact:** none found
- **Security impact:** none found
- **Legal / compliance:** none
- **Reproduction (test file):** tests/t4_http.py fuzz
- **Recommendation:** Limit the value.
- **Verification status:** REPRODUCED
- **Confidence:** High

## TS4-024: Players receive the operator's return setting

- **Severity:** LOW
- **Module:** Data exposure
- **File:** casino/games.py, casino/api.py
- **Function / lines:** play_game (outcome['rtp_bp']), /api/history (703)
- **Description:** GUIDE.md says players do not see return figures.
- **Evidence (actual result):** rtp_bp 9579 in the play answer and in history.
- **Business impact:** Documentation and behaviour disagree.
- **Financial impact:** none found
- **Security impact:** Information exposure.
- **Legal / compliance:** Publishing the return may even be required: (4).
- **Reproduction (test file):** tests/t4_http.py misc
- **Recommendation:** Decide which is intended; then change code or guide.
- **Verification status:** REPRODUCED
- **Confidence:** High

## TS4-025: Closing an account needs no password

- **Severity:** LOW
- **Module:** Security
- **File:** casino/api.py
- **Function / lines:** /api/close-account (751)
- **Description:** A session token is enough.
- **Evidence (actual result):** 200 with only the token.
- **Business impact:** Somebody at an unlocked device can close the account.
- **Financial impact:** none found
- **Security impact:** Minor.
- **Legal / compliance:** none
- **Reproduction (test file):** tests/t4_http.py misc
- **Recommendation:** Ask for the password.
- **Verification status:** REPRODUCED
- **Confidence:** High

## TS4-026: The hourly reality check exists only in the page's memory

- **Severity:** INFORMATIONAL
- **Module:** Player protection
- **File:** casino/web/index.html
- **Function / lines:** realityCheck()
- **Description:** The server does not track session length; a reload restarts the hour.
- **Evidence (actual result):** Read in the code; not timed in a browser.
- **Business impact:** Weak control for cash play.
- **Financial impact:** none found
- **Security impact:** none found
- **Legal / compliance:** (4) jurisdiction-dependent.
- **Reproduction (test file):** none
- **Recommendation:** Keep the session start on the server.
- **Verification status:** CODE-READING-ONLY
- **Confidence:** High

## TS4-027: Launch condition: payment, identity and location vendors are simulated

- **Severity:** INFORMATIONAL
- **Module:** Launch
- **File:** casino/payments.py, casino/compliance.py
- **Function / lines:** MockPSP, _kyc_check
- **Description:** Known and intended for now. Production mode refuses to start without explicit switches.
- **Evidence (actual result):** -
- **Business impact:** No real-money launch before real vendors are integrated and tested.
- **Financial impact:** -
- **Security impact:** -
- **Legal / compliance:** (3) missing evidence.
- **Reproduction (test file):** -
- **Recommendation:** Integrate vendors, then repeat the webhook, reconciliation and identity tests.
- **Verification status:** KNOWN CONDITION
- **Confidence:** High

## Read in the code but not tested (UNVERIFIED, no severity)

- `run.bat` (dev) and `run_trial.bat` (prod) share the folder demo-data, and the installers use requirements.txt instead of the lock file.
- `run-pipeline` appears to block player requests while it runs.
- Imported AML alerts open one case per player and rule for ever, so a later alert of the same kind may not open a new one.
- `playthrough_x` can be 0 while the package check assumes at least 1.
- A birthday on 29 February seems to get its bonus only in leap years.
- The low-play rule compares lifetime play with purchases of the last 30 days.
- In the cash model a dispute only suspends the player; the money must be corrected by hand and there is no tool for it.

## The 17 financial questions

| # | Question | Answer | Evidence |
|---|---|---|---|
| 1 | Unique id per monetary transaction | PASS | unique keys; 4 processes with the same key gave one charge |
| 2 | Idempotent operations | PASS | purchase, deposit, withdrawal, round and approval repeated and raced; changed amount refused (tested on cash deposit) |
| 3 | Traceable wallet mutations | PASS | every tested movement has postings; trial balance 0 |
| 4 | Ledger cannot be silently changed or deleted | PARTIAL | TS4-007: newest rows per account can be removed by someone with file access |
| 5 | Reversals are compensating entries | PASS | refunds and disputes post new entries. Debt settlement is missing (TS4-006) |
| 6 | Concurrency cannot create inconsistent balances | PASS | 4 parallel processes and parallel cash deposits: no overdraft, ledger sound |
| 7 | Decimal-safe values | PASS | integer cents; fractional input refused in the fuzz run |
| 8 | Promotional separated from redeemable | PASS | sc_locked is not redeemable; play-through held |
| 9 | Cash separated from non-cash | PASS | separate accounts and currencies for GC, SC, cash; separate jackpot pool |
| 10 | Pending not treated as available | PASS | pending withdrawal could not be played; redeem race gave one success |
| 11 | PSP records reconcilable | PARTIAL | pipeline check matched 3 of 3; TS4-004, TS4-018; only a simulated provider |
| 12 | Failures leave no partial state | PARTIAL | 66 + 24 kill points recovered with ledger = provider; but TS4-003, TS4-013, TS4-015, TS4-019 |
| 13 | Webhooks authenticated and replay-safe | PARTIAL | signature, age and repeat checks held; valid early messages are lost (TS4-003) |
| 14 | Admin adjustments authorised and auditable | PARTIAL | roles, two people, expiry and signed approvals held; TS4-007 and TS4-008 for someone with file access |
| 15 | Outcomes cannot create unauthorised credits | PASS | returns match the design within the intervals; option and seed manipulation refused |
| 16 | A redemption cannot be processed twice | PARTIAL | held under 4 processes and kills; fails only with direct file access (TS4-007) |
| 17 | Complete audit trail | PARTIAL | failed staff sign-ins missing (TS4-012); newest log rows removable (TS4-007) |

## Gaming practice, assessed separately

**Sweepstakes model.** Held: free entry by mail exists, SC cannot be bought separately, bonus SC are not redeemable, blocked states, limits, two-person approval. Open: TS4-001 and TS4-002 (exclusion and one account per person), TS4-005 and TS4-006 (paying prizes, debts), TS4-010 (return at high stakes), TS4-014 (report day). Whether the promotion is lawful in a given state is a matter for counsel (class 5); this report makes no statement on it.

**Cash gaming model.** Held: deposit limit under parallel requests, withdrawal hold until money was played, one payout per withdrawal, recovery after kills. Open: TS4-001, TS4-002, TS4-009 and TS4-015; a reality check on the server (TS4-025); dispute money handled by hand. Licences, game certification and technical standards are missing evidence (class 3) and depend on the jurisdiction (class 4). The jurisdiction files are fictional examples.

Assumptions: single server process, SQLite, production settings as documented, simulated vendors.

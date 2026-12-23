# Debate round 1: Evaluator

Scripts and their outputs: `/home/user/gluejobs/audit_workspace_v4/debate/evaluator_r1/` (`r1_*.py`, `r1_*.txt`). Source: my copy of `src/casino-demo`.
"Ran" = I executed it in this round. "Read" = code only. My phase 1 reports are unchanged; corrections to them are listed here.

## 1. Disputed points

| Id | My position now | Evidence | Concession |
|---|---|---|---|
| EV4-007 | **LOW** (was MEDIUM). The defect is real, my frequency claim was wrong | See 1.1 | Yes |
| EV4-008 | **LOW** (was MEDIUM) | The take-back is logged, reversible and brings the staff member nothing. No total limit exists (5 x 1,000 SC, phase 1 exp1) | Yes |
| EV4-011 | **LOW** while cash is off; **MEDIUM and a launch condition if cash is switched on** | README describes `CASINO_RETURN_TO_SOURCE` as "card money goes back to the card first" and "prizes only to an account in the player's own name"; production pays only to the player's own account and holds 14 days | Yes, with that condition |
| EV4-024 | INFO, wording corrected | Ran: `/api/play` answers `outcome.rtp_bp = 9580`. The page does not show it. Merge with TS4-024 | Yes: "not shown on the page", not "not sent" |
| Q8 | PARTIAL, a difference of wording | Locked promo SC are kept apart (PASS part). Earlier play frees later purchased SC (EV4-002) | No; PASS plus a pointer to EV4-002 is equally acceptable |
| Q12 | **PARTIAL** (was PASS) | EV4-012, TS4-015, TS4-019, new EV4-029 | Yes |
| Q13 | **PARTIAL** (was PASS) | Signature, age and replay hold; valid messages are used up without effect (EV4-005 = TS4-003) | Yes |
| Q16 | **PARTIAL** (was PASS), for a different reason than the Tester's | PASS through the application in normal running. After an official restore the same SC were paid twice (EV4-029, ran) | Yes |

### 1.1 EV4-007 timing
Measured pass length (ran): 50,000 rounds: 0.22 s ordinary, 1.5 s with the chain check; roughly linear in rounds.
Simulated 48 h with these lengths (a model of the loop, not a real 48 h run; 5 random starts):

| Polling | Longest gap without an outside record |
|---|---|
| Overview page as shipped (every 15 s), 5,000 to 100,000 rounds | 10 to 77 min instead of 5 |
| Script every 1 s, about 50,000 rounds | 6 to 22 h |
| Script every 2 s, about 100,000 rounds | 6 to 9 h |

This fits the Tester's real measurements (one missed record at 900 s; none in 990 s with slower passes). Normal use only delays the record. A long gap needs a signed-in staff member running a script.
Broken ledger chains are still stored by `chain_status` and still raise an alert; only the staff-log check, the anchor check and the new anchor are skipped. That is LOW.

## 2. The Tester's extensions to my findings

| Id | Result | Evidence |
|---|---|---|
| EV4-001, old pool | **Confirmed**. My finding understated the trigger | Ran Spark: pool row 1,234.56 without ledger entry, restart books `jackpot_opening`, one coin-flip, no jackpot round: `ledger=-123356 report=100`, pipeline stops |
| EV4-004, already held | **Confirmed**. | Ran: held, admin clears the case, rejects, player asks again (`pending_review`), the same admin pays 2,500.00. It needs the player to ask again, so it is slightly weaker than my original path. MEDIUM stays |

## 3. Tester findings

| Id | Position | Evidence and remarks |
|---|---|---|
| TS4-001 | **AGREE, severity MEDIUM instead of HIGH** | Ran. See 3.1 |
| TS4-002 | **AGREE, HIGH**; sanctions part confirmed, with a limit | Ran. See 3.2 |
| TS4-003 | AGREE, MEDIUM. Same root as EV4-005: **merge** | Ran: `unmatched`, purchase then completes, repeat = `duplicate`, player not suspended. "Lost for good" is too strong: a later `dispute.lost` with a new id was applied and suspended the player |
| TS4-004 | AGREE, MEDIUM | Ran: `ignored`, no alert, no case. The named backstop (settlement comparison) does not run while EV4-001 is open |
| TS4-005 | AGREE, MEDIUM, narrower text | Ran: three returns in a row to the card. Only the part owed to the card is stuck: a request of 130.00 was split 49.99 card + 80.01 bank. After 181 days it goes to the bank |
| TS4-006 | **AGREE, LOW instead of MEDIUM** | Ran: debt stays 50.00 after a 50.00 staff debit. But the account is not "held for ever": with 150.00 SC the player could request 100.00; exactly the debt is withheld. Double payment happens only if staff also debit |
| TS4-007 | AGREE, MEDIUM, narrower text | Ran. See 3.3 |
| TS4-008 | **AGREE, LOW instead of MEDIUM**; merge with TS4-007 as one file-access finding | Ran. See 3.3 |
| TS4-009 | **AGREE, LOW instead of MEDIUM** | Ran for all three blackjack games: `double` accepted after exclusion (1.00 to 2.00), new rounds refused. A suspended player is refused. At most one round's extra stake, inside the 500.00 stake limit, in a round begun before the exclusion. Jurisdiction-dependent |
| TS4-010 | **AGREE, MEDIUM**, two statements corrected | Ran. See 3.4 |
| TS4-011 | **AGREE, LOW instead of MEDIUM**; business impact is wrong | The screen says "This page records your decision; it does not delete anything by itself ... Counsel decides what is removed and when"; README line 341 says "it deletes nothing". Staff are not misled. The missing erasure tool is a launch condition |
| TS4-012 | **AGREE, LOW instead of MEDIUM** | Ran: 0 staff-log rows, no alert. "No trace" is too strong: the web server's access log shows each `POST /api/staff/login 401` with the address (not the user name). Limits held (5 then 429; 50 per user name whatever the address) and production requires a second factor |
| TS4-013 | **AGREE, MEDIUM; the remedy is wrong** | Ran. See 3.5 |
| TS4-014 | **AGREE, LOW instead of MEDIUM** | Ran through the pipeline (the Tester had not): round of 06-01 23:59 is in `ggr_daily` 06-02, no rule fails. It needs an event-relay failure across midnight UTC; totals stay right |
| TS4-015 | AGREE, LOW | Read only; the Tester's crash runs are convincing |
| TS4-016 | AGREE, LOW | Ran: prize paid although `hold_until` had moved to 15 June |
| TS4-017 | AGREE, LOW | Ran: ledger sales 89.99, summary 0 |
| TS4-018 | AGREE, LOW | Ran: message says 5.00, 99.99 booked |
| TS4-019 | AGREE, LOW | Ran the state: with `seed_id` empty the open round's seed is revealed, otherwise not. I did not repeat the kill test |
| TS4-020 | AGREE, LOW | Ran: changing header gave 45 more 401 answers, then the 50-per-user limit stopped it |
| TS4-021 | AGREE, LOW | Ran: new secret computed without the key |
| TS4-022 | AGREE, LOW | Read. A deliberate trade-off, but the player gets no review path except support |
| TS4-023 | AGREE, **INFO** would do | Ran: 10^30 gives 500, 2^63-1 gives 200. Signed-in staff only |
| TS4-024 | AGREE, **INFO**; merge with EV4-024 | Ran. The value is no secret worth protecting |
| TS4-025 | AGREE, **INFO** | Ran: closes with the session only; staff can undo it (`cancelled` reopens the account); no money is lost |
| TS4-026, 027 | AGREE, INFO | 026 read; 027 = EV4-027 |

### 3.1 TS4-001
Confirmed: first account typed `19900101`, excluded for 365 days, second account `1990-01-01` accepted. 20 accounts with the same compact date were accepted. Excluding the ISO account does not cover its compact sibling.
Why MEDIUM:
- The excluded person must have used a direct API call **before** they needed the bypass. The page has a date field. With a normal first account all four spellings were refused.
- Whoever plans ahead can today type another date of birth and get the same result (ran: accepted). That gap is documented in `identity.py` and closes only with the identity vendor.
- Money per extra account at sign-up: 2.00 SC, locked, so not redeemable.
- Extra detail: once one ISO account exists, every spelling is refused again.
What keeps it above LOW: it survives a vendor check of the true date of birth, because the vendor would confirm the same real date each time. If the Tech Lead rates by control gap and not by precondition, HIGH is defensible.

### 3.2 TS4-002
Confirmed for Chinese and Cyrillic names, a blank, '-' and an empty string. An excluded **and** a suspended player with a Chinese name could sign up again in the normal way, with honest data and no tools. That is why I keep HIGH.
Sanctions, ran:
- `ivan sanctioned` and `Sanctioned, IVAN` are rejected. The same name with Cyrillic look-alike letters, and a Cyrillic spelling, are `verified`.
- **Extension:** a non-Latin entry on the list gets an empty key. Then every player whose key is empty is rejected (an unrelated Chinese name gave `sanctions_match`).
Limit: the list is a mock with two Latin names, so the sanctions part alone is a launch condition. The HIGH rests on exclusion and suspension.

### 3.3 TS4-007 and TS4-008: the access needed
Both need write access to the live `casino.db`, that is the casino's own system account or root.
- By default `ledger.key` lies in the same folder and is readable by the same account. "Not the key" therefore matters only when the key comes from the environment or a vault.
- TS4-007, ran: undetected if no anchor was written since, and also undetected if another account's rows were anchored later. Detected when the deleted row itself is the last anchored one. The Tester's report misses one point: paying the "deleted" redemption raises the alert `negative`. The deletion is silent, that double payment is not.
- TS4-007 stays MEDIUM because it contradicts what the anchor and chain are meant to show.
- TS4-008 adds little: the same access can simply set a staff password hash (ran: signed in as admin). No document claims these tables are protected.

### 3.4 TS4-010
Mines, exact: the Tester's figures are right (23 of 300 goals capped at 1.00, 103 at 500.00; 12 mines and 13 picks returns 0.0038% at 500.00).
Slots, my own seeds, 1,000,000 rounds each (standard error in brackets):

| Game | No cap | Stake 50.00 | 100.00 | 200.00 | 500.00 |
|---|---|---|---|---|---|
| abyss-treasure | 0.960 (.012) | 0.959 | 0.949 | 0.925 | 0.867 (.007) |
| vault-breaker | 0.955 (.008) | 0.955 | 0.953 | 0.931 | 0.918 (.004) |

Corrections:
- "Worse than the published figure": no return is published to players on the page. What players are told is the largest win per round (game info and rules) and a message when a win was cut. They are not told that the return falls at high stakes.
- The effect starts at about 100.00 per round. At 50.00 and below it is nil or tiny for these slots.
- In Mines a sensible player is hardly affected (3 mines: 0.963 to 0.970 for 1 to 19 picks at 500.00). The real fault is that the game goes on, and shows a higher next multiplier, after the cap is reached: every further pick is pure risk.

### 3.5 TS4-013
Confirmed through the pipeline (the Tester had not run it): ledger sales 9.99, report deposits 109.98, `reconciled = True`.
A `missing_at_psp` break appeared only because the simulated settlement file is written from the restored database. A real provider's file would contain the payment.
**The proposed remedy is harmful.** The later events are real charges and real payouts. Dropping them from the reports would hide money that moved. The right remedy is to compare lake and provider with the restored database and re-book or block. See EV4-029.

## 4. Combined effects

| Chain | Verdict |
|---|---|
| EV4-001 + TS4-004, TS4-018, EV4-018 | **Strengthens HIGH for EV4-001.** `recon_psp_settlement` is step 10 and the pipeline stops at step 6, so the comparison named as backstop for these findings does not run. No finding reaches CRITICAL: no value is created |
| TS4-013 + normal payout flow | **Higher than its parts**: new finding EV4-029 |
| TS4-001/002 + EV4-014/015/017 (many accounts) | No increase. 2.00 locked SC per account. Free entry by post is 5.00 SC per day and account, less postage, with a second person above 250.00 SC per staff member and day and an alert above 1,000.00. A referral reward (25.00 SC) needs 1,000.00 of purchases. Tax totals per person (EV4-017) become wrong for such players |
| EV4-002 + 003 + 004 | No increase. 99.99 buys 100.00 SC that can be requested unplayed, but production waits 14 days and returns 99.99 to the same card: the gain is 0.01 |
| EV4-007 + TS4-007/008 | No increase. TS4-007 works without the starvation as soon as another account's row is anchored; both need file access |
| EV4-005/TS4-003 + TS4-006 | No increase; bounded by one purchase or payout per event |

## 5. The 17 questions

| # | Evaluator now | Tester | Difference |
|---|---|---|---|
| 1, 2, 3, 6, 7, 9, 10, 15 | PASS | PASS | none |
| 4, 11, 14, 17 | PARTIAL | PARTIAL | none |
| 5 | PARTIAL | PASS | Cash chargebacks, refunds and returned payouts have no entry at all (EV4-006). For sweepstakes alone I agree with PASS |
| 8 | PARTIAL | PASS | Wording, see section 1 |
| 12 | PARTIAL (was PASS) | PARTIAL | none now |
| 13 | PARTIAL (was PASS) | PARTIAL | none now |
| 16 | PARTIAL (was PASS) | PARTIAL | Same answer, other reason: EV4-029, not file access |

## 6. New findings

### EV4-029 (MEDIUM): after an official restore, prizes already paid can be paid again and nothing warns
- **Where:** `tools/backup_db.py` `restore()` and its closing message; `casino/platform.py` `start_session` (220-234); README 354-357.
- **Ran (`r1_restore.py`):** backup; prize of 2,500.00 requested and paid; purchase of 99.99; restore with the project's tool; restart. The player has 3,000.00 SC again, 0 redemptions, 0 purchases, **no alert**. The player asks again, one admin pays: the provider has sent **5,000.00 for 3,000.00 SC issued**. Ledger sound, alerts still empty.
- **Expected:** payouts blocked, or at least an alert, until everything after the backup has been compared with the provider and the event lake.
- **Why provider idempotency does not help:** the second request has a new redemption id. The stand-in provider kept its own memory and applied idempotency.
- **Impact:** up to all prizes paid between backup and restore; purchases in that time are charged but not credited. The tool only says "check the ledger", which passes.
- **Severity:** MEDIUM because it needs a restore; HIGH is arguable since a restore is a planned procedure.
- **Remedy:** after a restore hold all payouts, list payments and redemptions in the lake that the database lacks, and release after a signed review.
- **Confidence:** high. Extends TS4-013.

### EV4-028 (LOW): the live database is created readable by every local account
- **Ran (`r1_seed.py`, umask 022):** data folder 0755, `casino.db`, `-wal` and `-shm` 0644, while `ledger.key` and backups are 0600 and a restored database is set to 0600.
- **Impact:** another local account can read names and dates of birth. Session tokens are stored hashed. Linux and macOS with a default umask only.
- **Remedy:** create the folder as 0700 and the database as 0600.

### Extension of TS4-002
A non-Latin sanctions entry rejects every player with an empty name key (3.2).

## 7. Remaining uncertainty
- EV4-007: the 48 h figures come from a model with measured pass lengths. Larger databases were not built.
- TS4-010: only two slots re-run by me; the 99% intervals are wide.
- TS4-015, 022, 026 were checked by reading; the kill test of TS4-019 was not repeated.
- EV4-029 and TS4-013 with a real provider and real settlement files: UNVERIFIED.
- Severity of TS4-001 depends on how much weight the precondition gets: **UNRESOLVED - TECH LEAD DECISION REQUIRED** if the Tester keeps HIGH.
- My own findings and scripts here have not been checked by anybody else.

# Debate round 4: Tester, final position

Scripts and outputs: `/home/user/gluejobs/audit_workspace_v4/debate/tester_r4/`. "Ran" = executed by me in this round. "Read" = code only. Browser runs: Chromium against a local server. My frozen findings file is unchanged. Nobody has checked this round.

## 1. The five unchecked findings

| Id | Verdict | My severity | Result of trying to refute it |
|---|---|---|---|
| EV4-030 | **CONFIRMED, wider than stated** | MEDIUM | See 1.1 |
| EV4-031 | **CONFIRMED** | LOW | Ran: field untouched, account created with 1990-01-01. The form has a separate "18+" checkbox and a real identity vendor would catch a wrong date, so not higher |
| EV4-032 | **CONFIRMED, limit of "9 further rounds" is wrong** | LOW | Ran: with autoplay, 9 of 9 rounds were played behind the message. With the SPACE key there is no limit, see TS4-032 |
| EV4-033 | **CONFIRMED** | INFO | Ran: typed markup ran. Six kinds of link did not fill the box, and a reload emptied it. The player must type or paste it |
| EV4-034 | **CONFIRMED, now executed** | INFO | See 1.2 |

### 1.1 EV4-030: which games, from which stake
The limit is 100,000.00 per round.

| Game | Shown | Can exceed the limit above a stake of |
|---|---|---|
| 47 slots, nine scatters in the pay table | up to 4,908x | **20.37** (lowest), 57.90 for Prairie Stampede; differs per game |
| bingo-reels, full card | 2,000x | 50.00 |
| vault-breaker, solar-scarab, Grand | 1,000x | 100.00 |
| video-poker, royal flush | 800x | 125.00 |
| bingo-boost, full card | 500x | 200.00 |
| gem-mines, pharaoh-mines, cash-out button | grows with each pick | **any stake**, if enough gems are found |

The table comes from the page's own configuration (52 games) plus the two Mines games. Ran in the browser:
- Pay table of `starlight-reels` at stake 500.00: largest amount 2,426,000.00, no limit mentioned.
- Mines with 10 mines, in **Sweeps Coins**: stake 20.00, button "Cash out 221,727.00", paid 100,000.00. Stake **1.00**, 14 gems: button "Cash out 288,245.19", paid 100,000.00. I read the mine positions from the test server to get there; by chance the second case is about 3 in a million rounds. At 500.00 the limit is reached in about 1 of 200 rounds if the player never cashes out before.

**Is the limit stated?** Yes in the game info window (checked) and on the rules page (read), and a message appears after a cut win. No on a fresh Mines screen, on the button, or in the pay table.
**MEDIUM is right.** A concrete amount in coins that can be redeemed is wrong at the moment of decision. Not HIGH: the limit is disclosed elsewhere, the ledger is right, and the cases are rare. The Evaluator's precondition "stake above about 100.00" must be corrected.

### 1.2 EV4-034: the pick
- Ran 180 picks with the orbs clicked in random order: the shown winner was the server's prize **every time**, and the amount shown for it was the amount given by the server. The pick never contradicted the prize.
- In 68 of 120 picks that did not win the Grand, the page showed the Grand at "2 of 3" (57%).
- The page says "Pick golden orbs · match 3 to win" and nowhere says that the prize is already decided.
- The amounts were fed to the page's own function; I did not wait for a natural jackpot. For a pool above the round limit the shown amount could exceed the payout (read, same cause as EV4-030).

INFO is right: no money effect and no wrong result. Whether made-up near misses are allowed is (4)/(5).

## 2. The Evaluator's corrections to me

| Point | Position | Evidence |
|---|---|---|
| TS4-030, title | **AGREE** | My round 2 run also showed payment at the friend's next purchase. New title: "Referral reward not paid while the referrer is suspended" |
| TS4-028, remedy | **AGREE, my remedy was incomplete** | Ran: the event files held the exclusion, suspension, case and deposit-limit change, but **not** the loss limit, the closure or the switched-off staff account. The kept `replaced-<time>/casino.db` held all of them. It must be read first; the event files are the fallback |
| TS4-029 and EV4-004 | **AGREE: two defects in one control** | In EV4-004 the case is closed first; in TS4-029 it stays open or reported. Fixing one leaves the other. Fix them together |

## 3. EV4-029 and TS4-028: one combined statement

**After an official restore the casino opens play and payouts at once, on old data.**
- **Trigger:** a restore with the project's own tool, and activity since the backup.
- **What is lost:** the record of prizes and withdrawals requested and paid since the backup; purchases, disputes and provider messages; self-exclusions, suspensions, compliance cases, loss limits, account closures and staff switch-offs.
- **Who can cause it:** only somebody who runs the restore. Afterwards any affected player can ask again. In sweepstakes mode staff must approve; in cash mode nobody does.
- **Maximum effect:** everything both requested and paid between backup and restore can be paid a second time (ran: 40,000 became 80,000 without staff). Excluded people can play and buy again. A switched-off admin can sign in again.
- **What is not affected:** a prize already requested when the backup was made is not paid twice, because the provider recognises its id. The ledger stays balanced, which is why the recommended check passes.
- **Severity: HIGH, supported by both sides.** Count it as one root cause.
- **Remedy:** keep play and payouts closed after a restore; compare with the replaced database, the event files and the provider; reopen after a signed review; state this duty in README, GUIDE and the closing message.
- **Unverified:** behaviour of a real provider.

## 4. The disposition table
Checked with `r4_table.py` and by reading each row: **65 rows, 65 different ids (34 + 31), and the Evaluator's totals are correct.** My severity is stated correctly in all 60 rows that had one. Corrections:

| Row | Correction |
|---|---|
| EV4-030 | Tester: MEDIUM, agreed. Precondition: above about 20.00 for slots, any stake for Mines. Evidence: executed by both |
| EV4-031 | Tester: LOW, agreed |
| EV4-032 | Tester: LOW, agreed. Not limited to 9 rounds, see TS4-032 |
| EV4-033 | Tester: INFO, agreed |
| EV4-034 | Tester: INFO, agreed. Evidence: read by the Evaluator, **executed by the Tester** |
| EV4-003 | My MEDIUM is for the splitting part; I rated the lifetime part LOW |
| EV4-005 | Title too narrow: it also happens when the amount does not fit, for example after a partial refund |
| EV4-006 | Returned payout and refund were **executed by the Tester** |
| EV4-012 | Precondition also needs an abandoned round that is closed at that start; without one the next start worked |
| EV4-017 | Precondition: production refuses a second account, so it needs TS4-001, TS4-002 or older accounts |
| EV4-019 | Neither side ran the endpoint itself with more than 200 rows |
| EV4-029, TS4-028 | Mark as one root cause |

No status needs to change apart from the five new rows.

## 5. The 17 questions, final

| # | Question | Evaluator | Tester | Note |
|---|---|---|---|---|
| 1 | Unique id per transaction | PASS | PASS | |
| 2 | Idempotent operations | PASS | PASS | |
| 3 | Traceable wallet changes | PASS | PASS | |
| 4 | Ledger cannot be changed silently | PARTIAL | PARTIAL | TS4-007 |
| 5 | Reversals are compensating entries | PARTIAL | PARTIAL | purchases yes; cash chargebacks not booked (EV4-006) |
| 6 | Concurrency safe | PASS | PASS | |
| 7 | Decimal-safe | PASS | PASS | |
| 8 | Promotional separate from redeemable | PARTIAL, accepts PASS | PASS | settled: **PASS, with a pointer to EV4-002** |
| 9 | Cash separate from non-cash | PASS | PASS | |
| 10 | Pending not available | PASS | PASS | |
| 11 | Provider records reconcilable | PARTIAL | PARTIAL | EV4-001, EV4-005, EV4-018 |
| 12 | No partial state after failure | PARTIAL | PARTIAL | EV4-012, TS4-015, TS4-019 |
| 13 | Messages authenticated and replay-safe | PARTIAL | PARTIAL | authentication holds; valid messages are lost (EV4-005) |
| 14 | Adjustments authorised and auditable | PARTIAL | PARTIAL | EV4-004, EV4-008, TS4-029 |
| 15 | Outcomes cannot create credits | PASS | PASS | |
| 16 | Redemption not processed twice | PARTIAL | PARTIAL | holds in normal running; fails after a restore (EV4-029) or with file access (TS4-007). I accept both reasons |
| 17 | Complete audit trail | PARTIAL | PARTIAL | TS4-012, TS4-007 |

Totals: 8 PASS on both sides, 8 PARTIAL on both sides, question 8 settled as PASS. No FAIL.

## 6. New in this round: NOT CHECKED BY ANYONE ELSE

### TS4-032 (LOW): the SPACE key plays on behind the "Time for a break?" message
- **Where:** `casino/web/index.html` 3270 (key handler) and `dialog` (1378).
- **Ran:** the message opened by its own timer after I set the start of play back by an hour. SPACE pressed four times: four rounds were played and paid for, and the message stayed open.
- **Impact:** play can go on without limit and without answering the reality check. Same area as EV4-032. Jurisdiction-dependent (4).
- **Remedy:** ignore the key and stop autoplay while a message is open. A check on the server would be stronger (TS4-026).

### TS4-033 (INFO): the Grand is shown in full at stakes that pay only a part
- **Where:** `index.html` `jpValues` and `ticker` (2220-2223).
- **Ran:** at stake 1.00 the ticker showed Grand 5,000.00. **Read:** the server pays the full Grand from 10.00 and a proportional part below, so 500.00 at that stake.
- **Mitigation:** the game's description says "it pays in full at a stake of 10.00 or more".
- **Remedy:** show the amount for the chosen stake. Fix together with EV4-030.

## 7. Severity totals

| Set | Rows | HIGH | MEDIUM | LOW | INFO |
|---|---|---|---|---|---|
| Table as agreed | 65 | 4 | 16 | 33 | 12 |
| Without the 5 merged ids | 60 | 4 | 14 | 32 | 10 |
| With my two unchecked findings, without merged ids | 62 | 4 | 14 | 33 | 11 |
| The same, restore pair counted once | 61 | 3 | 14 | 33 | 11 |

The HIGH root causes are EV4-001, TS4-002 and EV4-029/TS4-028. No CRITICAL.

## 8. Unresolved
- No severity, fact or question is disputed any more.
- TS4-032 and TS4-033 have not been checked by anybody else.
- Unverified: a real provider after a restore; browsers other than Chromium; the endpoint of EV4-019 with more than 200 rows; legal points on near misses, reality check and shown amounts (counsel).
- Agreement between two reviewers is not proof. Both used the same source, the same simulated vendors and the same machine.

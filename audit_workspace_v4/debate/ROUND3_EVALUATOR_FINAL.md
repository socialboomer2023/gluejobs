# Debate round 3: Evaluator, final position

Scripts and outputs: `/home/user/gluejobs/audit_workspace_v4/debate/evaluator_r3/`. "Ran" = executed by me. "Read" = code only. My frozen reports are unchanged. Nobody has checked this round.

## 1. The Tester's four new findings

| Id | Verdict | Severity | Attempt to refute it, and result |
|---|---|---|---|
| TS4-028 | **CONFIRMED** | HIGH, same root as EV4-029 | Ran with the official tools. After the restore the excluded, the suspended and the closed account all played, the excluded one also bought, the loss limit and the case were gone, and the switched-off admin signed in as admin. No alert. Control: an exclusion made **before** the backup survived |
| TS4-029 | **CONFIRMED**, all three parts | MEDIUM | Ran, see 1.2 |
| TS4-030 | **CONFIRMED**, title too strong | LOW | Ran: not paid at reinstatement, not after more play, no alert after 30 days. It **was** paid when the friend bought for 1.99. So it is delayed, and lost only if the friend never buys again |
| TS4-031 | **CONFIRMED** | LOW | Ran both paths: restore leaves 50 of 100 played, normal expiry leaves 0 of 100. Stake returned in both |

### 1.1 TS4-028: the proposed remedy is only partly possible
The Tester wants to rebuild exclusions, limits and closures from the event files. In my run they held `rg.self_excluded`, `rg.suspension` and `aml.case_opened`, but **nothing about the loss limit or the closed account**.
The restore tool keeps the replaced database in `replaced-<time>/`. The rebuild must read that first and use the event files when it is damaged.

### 1.2 TS4-029
- **Splitting:** one admin paid 3 x 1,000.00 past an open case. The control, 2,500.00 in one request, asked for a second admin.
- **Reported case:** the admin who reported the case was refused as `same_person` when releasing it, and then paid 1,000.00 to that player.
- **Older approval:** a second case was opened and reported after the request. The approval still paid 2,500.00. The text shown to the approver names no case.
- **What limits it:** one admin paying up to 1,000.00 past an open case is the design (`_review`, "a large payout ... is never one person's decision"). The defects are the missing sum, the ignored "reported" status, and the approval that does not notice a new case. The staff log does record every open case id at payment, so it can be found afterwards.

**Relation to EV4-004: two defects in one control, not one defect.**

| | EV4-004 | TS4-029 |
|---|---|---|
| Weak point | One person may close the case (`resolve_case`) | The payout check looks at one payment and only at "a case exists" (`_review`) |
| Case afterwards | Closed | Still open or reported |
| Does fixing only one help the other? | No | No |

They should be fixed together: a second person for clearing a case when a payout waits, and a limit on the sum per player.

## 2. EV4-029: I revise from MEDIUM to HIGH
Reasons, not convergence:
- **Cash mode has no human in the way.** Ran with a real deposit, real play and a 15-day wait: withdrawal of 527.50 paid, restore, asked again, paid again. Provider sent 1,055.00, no staff action, no alert, ledger sound.
- **Following the documentation leads into it.** README and GUIDE give the restore command and no warning. The tool's closing message sends staff to a check that passes.
- **The same gap removes player protection** (TS4-028). That alone is a major control gap.

Against HIGH: a restore is rare, no player can cause it, cash is off by default, and staff approve each sweepstakes prize. The Tester is right that I missed the tool's help text ("compare payments with the payment provider before opening to players"). It lowers the blame, not the effect: nothing in the product helps with that comparison or enforces it.
If the Tech Lead counts only double prizes in sweepstakes mode, MEDIUM is defensible.

**Code or documentation?** Both, mainly code. The server knows that it was restored (it cancels rounds and signs everybody out), yet opens play and payouts at once. The documentation defect is that the duty stands only in the tool's help text, not in README, GUIDE or the closing message, and that no text mentions exclusions.

## 3. EV4-007: row withdrawn
The Tester is right. Ran: one read of `/health` wrote 1 outside record and called `chain_status` 0 times; one read of `/summary` wrote 0 and called it once. The Overview page refreshes `/health`.
**I withdraw the row "Overview page as shipped (every 15 s) ... 10 to 77 min" from round 1.** The two script rows stay (they poll `/summary`). LOW stays.

## 4. Other points of the Tester
- **EV4-002 after a refund: CONFIRMED.** Ran: play 120, full refund, requirement 0 but played counter still 120. A new 100 SC purchase then needed no play: the request went to the normal prize review (`pending_review`), with no compliance case. Control: the same request with an unplayed purchase and no earlier play was refused (`playthrough_not_met`). MEDIUM stays.
- **Mines display in TS4-010: CONFIRMED, and worse on the page.** See EV4-030.

## 5. Final sweep: new findings
I read the ranges of `index.html` that I had listed as not read: the page text, 1130-1334, 1646-2529, 2581-2884 and 3091-3224. Long lines and drawing code were cut or skimmed. Browser runs: Chromium against a local server.

### EV4-030 (MEDIUM): the page promises amounts that are never paid
- **Where:** `casino/web/index.html`: Mines `primaryLabel` (2623), video poker `update` (2596), bingo `ladder` (2456), slot paytable (2249) and hold banner (2372). The server limit is `games.py` `_cap_payout`.
- **Ran, Mines, 10 mines, 500.00, 12 gems:** the button said **"Cash out 5,543,175.00"**. The payout was **100,000.00**. The note then said "Cashed out at 11086.35x".
- **Ran, stake 500.00:** video poker lists "Royal flush 800x 400,000.00"; bingo lists "8+ lines 250,000.00" and "FULL CARD 1,000,000.00". Each pays at most 100,000.00.
- **Read:** the vault and scarab games promise a Grand of "1000x stake", which cannot be paid above a stake of 100.00.
- **Calculated:** in video poker the limit bites above 125.00 and costs about 1.5 points of return at 500.00 (textbook royal frequency).
- **Mitigation:** the game info window (3356) and the rules page (3589) state the largest win, and a message appears after a cut win. The button and the pay tables themselves do not mention it.
- **Why separate from TS4-010:** that one is about the return. This one is a concrete wrong amount on the button the player presses. One fix can solve both: limit every shown amount, and end the round at the limit.
- **Class:** (2) consumer protection, (4), (5). **Confidence:** high.

### EV4-031 (LOW): the date of birth is filled in as 1 January 1990
- **Where:** `index.html` 858.
- **Ran:** a sign-up that never touched the date field was accepted and signed in.
- **Impact:** the age question answers itself with an adult date, and careless players get the same wrong date. That weakens the age check, the birthday reward and the one-person check. A real identity vendor would catch it.
- **Remedy:** start empty.

### EV4-032 (LOW): autoplay continues behind the reality check
- **Where:** `index.html` `realityCheck` (1368) and `wireAuto` (2515).
- **Ran:** the message opened with 9 rounds left; 15 s later 4 were left and the message was still open. I shortened the hour by setting the page's start time and called the check directly instead of waiting for its 15 s timer.
- **Read:** the check is also skipped while a round runs, so during autoplay it can only appear in the 0.45 s pause between rounds.
- **Impact:** at most 9 further rounds without a decision. Jurisdiction-dependent.
- **Remedy:** stop autoplay when the check is due.

### EV4-033 (INFO): the search box runs typed markup
- **Where:** `index.html` 3182. **Ran:** an image tag with an error handler typed into the search box ran and could read the session token in `localStorage`. The page's security header allows inline script.
- **Limit:** I found no way to fill the box from a link or from another person, so the victim must paste the text. **Remedy:** use the existing `escH`.

### EV4-034 (INFO): the jackpot pick is a show
- **Where:** `index.html` `jackpotPick` (2321). **Read:** the server has already decided the prize. The page says "Pick golden orbs, match 3 to win", but the order is fixed, the choice changes nothing, and each other prize gets one or two marks at random, so "2 of 3" for the Grand appears in about half of the picks that do not win it.
- **Impact:** no money effect. Some regulators restrict made-up near misses: (4), (5).

### Checked, no defect
A purchase whose provider answer is lost: the same key made no second charge, a new key did. The deposit and prize buttons keep their key after such an error, and the store window keeps one key while it is open and tells the player not to pay again. A player who closes the window and buys again can pay twice, as with any new order.

## 6. FINAL DISPOSITION TABLE
"=" means the same finding. The other ids are related. Evidence type is mine unless stated.

| Id | Short title | Same / related | Evaluator | Tester | Status | Evidence | Preconditions |
|---|---|---|---|---|---|---|---|
| EV4-001 | ETL stops after an olympus-gold round, or with an old jackpot pool | - | HIGH | HIGH | agreed | executed | one such round, or a pool from before the ledger entry |
| EV4-002 | Old play pays for coins bought later; also after a refund | TS4-031 | MEDIUM | MEDIUM | agreed | executed | player has earlier play above the requirement |
| EV4-003 | Low-play AML rule avoided by splitting or by earlier play | EV4-002 | MEDIUM | MEDIUM | agreed | executed | player splits the request |
| EV4-004 | One admin clears a case, then pays a large prize alone | TS4-029 | MEDIUM | MEDIUM | agreed | executed | one admin |
| EV4-005 | Provider messages that arrive too early are used up | = TS4-003; TS4-004 | MEDIUM | MEDIUM | agreed | executed | message out of order, or amount differs |
| EV4-006 | Cash chargebacks are never booked | - | MEDIUM | MEDIUM | agreed | executed; returned payout and refund read | cash mode on |
| EV4-007 | Polling delays the staff-log check and the outside record | TS4-007 | LOW | LOW | agreed | executed + model | signed-in staff member with a polling script |
| EV4-008 | No total limit on staff take-backs | - | LOW | LOW | agreed | executed | finance or admin account |
| EV4-009 | Production starts without a source for the player's state | - | MEDIUM | MEDIUM | agreed | executed | region header not set |
| EV4-010 | Nightly AML finding opens a case only once per player and rule | - | MEDIUM | MEDIUM | agreed | executed | second finding of the same kind |
| EV4-011 | Cash withdrawals ignore 'return to source' | - | LOW | LOW | agreed; MEDIUM and launch condition if cash goes live | executed / read | cash mode on |
| EV4-012 | Crash between start anchor and commit blocks the next start | - | LOW | LOW | agreed | executed | crash in a very short window |
| EV4-013 | Closed account cannot collect less than 10 SC | - | LOW | LOW | agreed | executed | closed account with a small balance |
| EV4-014 | Free-entry coins credited to an excluded player | - | LOW | LOW | agreed | executed | card sent before the exclusion |
| EV4-015 | Referral reward stays after the friend's refund | TS4-030 | LOW | LOW | agreed | executed | refund approved by staff |
| EV4-016 | Take-back uses today's play-through factor | - | LOW | LOW | agreed | executed | factor was changed in between |
| EV4-017 | Tax list counts per account, not per person | TS4-001, TS4-002 | LOW | LOW | agreed | executed | person with several accounts |
| EV4-018 | Report says 'reconciled' with payments missing at the provider | - | LOW | LOW | agreed | executed | missing provider record |
| EV4-019 | Pipeline page can hide responsible-gaming alerts | - | LOW | LOW | agreed | read; Tester ran the same expression | more than 200 rows |
| EV4-020 | Own-data file incomplete; deletion is manual | TS4-011 | LOW | LOW | agreed | executed / read | player asks for data |
| EV4-021 | Upgrade can put a saved return below the minimum | - | LOW | LOW | agreed | read; Tester executed | old database with a low setting |
| EV4-022 | Tests and tools promise more than they check | - | LOW | LOW | agreed | executed / read | none |
| EV4-023 | Support staff read case details | - | INFO | INFO | agreed | executed | support account |
| EV4-024 | Return not shown on the page, though the API sends it | = TS4-024 | INFO | INFO | agreed | executed / read | none |
| EV4-025 | Self-exclusion from 1 day, never permanent | - | INFO | INFO | agreed | executed | jurisdiction-dependent |
| EV4-026 | One process, one lock, one SQLite file | - | INFO | INFO | agreed | executed / read | load |
| EV4-027 | Launch conditions (simulated vendors) | = TS4-027 | INFO | INFO | agreed | read | none |
| EV4-028 | Live database and event files readable by local accounts | - | LOW | LOW | agreed | executed | other local account, default umask |
| EV4-029 | After a restore, paid prizes and withdrawals are paid again | TS4-013, TS4-028 | HIGH | HIGH | agreed (I revise from MEDIUM) | executed | restore, and payments since the backup |
| EV4-030 | Prize and cash-out amounts shown that are never paid | TS4-010 | MEDIUM | - | new, Tester has not seen it | executed (browser) / calculated | stake above about 100.00 |
| EV4-031 | Sign-up opens with the birth date 1990-01-01 filled in | TS4-001 | LOW | - | new, Tester has not seen it | executed (browser) | none |
| EV4-032 | Autoplay goes on behind the 'Time for a break?' message | TS4-026 | LOW | - | new, Tester has not seen it | executed (browser) | autoplay running after an hour of play |
| EV4-033 | Search box runs typed markup | - | INFO | - | new, Tester has not seen it | executed (browser) | victim must paste the text |
| EV4-034 | Jackpot pick is a show; near misses are made up by the page | - | INFO | - | new, Tester has not seen it | read | jurisdiction-dependent |
| TS4-001 | Other spelling of the birth date defeats the person check | EV4-031 | MEDIUM | MEDIUM | agreed | executed | direct API call before the exclusion |
| TS4-002 | Non-Latin or empty names never match | TS4-001 | HIGH | HIGH | agreed | executed | none for such names; sanctions part: mock list |
| TS4-003 | Early return or dispute message is lost | = EV4-005 | MEDIUM | MEDIUM | agreed, merge | executed | payment still unconfirmed |
| TS4-004 | Late charge confirmation ignored, no alert | EV4-005 | MEDIUM | MEDIUM | agreed | executed | purchase already marked failed |
| TS4-005 | Returned prize goes to the same closed card again | - | MEDIUM | MEDIUM | agreed | executed | card closed; only the card part |
| TS4-006 | Debt of a lost dispute cannot be settled | - | LOW | LOW | agreed | executed | lost dispute with coins used |
| TS4-007 | Newest ledger or log rows can be removed unnoticed | TS4-008, EV4-007 | MEDIUM | MEDIUM | agreed | executed | write access to casino.db |
| TS4-008 | Role, payout account, play-through edits not noticed | TS4-007 | LOW | LOW | agreed, merge with TS4-007 | executed | write access to casino.db |
| TS4-009 | Excluded player can double an open blackjack hand | - | LOW | LOW | agreed | executed | hand begun before the exclusion |
| TS4-010 | Win limit lowers the return at high stakes | EV4-030 | MEDIUM | MEDIUM | agreed | executed / calculated | stake above about 100.00 |
| TS4-011 | Deletion request marked done, nothing deleted | EV4-020 | LOW | LOW | agreed | executed / read | player asks for deletion |
| TS4-012 | Failed staff sign-ins not in the staff log | - | LOW | LOW | agreed | executed | none |
| TS4-013 | Event files keep what a restore removed | EV4-029 | MEDIUM | MEDIUM | agreed, part of EV4-029 | executed | restore |
| TS4-014 | Late events reported on the wrong day | - | LOW | LOW | agreed | executed | relay failure across midnight UTC |
| TS4-015 | AML rule skipped after a crash | - | LOW | LOW | agreed | read; Tester executed | crash in a very short window |
| TS4-016 | Waiting period ignores later purchases | - | LOW | LOW | agreed | executed | purchase after the prize request |
| TS4-017 | Partly lost dispute removes the whole sale from the summary | - | LOW | LOW | agreed | executed | partial dispute |
| TS4-018 | Refund message with another amount booked at ours | - | LOW | LOW | agreed | executed | provider sends another amount |
| TS4-019 | Interrupted upgrade reveals an open round's seed | - | LOW | LOW | agreed | executed (state); Tester ran the kill | crash at one statement of an upgrade |
| TS4-020 | X-Forwarded-For trusted from local connections | - | LOW | LOW | agreed | executed | local client or tunnel |
| TS4-021 | New authenticator secret uses the same mask | - | LOW | LOW | agreed | executed | two database copies and the old secret |
| TS4-022 | Similar names refused as the same person | TS4-002 | LOW | LOW | agreed | read; Tester executed | same birth date, similar name |
| TS4-023 | Huge offset gives error 500 | - | INFO | INFO | agreed | executed | staff account |
| TS4-024 | Play answer contains the return setting | = EV4-024 | INFO | INFO | agreed, merge (the Tester accepted INFO for EV4-024) | executed | none |
| TS4-025 | Closing an account needs no password | - | INFO | INFO | agreed | executed | open session |
| TS4-026 | Reality check only in page memory | EV4-032 | INFO | INFO | agreed | read | none |
| TS4-027 | Launch conditions (simulated vendors) | = EV4-027 | INFO | INFO | agreed | read | none |
| TS4-028 | Restore cancels exclusions, suspensions, limits, closures | EV4-029 | HIGH | HIGH | agreed, same root as EV4-029 | executed | restore, and such changes since the backup |
| TS4-029 | One admin pays past an open or reported case | EV4-004 | MEDIUM | MEDIUM | agreed | executed | one admin, up to 1,000.00 each; or an older approval |
| TS4-030 | Referral reward not paid while the referrer is suspended | EV4-015 | LOW | LOW | agreed, title softened | executed | referrer suspended when the friend qualifies |
| TS4-031 | Round cancelled by a restore counts as play | EV4-002, EV4-029 | LOW | LOW | agreed | executed | restore with an open SC round |

## 7. Totals (my severities)

| Set | Rows | HIGH | MEDIUM | LOW | INFO |
|---|---|---|---|---|---|
| Evaluator ids | 34 | 2 | 8 | 17 | 7 |
| Tester ids | 31 | 2 | 8 | 16 | 5 |
| All ids | 65 | 4 | 16 | 33 | 12 |
| Without the 5 merged ids | 60 | 4 | 14 | 32 | 10 |

The merged ids are TS4-003, TS4-008, TS4-013, TS4-024 and TS4-027. EV4-029 and TS4-028 are counted as two HIGH rows but have one root.

## 8. Unresolved
- **Severity of ids known to both sides: none.** The severity of EV4-029 is now agreed at HIGH.
- **EV4-030 to EV4-034** have not been seen by the Tester. They are not agreed.
- **The 17 questions:** no open severity or fact. Question 5 is PARTIAL on both sides (cash chargebacks are not booked). Question 8 is PARTIAL (Evaluator) or PASS (Tester): wording only, and I accept PASS with a pointer to EV4-002. Question 16 is PARTIAL on both sides for different reasons: a restore (Evaluator), direct file access (Tester).

## 9. Remaining uncertainty
- A real provider after a restore: UNVERIFIED.
- EV4-034 was read, not run. The 1.5 points in EV4-030 use a textbook frequency.
- The browser checks used Chromium only. Parts of the drawing code and the style sheet were skimmed.
- TS4-015 and TS4-022 rest on the Tester's runs.

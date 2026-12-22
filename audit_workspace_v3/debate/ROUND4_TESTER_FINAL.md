# Debate round 4: Tester, final position

Scripts and logs: `debate/tester_r4/`. All tests are mine. I had read the Evaluator's round 3 file, so nothing here is blind. "Read" means not executed. My frozen findings file is unchanged.

## 1. Summary

- **EV3-054 to EV3-059: all confirmed at the Evaluator's ratings.** I could not refute any; four need narrower or corrected wording.
- **TS3-046: I revise to LOW.** That dispute is closed.
- **No severity is disputed any more.**
- **One item is unresolved: the wording of the CRITICAL condition for the chain.** The text shown as "agreed by both sides" is not exactly my position (section 4).
- **The table is sound:** 106 rows, 78 distinct, confirmed by my own script. I ask for changes to 22 rows; the only severity change is TS3-046 in my own column.

## 2. EV3-054 to EV3-059

| ID | Status and rating | My evidence (`r4.log`) | Tried to refute with | Correction |
|---|---|---|---|---|
| EV3-054 free-entry queue | **CONFIRMED, MEDIUM** | Through the API: 201 waiting, 200 listed, the newest code missing. Expired codes were still listed 30 days later | Looking for another route to the code | A route exists in the API only: the player's profile returns the request, and approving it by id worked. The staff page does not show that list, so ordinary staff are stuck. The Prizes tab does show the true total of 201 |
| EV3-055 tiny redemptions | **CONFIRMED, MEDIUM** | 200 requests of 0.01 SC hid a later 50.00 request, needing about 9 extra minutes at the default throttle. An old pending approval vanished after 100 newer decided ones | Suspending the flooder; checking an earlier honest request | Only requests made **after** the flood are hidden; earlier ones stay visible. The open count (202) is shown. Suspending the flooder does not help, and neither the player nor staff can cancel in bulk |
| EV3-056 no payout destination | **CONFIRMED, MEDIUM** | No column for a card, bank account or destination in any table; payout() takes only amount, currency and reference | Searching the schema and request models | None. It is a missing part of the real integration, so list it with the launch conditions as well |
| EV3-057 partial setting change | **CONFIRMED, LOW** | Setting only min_sc moved a 1,000 daily limit back to 3,000 and a 3% fee back to 0 | Whether the page prevents it | The page can cause it too: staff edit the JSON by hand, so deleting a line there has the same effect (read) |
| EV3-058 weak start-up control | **CONFIRMED, LOW** | Two-person mode off gives no problem. Production also started with **one viewer account and no admin** | The other start-up checks | Precondition: the no-admin case needs no unusual setting |
| EV3-059 return setting in replies | **CONFIRMED, INFORMATIONAL** | rtp_bp 9600 in the play reply and in /api/history | - | For the shooters, chance x prize in the reply also gives the return (0.96) |

## 3. My findings that were challenged

**TS3-046: REVISE to LOW. Agreed.** I reproduced the header case: with a location header, deposit, play and withdrawal all returned `geo_blocked`, for a US visitor and when the header was missing. Without location checking all three returned 201. It therefore needs leftover accounts and location checking off. It becomes MEDIUM if a real licence is added. The withdrawal is blocked too, so any balance left in such an account is stuck.

**TS3-044: MEDIUM stands. The narrowing is right for bets, but too narrow in general.**
- Confirmed: with one later bet by another player, the house game-revenue account stays broken.
- The limit is the traffic on the accounts the deleted row touched, not on the site. A staff credit was erased after **100 bets by other players**; one bet by the player and one ordinary staff credit then left every chain clean. The account for staff credits is quiet, so the window there can be long.
- A deleted withdrawal request gave the money back to the player's balance. The player's cash chain healed, but the pending account stayed broken, and paying that request later raised a "negative balance" alert. So that variant is caught.
- The table's precondition ("row still newest on every account it touched") is exactly right.

**TS3-045: LOW stands. The widening is confirmed.** With a real second connection holding the write lock, the API returned 500, the redemption was paid, `decided_by` was set, no audit row existed, and a retry gave 409. No crash is needed.

## 4. The combined chain

Agreed by both: **HIGH, absolute launch blocker, not counted in the totals.**

**The condition is not exactly my position.** The Evaluator writes: CRITICAL if a real PSP is connected while EV3-001, 002, 008, 011 **or** 015 is open. In round 2 I wrote "with these parts unfixed", which was ambiguous. My precise position separates two things:

1. **Launch condition: "or".** No real PSP may be connected while **any** of the five is open. Agreed.
2. **CRITICAL rating: not "or", and not all five either.** It needs the full cash-out path: **EV3-011 open** (disputes cannot be recorded or recovered) **and EV3-008 or EV3-015 open** (accounts not linked, or no velocity or AML hold).

Reasons:
- With only EV3-001 or 002 open, the loss is a few percent of turnover, which is HIGH.
- EV3-001 and 002 are not needed for the large loss. I repriced the package to 100 SC and used fresh accounts, so neither applied: 10 same-name accounts spent $49,995 and were paid **$49,100 (98.2%) the same day**, with no AML case. Fixing prices alone does not close the path.

**UNRESOLVED - TECH LEAD DECISION REQUIRED (wording only)**
- Evaluator: CRITICAL if any one of the five is open.
- Tester: launch blocked if any one is open; CRITICAL if EV3-011 is open together with EV3-008 or EV3-015.
- Both readings give the same result for the code as it stands today.

## 5. Disposition table

**Counts, checked by my own parser** (`table_check.log`): 106 rows, none missing or repeated.

| | HIGH | MEDIUM | LOW | INFORMATIONAL | Result |
|---|---|---|---|---|---|
| EV3 (59) | 14 | 28 | 15 | 2 | matches |
| TS3 (47), with TS3-046 at LOW | 9 | 24 | 13 | 1 | matches |
| Distinct (78) | 14 | 37 | 24 | 3 | matches |

28 TS3 rows are marked as duplicates and every link is mirrored on the other side. Two linked pairs have different severities, both correctly, because the link covers only part: EV3-015 HIGH / TS3-011 MEDIUM, and EV3-031 MEDIUM / TS3-007 HIGH.

**How to quote the 78:** it counts EV3-016 as a HIGH finding. As both sides call it a launch condition, the clearer figure is **77 defects (13 HIGH) plus 1 launch condition**. It is also a count by convention, since partly overlapping items are merged.

**Rows I would change**

| Row | Change |
|---|---|
| TS3-046 | Tester column: LOW. Agreement: Agreed |
| EV3-054 to 059 | Tester column: same rating as the Evaluator. Status: CONFIRMED. Agreement: Agreed |
| EV3-055 | Title: hides **later** requests by other players |
| EV3-057 | Precondition: field missing, through the API **or** deleted in the page's JSON editor |
| EV3-058 | Precondition: none for the missing-admin case |
| EV3-001, TS3-001 | Precondition: add "a game returning more than 95.23%" |
| EV3-011, TS3-005 | Precondition: "Real PSP" for refunds and disputes; **none** for the missing staff debit |
| EV3-025 | Precondition: add "or five password-only attempts by staff with two-factor on" |
| EV3-028, EV3-045 | Status: CONFIRMED **as corrected**; the original text was only partly right |
| EV3-036 | Evidence: also executed by the Tester (schema and route list) |
| TS3-034 | Link: dup EV3-044 **(part)**. The 409 on a retry after doubling is in no EV3 finding |
| TS3-042 | Link: dup EV3-046 **(part)**. The unpinned requirements and the reset.bat message are in no EV3 finding |
| EV3-020, 034, 052, 053, TS3-014 | Precondition: "cash account" means cash mode, or a leftover account with location checking off |

None of these changes a count.

## 6. Final position on every row that differed

| Row | Evaluator | Tester, final | State |
|---|---|---|---|
| EV3-054 | MEDIUM | MEDIUM | Agreed |
| EV3-055 | MEDIUM | MEDIUM | Agreed |
| EV3-056 | MEDIUM | MEDIUM | Agreed |
| EV3-057 | LOW | LOW | Agreed |
| EV3-058 | LOW | LOW | Agreed |
| EV3-059 | INFORMATIONAL | INFORMATIONAL | Agreed |
| TS3-046 | LOW | LOW | Agreed |
| Chain, rating today | HIGH, launch blocker | HIGH, launch blocker | Agreed |
| Chain, condition for CRITICAL | any one of five open | EV3-011 with EV3-008 or 015 | **UNRESOLVED - TECH LEAD DECISION REQUIRED** |

All other rows: the severity in the table is my final position. The 17 answers match: PASS 1, 3, 6, 7, 9, 10; PARTIAL 2, 5, 8, 11, 12, 14, 15, 16, 17; FAIL 4, 13.

## 7. Shared blind spots

The Tech Lead should not rely on either of us for these:

1. **Real integrations.** Every payment result comes from a mock that shares the application's database and answers at once. Timeouts, partial captures, settlement in net amounts, fees and disputes are untested. So are real KYC, sanctions and location services.
2. **Windows.** Neither of us ran a `.bat` file or the Windows writer lock, yet that is the documented way to start the product.
3. **Game mathematics as a certification.** Bingo, hold and spin and Abyssal Treasure returns are simulations with intervals of up to 1.5 points. Video poker and hi-lo were not solved for best play. If a game returned more than the baccarat or blackjack figures, the package loss would be larger.
4. **Randomness.** We checked the construction. I added a first chi-square check of the real output (`rng_stats.log`, `rng_stats2.log`): the first run of 960,000 draws gave two low p-values (0.004 for the first card, 0.019 for dice). Two further runs of 2 million draws each with new seeds did not repeat them, so I read them as chance. This is not a statistical test suite or a lab test.
5. **ETL correctness as a whole.** We found errors by looking at suspicious lines. Nobody rebuilt every report independently from the ledger, checked the tax calculation, or tested Glue/Iceberg mode.
6. **Scale and time.** No long soak, no large database, no month of VIP, weekly and monthly rewards. SQLite growth and backup time are unknown.
7. **Deployment.** TLS, real proxy header handling, a slow-client attack through a proxy, monitoring e-mail and webhook delivery, and dependency vulnerabilities were not tested.
8. **Browser coverage.** Desktop Chromium only, one round per game with Gold Coins. The Evaluator did not read about 1,300 lines of the player page (styles, sound, slot art); I read selected parts of that page, not all of it.
9. **Law.** Neither of us is qualified. Every legal remark is a question for counsel.
10. **Our method.** We used the same model of threats, similar scripts and each other's reports. Late rounds kept finding new defects (TS3-044 to 047, EV3-051 to 059), so **more are likely to exist**; agreement between us is not proof of completeness.

## 8. Limits

- EV3-055 was run with the throttle respected by counting its windows, not by waiting in real time.
- The repriced-package run called services directly, not HTTP.
- TS3-044 needs write access to the database file; my traffic was 100 bets, not a live site.
- Nobody has checked this round's results.

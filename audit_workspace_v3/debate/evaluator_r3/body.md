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

{TABLE}

**Script check** (`evaluator_r3/table.py`): {ROWS} rows, EV3-001 to 059 and TS3-001 to 047, none missing.

| Ratings (mine) | HIGH | MEDIUM | LOW | INFORMATIONAL |
|---|---|---|---|---|
{TOT}

{DUPS} Tester findings are marked as duplicates of an EV3 finding and are left out of the last row. EV3-016 is counted under HIGH although both sides call it a launch condition. The chain in section 3 is not counted.

## 8. Limits

- Nobody has checked EV3-054 to 059.
- TS3-044 was tested with one other player, not under real traffic.
- The launcher files were read; I reproduced their settings on Linux and did not run them on Windows.
- "Executed by Tester" marks results I did not repeat.
- We used similar tools and read each other's work. Shared blind spots are likely, and legal effects are for counsel.

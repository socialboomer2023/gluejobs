# Final technical review, audit round 4 (Tech Lead)

**Verdict: NOT ready for production.** A closed trial without money and prizes is acceptable, but only under the nine conditions in section 9.

The build is clearly better than in round 3: 60 of 92 earlier findings are fixed, and I found no way for a player to create money. Three HIGH findings remain, and one of them was caused by a fix.

| Severity | All | Without launch conditions |
|---|---|---|
| CRITICAL | 0 | 0 |
| HIGH | 3 | 3 |
| MEDIUM | 17 | 15 |
| LOW | 37 | 36 |
| INFORMATIONAL | 11 | 10 |

## 1. Method and limits
- I read the brief, the consolidated file, all four debate rounds and the agents' reports, and the earlier rounds for remediation only.
- I wrote and ran my own scripts against a copy of the snapshot (`exp/`, results in `logs/`): reports, restore, identity, cases, provider messages, play-through, ledger deletion, about 25 smaller findings, launch settings, a real browser, and checks for most of the 92 round 3 findings.
- Existing test suite, run by me: 664 passed, 2 warnings in 836.71s (0:13:56) / exit 0
- **Interruption:** a usage limit stopped me once, after reading and before the first experiment. My working notes were also shortened several times during the work. I continued from the saved files.
- **The live folder moved on.** While I worked, the live copy `casino-demo` began to differ from the audited snapshot. I did not change it. I did not review those changes, apart from seeing that gold_ggr.py there now includes the jackpot pool. Every result here is about the snapshot `src/casino-demo`; new changes need their own check.
- **Not covered:** Windows, real vendors, a real provider's behaviour after a restore, mobile devices, long load, penetration testing. My simulated provider keeps its own memory, but it is still my own. Findings marked READ in the master file were not run by me. My new findings were checked by nobody else.

## 2. Verification of the most serious findings

| Finding | What I ran | Result |
|---|---|---|
| FM4-001 | Normal rounds, a real Grand win (found after 100,966 offline spins), an old pool, and the staff page | Reports stop after the first of nine results. Both proposed remedies work in every case |
| FM4-002 | Restore with the official tool, provider with its own memory, both modes | 2,000 paid as 4,000 with one staff approval; cash 400 paid as 800 without staff. Exclusion, suspension and loss limit gone. No alert. The message on screen names only the ledger check, which passes |
| FM4-003 | Chinese, Cyrillic, Arabic, Vietnamese and Polish names, also over HTTP | The first three have an empty key: an excluded player signs up again |
| FM4-011 | Two other spellings of the date | Accepted, never matched |
| FM4-006, FM4-016 | Two-person control on | One admin clears a case and pays 2,500; pays 3 x 1,000 past an open case; pays 900 past a case that admin had reported |
| FM4-007, FM4-012 | Messages too early, wrong amount, late confirmation | Used up or ignored |
| FM4-004, FM4-005 | Second package; one request against two halves | 100 SC redeemable without play; 2 x 190 SC pass, 380 SC is held |
| FM4-015, FM4-017 | Exact calculation and browser | Ninth gem at 500.00: return 0.49; button shows 197,970.00, paid 100,000.00 |
| FM4-014 | Newest rows deleted, old heads restored, no key used | No alert; the prize was payable again |

**Is any HIGH really CRITICAL?** No. The restore needs an operator, the report stop leaves the ledger right, and the name gap creates no money. With a real provider in cash mode the restore finding would be a candidate for CRITICAL, because then money leaves twice without anybody approving it.

## 3. Ledger
- Double entry, append-only triggers, keyed chain, signed heads and outside anchors work. Changed amounts and dates, a wrong key and missing signature records were all caught.
- The weak point is the end of the chain. All evidence lies on one machine, so a person with file access can put back an older, correctly signed state (FM4-014, FM4-052). Only a copy of the anchor kept elsewhere solves this.
- The jackpot pool is now in the ledger and correct. The reports were not adapted (FM4-001).
- There is no accounting model for the bank side or for coin liability (FM-020). That needs an accountant.

## 4. Sweepstakes mode
- Works: free entry with limits, arrival date and note; package values; prize minimum and holds; return to card; own-name payout account; fee fixed at request.
- Gaps: play-through (FM4-004), low-play rule (FM4-005), debts that never end (FM4-019), returned prizes (FM4-013), wrong amounts on screen (FM4-017, FM4-051).
- Location is only as good as the player's own statement until a vendor is connected, and the start check stays silent about it (FM4-009).

## 5. Cash mode
- Off by default in production, and it should stay off. Chargebacks are not booked (FM4-008), payouts have no ceiling or review (FM4-020), return to source is missing (FM4-023), and a restore pays twice without staff (FM4-002).
- Old cash accounts still work when the site is set to sweepstakes only (FM4-020).

## 6. Random numbers and games
- The message format is unambiguous. With my own code I rebuilt 200 of 200 roulette results from the revealed seed, and the seed matched the hash published before play.
- A new seed is taken at every start, so a restore no longer replays results.
- Returns of the 47 line slots were not recalculated by me in this round; both the suite and the Evaluator check them. Certification is still missing.

## 7. Security and data
- Roles, sign-in limits, second factor, body limits and approval expiry held. 20 clients signing in at once no longer slow the game (41 ms on average, 133 ms at most).
- Open: failed staff sign-ins are not logged (FM4-039), files are readable for other accounts (FM4-035), broken text gives error 500 (FM4-056).
- Read only: all launchers for Windows. See FM4-053 and FM4-054.

## 8. The 17 financial questions
9 PASS, 8 PARTIAL, 0 FAIL. This agrees with the agents' final answers; the evidence is mine.

| # | Question | Verdict | Evidence |
|---|---|---|---|
| 1 | Unique id per money movement | PASS | Every ledger entry has its own id and key; checked in all my runs. |
| 2 | Repeated requests are safe | PASS | A key stands for one exact request: different amount, game, coin or choice was refused; the same move twice gave one answer (t8_fm3.log). |
| 3 | Balance changes can be traced | PASS | Every balance change is a double entry; reports' totals equalled the database per day (t6_pipe.log). |
| 4 | Ledger cannot be changed unnoticed | PARTIAL | Changed rows, dates and missing or wrong keys are caught. The newest rows can be deleted with old signed heads put back (FM4-014). A hand-made mark lets an old copy start (FM4-052). Both need file access. |
| 5 | Corrections are counter-entries | PARTIAL | True for sweepstakes refunds, disputes and returns. Cash chargebacks are not booked at all (FM4-008). |
| 6 | Simultaneous requests are safe | PASS | Read: one writer, one lock, one transaction. Two writers on the staff log stayed sound (t8_fm3.log). Payout races were run by me in round 3 and by both agents now. |
| 7 | Exact amounts | PASS | Whole cents everywhere; the one rounding is downwards and at least 1.00 is staked. |
| 8 | Promotional coins separate from redeemable | PASS | Separate accounts (sc_locked, sc_redeemable, sc_pending). The rule for moving between them is weak (FM4-004), which is a rule defect and not a mixing of balances. |
| 9 | Cash separate from coins | PASS | Separate accounts and currencies; a mismatch is refused. |
| 10 | Pending not counted as available | PASS | Requested prizes are moved to sc_pending at once. |
| 11 | Provider records can be reconciled | PARTIAL | The comparison works, but the reports stop after a jackpot round (FM4-001), the report can say 'reconciled' wrongly (FM4-030), and lost messages are not worked on (FM4-007). Only a simulated provider was available. |
| 12 | No half-finished state after a failure | PARTIAL | Payments recover. After a restore the database, the event files and the provider disagree and nothing says so (FM4-002). Smaller: FM4-024, FM4-041, FM4-055. |
| 13 | Provider messages are genuine and applied once | PARTIAL | A wrong signature is refused and a repeat has no effect. Valid messages can be used up without effect (FM4-007) or ignored (FM4-012). |
| 14 | Staff adjustments are authorised and logged | PARTIAL | Credits, settings and free entries have limits and a second person. Not so debits (FM4-022) and payouts past a case (FM4-006, FM4-016). A payout can stand without a log row (FM4-055). |
| 15 | Game results cannot create money wrongly | PASS | Server decides; I rebuilt 200 of 200 roulette results from the published formula with my own code; the win limit and the ledgered jackpot hold. |
| 16 | A prize cannot be paid twice | PARTIAL | True in normal running. After an official restore 2,000 became 4,000 (FM4-002). In cash mode no staff member is involved. |
| 17 | Complete audit trail | PARTIAL | Money and staff actions are logged. Missing: failed staff sign-ins (FM4-039), an action whose log write fails (FM4-055), deleted newest rows (FM4-014). |

## 9. Conditions for a closed trial without money and prizes
1. No money, no prizes, nothing of value for the coins, and testers are told so before they join. The payment, identity and sanctions parts stay simulated.
2. Invited adults only, a small group known to the owner. Nobody who has excluded themselves from gambling, because exclusion can be bypassed (FM4-003, FM4-011) and the break message does not stop play (FM4-018).
3. Reachable only on the owner's computer or a private network. No public address, no tunnel (FM4-046).
4. Start it only with run_trial.bat, never with run.bat, which opens the same accounts with the trial's rules off (FM4-053). Test the launchers on that Windows computer first (FM4-054).
5. Sweepstakes mode only. Cash mode stays off.
6. Do not restore a backup into the running trial. If it is unavoidable, compare payments, exclusions and suspensions with the kept old database by hand before opening again (FM4-002).
7. Do not use the pipeline's reports, or fix FM4-001 first. The ledger itself is right.
8. A named person looks at Back office > Health every day. Staff use the second factor. A backup is made daily and kept on another disk.
9. If one admin runs the trial alone, write that down: the second-person controls are then not tested.

## 10. Legal points for qualified counsel
Assumptions: a US sweepstakes operator, players 18+, fictional jurisdiction files. This review does not say that the platform is legal or compliant. Classes: 1 confirmed technical noncompliance with the platform's own rule, 2 potential exposure, 3 missing evidence, 4 depends on the jurisdiction, 5 for counsel.

| Point | Findings | Class |
|---|---|---|
| Excluded people can play again (names, dates, restore), double a hand, or are credited free entries | FM4-003, FM4-011, FM4-002, FM4-037, FM4-026 | 1, 2, 5 |
| Published play-through rule: per purchase or over a lifetime? | FM4-004 | 2, 5 |
| Who may clear a compliance case, and may a reported player be paid? | FM4-006, FM4-016, FM4-058 | 1, 4, 5 |
| Monitoring thresholds and repeated findings | FM4-005, FM4-010 | 4, 5 |
| Blocked states with a self-declared address; lawfulness of the model per state; free entry equal to purchase | FM4-009, FM4-062 | 2, 4, 5 |
| Amounts shown that cannot be won; made-up near misses; hidden return | FM4-017, FM4-051, FM4-064, FM4-059, FM4-015 | 2, 4, 5 |
| Is a reality check required, and must it stop play? | FM4-018, FM4-067 | 4, 5 |
| Tax list per account; regulator report | FM4-029, FM4-001, FM4-030 | 4, 5 |
| Access, deletion and retention | FM4-032, FM4-038 | 4, 5 |
| Money owed to players: lost messages, debts, small balances | FM4-007, FM4-012, FM4-019, FM4-025 | 2, 5 |
| No licence, vendor contract or certificate was available | FM4-062 | 3 |

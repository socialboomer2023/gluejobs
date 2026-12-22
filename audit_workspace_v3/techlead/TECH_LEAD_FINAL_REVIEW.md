# Tech Lead final review, audit 3

## 1. Verdict

**NOT READY FOR PRODUCTION** with real money or real prizes, in sweepstakes or cash mode. A closed trial with no money and no prizes is acceptable under the conditions in the executive summary.

- 92 findings: 0 CRITICAL, 13 HIGH, 45 MEDIUM, 31 LOW, 3 INFORMATIONAL. Of these, 89 defects (11 HIGH, 44 MEDIUM, 31 LOW, 3 INFORMATIONAL) and 3 launch conditions (2 HIGH, 1 MEDIUM).
- I overruled both agents on two severities (FM3-014, FM3-015) and on the condition for CRITICAL, moved FM3-009 and FM3-043 to the launch conditions, took FM3-011 out of the defect count, and split FM3-007 and FM3-077.
- 14 new findings, one of them HIGH: FM3-013, no waiting period between a card purchase and a payout.
- Nothing is CRITICAL in the current build, because all payments are mocks.

## 2. How far this review can be trusted

- Of the 78 agent groups I ran 62 myself, checked 6 by reading, and accepted 10 on the agents' evidence. Each entry says which.
- The agents were not independent of each other: the Tester saw an Evaluator command line, and all debate rounds were open. I gave their agreement no weight.
- **My 14 new findings have been checked by nobody else.** Neither have my severity changes.
- I read the earlier audits for the fix check, so I may share their blind spots.

## 3. What I ran

| Topic | Result | Log |
|---|---|---|
| Package economics (FM3-001) | $4,999.50 in, $5,108.67 out, 11 spins, same return each spin | t1_economy.log |
| Banked play-through (FM3-014) | Same net result as ordinary play-through | t15_rng.log |
| Combined chain over HTTP | 10 accounts, $49,995.00 in, $51,086.70 out, no case, hold or alert | t2_chain.log |
| Ledger and audit forgery (FM3-002, FM3-015, FM3-039, FM3-052) | All four worked without the key; a changed amount through REPLACE was caught | t3_ledger.log |
| Restore (FM3-003) | 12 of 12 known outcomes repeated. After starting a new seed, 0 of 20 repeated, so that step works as the remedy | t4_restore.log, t18_final.log |
| Backup tool (FM3-058) | In a folder with # in its name: empty backup, reported as good | t18_final.log |
| Stranded payout, refund plus payout (FM3-019, FM3-016) | Both reproduced; the second with a simulated provider | t5_payout.log |
| Login attack, public page (FM3-006, FM3-056) | Median shot 7.0 s and 0.41 s, against 9 ms normally | t6_live.log |
| Disk filling (FM3-012, FM3-053) | 54 plays; event file damaged; pipeline blocked afterwards | t7_disk.log, t11_new2.log, t12_etl.log |
| Random numbers | Independent calculation matched the server; no message collisions. One early run was slightly high (52.5 against a 5% limit of 51.0); four later runs were normal. Not a certification | t10_new.log, t15_rng.log |
| Payout races, 4 processes | 120 payouts, none doubled | t8_race.log |
| Staff controls, exclusion (FM3-027, FM3-005) | Same person cannot credit and pay; an excluded person can sign up again | t9_controls.log |
| Page against server (FM3-044, FM3-049, FM3-064) | False 'Payment approved', double credit, no play key | ui.log |
| Reports (FM3-029, FM3-071, FM3-045, FM3-050, FM3-054) | Reproduced | t12_etl.log, t17_etl2.log, t17b_etl.log |
| Other findings and old fixes | See the two master documents | t13_sample.log, t14_remed.log, t16_misc.log |

Project tests, my run of four of the test files (exact slot returns, audit fixes, wallet, sweepstakes): `219 passed in 311.72s (0:05:11)`. Both agents' full runs passed (368). Passing tests did not reveal any of the HIGH findings.

## 4. Architecture review from the code

- **Ledger:** sound design. Balanced entries, one database transaction per business action, unique keys, whole-number amounts. Weak point: the start-up code creates and signs a missing integrity record instead of refusing. By default the key file is also in the same folder as the database, so anyone who can copy the folder can sign anything.
- **Payments:** the order of steps is right (record, call, book). The gaps are the 'approved' state, the wait measured from the wrong time, and no life after 'paid'.
- **Sweepstakes and cash:** separate accounts and a currency check hold. Reports, limits and AML rules were written for cash and mostly do not work for coins.
- **Security:** staff and player logins are separate, roles are enforced on the server, back-office output is escaped. One global lock turns every slow request into an outage.
- **Database:** few constraints; rows that make no sense are accepted (FM3-079).
- **Compliance controls:** they exist in code but do not bite in sweepstakes mode: no rule can fire, no one can open a case, identity is not compared, the purchase limit is the player's own.

## 5. Challenges to both agents

| To | Challenge |
|---|---|
| Both | Rated FM3-014 HIGH without counting what the earlier wagering cost |
| Both | Rated FM3-015 HIGH and the audit half of FM3-052 MEDIUM with the same precondition |
| Both | Argued over which of five findings makes the chain CRITICAL and missed the control that stops the loss, although the Evaluator had written 'no cooling period' in its own argument |
| Both | Treated $5,000 a day as a limit. The player can raise it to any amount (FM3-057) |
| Both | Showed the disk could be filled but did not look at what was left behind (FM3-053) |
| Both | Checked that viewer names are masked, or did not look; nobody tried the search box (FM3-055) |
| Both | Named Windows as a blind spot without noticing that three of the five launchers have different line endings (FM3-085) |
| Evaluator | Listed 'catches truncated tails' as a strength although a simple rollback defeats it |
| Tester | Left a passing test without a finding (FM3-088) and gave a figure in round 4 that its own log contradicts |
| Tester | Told the coordinator nothing was removed because of the incident, while its own report says one topic was left out |

## 6. The 17 financial questions

My verdicts match both agents' final answers: 6 PASS, 9 PARTIAL, 2 FAIL. The reasons are mine.

| # | Question | Verdict | Basis |
|---|---|---|---|
| 1 | Unique id per transaction | PASS | Unique keys in the database; four racing processes made no duplicates |
| 2 | Idempotent operations | PARTIAL | Ledger yes; services accept a reused key with different content (FM3-020), play page sends none (FM3-064) |
| 3 | Traceable wallet changes | PASS | Every balance change is a ledger entry; staff do not see all of them (FM3-031) |
| 4 | Ledger cannot be silently changed | FAIL | FM3-002, FM3-039, FM3-048, FM3-052, all executed |
| 5 | Reversals are compensating entries | PARTIAL | Yes for rejections; none exist for refunds or wrong credits (FM3-007) |
| 6 | Concurrency keeps balances consistent | PASS | 60 of 60 cash and 60 of 60 coin payouts paid once by four processes |
| 7 | Decimal-safe values | PASS | Whole minor units; exact scaling |
| 8 | Promo separate from redeemable | PARTIAL | Locked bonus has its own account; play-through is one lifetime counter (FM3-014) |
| 9 | Cash separate from non-cash | PASS | Separate accounts and currency check in the ledger. Reports do mix them (FM3-050) |
| 10 | Pending not available | PASS | Separate pending accounts |
| 11 | Provider records reconcilable | PARTIAL | Works on mock files; one break stops reporting (FM3-029) |
| 12 | Failures leave no partial state | PARTIAL | FM3-019, FM3-080, FM3-053 |
| 13 | Webhooks authenticated | FAIL | None exist (FM3-007) |
| 14 | Admin adjustments authorized and auditable | PARTIAL | Caps and separation work; FM3-027, FM3-015, FM3-080, FM3-049 |
| 15 | Outcomes cannot create unauthorized credits | PARTIAL | Repeatable after a restore (FM3-003) |
| 16 | A redemption cannot be processed twice | PARTIAL | Holds today; refund plus payout is possible with a real provider (FM3-016) |
| 17 | Complete audit trail | PARTIAL | FM3-015, FM3-034, FM3-052, FM3-080 |

## 7. Strengths I verified

- Payouts and approvals hold under four competing processes.
- Balances, idempotency and currency checks in the ledger itself are correct.
- The random-number construction is unambiguous and can be recalculated by an outsider.
- Failed inputs, half-open requests, bad settings names and unknown environment names are refused.
- The same staff member cannot credit a player and release that player's payout.
- Outcomes and payouts are decided only on the server.

## 8. Legal points for qualified counsel

I am not a lawyer, and nothing here says the platform is lawful or unlawful. Assumption: a US operator offering sweepstakes to US residents, with cash play only under a licence.

| Question | Type | Findings |
|---|---|---|
| Does a package worth more in prizes than its price weaken the 'free coins' position? | Potential exposure | FM3-001, FM3-014 |
| Is there a working free way to enter? | Potential exposure; the placeholder address is a confirmed technical gap | FM3-018, FM3-033, FM3-041 |
| Which states, ages and location checks are required? | Jurisdiction-dependent | FM3-009, FM3-032, FM3-011 |
| May excluded or blocked players be refused their prizes? | Matter for counsel | FM3-004 |
| What AML duties apply, and may hold reasons or report notes be shown to players or junior staff? | Matter for counsel | FM3-010, FM3-040, FM3-023, FM3-017, FM3-055 |
| Do shown prizes, win caps, forfeited rounds and later rule changes mislead players? | Potential exposure | FM3-008, FM3-036, FM3-025, FM3-021, FM3-086 |
| Refund, dispute, privacy, retention, tax-form and consent duties? | Missing evidence | FM3-007, FM3-037 |
| May losses in one game reduce tax on another? | Jurisdiction-dependent; tax adviser | FM3-054 |
| What game and random-number certification is needed? | Jurisdiction-dependent | FM3-003, FM3-011, FM3-065 |

## 9. Limitations

- No real provider, identity or location vendor, e-mail service, TLS or proxy was tested.
- **Windows:** none of the five launchers was run, nor the Windows file lock. The owner runs the platform on Windows, so this is a real gap.
- The dispute loss in the chain is a calculation.
- The refund-plus-payout result used a provider I simulated, and one cash test used a stubbed wagering value.
- No certification of the games. I did not re-run the bespoke slot simulations or the blackjack solution.
- Small data only: no long run, no large database, no power-loss test.
- Dependencies were not checked for known vulnerabilities.
- My work was interrupted for about three hours by a usage limit. All scripts, logs and first versions were already saved; the source snapshot and both frozen reports were unchanged when I continued. The last two checks (`t18_final.log`) were run after the break.

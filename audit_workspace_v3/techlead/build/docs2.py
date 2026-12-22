from docs import *
def tbl(h,r): return "| "+" | ".join(h)+" |\n|"+"---|"*len(h)+"\n"+"\n".join("| "+" | ".join(L(str(c)) for c in x)+" |" for x in r)+"\n"
# ---------- disagreements
o=["# Tech Lead disagreements and rulings, audit 3\n\nFinal ids are FM3 numbers from `FINAL_MASTER_FINDINGS.md`; their agent ids are in the mapping there.\n",
"## 1. Rulings against both agents\n",tbl(["Item","Both agents","My ruling","Reason"],[
("F02 play-through can be pre-paid","HIGH","**MEDIUM**","No extra value is created. Same purchases and same total play gave +$40.20 with and without banking (`t15_rng.log`)"),
("F04 audit log erased","HIGH","**MEDIUM**","Same precondition as F75, which both rate MEDIUM; no money moves; copies remain elsewhere. Same root cause as F03"),
("F13 self-declared state","HIGH defect","**HIGH launch condition**","Same kind as F16: a missing vendor that the README states"),
("F56 no payout destination","MEDIUM defect","**MEDIUM launch condition**","A payout cannot be built without it"),
("F11 no refund or dispute handling","One HIGH defect","**HIGH, split in two parts**","The missing staff debit is a present defect; the rest needs a provider"),
("F70 operational gaps","LOW with a MEDIUM part","**LOW**","Parts a and c are already rated under F25 and F27"),
("Condition for CRITICAL","See section 2","**Neither wording**","Both left out the missing waiting period (TL3-001)"),
("F01 package profit","An average with noise","**HIGH, and certain**","A bet on all 37 numbers returns 36/37 every time")]),
"## 2. The combined chain\n\n"+CH+"\n",
"## 3. Severity disputes the agents closed themselves\n\nI checked each result instead of accepting the agreement.\n",tbl(["Item","Evaluator","Tester","Ruling","Reason"],[
("F06 grace period","HIGH, then MEDIUM","MEDIUM","MEDIUM","Needs three failures together; blocks a real provider"),
("F24 disk filling","MEDIUM, then HIGH","HIGH","HIGH","54 plays filled 50 MB; reports stay broken afterwards (TL3-002)"),
("F38 unsigned dates, approvals","LOW, then MEDIUM","MEDIUM","MEDIUM","Decided approvals could be rewritten with every check passing"),
("F50 stale approvals","INFORMATIONAL, then LOW","LOW","LOW","Control gap; a second person is involved"),
("F17 stranded payout","MEDIUM","HIGH, then MEDIUM","MEDIUM","No value lost, very small window"),
("F07 excluded players cannot redeem","HIGH","MEDIUM, then HIGH","HIGH","Hits every such player"),
("F27 VIP grants","MEDIUM","LOW, then MEDIUM","MEDIUM","1,000,000.00 SC claimed by a new player"),
("F09 compliance notes","HIGH, then MEDIUM","HIGH, then MEDIUM","MEDIUM","Re-rate when cases can be opened"),
("F14 placeholder address","HIGH, then MEDIUM","HIGH, then MEDIUM","MEDIUM","One documented setting"),
("F63 lost AML case","LOW","MEDIUM, then LOW","LOW","Small window, cash mode"),
("F71 rotation blocked","MEDIUM","LOW, then MEDIUM","MEDIUM","Rotation is the remedy after a restore"),
("F77 old cash accounts","LOW","MEDIUM, then LOW","LOW","Needs leftover accounts and location checking off")]),
"## 4. The clerk's 19 inconsistencies\n",tbl(["No.","Resolution"],[
(1,"**$48,600 (97.2%) is right**, the text's $49,100 is wrong. My own run gave $48,654.30 (97.32%); the exact value of the play is 97.30%"),
(2,"The log is right: 0.5x shown, 39.06 paid. I reproduced exactly that. '0.35x and 27.34' has no kept evidence"),
(3,"Use the kept 2.26 s only as one sample. My run with 20 clients gave a median of 7.0 s. The figure depends on the number of clients"),
(4,"One forked row is evidenced. Mine: 300 writes from two writers broke the chain for good"),
(5,"Not traceable, so not used. My figures replace them: $2.17 certain profit; 1.57 SC per free account (exact 1.89)"),
(6,"Round 4 is right that there was no agreement. Settled in section 2"),
(7,"Round 4's changes are applied. I re-ran all six late Evaluator findings and F77"),
(8,"Both accepted as corrected by the Tester"),
(9,"The parts are now fixed in section 2; F51 belongs with F15, and F30 is an aggravating factor only"),
(10,"F16 is a launch condition and is not counted as a defect. F13 and F56 join it"),
(11,"The two accounts conflict and cannot be reconciled from the files. The statement that the EV3-012 topic was left out is the more specific one, so I treat the claim 'nothing was removed or left out' as unproven. The agreement rate carries no weight in my rulings"),
(12,"The frozen reports are superseded by the final master findings"),
(13,"The Evaluator's strength claim is wrong. An older copy of the database, or deleted newest rows followed by a normal write, passes the check"),
(14,"'Off by default' is a fair reason for LOW or MEDIUM, but not a control: F77"),
(15,"Superseded by later rounds and by my runs"),
(16,"Range $2.17 to $4.69. I verified the lower end exactly; the upper end is the agents' blackjack calculation"),
(17,"Real. Added as TL3-013, LOW"),
(18,"Missing links do not affect any ruling; the mapping is by id"),
(19,"Not material")]),
"Wrong line references REF-1 to REF-4 are corrected in the master findings.\n",
"## 5. Rejected claims\n\nNo whole finding is rejected: I ran 63 of the 78 groups myself and could not refute any of them. Rejected parts are listed as corrections in the master findings.".replace("63",str(sum(1 for z in items if z['g']<1000 and z['ver'].startswith('EXEC'))))]
(W/"TECH_LEAD_DISAGREEMENTS.md").write_text(L("\n".join(o))+"\n")
nx=sum(1 for z in items if z['g']<1000 and z['ver'].startswith('EXEC')); nr=sum(1 for z in items if z['g']<1000 and z['ver'].startswith('READ')); na=78-nx-nr
Q=[("Unique id per transaction","PASS","Unique keys in the database; four racing processes made no duplicates"),
("Idempotent operations","PARTIAL","Ledger yes; services accept a reused key with different content (F18), play page sends none (F44)"),
("Traceable wallet changes","PASS","Every balance change is a ledger entry; staff do not see all of them (F30)"),
("Ledger cannot be silently changed","FAIL","F03, F38, F65, F75, all executed"),
("Reversals are compensating entries","PARTIAL","Yes for rejections; none exist for refunds or wrong credits (F11)"),
("Concurrency keeps balances consistent","PASS","60 of 60 cash and 60 of 60 coin payouts paid once by four processes"),
("Decimal-safe values","PASS","Whole minor units; exact scaling"),
("Promo separate from redeemable","PARTIAL","Locked bonus has its own account; play-through is one lifetime counter (F02)"),
("Cash separate from non-cash","PASS","Separate accounts and currency check in the ledger. Reports do mix them (F67)"),
("Pending not available","PASS","Separate pending accounts"),
("Provider records reconcilable","PARTIAL","Works on mock files; one break stops reporting (F28)"),
("Failures leave no partial state","PARTIAL","F17, F76, TL3-002"),
("Webhooks authenticated","FAIL","None exist (F11)"),
("Admin adjustments authorized and auditable","PARTIAL","Caps and separation work; F26, F04, F76, F66"),
("Outcomes cannot create unauthorized credits","PARTIAL","Repeatable after a restore (F05)"),
("A redemption cannot be processed twice","PARTIAL","Holds today; refund plus payout is possible with a real provider (F06)"),
("Complete audit trail","PARTIAL","F04, F33, F75, F76")]
o=[f"""# Tech Lead final review, audit 3

## 1. Verdict

**NOT READY FOR PRODUCTION** with real money or real prizes, in sweepstakes or cash mode. A closed trial with no money and no prizes is acceptable under the conditions in the executive summary.

- {tot}. Of these, {dtot}.
- I overruled both agents on two severities (F02, F04) and on the condition for CRITICAL, moved F13 and F56 to the launch conditions, took F16 out of the defect count, and split F11 and F70.
- 14 new findings, one of them HIGH: {L('TL3-001')}, no waiting period between a card purchase and a payout.
- Nothing is CRITICAL in the current build, because all payments are mocks.

## 2. How far this review can be trusted

- Of the 78 agent groups I ran {nx} myself, checked {nr} by reading, and accepted {na} on the agents' evidence. Each entry says which.
- The agents were not independent of each other: the Tester saw an Evaluator command line, and all debate rounds were open. I gave their agreement no weight.
- **My 14 new findings have been checked by nobody else.** Neither have my severity changes.
- I read the earlier audits for the fix check, so I may share their blind spots.

## 3. What I ran
""",tbl(["Topic","Result","Log"],[
("Package economics (F01)","$4,999.50 in, $5,108.67 out, 11 spins, same return each spin","t1_economy.log"),
("Banked play-through (F02)","Same net result as ordinary play-through","t15_rng.log"),
("Combined chain over HTTP","10 accounts, $49,995.00 in, $51,086.70 out, no case, hold or alert","t2_chain.log"),
("Ledger and audit forgery (F03, F04, F38, F75)","All four worked without the key; a changed amount through REPLACE was caught","t3_ledger.log"),
("Restore (F05)","12 of 12 known outcomes repeated. After starting a new seed, 0 of 20 repeated, so that step works as the remedy","t4_restore.log, t18_final.log"),
("Backup tool (TL3-009)","In a folder with # in its name: empty backup, reported as good","t18_final.log"),
("Stranded payout, refund plus payout (F17, F06)","Both reproduced; the second with a simulated provider","t5_payout.log"),
("Login attack, public page (F10, TL3-005)","Median shot 7.0 s and 0.41 s, against 9 ms normally","t6_live.log"),
("Disk filling (F24, TL3-002)","54 plays; event file damaged; pipeline blocked afterwards","t7_disk.log, t11_new2.log, t12_etl.log"),
("Random numbers","Independent calculation matched the server; no message collisions. One early run was slightly high (52.5 against a 5% limit of 51.0); four later runs were normal. Not a certification","t10_new.log, t15_rng.log"),
("Payout races, 4 processes","120 payouts, none doubled","t8_race.log"),
("Staff controls, exclusion (F26, F08)","Same person cannot credit and pay; an excluded person can sign up again","t9_controls.log"),
("Page against server (F60, F66, F44)","False 'Payment approved', double credit, no play key","ui.log"),
("Reports (F28, F53, F61, F67, TL3-003)","Reproduced","t12_etl.log, t17_etl2.log, t17b_etl.log"),
("Other findings and old fixes","See the two master documents","t13_sample.log, t14_remed.log, t16_misc.log")]),
f"""SUITE

## 4. Architecture review from the code

- **Ledger:** sound design. Balanced entries, one database transaction per business action, unique keys, whole-number amounts. Weak point: the start-up code creates and signs a missing integrity record instead of refusing. By default the key file is also in the same folder as the database, so anyone who can copy the folder can sign anything.
- **Payments:** the order of steps is right (record, call, book). The gaps are the 'approved' state, the wait measured from the wrong time, and no life after 'paid'.
- **Sweepstakes and cash:** separate accounts and a currency check hold. Reports, limits and AML rules were written for cash and mostly do not work for coins.
- **Security:** staff and player logins are separate, roles are enforced on the server, back-office output is escaped. One global lock turns every slow request into an outage.
- **Database:** few constraints; rows that make no sense are accepted ({fm('F73')}).
- **Compliance controls:** they exist in code but do not bite in sweepstakes mode: no rule can fire, no one can open a case, identity is not compared, the purchase limit is the player's own.

## 5. Challenges to both agents
""",tbl(["To","Challenge"],[
("Both","Rated F02 HIGH without counting what the earlier wagering cost"),
("Both","Rated F04 HIGH and the audit half of F75 MEDIUM with the same precondition"),
("Both","Argued over which of five findings makes the chain CRITICAL and missed the control that stops the loss, although the Evaluator had written 'no cooling period' in its own argument"),
("Both","Treated $5,000 a day as a limit. The player can raise it to any amount (TL3-006)"),
("Both","Showed the disk could be filled but did not look at what was left behind (TL3-002)"),
("Both","Checked that viewer names are masked, or did not look; nobody tried the search box (TL3-004)"),
("Both","Named Windows as a blind spot without noticing that three of the five launchers have different line endings (TL3-010)"),
("Evaluator","Listed 'catches truncated tails' as a strength although a simple rollback defeats it"),
("Tester","Left a passing test without a finding (TL3-013) and gave a figure in round 4 that its own log contradicts"),
("Tester","Told the coordinator nothing was removed because of the incident, while its own report says one topic was left out")]),
"## 6. The 17 financial questions\n\nMy verdicts match both agents' final answers: 6 PASS, 9 PARTIAL, 2 FAIL. The reasons are mine.\n",
tbl(["#","Question","Verdict","Basis"],[(i,*q) for i,q in enumerate(Q,1)]),
"""## 7. Strengths I verified

- Payouts and approvals hold under four competing processes.
- Balances, idempotency and currency checks in the ledger itself are correct.
- The random-number construction is unambiguous and can be recalculated by an outsider.
- Failed inputs, half-open requests, bad settings names and unknown environment names are refused.
- The same staff member cannot credit a player and release that player's payout.
- Outcomes and payouts are decided only on the server.

## 8. Legal points for qualified counsel

I am not a lawyer, and nothing here says the platform is lawful or unlawful. Assumption: a US operator offering sweepstakes to US residents, with cash play only under a licence.
""",tbl(["Question","Type","Findings"],[
("Does a package worth more in prizes than its price weaken the 'free coins' position?","Potential exposure","F01, F02"),
("Is there a working free way to enter?","Potential exposure; the placeholder address is a confirmed technical gap","F14, F32, F54"),
("Which states, ages and location checks are required?","Jurisdiction-dependent","F13, F31, F16"),
("May excluded or blocked players be refused their prizes?","Matter for counsel","F07"),
("What AML duties apply, and may hold reasons or report notes be shown to players or junior staff?","Matter for counsel","F15, F51, F21, F09, TL3-004"),
("Do shown prizes, win caps, forfeited rounds and later rule changes mislead players?","Potential exposure","F12, F35, F23, F19, TL3-011"),
("Refund, dispute, privacy, retention, tax-form and consent duties?","Missing evidence","F11, F36"),
("May losses in one game reduce tax on another?","Jurisdiction-dependent; tax adviser","TL3-003"),
("What game and random-number certification is needed?","Jurisdiction-dependent","F05, F16, F45")]),
"""## 9. Limitations

- No real provider, identity or location vendor, e-mail service, TLS or proxy was tested.
- **Windows:** none of the five launchers was run, nor the Windows file lock. The owner runs the platform on Windows, so this is a real gap.
- The dispute loss in the chain is a calculation.
- The refund-plus-payout result used a provider I simulated, and one cash test used a stubbed wagering value.
- No certification of the games. I did not re-run the bespoke slot simulations or the blackjack solution.
- Small data only: no long run, no large database, no power-loss test.
- Dependencies were not checked for known vulnerabilities.
- My work was interrupted for about three hours by a usage limit. All scripts, logs and first versions were already saved; the source snapshot and both frozen reports were unchanged when I continued. The last two checks (`t18_final.log`) were run after the break."""]
suite=(W/"logs/existing_suite.log").read_text().strip().splitlines()[-1].strip()
o=[x.replace("SUITE",f"Project tests, my run of four of the test files (exact slot returns, audit fixes, wallet, sweepstakes): `{suite}`. Both agents' full runs passed (368). Passing tests did not reveal any of the HIGH findings.") for x in o]
(W/"TECH_LEAD_FINAL_REVIEW.md").write_text(L("\n".join(o))+"\n")
# ---------- executive summary
plain={1:"The biggest coin package pays out more than it costs. A player can take a certain profit of about $109 a day.",3:"Someone with access to the database file can invent money, and all checks say the books are fine after the next start.",5:"After restoring a backup, the games repeat results players have already seen, so they can bet on known outcomes.",7:"Players who exclude themselves, or whose state becomes blocked, cannot collect prizes they already won.",8:"An excluded or banned person can open a new account at once with the same name and birth date.",10:"One person with one free account can make the site almost unusable by logging in repeatedly.",11:"There is no way to record a refund or card dispute, and staff cannot take back a wrong credit.",12:"If staff lower a game's return, the prizes shown to players stay the same but less is paid.",13:"The player's state is whatever they type in.",15:"The money-laundering checks cannot trigger in sweepstakes mode.",16:"Payments, identity, sanctions and location checks are stand-ins.",24:"One free account can fill the disk and stop the site.",1001:"Card purchases can be turned into payouts the same day, before a card dispute can appear."}
o=[f"""# Executive summary, audit 3 (Tech Lead)

## Decision

**NOT READY FOR PRODUCTION** with real money or real prizes, in either mode.

**A closed trial with no money and no prizes is acceptable** if the conditions below are met.

## Why

The money engine works well: entries balance, nothing was paid twice under attack, and results come only from the server. What is missing are the controls around it: who the player is, where they are, whether the money is safe to pay out, and proof that records were not changed. The current build cannot lose real money, because payments are simulated.

- {tot}.
- {dtot[0].upper()+dtot[1:]}.
- 14 findings are new. One changes the plan: there is no waiting period between a card purchase and a payout.

## The HIGH findings in plain words
""",tbl(["Id","What it means","Type"],[(z["fm"],plain[z["g"]],"Launch condition" if z["cl"]=="LC" else "Defect") for z in H]),
f"""**Together they are worse.** One person with ten accounts put in $49,995 and was paid $51,087 the same day, and nothing raised an alarm. With real cards they could then dispute every payment. This becomes CRITICAL once real payments are connected and those gaps are still open.

## Ratings

Scale: Good, Fair, Weak, Not ready.
""",tbl(["Area","Rating","Why"],[("Technical","Fair","Sound core; one lock for everything; Windows start untested"),("Financial","Weak","Loss-making package, instant cash-out, no refunds or disputes"),("Security","Weak","Two easy ways to stop the site; login and staff roles are sound"),("Legal and compliance","Not ready","Identity, state, AML and free entry incomplete; needs counsel"),("Ledger","Fair","Correct arithmetic and races; changes can be hidden"),("Gaming","Fair","Fair number generation; repeats after a restore; no certification"),("**Sweepstakes mode**","**Not ready**","All HIGH findings apply"),("**Cash mode**","**Not ready**","Needs a licence, and has automatic payouts with no ceiling and wrong tax and activity reports")]),
f"""## Compared with the earlier audits

Of 95 earlier findings, {c1['FIXED']+c2['FIXED']} are fixed, {c1['PARTIALLY FIXED']+c2['PARTIALLY FIXED']} partly fixed, {c1['NOT FIXED']+c2['NOT FIXED']} not fixed (mostly decisions or vendors), {c1['REGRESSED']+c2['REGRESSED']} regressed, and {c1['NOT APPLICABLE']+c2['NOT APPLICABLE']} needed no fix. All three earlier CRITICAL findings are fixed.

## Conditions for a closed no-money trial

1. Invited people only, clearly told that coins have no value. No prizes of any kind.
2. Not open to the public internet: one account is enough to stop the site.
3. Leave the game return at 96%.
4. Do not restore a backup into a running trial without starting a new seed first. The system refuses a new seed while any table round is open, for up to 24 hours.
5. Keep a copy of `ledger.key` in a separate place, and limit who can open the data folder.
6. Two different people as admins, with two-factor sign-in on (`run_trial.bat` turns it off).
7. Start with a fresh data folder, in a path without `#` or `%`. Test that a backup can really be restored.
8. Test all five launchers once on the owner's Windows computer.

## Not checked

Real vendors, Windows, large volumes, game certification and the law. The 14 new findings were checked only by me."""]
(W/"FINAL_EXECUTIVE_SUMMARY.md").write_text(L("\n".join(o))+"\n")
# ---------- roadmap
o=["# Remediation roadmap, audit 3\n\nNothing here has been implemented. No time estimates are given.\n",
"## Fixing one part is not enough\n",tbl(["Problem","Why one fix fails","Fix together"],[
("Cash-out chain","Repricing still lets 97% (at 100 SC) or 88% (at 90 SC) of card money out the same day. Recording disputes does not bring money back","TL3-001, F08, F15, F51, F11, F01, F56, TL3-006"),
("Hidden record changes","Refusing a missing signed record stops F03 and F04, but not an older copy or deleted newest rows","F03, F04, F38, F64, F65, F75, plus an outside copy of the signed heads"),
("Stopping the site","Limiting logins leaves the public page, the disk and staff scans","F10, F24, TL3-005, F37, TL3-007, TL3-002"),
("Restore","A new seed does not cure repeated event ids, and an open round can block the new seed for a day","F05, F29, F71"),
("Free entry","A real address does not help if codes expire on review or are not listed","F14, F32, F54, F57"),
("Payout states","Measuring the wait correctly does not cover 'approved' rows","F06, F17, F30, F60"),
("AML","A lower threshold is useless if staff cannot open a case and closing one releases another","F15, F51, F20, F21, F09, TL3-004")]),
"## 1. Immediate (before the next trial session)\n",tbl(["Action","Findings"],[
("Refuse unknown and oversized game options","F24"),("Limit successful logins and move password hashing outside the lock","F10"),
("Refuse to start when a signed record or the right key is missing","F03, F04, F64"),("Force a new seed after a restore","F05"),
("Take the $99.99 package off sale or reprice it","F01"),("Correct the backup and monitoring path, and test a restore","TL3-009"),("Run and correct the Windows launchers","TL3-010"),
("Do not lower game returns until the display follows","F12"),("Turn staff two-factor back on for the trial","F25")]),
"## 2. Before production (real money or prizes)\n",tbl(["Action","Findings"],[
("Real payment, identity, sanctions and location vendors","F16, F13, F31"),("Payout destination, return to source and waiting period","F56, TL3-001"),
("One person, one account; exclusion follows the person","F08, F62"),("Working AML rules, cases and holds for coins","F15, F51, F20, F21, F09"),
("Refunds, disputes, signed provider messages, staff debit","F11"),("Payout state fixes","F06, F17, F19, F60"),
("Prize access for excluded and blocked players, as counsel advises","F07"),("Free entry that works end to end","F14, F32, F54"),
("Shown prizes match paid prizes; publish caps and expiry rules","F12, F35, F23"),("Operator limit on purchases; required player-protection, tax and privacy functions","TL3-006, F36"),
("Tamper checks: old copies, deleted rows, unsigned fields","F38, F65, F75, F33"),("Reports: breaks do not block, correct counts and tax","F28, F61, F67, TL3-002, TL3-003"),
("Legal opinion for each state; game and random-number certification","See the review, section 8")]),
"## 3. Short-term\n",tbl(["Action","Findings"],[
("Idempotency checks compare the whole request; buttons send one key","F18, F44, F66, F52"),("Role and approval rules","F26, F27, F50, F57, F58, F78, TL3-004, TL3-008, TL3-014"),
("Alerts and screens for sweepstakes work","F30, F39, F40, F55, TL3-012, TL3-007"),("Scans and public pages outside the global lock","F37, TL3-005"),
("Remaining game and text errors","F43, F45, F46, F69, F72, TL3-011, TL3-013")]),
"## 4. Long-term\n",tbl(["Action","Findings"],[
("Replace SQLite and the single lock with a multi-user database and constraints","F10, F37, F73"),("Jackpot pool in the ledger","F35, F49, F74"),
("Automated build, dependency checks and migrations","F47, F68"),("Independent penetration test and load test after the fixes","All")]),
"Cash mode adds F34, F53, F63, F77 and TL3-003, and needs a licence first. After section 2, repeat the audit against the vendors' test systems; the mock-based results do not carry over."]
(W/"FINAL_REMEDIATION_ROADMAP.md").write_text(L("\n".join(o))+"\n")

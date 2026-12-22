# Tech Lead disagreements and rulings, audit 3

Final ids are FM3 numbers from `FINAL_MASTER_FINDINGS.md`; their agent ids are in the mapping there.

## 1. Rulings against both agents

| Item | Both agents | My ruling | Reason |
|---|---|---|---|
| FM3-014 play-through can be pre-paid | HIGH | **MEDIUM** | No extra value is created. Same purchases and same total play gave +$40.20 with and without banking (`t15_rng.log`) |
| FM3-015 audit log erased | HIGH | **MEDIUM** | Same precondition as FM3-052, which both rate MEDIUM; no money moves; copies remain elsewhere. Same root cause as FM3-002 |
| FM3-009 self-declared state | HIGH defect | **HIGH launch condition** | Same kind as FM3-011: a missing vendor that the README states |
| FM3-043 no payout destination | MEDIUM defect | **MEDIUM launch condition** | A payout cannot be built without it |
| FM3-007 no refund or dispute handling | One HIGH defect | **HIGH, split in two parts** | The missing staff debit is a present defect; the rest needs a provider |
| FM3-077 operational gaps | LOW with a MEDIUM part | **LOW** | Parts a and c are already rated under FM3-026 and FM3-028 |
| Condition for CRITICAL | See section 2 | **Neither wording** | Both left out the missing waiting period (FM3-013) |
| FM3-001 package profit | An average with noise | **HIGH, and certain** | A bet on all 37 numbers returns 36/37 every time |

## 2. The combined chain

**Severity today: HIGH, and an absolute launch blocker.** It is not CRITICAL now, because every payment is a mock.

**It becomes CRITICAL when all three are true:**
1. a real payment provider is connected, for both card purchases and payouts;
2. card-funded value can be paid out before the card payment is safe from dispute (FM3-013 open);
3. at least one of these is open: FM3-005 (one person, many accounts), FM3-010 or FM3-040 (no working AML rule or case), FM3-007 (disputes cannot be recorded or recovered).

If 1 and 2 are true but all of 3 is closed, it stays HIGH: the loss is then limited to one identified person at a time.

**Launch condition, wider than the severity rule:** no real provider while any of FM3-001, FM3-014, FM3-016, FM3-005, FM3-007, FM3-010, FM3-040, FM3-043 or FM3-013 is open.

**Why both agents' wordings were wrong**
- *Evaluator (any one of five open):* too wide. With only the price finding open, the certain loss is about 2% of turnover, which is HIGH.
- *Tester (FM3-007 with FM3-005 or FM3-010):* closer, but recording a dispute weeks later does not bring back money paid out the same day. Without a waiting period the loss stands even with FM3-007 fixed.
- *Fixing prices is not enough:* at 100 SC per package 97.3% of card spend was paid out the same day, and at 90 SC 87.6%.

## 3. Severity disputes the agents closed themselves

I checked each result instead of accepting the agreement.

| Item | Evaluator | Tester | Ruling | Reason |
|---|---|---|---|---|
| FM3-016 grace period | HIGH, then MEDIUM | MEDIUM | MEDIUM | Needs three failures together; blocks a real provider |
| FM3-012 disk filling | MEDIUM, then HIGH | HIGH | HIGH | 54 plays filled 50 MB; reports stay broken afterwards (FM3-053) |
| FM3-039 unsigned dates, approvals | LOW, then MEDIUM | MEDIUM | MEDIUM | Decided approvals could be rewritten with every check passing |
| FM3-069 stale approvals | INFORMATIONAL, then LOW | LOW | LOW | Control gap; a second person is involved |
| FM3-019 stranded payout | MEDIUM | HIGH, then MEDIUM | MEDIUM | No value lost, very small window |
| FM3-004 excluded players cannot redeem | HIGH | MEDIUM, then HIGH | HIGH | Hits every such player |
| FM3-028 VIP grants | MEDIUM | LOW, then MEDIUM | MEDIUM | 1,000,000.00 SC claimed by a new player |
| FM3-017 compliance notes | HIGH, then MEDIUM | HIGH, then MEDIUM | MEDIUM | Re-rate when cases can be opened |
| FM3-018 placeholder address | HIGH, then MEDIUM | HIGH, then MEDIUM | MEDIUM | One documented setting |
| FM3-074 lost AML case | LOW | MEDIUM, then LOW | LOW | Small window, cash mode |
| FM3-051 rotation blocked | MEDIUM | LOW, then MEDIUM | MEDIUM | Rotation is the remedy after a restore |
| FM3-081 old cash accounts | LOW | MEDIUM, then LOW | LOW | Needs leftover accounts and location checking off |

## 4. The clerk's 19 inconsistencies

| No. | Resolution |
|---|---|
| 1 | **$48,600 (97.2%) is right**, the text's $49,100 is wrong. My own run gave $48,654.30 (97.32%); the exact value of the play is 97.30% |
| 2 | The log is right: 0.5x shown, 39.06 paid. I reproduced exactly that. '0.35x and 27.34' has no kept evidence |
| 3 | Use the kept 2.26 s only as one sample. My run with 20 clients gave a median of 7.0 s. The figure depends on the number of clients |
| 4 | One forked row is evidenced. Mine: 300 writes from two writers broke the chain for good |
| 5 | Not traceable, so not used. My figures replace them: $2.17 certain profit; 1.57 SC per free account (exact 1.89) |
| 6 | Round 4 is right that there was no agreement. Settled in section 2 |
| 7 | Round 4's changes are applied. I re-ran all six late Evaluator findings and FM3-081 |
| 8 | Both accepted as corrected by the Tester |
| 9 | The parts are now fixed in section 2; FM3-040 belongs with FM3-010, and FM3-031 is an aggravating factor only |
| 10 | FM3-011 is a launch condition and is not counted as a defect. FM3-009 and FM3-043 join it |
| 11 | The two accounts conflict and cannot be reconciled from the files. The statement that the EV3-012 topic was left out is the more specific one, so I treat the claim 'nothing was removed or left out' as unproven. The agreement rate carries no weight in my rulings |
| 12 | The frozen reports are superseded by the final master findings |
| 13 | The Evaluator's strength claim is wrong. An older copy of the database, or deleted newest rows followed by a normal write, passes the check |
| 14 | 'Off by default' is a fair reason for LOW or MEDIUM, but not a control: FM3-081 |
| 15 | Superseded by later rounds and by my runs |
| 16 | Range $2.17 to $4.69. I verified the lower end exactly; the upper end is the agents' blackjack calculation |
| 17 | Real. Added as FM3-088, LOW |
| 18 | Missing links do not affect any ruling; the mapping is by id |
| 19 | Not material |

Wrong line references REF-1 to REF-4 are corrected in the master findings.

## 5. Rejected claims

No whole finding is rejected: I ran 62 of the 78 groups myself and could not refute any of them. Rejected parts are listed as corrections in the master findings.

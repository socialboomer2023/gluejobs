# Where the Tech Lead differs from the agents, audit round 4

Neither agent rejected any finding of the other, so I tried to refute the confirmed ones myself. None fell. I changed three severities, corrected the text of several findings, and added eight new entries plus one merged into an agents' finding.

## 1. Changed severities

| Finding | Agents | Tech Lead | Why |
|---|---|---|---|
| EV4-032 (FM4-018), TS4-032 (FM4-018) | LOW, LOW | **MEDIUM**, merged | Both looked at autoplay and one key. Reef Blaster's AUTO mode needs no input and has no end: 26 shots and 260 SC in 20 seconds behind the open message |
| TS4-006 (FM4-019) | LOW (Tester first MEDIUM) | **MEDIUM** | The downgrade rested on 'only the debt is held back'. I found that paying the debt through a staff debit does not reduce it, so the player pays twice |
| TS4-033 (FM4-051) | INFO | **LOW** | A wrong amount shown to a customer is a defect, though a small one |

## 2. Downgrades I checked and accept

| Finding | From MEDIUM to | Why it holds |
|---|---|---|
| EV4-007 (FM4-021) | LOW | Needs a staff member who polls on purpose; the shipped page shows the state itself |
| EV4-008 (FM4-022) | LOW | Logged, reversible, no gain for the staff member |
| EV4-011 (FM4-023) | LOW | Cash mode only |
| TS4-008 (FM4-014) | LOW inside a MEDIUM group | Same access as TS4-007 |
| TS4-009 (FM4-037) | LOW | One hand, open before the exclusion. Round 3 had MEDIUM (FM3-024); this is a deliberate change of mine |
| TS4-011 (FM4-038) | LOW | The system does not claim to delete |
| TS4-012 (FM4-039) | LOW | Attempts are limited; only the record is missing |
| TS4-014 (FM4-040) | LOW | Needs a relay failure around midnight |
| TS4-001 (FM4-011) | MEDIUM (from HIGH) | Needs a deliberate direct call before the exclusion |

## 3. Statements I correct
- **EV4-015 (FM4-027):** the debate said that the coins are locked. They are redeemable after one play-through. It also happens without any staff act, through disputes.
- **EV4-009 (FM4-009):** split into the silent start check (this finding) and the missing vendor (launch condition).
- **EV4-030 (FM4-017):** '1 in 200' for the ninth gem is wrong; it is 1 in 408. Nobody should want that gem: the return there is 0.49.
- **EV4-032 (FM4-018):** 'at most 9 further rounds' is wrong; there is no limit.
- **EV4-019 (FM4-031):** both agents left the real endpoint untested. I ran it: 9 true alerts, 0 shown.
- **EV4-029 (FM4-002):** the Tester credits the tool's help text as a mitigation. An operator who follows README and the message on screen never sees it.

## 4. The clerk's 17 inconsistencies

| # | Resolution |
|---|---|
| 1 | Use the final severities, and mine where they differ. The frozen files stay as they are |
| 2 | Question 5 is PARTIAL |
| 3 | The server-side reality check is TS4-026; the other id was a slip |
| 4 | Both are right: ten folders, of which one is `_schemas` and nine are results |
| 5 | Replaced by my own logs `t1_etl.log` and `t6_pipe.log`. For `race.py` there is still no output; I rely on round 3's race test and the Tester's |
| 6 | Not resolved. The Tester's log lists olympus-gold; the omission changes neither severity nor remedy, which must cover every game |
| 7 | 1 in 408 is right |
| 8 | Round 4 is right; see section 1 |
| 9 | The withdrawn row stays withdrawn; the finding holds for the summary endpoint |
| 10 | Both are right: the start fails only when an abandoned round expires at that moment. Run by me |
| 11 | Run again with two-person control on: releasing is refused, paying 900.00 is not |
| 12 | Different set-ups. After a restore a lost purchase shows in the comparison, a lost prize did not |
| 13 | Treated as agreement; I decided each of them myself |
| 14 | Section 3 of the consolidated file (round 4) is the valid state |
| 15 | Outdated notes; no effect on a decision |
| 16 | A weakness of the record. I relied on my own runs and not on the order in which the files were written |
| 17 | No effect: both checks exist in other logs. I ran the case check again; for TS4-019 I rely on the agents |

## 5. What both missed

| Id | Severity | Finding |
|---|---|---|
| TL4-001 (in FM4-018) | part of MEDIUM | Reef Blaster's AUTO goes on behind the break message |
| TL4-007 (FM4-020) | MEDIUM | Cash mode: large payouts go out without review, and old cash accounts stay open |
| TL4-002 (FM4-052) | LOW | A hand-made mark lets an old database copy pass the start check |
| TL4-003 (FM4-053) | LOW | The demo launcher opens the trial's data with the production rules off |
| TL4-004 (FM4-054) | LOW | Windows: the pipeline and the launchers have untested weak points |
| TL4-005 (FM4-055) | LOW | A staff action is saved even when its log entry fails |
| TL4-006 (FM4-056) | LOW | Impossible sign-up data is accepted; broken text gives error 500 |
| TL4-008 (FM4-057) | LOW | Database backstops: nonsense rows accepted, false alarm after an upgrade |
| TL4-009 (FM4-068) | INFORMATIONAL | The staff tool can switch off the last admin |

TL4-005 to TL4-008 were known in round 3. The agents could not see them because earlier rounds were closed to them. They are open, and the developer's list does not mention them.

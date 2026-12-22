# Remediation roadmap, audit 3

Nothing here has been implemented. No time estimates are given.

## Fixing one part is not enough

| Problem | Why one fix fails | Fix together |
|---|---|---|
| Cash-out chain | Repricing still lets 97% (at 100 SC) or 88% (at 90 SC) of card money out the same day. Recording disputes does not bring money back | FM3-013, FM3-005, FM3-010, FM3-040, FM3-007, FM3-001, FM3-043, FM3-057 |
| Hidden record changes | Refusing a missing signed record stops FM3-002 and FM3-015, but not an older copy or deleted newest rows | FM3-002, FM3-015, FM3-039, FM3-047, FM3-048, FM3-052, plus an outside copy of the signed heads |
| Stopping the site | Limiting logins leaves the public page, the disk and staff scans | FM3-006, FM3-012, FM3-056, FM3-038, FM3-083, FM3-053 |
| Restore | A new seed does not cure repeated event ids, and an open round can block the new seed for a day | FM3-003, FM3-030, FM3-051 |
| Free entry | A real address does not help if codes expire on review or are not listed | FM3-018, FM3-033, FM3-041, FM3-072 |
| Payout states | Measuring the wait correctly does not cover 'approved' rows | FM3-016, FM3-019, FM3-031, FM3-044 |
| AML | A lower threshold is useless if staff cannot open a case and closing one releases another | FM3-010, FM3-040, FM3-022, FM3-023, FM3-017, FM3-055 |

## 1. Immediate (before the next trial session)

| Action | Findings |
|---|---|
| Refuse unknown and oversized game options | FM3-012 |
| Limit successful logins and move password hashing outside the lock | FM3-006 |
| Refuse to start when a signed record or the right key is missing | FM3-002, FM3-015, FM3-047 |
| Force a new seed after a restore | FM3-003 |
| Take the $99.99 package off sale or reprice it | FM3-001 |
| Correct the backup and monitoring path, and test a restore | FM3-058 |
| Run and correct the Windows launchers | FM3-085 |
| Do not lower game returns until the display follows | FM3-008 |
| Turn staff two-factor back on for the trial | FM3-026 |

## 2. Before production (real money or prizes)

| Action | Findings |
|---|---|
| Real payment, identity, sanctions and location vendors | FM3-011, FM3-009, FM3-032 |
| Payout destination, return to source and waiting period | FM3-043, FM3-013 |
| One person, one account; exclusion follows the person | FM3-005, FM3-046 |
| Working AML rules, cases and holds for coins | FM3-010, FM3-040, FM3-022, FM3-023, FM3-017 |
| Refunds, disputes, signed provider messages, staff debit | FM3-007 |
| Payout state fixes | FM3-016, FM3-019, FM3-021, FM3-044 |
| Prize access for excluded and blocked players, as counsel advises | FM3-004 |
| Free entry that works end to end | FM3-018, FM3-033, FM3-041 |
| Shown prizes match paid prizes; publish caps and expiry rules | FM3-008, FM3-036, FM3-025 |
| Operator limit on purchases; required player-protection, tax and privacy functions | FM3-057, FM3-037 |
| Tamper checks: old copies, deleted rows, unsigned fields | FM3-039, FM3-048, FM3-052, FM3-034 |
| Reports: breaks do not block, correct counts and tax | FM3-029, FM3-045, FM3-050, FM3-053, FM3-054 |
| Legal opinion for each state; game and random-number certification | See the review, section 8 |

## 3. Short-term

| Action | Findings |
|---|---|
| Idempotency checks compare the whole request; buttons send one key | FM3-020, FM3-064, FM3-049, FM3-070 |
| Role and approval rules | FM3-027, FM3-028, FM3-069, FM3-072, FM3-073, FM3-082, FM3-055, FM3-084, FM3-089 |
| Alerts and screens for sweepstakes work | FM3-031, FM3-059, FM3-060, FM3-042, FM3-087, FM3-083 |
| Scans and public pages outside the global lock | FM3-038, FM3-056 |
| Remaining game and text errors | FM3-063, FM3-065, FM3-066, FM3-076, FM3-078, FM3-086, FM3-088 |

## 4. Long-term

| Action | Findings |
|---|---|
| Replace SQLite and the single lock with a multi-user database and constraints | FM3-006, FM3-038, FM3-079 |
| Jackpot pool in the ledger | FM3-036, FM3-090, FM3-092 |
| Automated build, dependency checks and migrations | FM3-067, FM3-075 |
| Independent penetration test and load test after the fixes | All |

Cash mode adds FM3-035, FM3-071, FM3-074, FM3-081 and FM3-054, and needs a licence first. After section 2, repeat the audit against the vendors' test systems; the mock-based results do not carry over.

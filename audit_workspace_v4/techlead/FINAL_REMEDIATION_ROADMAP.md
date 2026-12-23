# Final remediation roadmap, audit round 4

Each finding of the master file appears exactly once. The order inside a phase is the recommended order.

## Immediate: before the next trial session

| # | Work | Findings | Highest severity |
|---|---|---|---|
| 1 | Correct the comparison in the reports and add a jackpot round to the pipeline test | FM4-001 | HIGH |
| 2 | After a restore keep play and payouts closed until a signed comparison; sign the restore mark; put the duty in README and on screen | FM4-002, FM4-052 | HIGH |
| 3 | Match names in every script; store one date format; refuse empty names and impossible dates | FM4-003, FM4-011, FM4-056 | HIGH |
| 4 | Make the break message stop autoplay, AUTO and the keys | FM4-018 | MEDIUM |
| 5 | Separate folders for demo and trial; test all launchers on the owner's Windows computer | FM4-053, FM4-054 | LOW |

## Before production (real money or prizes)

| # | Work | Findings | Highest severity |
|---|---|---|---|
| 1 | Connect and test real payment, identity, sanctions and location vendors; certification; counsel | FM4-062 | INFORMATIONAL |
| 2 | Require the state header at start | FM4-009 | MEDIUM |
| 3 | Second person for clearing a case and for all payouts past it; block payouts on reported cases | FM4-006, FM4-016 | MEDIUM |
| 4 | Work list for unmatched messages; alert for late confirmations; correct amounts | FM4-007, FM4-012, FM4-044 | MEDIUM |
| 5 | Play-through per grant; low-play rule over a period; repeated findings open cases | FM4-004, FM4-005, FM4-010 | MEDIUM |
| 6 | Settle debts; send returned prizes to another account; waiting period also for later purchases | FM4-019, FM4-013, FM4-042 | MEDIUM |
| 7 | Limit every shown amount; end rounds at the limit; lower the stakes where the limit bites | FM4-017, FM4-015, FM4-051 | MEDIUM |
| 8 | Keep anchors and the key on another system | FM4-014 | MEDIUM |
| 9 | Log failed staff sign-ins and alert; write the log row before a payout | FM4-039, FM4-055 | LOW |
| 10 | Stop doubling after exclusion; hold free entries of excluded players | FM4-037, FM4-026 | LOW |
| 11 | Correct the 'reconciled' field, hidden alerts and reporting dates | FM4-030, FM4-031, FM4-040 | LOW |
| 12 | Deletion and complete data export | FM4-038, FM4-032 | LOW |
| 13 | Only if cash mode is wanted: book chargebacks, review large payouts, return to source, close old accounts | FM4-008, FM4-020, FM4-023 | MEDIUM |

## Short-term: first weeks after that

| # | Work | Findings | Highest severity |
|---|---|---|---|
| 1 | Limit staff debits; separate timers in the monitor | FM4-022, FM4-021 | LOW |
| 2 | Rules after a payment inside the same transaction | FM4-041 | LOW |
| 3 | Small balances of closed accounts; referral rewards both ways; factor at take-back | FM4-025, FM4-027, FM4-049, FM4-028 | LOW |
| 4 | Start after a crash; rounds cancelled by a restore; conversion of old settings and seeds | FM4-024, FM4-050, FM4-033, FM4-045 | LOW |
| 5 | Folder permissions; proxy headers; new mask per secret | FM4-035, FM4-046, FM4-047 | LOW |
| 6 | Tax list per person; partial disputes in the summary | FM4-029, FM4-043 | LOW |
| 7 | Empty date field; look at refused similar names by hand; password for closing | FM4-036, FM4-048, FM4-066 | LOW |
| 8 | Database value checks and cache rebuild; error 500 on lists; escape the search text; keep the last admin | FM4-057, FM4-065, FM4-063, FM4-068 | LOW |

## Long-term: decisions and architecture

| # | Work | Findings | Highest severity |
|---|---|---|---|
| 1 | Move from one process and one file to a server database with failover | FM4-061 | INFORMATIONAL |
| 2 | Reality check kept by the server | FM4-067 | INFORMATIONAL |
| 3 | Decide on showing returns, near misses, exclusion periods and who sees reported cases | FM4-059, FM4-064, FM4-060, FM4-058 | INFORMATIONAL |
| 4 | Tests that prove what they say; automatic test runs for each change | FM4-034 | LOW |

## Rules for the fixing work
- Test the whole class of a problem, not only the reported example. 28 of the 68 findings are earlier fixes that stopped at the example.
- For each fix, test what it could break. 7 findings were caused by a fix.
- Write down what was not fixed. 10 round 3 findings were left open without a note.

# Remediation verification, audit round 4 (Tech Lead)

Each earlier finding was checked against the present snapshot. `AUDIT_FIXES.md` was read as a list of claims. '(read)' means checked in the code and not run. Logs are in `logs/`.

## 1. Counts

| Status | Round 3 (92) | Round 1, open after round 3 | Round 2, open after round 3 |
|---|---|---|---|
| FIXED | 60 | 12 | 8 |
| PARTIALLY FIXED | 18 | 18 | 14 |
| NOT FIXED | 13 | 7 | 3 |
| REGRESSED | 1 | 0 | 0 |
| Total | 92 | 37 | 25 |

| Round 3 severity | FIXED | PARTIALLY FIXED | NOT FIXED | REGRESSED |
|---|---|---|---|---|
| HIGH | 7 | 5 | 1 | 0 |
| MEDIUM | 34 | 7 | 3 | 1 |
| LOW | 19 | 5 | 7 | 0 |
| INFORMATIONAL | 0 | 1 | 2 | 0 |

**Left open without being mentioned.** 10 round 3 findings are not fixed and the developer's list does not say so: FM3-014, FM3-024, FM3-035, FM3-061, FM3-062, FM3-068, FM3-071, FM3-075, FM3-080, FM3-081. The list ends with 'not done, needs others' and names only vendors, legal opinions and certification.

## 2. Round 3 findings

| Id | Severity | Title | Status | Evidence now | Open as |
|---|---|---|---|---|---|
| FM3-001 | HIGH | $99.99 package pays more than it costs | FIXED | $99.99 now gives 100 SC; 105 SC is refused. t8_fm3.log | - |
| FM3-002 | HIGH | Ledger forged without the key, accepted after a start | FIXED | Missing record: start refused. t8_fm3.log | - |
| FM3-003 | HIGH | Restore replays seen random numbers | FIXED | New seed at every start; restore signs out and cancels rounds. t8_fm3.log | FM4-050 (side effect) |
| FM3-004 | HIGH | Excluded or blocked players cannot redeem | FIXED | An excluded player redeemed and could not play. t8_fm3.log. Counsel must confirm. | - |
| FM3-005 | HIGH | New account bypasses exclusion and per-person limits | PARTIALLY FIXED | Same name in another order or with an initial is refused; other scripts and date spellings get through. t3_core.log | FM4-011, FM4-003, FM4-048 |
| FM3-006 | HIGH | Repeated valid logins stall the site | FIXED | 20 login clients: rounds 41 ms on average, 133 ms at most. t9_more.log | - |
| FM3-007 | HIGH | No refund, chargeback or webhook | PARTIALLY FIXED | Signed messages, refunds and disputes work; several cases are lost or cannot be settled. t3_core.log | FM4-007, FM4-008, FM4-012, FM4-013, FM4-019, FM4-043, FM4-044 |
| FM3-008 | HIGH | Paytable unchanged when the return is lowered | FIXED | The page's pay table follows the setting. t8_fm3.log | - |
| FM3-009 | HIGH | State is self-declared | PARTIALLY FIXED | A state header is supported and checked everywhere, but not required at start; vendor missing. t8_fm3.log | FM4-009, FM4-062 |
| FM3-010 | HIGH | AML rules inert in sweepstakes mode | PARTIALLY FIXED | Velocity, total and declined-card rules open cases; low play can be split, the nightly case opens once. t8_fm3.log | FM4-005, FM4-010 |
| FM3-011 | HIGH | PSP, KYC, sanctions and geo are mocks (launch condition) | NOT FIXED | Integration needed. Start refused without acknowledgement. t10_fm3b.log | FM4-062 |
| FM3-012 | HIGH | Oversized game options fill the disk | FIXED | Unknown options refused; 900 kB gives 413. t8_fm3.log | - |
| FM3-013 | HIGH | Card purchases can be cashed out at once: no waiting period and no return to the paying card | PARTIALLY FIXED | 14 days' wait and return to card work. t8b_fm3.log | FM4-013, FM4-042 |
| FM3-014 | MEDIUM | Play-through can be pre-paid | NOT FIXED | Coins of a second package redeemable without play. t3_core.log. Not in the developer's list. | FM4-004 |
| FM3-015 | MEDIUM | Audit log erased and re-chained | FIXED | Missing record: start refused. t8_fm3.log | - |
| FM3-016 | MEDIUM | Payout grace period measured from the request | FIXED | Resolver answers 'too_recent' right after the payout attempt. t8_fm3.log | - |
| FM3-017 | MEDIUM | Compliance notes returned to the player | FIXED | The player's data no longer shows the reason. t8_fm3.log | - |
| FM3-018 | MEDIUM | Prod starts with a placeholder free-entry address | FIXED | The store stays closed with the placeholder address when free entry is required. t8_fm3.log | - |
| FM3-019 | MEDIUM | 'approved' payout stranded by a crash | FIXED | An 'approved' row is listed and can be resolved. t8_fm3.log | - |
| FM3-020 | MEDIUM | Mismatched idempotency keys accepted | FIXED | All four mismatches refused. t8_fm3.log | - |
| FM3-021 | MEDIUM | Redemption fee read at payout | FIXED | 5,000 paid of 5,000 after the fee changed. t8_fm3.log | - |
| FM3-022 | MEDIUM | Rejecting one withdrawal clears another's AML case | FIXED | The other withdrawal stays blocked. t8_fm3.log | FM4-006 (another route) |
| FM3-023 | MEDIUM | 'Reported' case releases funds; one person can do both steps | PARTIALLY FIXED | 'Reported' now blocks and needs another person to release, but up to 1,000.00 can still be paid past it. t3_core.log | FM4-016 |
| FM3-024 | MEDIUM | Excluded player can double | NOT FIXED | An excluded player still doubled: 100 became 200. t8_fm3.log. Not in the developer's list. | FM4-037 |
| FM3-025 | MEDIUM | Winning open rounds forfeited after 24 h | FIXED | A round left at 1.61x paid 161. t8_fm3.log | - |
| FM3-026 | MEDIUM | Staff and proxy login lock-outs | FIXED | Asking for a code is no failure; other staff are not locked out. t8_fm3.log | FM4-039 (log) |
| FM3-027 | MEDIUM | Free-entry approvals uncapped, one person | FIXED | After 50 cards a second admin is needed; a note is required. t8_fm3.log | - |
| FM3-028 | MEDIUM | VIP grants escape the ceiling; bad settings accepted | FIXED | Ceilings and validation work. t8_fm3.log | - |
| FM3-029 | MEDIUM | Pipeline stops before the regulator report | REGRESSED | A payment difference no longer stops the pipeline, but a jackpot round now does, at the same place. t1_etl.log, t6_pipe.log | FM4-001, FM4-030 |
| FM3-030 | MEDIUM | Event ids reused after a restore | FIXED | Random event ids. t8_fm3.log | FM4-002 (event files after a restore) |
| FM3-031 | MEDIUM | Back office blind in sweepstakes mode | FIXED | Alert for waiting prizes run; per-coin figures and screens read. t8_fm3.log | - |
| FM3-032 | MEDIUM | Rewards, free entry and sign-up skip geo | FIXED | Blocked country and state refused for sign-up, play, shop, wheel and free entry when the headers are set. t8_fm3.log | FM4-009 |
| FM3-033 | MEDIUM | Mail-in codes expire on review date | FIXED | Arrival date decides. t8_fm3.log | - |
| FM3-034 | MEDIUM | Staff tools can fork the audit chain | FIXED | Two writers, 200 entries: log sound. t8_fm3.log | - |
| FM3-035 | MEDIUM | Cash payouts automatic with no ceiling | NOT FIXED | 300,000.00 paid at once. t8_fm3.log. Not in the developer's list. | FM4-020 |
| FM3-036 | MEDIUM | Win cap undisclosed; takes jackpot money | PARTIALLY FIXED | Pool is in the ledger and an edit is noticed; the limit is published but amounts and returns are still wrong at high stakes. t8_fm3.log | FM4-001, FM4-017, FM4-015, FM4-051 |
| FM3-037 | MEDIUM | RG, tax, privacy and recovery functions missing | PARTIALLY FIXED | Loss limit, export, closing and tax list exist; reality check, deletion and password recovery do not hold or do not exist. t10_fm3b.log | FM4-032, FM4-018, FM4-038, FM4-067 |
| FM3-038 | MEDIUM | Integrity scans block play | FIXED | Scans run outside the lock (read). | - |
| FM3-039 | MEDIUM | Dates and jurisdiction unsigned; approvals rewritable | FIXED | A changed date breaks the chain check. t8_fm3.log | - |
| FM3-040 | MEDIUM | Nobody can open an AML case | FIXED | Staff can open a case. t8_fm3.log | - |
| FM3-041 | MEDIUM | Free-entry queue hides newer codes after 200 | FIXED | Paging and search exist (read). | FM4-065 |
| FM3-042 | MEDIUM | Tiny redemptions hide later requests by other players | FIXED | Minimum 10 SC and 5 open requests. v3/t14_remed.log | FM4-025 (side effect) |
| FM3-043 | MEDIUM | No payout destination exists | FIXED | Own-name payout account required; a different one is refused. t8b_fm3.log | - |
| FM3-044 | MEDIUM | Unconfirmed purchase shown as approved | FIXED | The retry answers 202, not 'approved'. t8_fm3.log | - |
| FM3-045 | MEDIUM | Regulator report overstates active players | FIXED | Players counted once per day (read; the agents' runs agree). | - |
| FM3-046 | MEDIUM | Sign-up bonus farming | PARTIALLY FIXED | Same person refused; other scripts and invented names pass. t8_fm3.log | FM4-003 |
| FM3-047 | MEDIUM | Wrong ledger key accepted at start | FIXED | Wrong key: start refused. t8_fm3.log | - |
| FM3-048 | MEDIUM | Rollback with old signed heads undetected | PARTIALLY FIXED | A plain old copy is refused; two routes remain. t2_restore.log, t4_low.log | FM4-014, FM4-052 |
| FM3-049 | MEDIUM | Double-click credits twice | FIXED | The button keeps its key until an answer comes (read). | - |
| FM3-050 | MEDIUM | RG markers mix coins; limit hits unseen | FIXED | Gold Coins left out; a refused purchase leaves an event. t8_fm3.log | FM4-031 |
| FM3-051 | MEDIUM | Open round blocks seed rotation | PARTIALLY FIXED | An open round still blocks a manual rotation for up to a day; every restart rotates. t8_fm3.log | - |
| FM3-052 | MEDIUM | Deleted newest rows forgotten after a write | PARTIALLY FIXED | The original attack is caught. With old signed heads it is not. t8_fm3.log, t4_low.log | FM4-014 |
| FM3-053 | MEDIUM | A full disk damages an event file for good and stops all reporting afterwards | FIXED | The half line is removed at the next write. t8_fm3.log | - |
| FM3-054 | MEDIUM | Gaming tax is worked out per game with losses ignored, so it does not match the reported revenue | FIXED | Tax on the day's total (read). Carry-forward of losses: tax adviser. | - |
| FM3-055 | MEDIUM | The read-only staff role can recover hidden player names and read suspension notes and free-entry codes | FIXED | Viewer search finds no name and shows no reason. t8_fm3.log | FM4-058 |
| FM3-056 | MEDIUM | Anyone can slow the site with the public configuration page | FIXED | Cached answer outside the lock (read; no load test by me). | - |
| FM3-057 | MEDIUM | The only purchase limit can be raised by the player to any amount after 24 hours | FIXED | A limit of 1,000,000.00 is refused. t8_fm3.log | - |
| FM3-058 | MEDIUM | A '#' in the folder name makes backups empty while they report success, and breaks monitoring | FIXED | Backup from a folder with '#' holds its rows. t8_fm3.log | - |
| FM3-059 | LOW | Broken audit chain raises no alert | FIXED | Alert audit_chain appears. t8_fm3.log | FM4-021 |
| FM3-060 | LOW | Only 9 of 73 games have a two-sided check | FIXED | 48 games have an exact figure, others a simulated one (read). t10_fm3b.log | - |
| FM3-061 | LOW | Malformed Unicode gives 500 | NOT FIXED | Still error 500 at sign-in and sign-up. t10_fm3b.log. Not in the developer's list. | FM4-056 |
| FM3-062 | LOW | Empty name and year-1 birth dates accepted | NOT FIXED | Empty name and year 1 still accepted; a refused person still gets coins. t10_fm3b.log. Not in the developer's list. | FM4-056 |
| FM3-063 | LOW | Double offered, then refused | FIXED | Only hit and stand offered at the maximum stake. t8b_fm3.log | - |
| FM3-064 | LOW | Round actions not idempotent; page sends no key | FIXED | The same move twice gives the same answer. t8_fm3.log | - |
| FM3-065 | LOW | Stated returns wrong for some games | FIXED | returns.py holds exact or simulated figures (read; agents re-ran the exact ones). | - |
| FM3-066 | LOW | Page text contradicts the server | FIXED | All four texts corrected (read). | - |
| FM3-067 | LOW | Docs and test tools drifted | PARTIALLY FIXED | Password fixed; the end-to-end check still promises more than it tests (agents' runs). | FM4-034 |
| FM3-068 | LOW | Search text unescaped (self-inflicted only) | NOT FIXED | The same line, still unescaped (read). Not in the developer's list. | FM4-063 |
| FM3-069 | LOW | Stale approvals; suspended player credited | FIXED | Suspended player and 73-hour-old request refused. t8_fm3.log | - |
| FM3-070 | LOW | Double-click sends two deposits or withdrawals | FIXED | Buttons lock and keep their key (read). | - |
| FM3-071 | LOW | Payout reported on the request date | NOT FIXED | The report still uses the request date (read). Not in the developer's list. | FM4-020 |
| FM3-072 | LOW | Partial settings change resets other fields | FIXED | Other fields are kept. t8_fm3.log | - |
| FM3-073 | LOW | Prod starts with two-person control off or one admin | FIXED | Both refused at start. t8_fm3.log | - |
| FM3-074 | LOW | AML case lost in a crash | PARTIALLY FIXED | Large single payments are inside the money transaction; the total and velocity rules are not (read). | FM4-041 |
| FM3-075 | LOW | False tamper alarm after an upgrade | NOT FIXED | Two sound accounts still reported as broken. t8_fm3.log. Not in the developer's list. | FM4-057 |
| FM3-076 | LOW | GC balance labelled SC | FIXED | The balance is shown under the coin of the round (read). | - |
| FM3-077 | LOW | Operational security gaps (part a: MEDIUM) | PARTIALLY FIXED | The proxy warning exists; failed sign-ins are not logged and /healthz is green with a closed database. t8_fm3.log | FM4-039 |
| FM3-078 | LOW | Recorded return differs from actual | FIXED | The setting is the return. t8_fm3.log | FM4-033 (upgrade) |
| FM3-079 | LOW | No constraints or tamper evidence on other tables | PARTIALLY FIXED | The jackpot pool is now in the ledger; other tables accept nonsense. t8_fm3.log | FM4-057, FM4-014 |
| FM3-080 | LOW | Staff action and audit row saved separately | NOT FIXED | Prize paid with no staff-log row. t8_fm3.log. Not in the developer's list. | FM4-055 |
| FM3-081 | LOW | Cash model live for old accounts in sweepstakes-only prod | NOT FIXED | An old cash account still deposits and plays. t8_fm3.log. Not in the developer's list. | FM4-020 |
| FM3-082 | LOW | Stale approval overwrites a newer setting | FIXED | Answer 'outdated'. t8_fm3.log | - |
| FM3-083 | LOW | A slow alert service freezes the game while staff look at the health page | FIXED | Alerts are sent by the monitor thread (read). | - |
| FM3-084 | LOW | Support staff can lift a fraud suspension alone and without a reason | FIXED | Support refused. t8_fm3.log | - |
| FM3-085 | LOW | Windows launchers have untested weak points | PARTIALLY FIXED | Line endings, install check and reset improved (read); never run on Windows. | FM4-053, FM4-054 |
| FM3-086 | LOW | Raising the play-through multiplier applies to coins already cleared | FIXED | The requirement stayed at 10,000. t8_fm3.log | - |
| FM3-087 | LOW | No alert when redemptions wait | FIXED | Alert redemptions_waiting. t8_fm3.log | - |
| FM3-088 | LOW | A winning 98% dice bet pays back less than the stake | FIXED | 98 refused, 96 accepted. t8_fm3.log | - |
| FM3-089 | LOW | Requests by staff who have left can still be approved | FIXED | The request lapses with its author. t8_fm3.log | - |
| FM3-090 | INFORMATIONAL | Grand jackpot share depends on stake | NOT FIXED | Design choice; the display is wrong below 10.00. ui.log | FM4-051 |
| FM3-091 | INFORMATIONAL | Play replies expose the hidden return setting | NOT FIXED | Decision for the owner. | FM4-059 |
| FM3-092 | INFORMATIONAL | Jackpot gives players an edge above a pool of about 10,318 | PARTIALLY FIXED | Design unchanged; an alert now shows when the pool favours players. t8_fm3.log | - |

## 3. Round 1 findings that round 3 did not record as fixed

The status follows from the round 3 checks above, from my other runs, or from reading.

| Id | Title | Round 3 | Now | Reason | Open as |
|---|---|---|---|---|---|
| FM-005 | Two-person approval bypassed: a single admin can mint Sweeps Coins through unguarded sweeps settings | PARTIALLY FIXED | FIXED | Settings, VIP grants and values have ceilings and a second admin. | - |
| FM-006 | Finance segregation-of-duties gap: sub-threshold credits unlimited in number; the same user can mint credit an | PARTIALLY FIXED | PARTIALLY FIXED | Free entries are limited; staff debits are not. | FM4-022 |
| FM-007 | AML hold control defeated: one approval clears ALL open cases; a rejection 'escalates' (closes) cases so they  | PARTIALLY FIXED | PARTIALLY FIXED | Approval no longer closes cases; one admin can still pay past one. | FM4-006, FM4-016 |
| FM-009 | Payouts can get stuck in 'paying' / pending with no recovery path (PSP failure or crash between steps) | PARTIALLY FIXED | FIXED | All stuck states are listed and can be resolved. | - |
| FM-010 | Production integrations absent: PSP, KYC, sanctions, geolocation are mocks; no RNG certification (READINESS GA | NOT FIXED | NOT FIXED | Integration and certification needed. | FM4-062 |
| FM-011 | No refund / chargeback / auth-capture / webhook handling (READINESS GATE) | NOT FIXED | PARTIALLY FIXED | Built; several cases are lost. | FM4-007, FM4-012, FM4-008 |
| FM-012 | Player location and US state are self-declared; geo = country header only (READINESS GATE) | NOT FIXED | PARTIALLY FIXED | Headers for country and state; no vendor. | FM4-009 |
| FM-013 | Redemption payout has no destination/ownership binding; UI claims a 'verified payout account' | NOT FIXED | FIXED | Payout account in the player's own name. | FM4-013 |
| FM-014 | Purchase -> 1x play -> cash-out loop with no automated AML/velocity/chargeback hold | NOT FIXED | PARTIALLY FIXED | 14 days' wait, return to card and velocity rules. | FM4-004, FM4-005 |
| FM-016 | PSP reconciliation is circular, warning-only and misses duplicate payouts | PARTIALLY FIXED | PARTIALLY FIXED | New break types; the report can say 'reconciled' wrongly. | FM4-030 |
| FM-017 | Ledger tamper-evidence is weaker than claimed: unkeyed recomputable hash chain, no DB-level immutability, tran | PARTIALLY FIXED | PARTIALLY FIXED | Tail deletion with old signed heads remains. | FM4-014 |
| FM-018 | Idempotency weaknesses: payload not bound to key; no key on /api/play; global keys on staff credits | PARTIALLY FIXED | FIXED | A key stands for one exact request. | - |
| FM-020 | No bank/clearing reconciliation; SC liability not recognised in the accounting model; no player-fund safeguard | NOT FIXED | NOT FIXED | Accounting decision needed. | - |
| FM-022 | No max-win/bankroll controls; progressive jackpot pool not ledgered; house account can go negative | PARTIALLY FIXED | PARTIALLY FIXED | Limit and ledgered pool work; the reports were not adapted. | FM4-001, FM4-015 |
| FM-024 | Operator-adjustable, undisclosed RTP combined with a 'Provably fair' banner; no certification | NOT FIXED | NOT FIXED | Decision and certification needed. | FM4-059 |
| FM-026 | Open multi-step rounds never expire; they block seed rotation and hold player funds | PARTIALLY FIXED | PARTIALLY FIXED | Winning rounds are paid; an open round still delays rotation. | FM3-051 |
| FM-027 | Test suite coexists with critical defects: accepts 117% RTP, no concurrency / cross-account RNG tests | PARTIALLY FIXED | PARTIALLY FIXED | Many tests added; none runs a jackpot round through the pipeline. | FM4-034, FM4-001 |
| FM-028 | Monitoring blind spots: RTP monitor covers 6 of ~73 games; no house-negative, issuance-velocity or round<->led | PARTIALLY FIXED | FIXED | All games are covered. | FM4-021 |
| FM-029 | ETL: circular cross-checks, unauthenticated event files, SC mixed with USD in regulatory totals | PARTIALLY FIXED | PARTIALLY FIXED | Coins and money are separated; event files are unsigned. | FM4-002 |
| FM-030 | AML ETL feature wager_to_deposit_ratio sums stakes across all currencies including GC | REGRESSED | FIXED | Sweepstakes players have their own rules; the false flag for every redeemer is gone (read). | FM4-005 |
| FM-031 | In-memory rate limits; leftmost X-Forwarded-For trusted; username-keyed lockout enables targeted DoS; shared l | PARTIALLY FIXED | FIXED | Lock-outs of others are gone. | FM4-046 |
| FM-032 | Authentication weaknesses: no MFA, 8-char password minimum, PBKDF2-200k, long sessions, username enumeration ( | PARTIALLY FIXED | PARTIALLY FIXED | Logins no longer stall the game; there is no password recovery. | - |
| FM-033 | Viewer role can read PII (name, DOB, full ledger); PII stored in plaintext | PARTIALLY FIXED | FIXED | Viewers see no names; support does by role. | FM4-035 |
| FM-035 | Deployment/DR/migrations/supply chain: SQLite single writer, unpinned dependencies, no CI, no lockfile, ad-hoc | PARTIALLY FIXED | PARTIALLY FIXED | Lock file unused by the launchers; no CI found in the snapshot. | FM4-054 |
| FM-036 | Bonus farming / multi-accounting: no identity uniqueness, mock KYC | NOT FIXED | PARTIALLY FIXED | One-person check exists. | FM4-011, FM4-003 |
| FM-037 | Self-excluded / suspended / region-blocked players cannot redeem their own Sweeps Coins (cash path allows with | NOT FIXED | FIXED | Prizes can be collected. | - |
| FM-038 | Thin responsible-gaming tooling (limits, reality checks, loss limits, cool-offs) | NOT FIXED | PARTIALLY FIXED | Loss limit and maximum exist; the reality check does not stop play. | FM4-018, FM4-067 |
| FM-039 | AMOE (free-entry) lacks evidence and independent control | PARTIALLY FIXED | FIXED | Note, arrival date, limits and address check exist. | FM4-026 |
| FM-042 | Package economics: SC per dollar >1 on large packages (p4999: 51 SC/$49.99; p9999: 105 SC/$99.99) gives a stru | NOT FIXED | FIXED | 100 SC for $99.99. | - |
| FM-043 | No player password change, reset, recovery, or session revocation | PARTIALLY FIXED | NOT FIXED | Change works; recovery still missing. Launch condition. | FM4-062 |
| FM-044 | Sweepstakes structure items: SC ~ price, AMOE, age floor, state list, rules text (COUNSEL) | NOT FIXED | NOT FIXED | Counsel. | - |
| FM-046 | Compliance side effects and events published outside the money transaction; register() publishes before enroll | PARTIALLY FIXED | PARTIALLY FIXED | Part of the rules still runs after the commit. | FM4-041 |
| FM-047 | Player name rendered unescaped (self-XSS); no CSP; session token in localStorage | PARTIALLY FIXED | PARTIALLY FIXED | Search text unescaped; inline script allowed. | FM4-063 |
| FM-048 | Unhandled 500s on malformed inputs (level:abc; 2^70 deposit-limit) | PARTIALLY FIXED | PARTIALLY FIXED | Broken Unicode still gives 500. | FM4-056 |
| FM-049 | PCI-scope claim (SAQ-A) vs mock checkout collecting PAN/expiry/CVC in the operator's DOM | NOT FIXED | NOT FIXED | Integration needed. | FM4-062 |
| FM-052 | No request-body size limit (5 MB accepted) | PARTIALLY FIXED | FIXED | 16 kB limit on play. | - |
| FM-054 | Withdrawal wagering requirement is 1x on gross bets (design choice) | NOT FIXED | NOT FIXED | Design choice. | FM4-004 |

## 4. Round 2 findings that round 3 did not record as fixed

The status follows from the round 3 checks above, from my other runs, or from reading.

| Id | Title | Round 3 | Now | Reason | Open as |
|---|---|---|---|---|---|
| FM2-003 | No chargeback / refund / reversal / clawback and no PSP webhook handling (mock-by-design / absent integration) | NOT FIXED | PARTIALLY FIXED | Built, with gaps. | FM4-007, FM4-008 |
| FM2-004 | Age, identity, US state and location are self-declared or mocked; reward and AMOE claims bypass request geoloc | NOT FIXED | PARTIALLY FIXED | Checked wherever a header is set; vendors missing. | FM4-009, FM4-062 |
| FM2-005 | Ledger tamper-evidence can be downgraded: hv=0 rows are accepted without the key, cached balances and emptied  | PARTIALLY FIXED | FIXED | Missing record or key: start refused. | FM4-014 (another route) |
| FM2-006 | ledger.key lifecycle: stored beside the DB, silently regenerated if missing, doubles as the server-seed root,  | PARTIALLY FIXED | FIXED | Wrong key refused; backups are compared with the source. | - |
| FM2-008 | Two-person approval shows the approver only a one-line summary: the proposed value of a sweepstakes setting is | PARTIALLY FIXED | FIXED | Outdated approvals refused, fields kept. | - |
| FM2-009 | An unconfirmed coin purchase stays 'pending' forever (customer may be charged with no coins); stuck purchases  | PARTIALLY FIXED | FIXED | Shown as unconfirmed. | - |
| FM2-010 | Stuck-payment resolver treats 'PSP has no record' as 'not paid' and returns the funds, with no age/in-flight g | PARTIALLY FIXED | FIXED | Wait counts from the payout attempt. | - |
| FM2-013 | Staff audit log is an unkeyed SHA-256 chain with no append-only protection; tail deletion is undetectable; app | PARTIALLY FIXED | PARTIALLY FIXED | Tail deletion remains. | FM4-014 |
| FM2-014 | No identity de-duplication: unlimited free accounts farm signup/AMOE/reward coins; locked bonus is convertible | NOT FIXED | PARTIALLY FIXED | One-person check exists. | FM4-003 |
| FM2-015 | Package economics: p4999 / p9999 carry 51 / 105 SC, redeemable at about $1 each after a single 1x bet | NOT FIXED | FIXED | Package corrected. | - |
| FM2-019 | No per-player outcome/win-rate anomaly monitoring; ETL AML features cover cash only, so sweepstakes (SC) playe | PARTIALLY FIXED | PARTIALLY FIXED | Sweepstakes rules exist. | FM4-005, FM4-010 |
| FM2-020 | Back-office staff: password-only login (no MFA), tokens in browser storage, CSP allows 'unsafe-inline' script | PARTIALLY FIXED | PARTIALLY FIXED | Second factor on in the trial too; inline script and browser storage remain. | FM4-063 |
| FM2-022 | Idempotent replay at the service level returns the first record without comparing the request; /api/play has n | PARTIALLY FIXED | FIXED | Compared in full. | - |
| FM2-023 | Admin credit tooling: credit-only (no debit/reversal), credits to suspended players, omitted idempotency key g | PARTIALLY FIXED | PARTIALLY FIXED | Debit exists; not limited in total. | FM4-022, FM4-019 |
| FM2-024 | Progressive jackpot pool is an off-ledger counter (and pool is reduced by uncapped win); public pool makes the | NOT FIXED | PARTIALLY FIXED | In the ledger now; the reports stop on it. | FM4-001 |
| FM2-025 | GET /api/me can mint a referral reward (side effect on a read); streak update outside the claim transaction | PARTIALLY FIXED | FIXED | The streak is saved in the same transaction as the reward (read). | - |
| FM2-026 | Small gaps: redemption fee difference not booked, AML case closed outside the money transaction, /api/open-rou | PARTIALLY FIXED | PARTIALLY FIXED | Fee fixed; part of the case rules after the commit. | FM4-041 |
| FM2-027 | Cash-model withdrawal controls are thin (no destination binding, no limits, lifetime wagering test, auto-pay w | NOT FIXED | PARTIALLY FIXED | Payout account exists; no ceiling. | FM4-020, FM4-023 |
| FM2-028 | Scale and deployment traps: global lock, inline ETL, in-process limiters (memory keys never expire; behind a p | PARTIALLY FIXED | PARTIALLY FIXED | Scans and hashing left the lock; one process remains. | FM4-061 |
| FM2-030 | Bespoke slot engines (hold & spin, bingo, abyss, dragon-throne) have no exact-RTP tests; loose bands remain | NOT FIXED | PARTIALLY FIXED | Figures from simulation; two-sided check for games of chance. | - |
| FM2-031 | Sanctions screen is an exact lowercase match against a 2-name mock list (whitespace/diacritic bypass) | PARTIALLY FIXED | PARTIALLY FIXED | Still a mock list; non-Latin entries fail. | FM4-003 |
| FM2-033 | A self-excluded or newly blocked player cannot finish an open multi-step round; the stake is forfeited after t | REGRESSED | PARTIALLY FIXED | Finishing works; adding stake is still possible. | FM4-037 |
| FM2-034 | Trial balance sums all currencies; no account-type model | NOT FIXED | NOT FIXED | Informational; trial_balance still adds all currencies (read). | - |
| FM2-035 | silver_payments ordering by event_ts desc, status_rank may reorder equal-rank statuses | NOT FIXED | NOT FIXED | Informational; ordering unchanged (read). | - |
| FM2-036 | Regulatory report counts SC as money per jurisdiction | NOT FIXED | NOT FIXED | Counsel. | - |

## 5. Where the round 4 findings come from

| Class | Count | Ids |
|---|---|---|
| (a) incomplete fix | 28 | FM4-003, FM4-005, FM4-006, FM4-007, FM4-008, FM4-010, FM4-011, FM4-012, FM4-013, FM4-014, FM4-015, FM4-016, FM4-017, FM4-018, FM4-019, FM4-022, FM4-023, FM4-030, FM4-032, FM4-034, FM4-038, FM4-041, FM4-042, FM4-043, FM4-044, FM4-052, FM4-054, FM4-067 |
| (b) caused by a fix | 7 | FM4-001, FM4-024, FM4-025, FM4-033, FM4-045, FM4-048, FM4-050 |
| (c) old, not seen before | 20 | FM4-002, FM4-021, FM4-026, FM4-027, FM4-028, FM4-029, FM4-031, FM4-035, FM4-036, FM4-040, FM4-046, FM4-047, FM4-049, FM4-053, FM4-058, FM4-060, FM4-064, FM4-065, FM4-066, FM4-068 |
| (d) known and left open | 13 | FM4-004, FM4-009, FM4-020, FM4-037, FM4-039, FM4-051, FM4-055, FM4-056, FM4-057, FM4-059, FM4-061, FM4-062, FM4-063 |

This is my judgement. Some findings fit two classes; I chose the main one.


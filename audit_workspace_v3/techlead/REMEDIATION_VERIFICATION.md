# Remediation verification, audit 3 (Tech Lead)

I checked every earlier finding against the current snapshot. `AUDIT_FIXES.md` was read as a list of claims, not as evidence. 'Read' means checked in the code but not run. Main logs: `t14_remed.log`, `t13_sample.log`, `t8_race.log`, `t3_ledger.log`.

## 1. Counts

| Status | Round 1 (58) | Round 2 (37) | Total (95) |
|---|---|---|---|
| FIXED | 19 | 11 | 30 |
| PARTIALLY FIXED | 22 | 14 | 36 |
| NOT FIXED | 14 | 10 | 24 |
| REGRESSED | 1 | 1 | 2 |
| NOT APPLICABLE | 2 | 1 | 3 |

- **NOT APPLICABLE** is used for three old entries that were praise, observations or withdrawn.
- **NOT FIXED** covers items that need a decision, a vendor or counsel, and a few low items never worked on.
- **REGRESSED** means the fix solved the first problem but created a new one in the same control.

## 2. Round 1 findings

| Id | Title | Status | Evidence now | Open as |
|---|---|---|---|---|
| FM-001 | Identical outcomes across accounts: nonce is per-player, server seed global, client_seed defaults to 'demo' (UI never se | FIXED | Two accounts got the same roulette number 7 times in 300 (chance: 8). t14_remed.log | - |
| FM-002 | Fruit Fiesta 100 pays ~115% RTP at default settings; unmonitored; test band accepts 70-130% | FIXED | Exact-return tests for the 47 line slots passed in my run (existing_suite.log). | - |
| FM-003 | Stored XSS: player-chosen username executes JavaScript in the staff back office (privilege escalation player -> staff) | FIXED | Script-like username refused (422); all back-office inputs escaped (read). | - |
| FM-004 | One unauthenticated half-open POST freezes the whole platform (global asyncio lock held while the request body is read) | FIXED | With a half-open request pending, another request took 0.08 s. | - |
| FM-005 | Two-person approval bypassed: a single admin can mint Sweeps Coins through unguarded sweeps settings | PARTIALLY FIXED | Every setting needs a second admin; VIP rewards are outside the ceiling and malformed values are accepted. | FM3-028, FM3-072 |
| FM-006 | Finance segregation-of-duties gap: sub-threshold credits unlimited in number; the same user can mint credit and approve  | PARTIALLY FIXED | Credit cap and 'funder cannot release' work; free entries have no cap. | FM3-027 |
| FM-007 | AML hold control defeated: one approval clears ALL open cases; a rejection 'escalates' (closes) cases so they stop block | PARTIALLY FIXED | Approval no longer closes cases; rejecting one withdrawal still releases another, and 'reported' releases funds. | FM3-022, FM3-023 |
| FM-008 | Self-exclusion can be shortened or cancelled immediately by the excluded player | FIXED | A shorter exclusion does not replace a longer one. The same person can still re-register (FM-036). | FM3-005 |
| FM-009 | Payouts can get stuck in 'paying' / pending with no recovery path (PSP failure or crash between steps) | PARTIALLY FIXED | Resolver works for 'paying' and 'pending'; 'approved' rows are stranded and there is no screen. | FM3-019, FM3-031 |
| FM-010 | Production integrations absent: PSP, KYC, sanctions, geolocation are mocks; no RNG certification (READINESS GATE) | NOT FIXED | Integration needed. Mocks must be acknowledged at start-up. | FM3-011 |
| FM-011 | No refund / chargeback / auth-capture / webhook handling (READINESS GATE) | NOT FIXED | Integration needed. No route exists. | FM3-007 |
| FM-012 | Player location and US state are self-declared; geo = country header only (READINESS GATE) | NOT FIXED | Integration needed. | FM3-009 |
| FM-013 | Redemption payout has no destination/ownership binding; UI claims a 'verified payout account' | NOT FIXED | Integration needed; no decision recorded by the developer. | FM3-043 |
| FM-014 | Purchase -> 1x play -> cash-out loop with no automated AML/velocity/chargeback hold | NOT FIXED | No decision recorded by the developer. Same-day cash-out executed. | FM3-013, FM3-010, FM3-040 |
| FM-015 | Non-CAS payout approval: double PSP payout possible beyond a single process; deposit/redemption limit races | FIXED | 4 processes racing on 60 withdrawals and 60 redemptions: 60 payouts each, none doubled. t8_race.log | - |
| FM-016 | PSP reconciliation is circular, warning-only and misses duplicate payouts | PARTIALLY FIXED | New break types work; one break now blocks the regulator report. | FM3-029 |
| FM-017 | Ledger tamper-evidence is weaker than claimed: unkeyed recomputable hash chain, no DB-level immutability, transaction me | PARTIALLY FIXED | Triggers, keyed chain and signed heads exist; four ways round them were executed. | FM3-002, FM3-039, FM3-048, FM3-052 |
| FM-018 | Idempotency weaknesses: payload not bound to key; no key on /api/play; global keys on staff credits | PARTIALLY FIXED | The ledger compares requests; services above it do not. | FM3-020, FM3-064 |
| FM-019 | Failed payment attempts are deleted; PSP-success/ledger-failure leaves 'pending' with no audit trail | FIXED | Declined attempts are kept; a charged but unconfirmed purchase can be resolved. | - |
| FM-020 | No bank/clearing reconciliation; SC liability not recognised in the accounting model; no player-fund safeguarding model | NOT FIXED | Decision needed (accounting). | - |
| FM-021 | gold.player_balances pivots only cash/pending_withdrawal - SC/GC liabilities invisible to reporting | FIXED | The balance table covers all coin accounts (read). | - |
| FM-022 | No max-win/bankroll controls; progressive jackpot pool not ledgered; house account can go negative | PARTIALLY FIXED | Win cap works but is undisclosed; the jackpot pool is still outside the ledger. | FM3-036 |
| FM-023 | RNG server seed stored in plaintext in the database; single global seed predicts all outcomes to anyone who can read the | FIXED | Only a salt is stored (enc1:). | - |
| FM-024 | Operator-adjustable, undisclosed RTP combined with a 'Provably fair' banner; no certification | NOT FIXED | Decision needed. | FM3-008, FM3-091 |
| FM-025 | Small-stake rounding: effective RTP below stated; a 'win' can pay 0; no minimum stake | FIXED | A stake of 0.99 is refused. | - |
| FM-026 | Open multi-step rounds never expire; they block seed rotation and hold player funds | PARTIALLY FIXED | Rounds now expire, but a winning round pays 0 and an open one still blocks rotation for a day. | FM3-025, FM3-051 |
| FM-027 | Test suite coexists with critical defects: accepts 117% RTP, no concurrency / cross-account RNG tests | PARTIALLY FIXED | Many tests added; the bespoke slots and table games have no exact test. | FM3-065, FM3-078 |
| FM-028 | Monitoring blind spots: RTP monitor covers 6 of ~73 games; no house-negative, issuance-velocity or round<->ledger alerts | PARTIALLY FIXED | A one-sided alert covers all games; 9 of 73 have a two-sided one. | FM3-059, FM3-060, FM3-087 |
| FM-029 | ETL: circular cross-checks, unauthenticated event files, SC mixed with USD in regulatory totals | PARTIALLY FIXED | Provider checks improved; event files are unsigned. | FM3-050 |
| FM-030 | AML ETL feature wager_to_deposit_ratio sums stakes across all currencies including GC | REGRESSED | Coin stakes were removed from the ratio, so every sweepstakes player who redeems now shows 'wagered 0' and is flagged. | FM3-010 |
| FM-031 | In-memory rate limits; leftmost X-Forwarded-For trusted; username-keyed lockout enables targeted DoS; shared limiter sta | PARTIALLY FIXED | Forged proxy entries no longer work; shared-address lock-out remains. | FM3-026 |
| FM-032 | Authentication weaknesses: no MFA, 8-char password minimum, PBKDF2-200k, long sessions, username enumeration (signup, ti | PARTIALLY FIXED | Stronger hashes and staff codes; the stronger hash under the global lock makes the login attack worse. | FM3-006 |
| FM-033 | Viewer role can read PII (name, DOB, full ledger); PII stored in plaintext | PARTIALLY FIXED | Names are masked on screen but can be recovered by search; notes are not masked. | FM3-055 |
| FM-034 | Insecure defaults and destructive tooling: CASINO_ENV defaults to dev; make demo/reset.bat wipe the default data folder | FIXED | Unset means production; any other word is refused. | - |
| FM-035 | Deployment/DR/migrations/supply chain: SQLite single writer, unpinned dependencies, no CI, no lockfile, ad-hoc ALTER mig | PARTIALLY FIXED | Lock file added but the launchers do not use it; no CI or migrations. | FM3-066 |
| FM-036 | Bonus farming / multi-accounting: no identity uniqueness, mock KYC | NOT FIXED | Needs identity checks; not even a name and birth-date check exists. | FM3-005, FM3-046 |
| FM-037 | Self-excluded / suspended / region-blocked players cannot redeem their own Sweeps Coins (cash path allows withdrawal) | NOT FIXED | Decision by the developer. | FM3-004 |
| FM-038 | Thin responsible-gaming tooling (limits, reality checks, loss limits, cool-offs) | NOT FIXED | Decision by the developer. | FM3-037, FM3-057 |
| FM-039 | AMOE (free-entry) lacks evidence and independent control | PARTIALLY FIXED | Separation of duties added; the address, evidence and expiry are not solved. | FM3-018, FM3-033, FM3-041 |
| FM-040 | Approving a held withdrawal/redemption does not re-check suspension | FIXED | Approving a suspended player's redemption is refused. | - |
| FM-041 | Withdrawal hold reason not persisted; reviewer queue omits suspension/AML status | FIXED | Hold reason is stored and shown (read). | - |
| FM-042 | Package economics: SC per dollar >1 on large packages (p4999: 51 SC/$49.99; p9999: 105 SC/$99.99) gives a structurally n | NOT FIXED | Decision needed. Certain profit on the $99.99 package. | FM3-001 |
| FM-043 | No player password change, reset, recovery, or session revocation | PARTIALLY FIXED | Password change and session revocation work; no recovery. | FM3-037 |
| FM-044 | Sweepstakes structure items: SC ~ price, AMOE, age floor, state list, rules text (COUNSEL) | NOT FIXED | Counsel. | - |
| FM-045 | Wallet.post has no currency validation; trial balance sums currencies | FIXED | Currency mismatch refused. | - |
| FM-046 | Compliance side effects and events published outside the money transaction; register() publishes before enrollment | PARTIALLY FIXED | Registration is one transaction; the AML case is opened after the money commit. | FM3-074 |
| FM-047 | Player name rendered unescaped (self-XSS); no CSP; session token in localStorage | PARTIALLY FIXED | Security header present but allows inline script; search text is unescaped. | FM3-068 |
| FM-048 | Unhandled 500s on malformed inputs (level:abc; 2^70 deposit-limit) | PARTIALLY FIXED | The original inputs return 422; malformed Unicode still gives 500. | FM3-061 |
| FM-049 | PCI-scope claim (SAQ-A) vs mock checkout collecting PAN/expiry/CVC in the operator's DOM | NOT FIXED | Integration needed (hosted card fields). | FM3-011 |
| FM-050 | create_staff --reset re-activates disabled staff, audits as 'system', no second person; reports success for non-existent | FIXED | Checked by reading. | - |
| FM-051 | redemption.fee_pct unvalidated: 100 wedges payout after PSP row; >100 negative payout | FIXED | Fee limited to 0-50 (read). | - |
| FM-052 | No request-body size limit (5 MB accepted) | PARTIALLY FIXED | Bodies above 1 MB refused; 900 KB of junk per play is still stored. | FM3-012 |
| FM-053 | _claim swallows every exception as 'already claimed' | FIXED | Only a duplicate key means 'already claimed' (read). | - |
| FM-054 | Withdrawal wagering requirement is 1x on gross bets (design choice) | NOT FIXED | Design choice, informational. | - |
| FM-055 | Boolean accepted as amount (coerced to 1); bo_credit bool guard unreachable | FIXED | true as an amount returns 422. | - |
| FM-056 | Verified strengths and positive observations (EV-037, corrected: monitor RTP covers 6 games) | NOT APPLICABLE | Positive observation, nothing to fix. | - |
| FM-057 | Front-end money logic reviewed: no client-side manipulation path found | NOT APPLICABLE | Observation, nothing to fix. | - |
| FM-058 | No velocity/throttle on gameplay and financial endpoints (amplifier for bot exploitation) | FIXED | Per-player limits work; public pages have none. | FM3-056 |

## 3. Round 2 findings

| Id | Title | Status | Evidence now | Open as |
|---|---|---|---|---|
| FM2-001 | RNG message grammars are ambiguous: floats() and stream() hash overlapping strings, so a player can pre-compute a later  | FIXED | The number streams no longer overlap; 480 test messages gave no collision; an independent calculation matched the server. | - |
| FM2-002 | Payout / approval state transitions are read-check-write with no compare-and-set: two processes (or instances) pay the s | FIXED | Process races held; a second server is refused. Staff tools do not take the lock. | FM3-034 |
| FM2-003 | No chargeback / refund / reversal / clawback and no PSP webhook handling (mock-by-design / absent integration) | NOT FIXED | Integration needed. | FM3-007 |
| FM2-004 | Age, identity, US state and location are self-declared or mocked; reward and AMOE claims bypass request geolocation | NOT FIXED | Integration needed. | FM3-009, FM3-011, FM3-032 |
| FM2-005 | Ledger tamper-evidence can be downgraded: hv=0 rows are accepted without the key, cached balances and emptied accounts a | PARTIALLY FIXED | Row downgrade is caught, but deleting the signed record and starting once signs the forgery. | FM3-002 |
| FM2-006 | ledger.key lifecycle: stored beside the DB, silently regenerated if missing, doubles as the server-seed root, no backup/ | PARTIALLY FIXED | A missing key stops the start and a backup tool exists; a wrong key is accepted, and the tool can report an empty backup as good. | FM3-047, FM3-058 |
| FM2-007 | Monitor chain verification raises false CRITICAL 'hash chain broken' alerts under write load | FIXED | 0 false alarms in 401 checks while 500 rounds were written. | - |
| FM2-008 | Two-person approval shows the approver only a one-line summary: the proposed value of a sweepstakes setting is never dis | PARTIALLY FIXED | The approver sees old and new values; missing fields and stale requests still surprise. | FM3-072, FM3-082 |
| FM2-009 | An unconfirmed coin purchase stays 'pending' forever (customer may be charged with no coins); stuck purchases and stuck  | PARTIALLY FIXED | Stuck purchases can be resolved; the shop shows a retry as approved. | FM3-044 |
| FM2-010 | Stuck-payment resolver treats 'PSP has no record' as 'not paid' and returns the funds, with no age/in-flight guard and n | PARTIALLY FIXED | Wait and cancel were added, but the wait counts from the request. | FM3-016 |
| FM2-011 | AMOE approval mints redeemable SC outside the segregation-of-duties rules: the same finance user can approve the free-en | FIXED | The same person is refused. | FM3-027 (cap) |
| FM2-012 | A redemption in pending_review is not re-checked against AML cases opened after the request; finance can release it | FIXED | aml_case_open returned. | - |
| FM2-013 | Staff audit log is an unkeyed SHA-256 chain with no append-only protection; tail deletion is undetectable; approvals are | PARTIALLY FIXED | Keyed log and triggers exist; four gaps executed. | FM3-015, FM3-034, FM3-039, FM3-052 |
| FM2-014 | No identity de-duplication: unlimited free accounts farm signup/AMOE/reward coins; locked bonus is convertible to redeem | NOT FIXED | Needs identity checks. | FM3-005, FM3-046 |
| FM2-015 | Package economics: p4999 / p9999 carry 51 / 105 SC, redeemable at about $1 each after a single 1x bet | NOT FIXED | Decision needed. | FM3-001 |
| FM2-016 | Check-then-act limits outside the DB transaction: daily deposit, purchase and redemption limits and the AMOE per-day cap | FIXED | Checks and writes share one transaction (read). | - |
| FM2-017 | Any CASINO_ENV value other than exactly 'prod' silently disables start-up checks, docs/HSTS gating and the sweepstakes-o | FIXED | 'production' is refused. | - |
| FM2-018 | Published fairness method does not describe most games; every game is labelled 'provably fair' and no verifier or cross- | FIXED | The project's verifier and my own code gave the server's number. | - |
| FM2-019 | No per-player outcome/win-rate anomaly monitoring; ETL AML features cover cash only, so sweepstakes (SC) players are not | PARTIALLY FIXED | Per-player alert added; the AML batch still misreads coin players. | FM3-010 |
| FM2-020 | Back-office staff: password-only login (no MFA), tokens in browser storage, CSP allows 'unsafe-inline' script | PARTIALLY FIXED | Two-factor is on by default in production; run_trial.bat switches it off. | FM3-026 |
| FM2-021 | Signup creates the player, accounts and bonus coins BEFORE the credentials are validated: weak/invalid input leaves an o | FIXED | Weak password: 422 and no player created. | - |
| FM2-022 | Idempotent replay at the service level returns the first record without comparing the request; /api/play has no idempote | PARTIALLY FIXED | Play accepts a key and compares the stake, not the coin or choices; the page sends none. | FM3-020, FM3-064 |
| FM2-023 | Admin credit tooling: credit-only (no debit/reversal), credits to suspended players, omitted idempotency key generates a | PARTIALLY FIXED | A key is required; no debit exists and approved credits skip the suspension check. | FM3-007, FM3-069, FM3-049 |
| FM2-024 | Progressive jackpot pool is an off-ledger counter (and pool is reduced by uncapped win); public pool makes the Grand pos | NOT FIXED | Pool still outside the ledger. | FM3-036, FM3-092 |
| FM2-025 | GET /api/me can mint a referral reward (side effect on a read); streak update outside the claim transaction | PARTIALLY FIXED | Reading the profile pays nothing now; the streak is still saved in two steps. | - |
| FM2-026 | Small gaps: redemption fee difference not booked, AML case closed outside the money transaction, /api/open-round unthrot | PARTIALLY FIXED | Open-round route limited; fee and AML-case gaps remain. | FM3-021, FM3-074 |
| FM2-027 | Cash-model withdrawal controls are thin (no destination binding, no limits, lifetime wagering test, auto-pay when no hol | NOT FIXED | Decision needed. | FM3-035, FM3-043 |
| FM2-028 | Scale and deployment traps: global lock, inline ETL, in-process limiters (memory keys never expire; behind a proxy witho | PARTIALLY FIXED | Limiter memory is bounded; the global lock remains. | FM3-006, FM3-038, FM3-056 |
| FM2-029 | ETL data-quality gate checks only cash_balance >= 0; negative pending or SC balances pass | FIXED | All balances are checked (read). | - |
| FM2-030 | Bespoke slot engines (hold & spin, bingo, abyss, dragon-throne) have no exact-RTP tests; loose bands remain | NOT FIXED | No exact tests for the bespoke games. | FM3-065 |
| FM2-031 | Sanctions screen is an exact lowercase match against a 2-name mock list (whitespace/diacritic bypass) | PARTIALLY FIXED | Accents, spacing and order are handled; a middle initial gets through. Still a mock list. | FM3-011 |
| FM2-032 | Unhandled exceptions return HTTP 500: unknown payment id on withdrawal review; /api/client-log with a JSON list body (un | FIXED | 200 and 404 instead of 500. | - |
| FM2-033 | A self-excluded or newly blocked player cannot finish an open multi-step round; the stake is forfeited after the TTL | REGRESSED | Excluded players can finish a round, and can now also add stake by doubling. | FM3-024 |
| FM2-034 | Trial balance sums all currencies; no account-type model | NOT FIXED | Informational. | - |
| FM2-035 | silver_payments ordering by event_ts desc, status_rank may reorder equal-rank statuses | NOT FIXED | Informational; ordering unchanged (read). | - |
| FM2-036 | Regulatory report counts SC as money per jurisdiction | NOT FIXED | Counsel. | - |
| FM2-037 | RTPS JS map is dead data (TS2-019, informational); EV2-028 'UI advertises static RTP' REJECTED/WITHDRAWN | NOT APPLICABLE | Withdrawn or informational in round 2. | - |

## 4. Where the round 3 findings come from

| Class | Count | Final ids |
|---|---|---|
| (a) incomplete fix | 35 | FM3-002, FM3-012, FM3-015, FM3-016, FM3-019, FM3-020, FM3-021, FM3-023, FM3-027, FM3-028, FM3-031, FM3-034, FM3-039, FM3-040, FM3-047, FM3-048, FM3-049, FM3-050, FM3-051, FM3-052, FM3-055, FM3-059, FM3-060, FM3-061, FM3-064, FM3-065, FM3-068, FM3-069, FM3-074, FM3-077, FM3-078, FM3-080, FM3-082, FM3-087, FM3-089 |
| (b) caused by a fix | 10 | FM3-010, FM3-022, FM3-024, FM3-025, FM3-026, FM3-029, FM3-036, FM3-038, FM3-044, FM3-075 |
| (c) old, never seen before | 32 | FM3-003, FM3-006, FM3-014, FM3-017, FM3-030, FM3-033, FM3-041, FM3-042, FM3-045, FM3-053, FM3-054, FM3-056, FM3-057, FM3-058, FM3-062, FM3-063, FM3-066, FM3-067, FM3-070, FM3-071, FM3-072, FM3-073, FM3-076, FM3-079, FM3-081, FM3-083, FM3-084, FM3-085, FM3-086, FM3-088, FM3-090, FM3-091 |
| (d) known and left open | 15 | FM3-001, FM3-004, FM3-005, FM3-007, FM3-008, FM3-009, FM3-011, FM3-013, FM3-018, FM3-032, FM3-035, FM3-037, FM3-043, FM3-046, FM3-092 |
| **Total** | **92** | |

This is my judgement from the code and the earlier reports. Some findings fit two classes; I chose the main one.

**What this says about the fixing process**
- 35 of today's 92 findings are earlier fixes that solved the reported example but not the whole class. Ledger tampering is the clearest case: three audits, and four ways round the check are still open.
- 10 findings were created by fixes. Each fix needs a test for what it might break, not only for what it repairs.
- 32 findings were there all along, so more are likely to exist.

# Final master findings, audit 3 (Tech Lead)

92 findings: 0 CRITICAL, 13 HIGH, 45 MEDIUM, 31 LOW, 3 INFORMATIONAL.
Split: 89 defects (11 HIGH, 44 MEDIUM, 31 LOW, 3 INFORMATIONAL) and 3 launch conditions (2 HIGH, 1 MEDIUM).

The combined chain (section 1) is not counted. Paths are relative to `audit_workspace_v3/src/casino-demo/`; Tech Lead logs are in `techlead/logs/`. Evidence quoted from the agents names their own files (E = Evaluator, T = Tester). Fixes are described only; no application code was changed.

**How to read the entries.** Priority: 1 critical security, 2 financial loss, 3 ledger, 4 legal, 5 game integrity, 6 user data, 7 reliability, 8 performance, 9 maintainability, 10 cosmetic. The priority is a topic order, not a second severity. Legal impact lines are questions for qualified counsel. They assume a US sweepstakes operator serving US residents, with cash play only under a licence.

## 1. The combined chain (CHAIN-1, not counted)

Many accounts of one person buy packages by card, play once at almost no cost, cash out the same day and then dispute the cards. My run over HTTP: 10 accounts of one identity spent $49,995.00 and were paid $51,086.70, with no AML case, hold or alert (`t2_chain.log`). The dispute step cannot be run; the loss of the full amount is calculated.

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

## 2. Index

| Id | Severity | Type | Priority | Title | Source ids | Decision |
|---|---|---|---|---|---|---|
| FM3-001 | HIGH | Defect | 2 | $99.99 package pays more than it costs | EV3-001, TS3-001 | ACCEPT |
| FM3-002 | HIGH | Defect | 3 | Ledger forged without the key, accepted after a start | EV3-003 | ACCEPT |
| FM3-003 | HIGH | Defect | 5 | Restore replays seen random numbers | EV3-005, TS3-003 | ACCEPT |
| FM3-004 | HIGH | Defect | 4 | Excluded or blocked players cannot redeem | EV3-007, TS3-018 | ACCEPT |
| FM3-005 | HIGH | Defect | 4 | New account bypasses exclusion and per-person limits | EV3-008, TS3-006 | ACCEPT |
| FM3-006 | HIGH | Defect | 1 | Repeated valid logins stall the site | EV3-010 | ACCEPT |
| FM3-007 | HIGH | Defect | 2 | No refund, chargeback or webhook | EV3-011, TS3-005 | MODIFY |
| FM3-008 | HIGH | Defect | 5 | Paytable unchanged when the return is lowered | EV3-012 | ACCEPT |
| FM3-009 | HIGH | Launch condition | 4 | State is self-declared | EV3-013, TS3-007 | MODIFY |
| FM3-010 | HIGH | Defect | 4 | AML rules inert in sweepstakes mode | EV3-015, TS3-008, TS3-011 | ACCEPT |
| FM3-011 | HIGH | Launch condition | 1 | PSP, KYC, sanctions and geo are mocks (launch condition) | EV3-016 | MODIFY |
| FM3-012 | HIGH | Defect | 1 | Oversized game options fill the disk | EV3-024, TS3-009 | ACCEPT |
| FM3-013 | HIGH | Defect | 2 | Card purchases can be cashed out at once: no waiting period and no return to the paying card | TL3-001 | NEW |
| FM3-014 | MEDIUM | Defect | 2 | Play-through can be pre-paid | EV3-002, TS3-002 | DOWNGRADE |
| FM3-015 | MEDIUM | Defect | 3 | Audit log erased and re-chained | EV3-004 | DOWNGRADE |
| FM3-016 | MEDIUM | Defect | 2 | Payout grace period measured from the request | EV3-006, TS3-015 | ACCEPT |
| FM3-017 | MEDIUM | Defect | 4 | Compliance notes returned to the player | EV3-009 | ACCEPT |
| FM3-018 | MEDIUM | Defect | 4 | Prod starts with a placeholder free-entry address | EV3-014 | ACCEPT |
| FM3-019 | MEDIUM | Defect | 3 | 'approved' payout stranded by a crash | EV3-017, TS3-004 | ACCEPT |
| FM3-020 | MEDIUM | Defect | 3 | Mismatched idempotency keys accepted | EV3-018 | ACCEPT |
| FM3-021 | MEDIUM | Defect | 2 | Redemption fee read at payout | EV3-019, TS3-016 | ACCEPT |
| FM3-022 | MEDIUM | Defect | 4 | Rejecting one withdrawal clears another's AML case | EV3-020 | ACCEPT |
| FM3-023 | MEDIUM | Defect | 4 | 'Reported' case releases funds; one person can do both steps | EV3-021 | ACCEPT |
| FM3-024 | MEDIUM | Defect | 4 | Excluded player can double | EV3-022, TS3-017 | ACCEPT |
| FM3-025 | MEDIUM | Defect | 5 | Winning open rounds forfeited after 24 h | EV3-023, TS3-019 | ACCEPT |
| FM3-026 | MEDIUM | Defect | 1 | Staff and proxy login lock-outs | EV3-025 | ACCEPT |
| FM3-027 | MEDIUM | Defect | 2 | Free-entry approvals uncapped, one person | EV3-026, TS3-025 | ACCEPT |
| FM3-028 | MEDIUM | Defect | 2 | VIP grants escape the ceiling; bad settings accepted | EV3-027, TS3-036 | ACCEPT |
| FM3-029 | MEDIUM | Defect | 7 | Pipeline stops before the regulator report | EV3-028 | ACCEPT |
| FM3-030 | MEDIUM | Defect | 7 | Event ids reused after a restore | EV3-029, TS3-028 | ACCEPT |
| FM3-031 | MEDIUM | Defect | 7 | Back office blind in sweepstakes mode | EV3-030, TS3-026, TS3-029 | ACCEPT |
| FM3-032 | MEDIUM | Defect | 4 | Rewards, free entry and sign-up skip geo | EV3-031 | ACCEPT |
| FM3-033 | MEDIUM | Defect | 4 | Mail-in codes expire on review date | EV3-032 | ACCEPT |
| FM3-034 | MEDIUM | Defect | 3 | Staff tools can fork the audit chain | EV3-033, TS3-024 | ACCEPT |
| FM3-035 | MEDIUM | Defect | 2 | Cash payouts automatic with no ceiling | EV3-034 | ACCEPT |
| FM3-036 | MEDIUM | Defect | 5 | Win cap undisclosed; takes jackpot money | EV3-035, TS3-020 | ACCEPT |
| FM3-037 | MEDIUM | Defect | 4 | RG, tax, privacy and recovery functions missing | EV3-036 | ACCEPT |
| FM3-038 | MEDIUM | Defect | 8 | Integrity scans block play | EV3-037, TS3-027 | ACCEPT |
| FM3-039 | MEDIUM | Defect | 3 | Dates and jurisdiction unsigned; approvals rewritable | EV3-038, TS3-022 | ACCEPT |
| FM3-040 | MEDIUM | Defect | 4 | Nobody can open an AML case | EV3-051 | ACCEPT |
| FM3-041 | MEDIUM | Defect | 4 | Free-entry queue hides newer codes after 200 | EV3-054 | ACCEPT |
| FM3-042 | MEDIUM | Defect | 7 | Tiny redemptions hide later requests by other players | EV3-055 | ACCEPT |
| FM3-043 | MEDIUM | Launch condition | 2 | No payout destination exists | EV3-056 | MODIFY |
| FM3-044 | MEDIUM | Defect | 2 | Unconfirmed purchase shown as approved | TS3-010 | ACCEPT |
| FM3-045 | MEDIUM | Defect | 4 | Regulator report overstates active players | TS3-012 | ACCEPT |
| FM3-046 | MEDIUM | Defect | 2 | Sign-up bonus farming | TS3-013 | ACCEPT |
| FM3-047 | MEDIUM | Defect | 3 | Wrong ledger key accepted at start | TS3-021 | ACCEPT |
| FM3-048 | MEDIUM | Defect | 3 | Rollback with old signed heads undetected | TS3-023 | ACCEPT |
| FM3-049 | MEDIUM | Defect | 2 | Double-click credits twice | TS3-030 | ACCEPT |
| FM3-050 | MEDIUM | Defect | 4 | RG markers mix coins; limit hits unseen | TS3-031 | ACCEPT |
| FM3-051 | MEDIUM | Defect | 5 | Open round blocks seed rotation | TS3-039 | ACCEPT |
| FM3-052 | MEDIUM | Defect | 3 | Deleted newest rows forgotten after a write | TS3-044 | ACCEPT |
| FM3-053 | MEDIUM | Defect | 7 | A full disk damages an event file for good and stops all reporting afterwards | TL3-002 | NEW |
| FM3-054 | MEDIUM | Defect | 4 | Gaming tax is worked out per game with losses ignored, so it does not match the reported revenue | TL3-003 | NEW |
| FM3-055 | MEDIUM | Defect | 6 | The read-only staff role can recover hidden player names and read suspension notes and free-entry codes | TL3-004 | NEW |
| FM3-056 | MEDIUM | Defect | 1 | Anyone can slow the site with the public configuration page | TL3-005 | NEW |
| FM3-057 | MEDIUM | Defect | 4 | The only purchase limit can be raised by the player to any amount after 24 hours | TL3-006 | NEW |
| FM3-058 | MEDIUM | Defect | 7 | A '#' in the folder name makes backups empty while they report success, and breaks monitoring | TL3-009 | NEW |
| FM3-059 | LOW | Defect | 7 | Broken audit chain raises no alert | EV3-039 | ACCEPT |
| FM3-060 | LOW | Defect | 7 | Only 9 of 73 games have a two-sided check | EV3-040 | ACCEPT |
| FM3-061 | LOW | Defect | 7 | Malformed Unicode gives 500 | EV3-041 | ACCEPT |
| FM3-062 | LOW | Defect | 4 | Empty name and year-1 birth dates accepted | EV3-042 | ACCEPT |
| FM3-063 | LOW | Defect | 5 | Double offered, then refused | EV3-043, TS3-033 | ACCEPT |
| FM3-064 | LOW | Defect | 7 | Round actions not idempotent; page sends no key | EV3-044, TS3-034 | ACCEPT |
| FM3-065 | LOW | Defect | 5 | Stated returns wrong for some games | EV3-045 | ACCEPT |
| FM3-066 | LOW | Defect | 10 | Page text contradicts the server | EV3-046, TS3-042 | ACCEPT |
| FM3-067 | LOW | Defect | 9 | Docs and test tools drifted | EV3-047 | ACCEPT |
| FM3-068 | LOW | Defect | 1 | Search text unescaped (self-inflicted only) | EV3-048 | ACCEPT |
| FM3-069 | LOW | Defect | 2 | Stale approvals; suspended player credited | EV3-050, TS3-037 | ACCEPT |
| FM3-070 | LOW | Defect | 2 | Double-click sends two deposits or withdrawals | EV3-052 | ACCEPT |
| FM3-071 | LOW | Defect | 4 | Payout reported on the request date | EV3-053 | ACCEPT |
| FM3-072 | LOW | Defect | 9 | Partial settings change resets other fields | EV3-057 | ACCEPT |
| FM3-073 | LOW | Defect | 1 | Prod starts with two-person control off or one admin | EV3-058 | ACCEPT |
| FM3-074 | LOW | Defect | 4 | AML case lost in a crash | TS3-014 | ACCEPT |
| FM3-075 | LOW | Defect | 7 | False tamper alarm after an upgrade | TS3-032 | ACCEPT |
| FM3-076 | LOW | Defect | 10 | GC balance labelled SC | TS3-035 | ACCEPT |
| FM3-077 | LOW | Defect | 1 | Operational security gaps (part a: MEDIUM) | TS3-038 | MODIFY |
| FM3-078 | LOW | Defect | 5 | Recorded return differs from actual | TS3-040 | ACCEPT |
| FM3-079 | LOW | Defect | 3 | No constraints or tamper evidence on other tables | TS3-041 | ACCEPT |
| FM3-080 | LOW | Defect | 3 | Staff action and audit row saved separately | TS3-045 | ACCEPT |
| FM3-081 | LOW | Defect | 2 | Cash model live for old accounts in sweepstakes-only prod | TS3-046 | ACCEPT |
| FM3-082 | LOW | Defect | 9 | Stale approval overwrites a newer setting | TS3-047 | ACCEPT |
| FM3-083 | LOW | Defect | 8 | A slow alert service freezes the game while staff look at the health page | TL3-007 | NEW |
| FM3-084 | LOW | Defect | 1 | Support staff can lift a fraud suspension alone and without a reason | TL3-008 | NEW |
| FM3-085 | LOW | Defect | 7 | Windows launchers have untested weak points | TL3-010 | NEW; REQUEST ADDITIONAL TESTING |
| FM3-086 | LOW | Defect | 4 | Raising the play-through multiplier applies to coins already cleared | TL3-011 | NEW |
| FM3-087 | LOW | Defect | 7 | No alert when redemptions wait | TL3-012 | NEW |
| FM3-088 | LOW | Defect | 5 | A winning 98% dice bet pays back less than the stake | TL3-013 | NEW |
| FM3-089 | LOW | Defect | 1 | Requests by staff who have left can still be approved | TL3-014 | NEW |
| FM3-090 | INFORMATIONAL | Defect | 5 | Grand jackpot share depends on stake | EV3-049 | ACCEPT |
| FM3-091 | INFORMATIONAL | Defect | 5 | Play replies expose the hidden return setting | EV3-059 | ACCEPT |
| FM3-092 | INFORMATIONAL | Defect | 5 | Jackpot gives players an edge above a pool of about 10,318 | TS3-043 | ACCEPT |

## 3. Findings

### FM3-001 [HIGH] $99.99 package pays more than it costs

- **Source ids:** EV3-001, TS3-001
- **Module:** Sweepstakes store / redemption
- **Code:** casino/sweeps.py:48-56 (packages, play-through); casino/sweeps.py:265-283 (overview); casino/sweeps.py:572-612 (_redeem_request); casino/table_games.py:67-90 (play_roulette)
- **Description:** p9999 costs $99.99 and carries 105 SC, redeemable at $1 each after being staked once. Every game listed returns at least 94%, several 97-99%, and roulette lets one round cover red and black together, so the 105 SC can be staked at an expected cost of 2.7%. Expected redeemable value is $102.16 (hedged roulette) or $103.89 (baccarat banker), above the price paid. p4999 (51 SC) is also positive on baccarat (+$0.47).
- **Correction to the agents' text:** The frozen report's 'at least 94% on every game' is false. Use $2.17 (certain) to $4.69 per package.
- **Evidence:** executed, calculated. E e03b_ev.log, e03_sweeps.log E6b/E6c; r1_bj.log, r1_bjmc.log. T test_t4 top_package, v_ev.log, test_v2_ev_caps.py; bj_solve.log
- **Preconditions:** Default prices and limits; staff approve payout; a game returning more than 95.23%
- **Evaluator:** HIGH
- **Tester:** HIGH
- **Tech Lead decision:** ACCEPT, HIGH. Stronger than either agent wrote. Betting all 37 roulette numbers equally returns exactly 36/37 on every spin, so the gain is certain, not an average: $4,999.50 in, $5,108.67 out in 11 spins (t1_economy.log). Only p9999 is affected this way: p4999 loses $0.37 with this bet. Profit from this bet alone is $2.17 per package; the agents' upper figure ($4.69) needs perfect blackjack play and was not re-run by me.
- **Business impact:** The headline package loses money on every rational buyer; bots and multi-accounting scale it.
- **Financial impact:** About $2.2 to $3.9 expected loss per $99.99 sold to an optimising player, before card fees and Gold Coin value. 50 purchases per account per day by default.
- **Security impact:** Also a cheap card cash-out / laundering route: about 97-102% of card value returned as a payout.
- **Legal impact (for counsel):** Potential legal exposure (AML, card-scheme rules on cash-out). Jurisdiction-dependent.
- **Remediation (documented only):** Price packages so SC value x best achievable return x (1 - fee) is below price; exclude or down-weight low-edge and hedged bets from play-through; reject opposing roulette bets for play-through; add a validation rule to the packages setting.
- **Testing required:** Exact calculation of every package against the best return of every game and bet, including bets that cover all numbers; refuse a package setting that fails it.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (d) known and left open; earlier ids: FM-042, FM2-015
- **Priority:** 2

### FM3-002 [HIGH] Ledger forged without the key, accepted after a start

- **Source ids:** EV3-003
- **Module:** Ledger integrity
- **Code:** casino/wallet.py:200-204 (Wallet.__init__); casino/wallet.py:126-170 (_verify_snapshot)
- **Description:** If the signed `legacy_cutoff` row is missing, start-up silently creates and signs a new one at the current MAX(rowid). Someone with database write access can drop the triggers, change amounts, re-chain every account in the unkeyed hv=0 format, delete chain_heads and ledger_meta, and wait for the next restart: the application itself then certifies the forged history as 'legacy'.
- **Correction to the agents' text:** A server restart is not needed: any staff tool run is enough.
- **Evidence:** executed. E e01_ledger.log E1a. T test_v1 test_val_003_*
- **Preconditions:** Database write access; a later app or tool start
- **Evaluator:** HIGH
- **Tester:** HIGH
- **Tech Lead decision:** ACCEPT, HIGH. A deposit was multiplied by 1,000 using SQL and plain SHA-256 only. The check flagged it until the next start; one run of create_staff.py --list (which run_trial.bat performs at every launch) signed the forgery and all checks then passed. It is an incomplete fix of the round 2 downgrade finding. Not CRITICAL: it needs write access to the database file.
- **Business impact:** The tamper evidence the platform relies on fails in the scenario it was built for (database write access without the key).
- **Financial impact:** Undetected creation or destruction of player balances by a database-level insider; PSP reconciliation could still expose a mismatch.
- **Security impact:** Bypass of a detective control. Needs DB write access and a restart before the 5-minute chain check is acted on. Not CRITICAL because of that precondition.
- **Legal impact (for counsel):** Recordkeeping integrity; missing evidence for a regulator.
- **Remediation (documented only):** Refuse to start when ledger_meta is absent but keyed state ever existed (a marker outside the DB, e.g. next to the key); create the cutoff only through an explicit migration command; anchor heads externally.
- **Testing required:** Delete each signed record in turn and start the server and each staff tool: all must refuse to continue.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (a) incomplete fix; earlier ids: FM-017, FM2-005
- **Priority:** 3

### FM3-003 [HIGH] Restore replays seen random numbers

- **Source ids:** EV3-005, TS3-003
- **Module:** RNG / disaster recovery
- **Code:** casino/games.py:267-284 (_load_seed); casino/games.py:353-361 (_next_nonce, _bump_nonce); tools/backup_db.py:1-45
- **Description:** Outcomes are a function of (server seed, player, client seed, nonce). A restore rolls the nonce back but keeps the active seed, so a player who repeats the same games in the same order with the same client seed gets the same outcomes (the page never sets one, so the default 'demo' is always used). Neither the backup tool, README nor start-up says the seed must be rotated after a restore.
- **Evidence:** executed. E e05_games.log E46. T test_t1 restored_backup_repeats_rng
- **Preconditions:** Restore with the seed still active
- **Evaluator:** HIGH
- **Tester:** HIGH
- **Tech Lead decision:** ACCEPT, HIGH. After a restore made with the project's own backup tool, 12 of 12 already-seen roulette numbers came up again and were hit at 35 to 1. Nothing warned at start-up. Not CRITICAL today, because it needs a restore and there is no real prize. If a restore is done with real prizes and the seed is not rotated first, treat it as CRITICAL for that event: README tells the operator to back up before every session.
- **Business impact:** The documented recovery procedure opens a window of perfectly predictable games.
- **Financial impact:** Bounded only by stake and redemption limits: a 500-SC straight bet returns 18,000 SC.
- **Security impact:** Any player active between backup and failure can exploit it from their own memory or history.
- **Legal impact (for counsel):** Game-integrity / RNG standards (GLI-19 style): matter for test lab and counsel.
- **Remediation (documented only):** Rotate the seed automatically when a restore is detected (e.g. compare a monotonic epoch stored outside the DB) and make rotation a mandatory step in the backup tool.
- **Testing required:** Back up, play, restore, play again: no outcome may repeat, and start-up must force a new seed.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (c) old, never seen before; earlier ids: FM2-006 (related)
- **Priority:** 5

### FM3-004 [HIGH] Excluded or blocked players cannot redeem

- **Source ids:** EV3-007, TS3-018
- **Module:** Responsible gaming / redemption
- **Code:** casino/sweeps.py:580 (_redeem_request); casino/sweeps.py:207-210 (_gate); casino/compliance.py:129-143 (assert_can_play); compare casino/payments.py:217-220
- **Description:** redeem() uses the gate for playing. Self-exclusion lasts up to 3,650 days, can only be extended, and no staff function lifts it. The cash model does the opposite and lets excluded players withdraw.
- **Evidence:** executed. E e03_sweeps.log E7. T test_t4 self_excluded_or_state_blocked_cannot_redeem
- **Preconditions:** Player holds redeemable SC
- **Evaluator:** HIGH
- **Tester:** MEDIUM → HIGH
- **Tech Lead decision:** ACCEPT, HIGH. Certain, not conditional: every self-excluded player holding redeemable coins is refused, for up to 3,650 days, and no staff function lifts it. The cash path behaves differently. The round 1 rating (MEDIUM, FM-037) was too low.
- **Business impact:** Punishes players for using a safer-gambling tool and strands customer balances.
- **Financial impact:** Prize liability is withheld for up to ten years; disputes and chargebacks.
- **Security impact:** None stated.
- **Legal impact (for counsel):** Potential legal exposure (consumer protection, unclaimed property). Jurisdiction-dependent.
- **Remediation (documented only):** Use a separate can_redeem gate (KYC, suspension, AML, geo) that ignores self-exclusion, and define a wind-down path for newly blocked states.
- **Testing required:** Excluded, newly blocked, suspended and AML-held players each try to redeem; expected result agreed with counsel first.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (d) known and left open; earlier ids: FM-037
- **Priority:** 4

### FM3-005 [HIGH] New account bypasses exclusion and per-person limits

- **Source ids:** EV3-008, TS3-006
- **Module:** Onboarding / responsible gaming
- **Code:** casino/compliance.py:84-106 (register); casino/platform.py:173-195 (register); casino/api.py:383-402 (signup); casino/web/index.html:1011
- **Description:** Name and date of birth are stored but never compared with existing or excluded players. The player page itself tells excluded users: 'On this demo you would need a new account to keep playing.'
- **Evidence:** executed. E e03_sweeps.log E7, E7b, E27. T test_t4 self_excluded_person_reregisters, ui3.log
- **Preconditions:** None
- **Evaluator:** HIGH
- **Tester:** HIGH
- **Tech Lead decision:** ACCEPT, HIGH. The same name and birth date signed up again straight after a 365-day exclusion, played and bought a package. A basic duplicate check needs no vendor, so this is a defect as well as part of the identity-check gap.
- **Business impact:** Self-exclusion is not effective; bonus, AMOE, purchase and redemption limits are per account, not per person.
- **Financial impact:** Multiplies EV3-001 and every free grant.
- **Security impact:** Fraud / bonus abuse at scale (20 sign-ups per hour per address).
- **Legal impact (for counsel):** Confirmed technical gap against the platform's own exclusion promise; regulatory effect is jurisdiction-dependent.
- **Remediation (documented only):** Match on verified identity (vendor person id, or normalised name + DOB + address) at sign-up; carry exclusions across accounts; remove the UI sentence.
- **Testing required:** Same person signs up with small changes to name, birth date and address, during and after an exclusion.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (d) known and left open; earlier ids: FM-036, FM2-014
- **Priority:** 4

### FM3-006 [HIGH] Repeated valid logins stall the site

- **Source ids:** EV3-010
- **Module:** Authentication / availability
- **Code:** casino/api.py:231-284 (serialize); casino/api.py:404-421 (login); casino/auth.py:74-90 (AuthService.login)
- **Description:** Every request runs one at a time under a single lock. Login does 600,000 PBKDF2 rounds inside it. Only failed logins are counted, so correct credentials can be replayed without limit; each also adds a session row.
- **Evidence:** executed. E e08_live.log E11d. T v_login.log, test_v1 test_val_010
- **Preconditions:** One valid account
- **Evaluator:** HIGH
- **Tester:** HIGH
- **Tech Lead decision:** ACCEPT, HIGH. 20 clients repeating a correct login raised a player's shot from about 9 ms to a median of 7 s. One free account is enough.
- **Business impact:** A single hostile player stops play for everyone.
- **Financial impact:** Lost revenue; interrupted payments.
- **Security impact:** Authenticated denial of service with trivial resources.
- **Legal impact (for counsel):** Availability obligations depend on licence.
- **Remediation (documented only):** Hash outside the lock (thread pool with a concurrency cap), limit all login attempts per account and address, cap sessions per player.
- **Testing required:** 20 clients repeating correct logins for a minute while a player plays: shots stay under an agreed limit.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (c) old, never seen before; earlier ids: FM-031, FM-032 (the stronger password hash made it worse)
- **Priority:** 1

### FM3-007 [HIGH] No refund, chargeback or webhook

- **Source ids:** EV3-011, TS3-005
- **Module:** Payments
- **Code:** casino/payments.py (whole); casino/sweeps.py (whole); casino/api.py:459-740 (routes, none present); casino/platform.py:207 (admin_credit); etl/jobs/recon_psp_settlement.py (whole)
- **Description:** The lifecycle ends at 'completed' or 'paid'. There is no inbound webhook, no refund operation, no chargeback state, and no way to claw back coins. (A withdrawal or redemption rejected or failed does get a compensating entry.)
- **Evidence:** read, executed. E e10_misc.log, e07b_etl.log E19d. T test_t1 no_refund_chargeback, test_v3 028d
- **Preconditions:** Real PSP (refunds, disputes); none for the missing staff debit
- **Evaluator:** HIGH
- **Tester:** HIGH
- **Tech Lead decision:** MODIFY, HIGH. Two different things were merged. (1) Refunds, disputes and provider webhooks: missing integration, a launch condition at HIGH. (2) Staff cannot take back a wrong credit or remove coins: a present defect, MEDIUM alone, no PSP needed (a negative credit returns 422). The group keeps HIGH.
- **Business impact:** Card disputes are certain in this business and cannot be processed.
- **Financial impact:** Buy, redeem, then dispute the card: the operator loses both sides.
- **Security impact:** Friendly-fraud exposure; asynchronous PSP results cannot be received.
- **Legal impact (for counsel):** Card-scheme and consumer-refund duties: matter for counsel and PSP.
- **Remediation (documented only):** Add signed, replay-safe webhooks; refund and chargeback transactions as compensating entries; negative-balance policy; automatic suspension on dispute.
- **Testing required:** Full refund, partial refund, dispute won and lost, duplicate and out-of-order provider messages, coins already spent.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (d) known and left open; earlier ids: FM-011, FM2-003, FM2-023
- **Priority:** 2

### FM3-008 [HIGH] Paytable unchanged when the return is lowered

- **Source ids:** EV3-012
- **Module:** Game integrity / disclosure
- **Code:** casino/slots.py:728-743 (slot_specs); casino/games.py:456-472 (play_game); casino/api.py:359-376 (config); casino/web/index.html:2156-2163; casino/web/index.html:1658; casino/web/index.html:2789
- **Description:** The return setting multiplies every slot and scratch pay, but /api/config still publishes the designed paytable and the page prints pays from it. The shooter help says the percentage is 'shown on the game card'; it is not shown anywhere.
- **Correction to the agents' text:** The report's '0.35x and 27.34' is not in its log; the log has 0.5x and 39.06, which I reproduced.
- **Evidence:** executed. E e05_games.log E9. T test_v1 test_val_012
- **Preconditions:** Two admins lower the setting; no effect at 96%
- **Evaluator:** HIGH
- **Tester:** HIGH
- **Tech Lead decision:** ACCEPT, HIGH. With the return cut to 75%, the published paytable was byte-for-byte the same, and a scratch card showing 0.5x on 100.00 paid 39.06. No effect at the default 96%. Rule until fixed: do not lower the setting.
- **Business impact:** The game pays less than its own rules screen says.
- **Financial impact:** Players underpaid up to 21.9% against the displayed table; refund and dispute exposure.
- **Security impact:** None stated.
- **Legal impact (for counsel):** Potential legal exposure: deceptive practice / inaccurate game rules in most regulated markets. Default setting is 96%, where display and pay agree.
- **Remediation (documented only):** Serve the scaled paytable (and scratch multipliers) for the active setting; decide RTP disclosure with counsel; correct the shooter text.
- **Testing required:** For every adjustable game, compare the shown prize with the paid prize at several settings.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (d) known and left open; earlier ids: FM-024
- **Priority:** 5

### FM3-009 [HIGH] State is self-declared

- **Type:** launch condition, not a code defect
- **Source ids:** EV3-013, TS3-007
- **Module:** Geolocation / eligibility
- **Code:** casino/sweeps.py:207-218 (_gate, check_state); casino/api.py:310-319 (where); config/jurisdictions.json; TS3-007 also casino/api.py:384-402 (signup), casino/api.py:519-522 (ui_claim), casino/api.py:529-530 (ui_amoe_new)
- **Description:** The blocked-state list is compared only with the state chosen at sign-up. The trusted header carries a country, never a state, and is optional (CASINO_ALLOW_NO_GEO). A resident of a blocked state picks another state and plays.
- **Evidence:** executed. E e10_misc.log. T test_t3 state_is_self_declared, geo_not_applied
- **Preconditions:** None
- **Evaluator:** HIGH
- **Tester:** TS3-007 HIGH
- **Tech Lead decision:** MODIFY, HIGH. Accepted, but it is the same kind of item as FM3-011: the location source is missing, the README says so, and it needs a vendor. Reclassified as a launch condition. The part that is a plain coding gap (location skipped at sign-up, rewards and free entry) stays a defect in FM3-032.
- **Business impact:** The main legal control of the sweepstakes model is an honour system.
- **Financial impact:** Prizes paid into prohibited states; possible disgorgement.
- **Security impact:** Trivial bypass.
- **Legal impact (for counsel):** Potential legal exposure; which states prohibit the model is a matter for counsel.
- **Remediation (documented only):** Licensed geolocation at sign-up, purchase, play and redemption; compare with verified address; keep evidence per transaction.
- **Testing required:** Visitors from blocked and allowed states, VPN, missing location, moving during a session, with the chosen vendor.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (d) known and left open; earlier ids: FM-012, FM2-004
- **Priority:** 4

### FM3-010 [HIGH] AML rules inert in sweepstakes mode

- **Source ids:** EV3-015, TS3-008, TS3-011
- **Module:** AML (live rules and batch job)
- **Code:** casino/sweeps.py:352-353 (_complete_purchase); config/jurisdictions.json:191; etl/jobs/gold_aml_features.py:13-14, 47-66
- **Description:** A case opens only when one purchase reaches $2,000, but the largest package is $99.99. No cumulative, velocity or redemption rule exists. In the batch job, the structuring band starts at $1,600 and cannot match; the low-wagering flag counts only cash stakes, so wagered is always 0 and every player who redeems is flagged. Batch alerts never reach aml_cases.
- **Evidence:** executed. E e03_sweeps.log E6c, E21; e07_etl.log E19a. T test_t4 no_realtime_aml_rule, test_t7 low_wagering, test_v3 test_val_015
- **Preconditions:** Default packages; TS3-011: sweepstakes mode
- **Evaluator:** EV3-015 HIGH; TS3-011 MEDIUM
- **Tester:** TS3-008 HIGH, TS3-011 MEDIUM
- **Tech Lead decision:** ACCEPT, HIGH. The largest package is $99.99 and the threshold is $2,000, so no purchase can trigger the only rule. The batch job showed 'wagered 0' and a low-wagering flag for an ordinary redeemer. Partly caused by the FM-030 fix, which removed coin play from the ratio.
- **Business impact:** Staff see no signal for the obvious abuse pattern, and the one that fires is noise.
- **Financial impact:** Unmonitored flow up to $5,000 in per account per day and redemption limits up to $17,000 per day.
- **Security impact:** Laundering and card-cash-out route.
- **Legal impact (for counsel):** Potential legal exposure; whether AML programme duties apply is for counsel.
- **Remediation (documented only):** Cumulative and velocity rules on purchases and redemptions, purchase-to-redemption ratio, SC-aware wagering, and a feed from batch alerts into case management.
- **Testing required:** Realistic buy, play and cash-out patterns must open a case and hold the payout.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (b) caused by a fix; earlier ids: FM-014, FM-030, FM2-019
- **Priority:** 4

### FM3-011 [HIGH] PSP, KYC, sanctions and geo are mocks (launch condition)

- **Type:** launch condition, not a code defect
- **Source ids:** EV3-016
- **Module:** Integrations (launch condition)
- **Code:** casino/payments.py:69-138 (MockPSP); casino/compliance.py:108-115 (_kyc_check); casino/compliance.py:43 (SANCTIONS_LIST)
- **Description:** No money moves, any name and birth date is 'verified', and the sanctions list has two invented names. Cash deposits always use the hard-coded token tok_visa. Start-up refuses prod until each mock is acknowledged, which is a good guard, not a substitute.
- **Evidence:** read, executed. E e04_api.log. T test_v1 041_042, test_t8 prod_fail_closed
- **Preconditions:** Known and acknowledged at start-up
- **Evaluator:** HIGH
- **Tester:** HIGH
- **Tech Lead decision:** MODIFY, HIGH. A launch condition, not a defect: known, documented and acknowledged at start-up. Not counted as a defect.
- **Business impact:** The platform cannot run with real money or prizes as built.
- **Financial impact:** Total: no settlement.
- **Security impact:** No identity assurance.
- **Legal impact (for counsel):** Missing evidence for every identity, age, sanctions and payment control.
- **Remediation (documented only):** Integrate certified vendors behind adapters, then re-test every payment finding against the real sandbox.
- **Testing required:** Repeat all payment, identity and location tests against each vendor's test system.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (d) known and left open; earlier ids: FM-010, FM2-004
- **Priority:** 1

### FM3-012 [HIGH] Oversized game options fill the disk

- **Source ids:** EV3-024, TS3-009
- **Module:** API validation / storage
- **Code:** casino/api.py:165 (PlayIn.params); casino/api.py:228 (MAX_BODY_BYTES); casino/games.py:486-508 (play_game, _record_round); casino/table_games.py:72-90 (play_roulette)
- **Description:** Only slot games reject unknown options. Other games persist the whole params object, roulette copies extra bet fields into the outcome and the event, and bodies up to 1 MB are accepted 600 times a minute on free Gold Coins.
- **Evidence:** executed on a 60 MB volume. E e04_api.log E12; r1_disk.log. T test_t3 oversized_params
- **Preconditions:** One free account
- **Evaluator:** MEDIUM → HIGH
- **Tester:** HIGH
- **Tech Lead decision:** ACCEPT, HIGH. 54 plays filled a 50 MB disk from one free account; every play and purchase then failed while /healthz still answered 200. See also the new event-file finding: the damage outlasts the attack.
- **Business impact:** One free account can fill the disk and slow the single lock.
- **Financial impact:** Outage; interrupted payouts.
- **Security impact:** Authenticated resource exhaustion: roughly 0.7 to 1.8 GB a minute at the default play limit (calculated, not run).
- **Legal impact (for counsel):** None stated.
- **Remediation (documented only):** Validate options per game with a strict schema; store only known fields; small body limit on /api/play.
- **Testing required:** Unknown and oversized options for every game are refused; stored bytes per round stay under a fixed limit.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (a) incomplete fix; earlier ids: FM-052
- **Priority:** 1

### FM3-013 [HIGH] Card purchases can be cashed out at once: no waiting period and no return to the paying card

- **Source ids:** TL3-001
- **Module:** Redemptions / payments
- **Code:** casino/sweeps.py _redeem_request (572-612), review_redemption, _pay; casino/payments.py MockPSP.payout (81)
- **Description:** The redemption code never looks at how old the purchases are, how they were paid or whether a payment is final. Nothing warns the reviewer. This is the missing control that turns ordinary card disputes into a loss of the whole amount. The Evaluator mentioned 'no cooling period' in round 3 but neither agent raised it as a finding, and it is not covered by fixing any of the five findings both sides named.
- **Evidence:** t16_misc.log: charge and payout carry the same timestamp and the redemption code uses no purchase data. t2_chain.log: with the package repriced to 100 SC, 10 accounts spent $49,995 and were paid $48,654 the same day; at 90 SC, $43,789.
- **Preconditions:** Default settings; staff approve the payout; the loss needs a real PSP
- **Evaluator:** Not raised
- **Tester:** Not raised
- **Tech Lead decision:** NEW, HIGH. Missed by both agents. Partly noted in round 3 as an argument, never as a finding.
- **Business impact:** Card-fraud and laundering route
- **Financial impact:** Up to the full amount paid out, once cards are real (calculated)
- **Security impact:** Stolen-card cash-out
- **Legal impact (for counsel):** AML and card-scheme rules; counsel
- **Remediation (documented only):** Hold card-funded value until dispute risk is acceptable, pay back to the source first, show purchase age and total to the reviewer, add velocity rules
- **Testing required:** Aged and fresh purchases, partial play, several cards, refunds during the hold
- **Verification:** EXECUTED by Tech Lead; not checked by anyone else
- **Origin:** (d) known and left open; earlier ids: FM-014
- **Priority:** 2

### FM3-014 [MEDIUM] Play-through can be pre-paid

- **Source ids:** EV3-002, TS3-002
- **Module:** Sweepstakes play-through
- **Code:** casino/coins.py:72-78 (state, add_required); casino/coins.py:122 (debit); casino/sweeps.py:265-283 (overview); casino/sweeps.py:587-590 (_redeem_request)
- **Description:** The rule compares lifetime sc_wagered with lifetime sc_required. Re-staking winnings keeps increasing sc_wagered, so a player with surplus wagering can buy a package and redeem its SC at once without staking any of it.
- **Correction to the agents' text:** The report's '$99.99 in, $105.00 out' leaves out the earlier wagering that paid for it.
- **Evidence:** executed. E e03_sweeps.log E6a. T test_t4 banked_playthrough
- **Preconditions:** Surplus SC wagering
- **Evaluator:** HIGH
- **Tester:** HIGH
- **Tech Lead decision:** DOWNGRADE, MEDIUM. HIGH is inflated. The rule deviation is real, but the claimed gain leaves out what it cost to bank the play. With the same purchases and the same total wagering, banked and ordinary play-through ended at the same net result: +$40.20 each (t15_rng.log). It creates no value beyond FM3-001. What remains is a published rule that the code does not enforce, and coins cashed out with no play after purchase.
- **Business impact:** The published rule ('Sweeps Coins must be played through 1x before they can be redeemed') is not what the code enforces.
- **Financial impact:** No extra gain beyond FM3-001 once the cost of the earlier wagering is counted.
- **Security impact:** Removes the only behavioural control between a card charge and a payout.
- **Legal impact (for counsel):** Confirmed technical deviation from the platform's own rules text (index.html L3475). Legal effect: matter for counsel.
- **Remediation (documented only):** Track play-through per grant (or reset surplus to zero whenever new SC is granted: required = wagered_now + grant).
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (c) old, never seen before; earlier ids: -
- **Priority:** 2

### FM3-015 [MEDIUM] Audit log erased and re-chained

- **Source ids:** EV3-004
- **Module:** Staff audit log
- **Code:** casino/staff.py:111-115 (StaffService.__init__); casino/staff.py:239-257 (verify_audit)
- **Description:** verify_audit() treats a missing audit_head row as acceptable (`if self._key and head and not ...`), and start-up re-creates and re-signs the head at whatever the last row is.
- **Correction to the agents' text:** 'No restart needed' is true only until the next audit row is written.
- **Evidence:** executed. E e01_ledger.log E1b, E1e. T test_v1 test_val_004
- **Preconditions:** Database write access; a start before the next audit row
- **Evaluator:** HIGH
- **Tester:** HIGH
- **Tech Lead decision:** DOWNGRADE, MEDIUM. The mechanism is confirmed. HIGH is not consistent with the record: it needs the same database write access as finding FM3-052, whose audit-log half both agents rate MEDIUM, it moves no money, and copies remain in staff_credits, the approvals table and the event files. Same root cause and same fix as FM3-002.
- **Business impact:** Evidence of who credited, approved or paid can be removed.
- **Financial impact:** Hides manual-credit fraud. The ledger entry itself remains unless EV3-003 is also used.
- **Security impact:** Bypass of a tamper-evidence control; needs DB write access.
- **Legal impact (for counsel):** Audit-trail and segregation-of-duties evidence.
- **Remediation (documented only):** Treat a missing head as failure whenever a key is configured; never auto-create it over existing rows.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (a) incomplete fix; earlier ids: FM2-013
- **Priority:** 3

### FM3-016 [MEDIUM] Payout grace period measured from the request

- **Source ids:** EV3-006, TS3-015
- **Module:** Stuck-payment resolvers
- **Code:** casino/payments.py:316-319 (assert_old_enough); casino/payments.py:326-363 (resolve_stuck); casino/payments.py:105-108 (MockPSP.cancel); casino/sweeps.py:690-718 (resolve_stuck)
- **Description:** The 15-minute wait uses created_at. Redemptions wait for staff review by default, and held withdrawals always do, so by the time the PSP is called the row is normally older than 15 minutes and the wait never applies. The resolver then calls lookup(), then cancel(), which returns nothing, and refunds without checking again.
- **Correction to the agents' text:** The cancel result is not ignored in general: an error is respected, a silent failure is not.
- **Evidence:** executed, PSP simulated. E e02_payments.log E3a/E3b; r1_misc.log A. T test_t1 grace_period, test_v1 test_val_006
- **Preconditions:** PSP timeout, late execution, cancel wrongly reported as done
- **Evaluator:** HIGH → MEDIUM
- **Tester:** MEDIUM
- **Tech Lead decision:** ACCEPT, MEDIUM. Coins returned 0 seconds after the payout call while the simulated provider also paid 60.00. Three things must go wrong together and the mock cannot do it by itself, so MEDIUM is right. It blocks any real PSP adapter.
- **Business impact:** The control added to prevent double payment does not operate on the default path.
- **Financial impact:** Double payment of a payout (up to the full daily limit) when a real PSP times out and executes late or cannot cancel.
- **Security impact:** None beyond fraud by timing.
- **Legal impact (for counsel):** Payments / safeguarding: potential exposure.
- **Remediation (documented only):** Store paying_at when entering 'paying' and measure from it; make cancel() return a definitive result and look up again after it; refuse to refund unless the PSP confirms cancellation.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (a) incomplete fix; earlier ids: FM2-010
- **Priority:** 2

### FM3-017 [MEDIUM] Compliance notes returned to the player

- **Source ids:** EV3-009
- **Module:** API / AML confidentiality
- **Code:** casino/api.py:444-456 (get_me); casino/api.py:466; casino/api.py:532; casino/api.py:538; casino/api.py:402 (signup); casino/web/index.html:1353; casino/web/index.html:1429
- **Description:** Player endpoints return whole database rows. They include hold_reason='open_aml_case', kyc_reason='sanctions_match' and the free text staff typed as the suspension reason.
- **Correction to the agents' text:** The AML hold text can appear only where a case can be opened.
- **Evidence:** executed. E e04_api.log E10. T test_v1 test_val_009
- **Preconditions:** Suspended or rejected player; AML text needs an existing case
- **Evaluator:** HIGH → MEDIUM
- **Tester:** HIGH → MEDIUM
- **Tech Lead decision:** ACCEPT, MEDIUM. The staff note 'police request 123' and 'sanctions_match' were returned to the player by /api/me. MEDIUM is right while AML cases cannot be opened; re-rate when they can.
- **Business impact:** Alerts the person under investigation.
- **Financial impact:** Suspects can move funds or accounts.
- **Security impact:** Information disclosure; helps sanctions-list probing.
- **Legal impact (for counsel):** Potential legal exposure: 'tipping off' and SAR-confidentiality rules (assumes a US or UK/EU regulated operator). Matter for counsel.
- **Remediation (documented only):** Return explicit player-facing DTOs with neutral status text; keep reasons staff-only.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (c) old, never seen before; earlier ids: -
- **Priority:** 4

### FM3-018 [MEDIUM] Prod starts with a placeholder free-entry address

- **Source ids:** EV3-014
- **Module:** Sweepstakes free entry
- **Code:** casino/platform.py:65-85 (startup_problems); casino/sweeps.py:59-60 (DEFAULTS amoe)
- **Description:** The start-up check covers mocks, geo, MFA and staff, but not the free-entry address, so the store can sell packages with free SC while the no-purchase route cannot be used. The amoe setting also accepts per_day=0, which switches free entry off.
- **Evidence:** executed. E e03_sweeps.log E13, E14. T test_v1 test_val_014
- **Preconditions:** Operator skips the documented step
- **Evaluator:** HIGH → MEDIUM
- **Tester:** HIGH → MEDIUM
- **Tech Lead decision:** ACCEPT, MEDIUM. Production start raised no problem with the placeholder address. Defect in the start-up check; setting the address is also a launch condition.
- **Business impact:** The 'no purchase necessary' claim would be untrue at launch.
- **Financial impact:** Prize and purchase liabilities if the promotion is challenged.
- **Security impact:** None stated.
- **Legal impact (for counsel):** Potential legal exposure: a working free method of entry is generally what separates a sweepstakes from a lottery. Matter for counsel.
- **Remediation (documented only):** Block start-up (or package sales) until a real address is set; require per_day >= 1 and sc > 0; monitor time-to-credit.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (d) known and left open; earlier ids: FM-039
- **Priority:** 4

### FM3-019 [MEDIUM] 'approved' payout stranded by a crash

- **Source ids:** EV3-017, TS3-004
- **Module:** Payout state machine
- **Code:** casino/payments.py:266-270 (review_withdrawal); casino/payments.py:288-294 (_payout); casino/payments.py:321-324 (stuck); casino/payments.py:333 (resolve_stuck); casino/sweeps.py:630-635 (review_redemption); casino/sweeps.py:685-688 (stuck_redemptions); casino/monitor.py:170-172
- **Description:** Approval commits before the move to 'paying'. The resolvers, the stuck lists and the monitor look only at pending/paying, and review accepts only held/pending_review.
- **Evidence:** executed. E e02_payments.log E2a/E2b. T test_t1 kill_between_approved_and_paying (SIGKILL), crash_sweep.log
- **Preconditions:** Crash in a millisecond window
- **Evaluator:** MEDIUM
- **Tester:** HIGH → MEDIUM
- **Tech Lead decision:** ACCEPT, MEDIUM. A process killed at that point left both a redemption and a withdrawal in 'approved': not in the stuck list, not resolvable, not approvable or rejectable. No alert named it. MEDIUM is right: the window is milliseconds and nothing is lost.
- **Business impact:** Manual database repair is the only way out, on an append-only ledger.
- **Financial impact:** Player funds locked; no loss of value.
- **Security impact:** None stated.
- **Legal impact (for counsel):** Late payment complaints.
- **Remediation (documented only):** Include 'approved' in the stuck list, monitor and resolver, or combine approved->paying in one transaction.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (a) incomplete fix; earlier ids: FM-009, FM2-002
- **Priority:** 3

### FM3-020 [MEDIUM] Mismatched idempotency keys accepted

- **Source ids:** EV3-018
- **Module:** Payments API
- **Code:** casino/payments.py:155-157 (deposit); casino/payments.py:212-214 (request_withdrawal); casino/payments.py:408-410 (_by_key); casino/sweeps.py:290-293 (purchase); casino/sweeps.py:573-576 (_redeem_request); casino/games.py:536-555 (_stored_round)
- **Description:** Only wallet.post() detects a mismatched reuse. The payment entry points return any earlier row for the key, even one from the other direction. Rounds compare game and stake but not options or coin.
- **Evidence:** executed. E e02_payments.log E4, e05_games.log. T test_v1 test_val_018
- **Preconditions:** Client reuses a key
- **Evaluator:** MEDIUM
- **Tester:** MEDIUM
- **Tech Lead decision:** ACCEPT, MEDIUM. The same key with a different amount returned the old deposit; the same key on a withdrawal returned a deposit.
- **Business impact:** A client bug silently reports success for something that did not happen.
- **Financial impact:** No double movement; the risk is a payment believed made.
- **Security impact:** None stated.
- **Legal impact (for counsel):** None specific.
- **Remediation (documented only):** Store a request fingerprint with the key and return 409 on mismatch; scope keys by operation.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (a) incomplete fix; earlier ids: FM-018, FM2-022
- **Priority:** 3

### FM3-021 [MEDIUM] Redemption fee read at payout

- **Source ids:** EV3-019, TS3-016
- **Module:** Redemptions
- **Code:** casino/sweeps.py:659-660 (_pay); casino/sweeps.py:696-702 (resolve_stuck); casino/sweeps.py:737 (summary)
- **Description:** The confirmation screen shows the fee in force when the player asks. A later change applies to requests already queued, and makes a paid-but-unconfirmed redemption impossible to resolve.
- **Evidence:** executed. E e02_payments.log E5. T test_t1 fee_change (two tests)
- **Preconditions:** Fee changed while a request is open
- **Evaluator:** MEDIUM
- **Tester:** MEDIUM
- **Tech Lead decision:** ACCEPT, MEDIUM. A 10.00 request made at 0% fee paid 9.00 after the fee was changed.
- **Business impact:** The player gets less than the screen promised.
- **Financial impact:** Up to 50% of the prize per request.
- **Security impact:** None stated.
- **Legal impact (for counsel):** Potential consumer-protection exposure.
- **Remediation (documented only):** Store fee_pct and usd_amount on the redemption row.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (a) incomplete fix; earlier ids: FM2-026
- **Priority:** 2

### FM3-022 [MEDIUM] Rejecting one withdrawal clears another's AML case

- **Source ids:** EV3-020
- **Module:** AML holds (cash)
- **Code:** casino/payments.py:281-285 (review_withdrawal); casino/payments.py:224-250 (request_withdrawal)
- **Description:** Rejection closes every open low_wagering case of the player. A second held withdrawal keeps status 'held' but no longer has a case, so a finance user can approve it without the admin override, and the ratio is not re-checked.
- **Evidence:** executed. E e02_payments.log E15. T test_v1 test_val_020
- **Preconditions:** Cash account, two held withdrawals ["cash account" = cash mode, or a leftover account with location checking off]
- **Evaluator:** MEDIUM
- **Tester:** MEDIUM
- **Tech Lead decision:** ACCEPT, MEDIUM. Rejecting one of two held withdrawals closed both cases, after which finance could pay the second one without an admin.
- **Business impact:** Defeats the admin-only release rule.
- **Financial impact:** Unwagered deposits paid out.
- **Security impact:** One finance user can do both steps.
- **Legal impact (for counsel):** AML control weakness.
- **Remediation (documented only):** Link cases to payment ids and close only the matching one; re-evaluate holds at decision time.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (b) caused by a fix; earlier ids: FM-007
- **Priority:** 4

### FM3-023 [MEDIUM] 'Reported' case releases funds; one person can do both steps

- **Source ids:** EV3-021
- **Module:** AML case management
- **Code:** casino/compliance.py:216-220 (open_cases); casino/compliance.py:228-237 (resolve_case); casino/platform.py:386-393 (bo_resolve_aml_case)
- **Description:** 'reported' takes the case out of the open set just like 'cleared', so payouts resume. The 'escalated' status is honoured but no code can set it. Neither resolving a case nor a payout has a second-person step or an amount tier.
- **Evidence:** executed. E e03_sweeps.log, e13_twoproc.log, e10_misc.log. T test_v1 test_val_021
- **Preconditions:** An AML case exists
- **Evaluator:** MEDIUM
- **Tester:** MEDIUM
- **Tech Lead decision:** ACCEPT, MEDIUM. After 'reported' no case blocks the player.
- **Business impact:** The strongest outcome has the weakest effect.
- **Financial impact:** Suspicious funds paid out.
- **Security impact:** Single-person control.
- **Legal impact (for counsel):** Potential legal exposure; whether to hold after a report is for counsel.
- **Remediation (documented only):** Keep reported cases blocking until a separate release decision; add escalation; two-person release above a threshold.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (a) incomplete fix; earlier ids: FM-007
- **Priority:** 4

### FM3-024 [MEDIUM] Excluded player can double

- **Source ids:** EV3-022, TS3-017
- **Module:** Responsible gaming
- **Code:** casino/games.py:615-634 (act); casino/compliance.py:129-139 (assert_can_play)
- **Description:** Finishing an open round skips the exclusion check, and 'double' takes a new bet.
- **Evidence:** executed. E e03_sweeps.log E8. T test_t4 self_excluded_can_place_new_wager_by_doubling
- **Preconditions:** Open round at exclusion
- **Evaluator:** MEDIUM
- **Tester:** MEDIUM
- **Tech Lead decision:** ACCEPT, MEDIUM. An excluded player's stake went from 1.00 to 2.00 by doubling. Caused by the fix that lets excluded players finish a round.
- **Business impact:** Exclusion is not complete.
- **Financial impact:** One extra stake per open round.
- **Security impact:** None stated.
- **Legal impact (for counsel):** Jurisdiction-dependent.
- **Remediation (documented only):** When excluded, refuse any action with extra stake and allow only stand, draw, cash-out or surrender.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (b) caused by a fix; earlier ids: FM2-033
- **Priority:** 4

### FM3-025 [MEDIUM] Winning open rounds forfeited after 24 h

- **Source ids:** EV3-023, TS3-019
- **Module:** Game rules
- **Code:** casino/games.py:309-322 (expire_open_rounds); casino/games.py:594 (_start_multi); casino/games.py:618 (act)
- **Description:** The sweep settles any old open round at zero, including mines or hi-lo rounds with an earned multiplier and video-poker hands already holding a winning rank. It runs when any player starts a table game. A player suspended mid-round cannot act and is then forfeited. The rule is not in the game help.
- **Evidence:** executed. E e05_games.log E16. T test_t4 expiry_forfeits
- **Preconditions:** Round left open or player suspended
- **Evaluator:** MEDIUM
- **Tester:** MEDIUM
- **Tech Lead decision:** ACCEPT, MEDIUM. A round worth 1.61x paid 0 after 24 hours. Caused by the open-round expiry fix.
- **Business impact:** Players lose earned value through a disconnect or a staff suspension.
- **Financial impact:** The full cash-out value per case.
- **Security impact:** None stated.
- **Legal impact (for counsel):** Potential unfair-terms exposure.
- **Remediation (documented only):** Settle at the current cash-out value (or best automatic action), refund where the operator blocked the player, and publish the rule.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (b) caused by a fix; earlier ids: FM-026
- **Priority:** 5

### FM3-026 [MEDIUM] Staff and proxy login lock-outs

- **Source ids:** EV3-025
- **Module:** Authentication (rate limits)
- **Code:** casino/api.py:555-568 (staff_login); casino/api.py:404-421 (login); casino/api.py:216-226 (client_ip); casino/platform.py:65-85 (startup_problems)
- **Description:** 'mfa_required' (right password, code not yet given) counts as a failure, success never resets the counters, and the limit is five per address, shared by an office. With CASINO_GEO_HEADER set (a proxy is present) but CASINO_TRUST_PROXY left off, every user shares the proxy's address; start-up does not warn.
- **Evidence:** executed. E e04_api.log E11a/E11b, e03_sweeps.log E14. T test_v1 test_val_025
- **Preconditions:** Shared address, or proxy header not trusted; or five password-only attempts by staff with two-factor on
- **Evaluator:** MEDIUM
- **Tester:** MEDIUM
- **Tech Lead decision:** ACCEPT, MEDIUM. Five wrong passwords, then the right one: 429 for 15 minutes. The two-factor and shared-proxy variants were read, not run.
- **Business impact:** Staff cannot reach the back office during an incident.
- **Financial impact:** Delayed payouts.
- **Security impact:** Denial of service against staff and players.
- **Legal impact (for counsel):** None stated.
- **Remediation (documented only):** Do not count mfa_required; reset on success; key by user plus address; refuse prod start when a geo header is set without trust_proxy.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (b) caused by a fix; earlier ids: FM-031, FM2-020, FM2-028
- **Priority:** 1

### FM3-027 [MEDIUM] Free-entry approvals uncapped, one person

- **Source ids:** EV3-026, TS3-025
- **Module:** Segregation of duties
- **Code:** casino/platform.py:429-436 (bo_review_amoe); casino/platform.py:261-270 (_unapproved_credit_total); casino/api.py:678-680
- **Description:** AMOE approvals are deliberately left out of the 24-hour credit cap. One finance user can approve any number of codes for any number of accounts without recording a card, a postmark or a note.
- **Evidence:** executed. E e10_misc.log. T test_t8 finance_alone_mints
- **Preconditions:** Finance role; a second person pays out
- **Evaluator:** MEDIUM
- **Tester:** MEDIUM
- **Tech Lead decision:** ACCEPT, MEDIUM. One finance user approved 60 free entries (300.00 SC) with no second approval and no alert. The same person could not release the payout, so a second person is still needed: MEDIUM.
- **Business impact:** A quiet route around the staff-credit limit.
- **Financial impact:** 5 SC per account per day times unlimited accounts. A different person must still approve each redemption.
- **Security impact:** Insider fraud with ghost accounts.
- **Legal impact (for counsel):** Free-entry records are weak evidence of a genuine AMOE process.
- **Remediation (documented only):** Per-staff daily AMOE cap, required evidence (scan or mail log id), sampling by a second person, and an alert on volume.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (a) incomplete fix; earlier ids: FM2-011
- **Priority:** 2

### FM3-028 [MEDIUM] VIP grants escape the ceiling; bad settings accepted

- **Source ids:** EV3-027, TS3-036
- **Module:** Settings validation
- **Code:** casino/sweeps.py:143-150 (vip); casino/sweeps.py:168-179 (tasks); casino/sweeps.py:180-187 (caps); casino/sweeps.py:436 (rewards)
- **Description:** MAX_SC_GRANT is described as a ceiling on any single free grant, but the vip branch never applies it and package SC has no sanity limit. A task without a title is accepted and then every rewards call fails. vip=[1] raises an unhandled error.
- **Evidence:** executed. E e03_sweeps.log E13. T test_t4 vip_and_package_grants, test_v1 test_val_027
- **Preconditions:** Two admins approve
- **Evaluator:** MEDIUM
- **Tester:** LOW → MEDIUM
- **Tech Lead decision:** ACCEPT, MEDIUM. A new player claimed a weekly reward of 1,000,000.00 SC; a malformed VIP list raised an error instead of being refused.
- **Business impact:** A typo by two admins can mint unlimited SC or disable rewards.
- **Financial impact:** Unbounded; needs two admins.
- **Security impact:** Insider or mistake, not external.
- **Legal impact (for counsel):** None stated.
- **Remediation (documented only):** Apply caps to all vip rewards; validate titles and types; check package value against price.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (a) incomplete fix; earlier ids: FM-005
- **Priority:** 2

### FM3-029 [MEDIUM] Pipeline stops before the regulator report

- **Source ids:** EV3-028
- **Module:** ETL
- **Code:** etl/run_pipeline.py:17-41 (run_all); etl/jobs/recon_psp_settlement.py:42-45 (run); etl/common.py:70-79 (write_table); casino/api.py:742-761 (bo_pipeline)
- **Description:** Reconciliation breaks are critical and run before gold_regulatory_report, so a deposit the PSP charged but we have not resolved blocks the regulator output. With no game rounds, the empty partitioned table cannot be read back. The back office shows only a server error, not the breaks.
- **Correction to the agents' text:** A day with no rounds does not stop the pipeline; only a lake that never had a round does.
- **Evidence:** executed. E e07b_etl.log E19b, E19e; r1_etl.log. T test_v3 028a-d, v_etl.log
- **Preconditions:** Open PSP break, chargeback row, or no round ever
- **Evaluator:** MEDIUM
- **Tester:** MEDIUM
- **Tech Lead decision:** ACCEPT, MEDIUM. Accepted as corrected by the Tester. One unknown row in the provider file stopped the run and no regulator report was written.
- **Business impact:** Reports go missing exactly when something is wrong.
- **Financial impact:** Late duty or regulatory returns.
- **Security impact:** None stated.
- **Legal impact (for counsel):** Regulatory reporting deadlines are jurisdiction-dependent.
- **Remediation (documented only):** Write the report with a 'not reconciled' flag; surface breaks in the back office; read tables with explicit schemas.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (b) caused by a fix; earlier ids: FM-016
- **Priority:** 7

### FM3-030 [MEDIUM] Event ids reused after a restore

- **Source ids:** EV3-029, TS3-028
- **Module:** Event outbox / ETL
- **Code:** casino/wallet.py:241-252 (flush_outbox); etl/common.py:117-121 (bronze_topic)
- **Description:** Event ids come from the database's autoincrement counter. A restore rewinds it while the lake keeps the old events, so dropDuplicates(event_id) keeps one of two different events.
- **Evidence:** executed. E e07b_etl.log E19c, e05_games.log. T test_t1 reuses_event_ids, test_v3 test_val_029
- **Preconditions:** Restore with the lake kept
- **Evaluator:** MEDIUM
- **Tester:** MEDIUM
- **Tech Lead decision:** ACCEPT, MEDIUM. Event ids come from the outbox row number, which goes back after a restore (read).
- **Business impact:** Reporting stays blocked until the lake is rebuilt by hand.
- **Financial impact:** Wrong GGR and liability figures if checks are bypassed.
- **Security impact:** None stated.
- **Legal impact (for counsel):** Recordkeeping.
- **Remediation (documented only):** Use UUID event ids stored in the outbox row, plus a database epoch.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** ACCEPTED on both agents' evidence; not re-run by Tech Lead
- **Origin:** (c) old, never seen before; earlier ids: -
- **Priority:** 7

### FM3-031 [MEDIUM] Back office blind in sweepstakes mode

- **Source ids:** EV3-030, TS3-026, TS3-029
- **Module:** Back office reporting
- **Code:** casino/platform.py:443-463 (player_profile); casino/monitor.py:290-304 (_money); casino/monitor.py:258-288 (_games); casino/web/backoffice.html:127-160; casino/api.py:692-700 (stuck API exists)
- **Description:** The player page reads the ledger only from the cash account. The Money tab counts only the cash payments table, and GGR adds GC, SC and cash units together. Stuck payments have an API but no screen, and AML cases appear only as totals.
- **Evidence:** executed. E e04_api.log E32. T test_t4 profile_hides_coin_ledger, ui3.log
- **Preconditions:** Sweepstakes mode
- **Evaluator:** MEDIUM
- **Tester:** TS3-026 MEDIUM, TS3-029 MEDIUM
- **Tech Lead decision:** ACCEPT, MEDIUM. The profile reads only the cash account and the money panel reads only cash tables. A browser run found no stuck-payment screen.
- **Business impact:** Staff cannot answer a dispute or see liability on the main dashboard. (The Prizes tab does show SC totals correctly.)
- **Financial impact:** Misread revenue and liability.
- **Security impact:** Weak oversight.
- **Legal impact (for counsel):** Dispute handling and recordkeeping.
- **Remediation (documented only):** Show GC/SC postings and purchases per player; separate figures by currency; add stuck-payment and AML case queues.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** READ by Tech Lead, executed by the agents
- **Origin:** (a) incomplete fix; earlier ids: FM-009, FM-021
- **Priority:** 7

### FM3-032 [MEDIUM] Rewards, free entry and sign-up skip geo

- **Source ids:** EV3-031
- **Module:** Geolocation
- **Code:** casino/api.py:383-402 (signup); casino/api.py:518; casino/api.py:528; casino/sweeps.py:386-388 (_claim); casino/sweeps.py:516-519 (amoe_request)
- **Description:** These paths pass the licence's home country to the geo check instead of the request's.
- **Evidence:** executed. E e10_misc.log. T test_t3 geo_not_applied
- **Preconditions:** Geo header configured
- **Evaluator:** MEDIUM
- **Tester:** MEDIUM
- **Tech Lead decision:** ACCEPT, MEDIUM. With the location header saying KP: sign-up, wheel and free entry all returned 201; play returned 403.
- **Business impact:** Value is granted to people the operator says it excludes.
- **Financial impact:** Small per account.
- **Security impact:** Farming from abroad.
- **Legal impact (for counsel):** Sanctioned-country exposure: matter for counsel.
- **Remediation (documented only):** Apply where() to every player POST route.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (d) known and left open; earlier ids: FM2-004
- **Priority:** 4

### FM3-033 [MEDIUM] Mail-in codes expire on review date

- **Source ids:** EV3-032
- **Module:** Free entry
- **Code:** casino/sweeps.py:545-547 (amoe_review)
- **Description:** A valid card is refused when the operator's own queue is slower than 14 days, and there is no field for postmark or receipt date.
- **Evidence:** executed. E e03_sweeps.log E57. T test_v1 test_val_032
- **Preconditions:** Review later than 14 days
- **Evaluator:** MEDIUM
- **Tester:** MEDIUM
- **Tech Lead decision:** ACCEPT, MEDIUM. A code reviewed on day 15 was refused, whatever day the card was mailed.
- **Business impact:** Free entrants lose entries through operator delay; buyers are credited instantly.
- **Financial impact:** Small.
- **Security impact:** None stated.
- **Legal impact (for counsel):** Potential legal exposure: free entry should not be disadvantaged. Matter for counsel.
- **Remediation (documented only):** Record receipt date and test expiry against it; alert on queue age.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (c) old, never seen before; earlier ids: -
- **Priority:** 4

### FM3-034 [MEDIUM] Staff tools can fork the audit chain

- **Source ids:** EV3-033, TS3-024
- **Module:** Operations / audit log
- **Code:** tools/create_staff.py:37, 49; casino/staff.py:223-237 (audit); casino/platform.py:129-146 (_acquire_writer_lock)
- **Description:** The tool builds a Platform without the lock while the server runs. audit() reads the last hash and inserts without a transaction, protected only by an in-process lock.
- **Evidence:** executed, race forced. E e08_live.log E17. T test_t2 audit_chain_forks
- **Preconditions:** Tool and server write together
- **Evaluator:** MEDIUM
- **Tester:** MEDIUM
- **Tech Lead decision:** ACCEPT, MEDIUM. Two writers appending audit rows at once left verify_audit() False for good.
- **Business impact:** A false 'CHAIN BROKEN' that can never be repaired and hides real tampering.
- **Financial impact:** None stated.
- **Security impact:** Loss of audit evidence value.
- **Legal impact (for counsel):** Audit trail.
- **Remediation (documented only):** Put audit() in BEGIN IMMEDIATE; have tools take the lock or call an admin API.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (a) incomplete fix; earlier ids: FM2-002, FM2-013
- **Priority:** 3

### FM3-035 [MEDIUM] Cash payouts automatic with no ceiling

- **Source ids:** EV3-034
- **Module:** Cash withdrawals
- **Code:** casino/payments.py:224-253 (request_withdrawal)
- **Description:** No amount, velocity or first-withdrawal rule exists, and red+black roulette satisfies the wagering at a 2.7% cost.
- **Evidence:** executed, balance seeded. E e02_payments.log E36. T test_v1 test_val_034
- **Preconditions:** Cash account, 1x wagered ["cash account" = cash mode, or a leftover account with location checking off]
- **Evaluator:** MEDIUM
- **Tester:** MEDIUM
- **Tech Lead decision:** ACCEPT, MEDIUM. A 300,000.00 cash withdrawal was paid with no review once the wagering test passed (wagering value stubbed by me).
- **Business impact:** A game or account compromise is cashed out before anyone looks.
- **Financial impact:** Unbounded per request.
- **Security impact:** No circuit breaker.
- **Legal impact (for counsel):** AML and safeguarding expectations are jurisdiction-dependent.
- **Remediation (documented only):** Review tiers by amount and risk; daily payout ceiling; exclude hedged bets.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (d) known and left open; earlier ids: FM2-027
- **Priority:** 2

### FM3-036 [MEDIUM] Win cap undisclosed; takes jackpot money

- **Source ids:** EV3-035, TS3-020
- **Module:** Game rules / accounting
- **Code:** casino/games.py:557-565 (_cap_payout); casino/games.py:668-698 (_JackpotCtx); casino/slots.py:248-264 (TitanGold.extra); casino/api.py:365-368 (config)
- **Description:** Wins are cut at 200x the maximum stake (100,000.00). The cap is applied after the jackpot pool has been reduced by the full prize, so the difference vanishes. The pool, funded by 1% of player stakes, is only a number in the jackpots table. The page animates the uncapped prize.
- **Evidence:** executed, pool set by hand. E e05_games.log E20. T test_t5 win_cap, capped_jackpot
- **Preconditions:** Win above 100,000.00
- **Evaluator:** MEDIUM
- **Tester:** MEDIUM
- **Tech Lead decision:** ACCEPT, MEDIUM. The cap works and the limit is not in the public configuration. The jackpot half was read only.
- **Business impact:** Advertised jackpot may not be paid in full.
- **Financial impact:** Player-funded jackpot liability is not recognised.
- **Security impact:** None stated.
- **Legal impact (for counsel):** Potential consumer and accounting exposure.
- **Remediation (documented only):** Exempt or disclose the cap; deduct only what is paid; carry pools as a ledger liability.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (b) caused by a fix; earlier ids: FM-022, FM2-024
- **Priority:** 5

### FM3-037 [MEDIUM] RG, tax, privacy and recovery functions missing

- **Source ids:** EV3-036
- **Module:** Compliance scope
- **Code:** casino/compliance.py (whole); casino/auth.py (whole); casino/api.py (whole); casino/web/index.html:3463; casino/web/index.html:862
- **Description:** Not present: loss, wager and time limits, reality checks, session limits, winnings tax forms or withholding, data export, erasure or retention rules, email or phone on the account, password reset, terms acceptance records. The page promises 'We will email you' although no email is collected.
- **Evidence:** read; executed by Tester (schema, route list). E e10_misc.log (schema dump). T test_v1 test_val_036
- **Preconditions:** None
- **Evaluator:** MEDIUM
- **Tester:** MEDIUM
- **Tech Lead decision:** ACCEPT, MEDIUM. Missing scope. Which items are mandatory depends on the state or licence: counsel. Must be closed before launch where required.
- **Business impact:** Cannot meet common operating requirements.
- **Financial impact:** Tax-reporting penalties; support cost.
- **Security impact:** Locked-out users have no recovery path.
- **Legal impact (for counsel):** Missing evidence; jurisdiction-dependent; matter for counsel.
- **Remediation (documented only):** Build per target jurisdiction; store consent with version and time.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** READ by Tech Lead, executed by the agents
- **Origin:** (d) known and left open; earlier ids: FM-038, FM-043
- **Priority:** 4

### FM3-038 [MEDIUM] Integrity scans block play

- **Source ids:** EV3-037, TS3-027
- **Module:** Performance
- **Code:** casino/api.py:737-740 (ledger_health); casino/api.py:598-604 (bo_health); casino/api.py:586; casino/wallet.py:109-170 (verify_chains, _verify_snapshot)
- **Description:** Any viewer can call the full-chain verification on the main connection while all play waits. Every overview refresh (15 s) also re-verifies the whole audit log.
- **Evidence:** executed. E e09_scale.log. T perf.log
- **Preconditions:** Viewer role; long history
- **Evaluator:** MEDIUM
- **Tester:** MEDIUM
- **Tech Lead decision:** ACCEPT, MEDIUM. The full scan runs inside a request under the global lock (read).
- **Business impact:** Site-wide pauses that grow each week.
- **Financial impact:** None stated.
- **Security impact:** Low-privilege denial of service.
- **Legal impact (for counsel):** None stated.
- **Remediation (documented only):** Serve cached results from the monitor; verify incrementally on a read-only connection.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** ACCEPTED on both agents' evidence; not re-run by Tech Lead
- **Origin:** (b) caused by a fix; earlier ids: FM-017, FM2-028
- **Priority:** 8

### FM3-039 [MEDIUM] Dates and jurisdiction unsigned; approvals rewritable

- **Source ids:** EV3-038, TS3-022
- **Module:** Ledger / approvals integrity
- **Code:** casino/wallet.py:94-98 (chain_digest); casino/wallet.py:343-344 (post); casino/wallet.py:81-84 (triggers); casino/staff.py:82-92 (AUDIT_TRIGGERS)
- **Description:** The keyed hash covers type, currency, reference, player and key, but not created_at or jurisdiction.
- **Correction to the agents' text:** The claim that the edit moves a tax period is withdrawn: reports take dates from the event files.
- **Evidence:** executed. E e01_ledger.log E1c; r1_misc.log B. T test_t6 replace_bypasses, decided_approval_rewritten; r2_etl.log
- **Preconditions:** Database write access
- **Evaluator:** LOW → MEDIUM
- **Tester:** MEDIUM
- **Tech Lead decision:** ACCEPT, MEDIUM. INSERT OR REPLACE changed a deposit's date and jurisdiction and a decided approval's requester, approver and payload; every check still passed. A replaced amount was caught.
- **Business impact:** Back-dating is undetectable.
- **Financial impact:** Tax period and limit evidence.
- **Security impact:** Needs DB write access.
- **Legal impact (for counsel):** Recordkeeping.
- **Remediation (documented only):** Add both to a v2 digest.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (a) incomplete fix; earlier ids: FM-017, FM2-013
- **Priority:** 3

### FM3-040 [MEDIUM] Nobody can open an AML case

- **Source ids:** EV3-051
- **Module:** AML case management
- **Code:** casino/compliance.py:204-214 (open_case); casino/payments.py:208 (_complete_deposit); casino/payments.py:250 (request_withdrawal); casino/sweeps.py:353 (_complete_purchase)
- **Description:** Cases are opened only by three automatic rules. With the default packages none can fire, and staff have no way to open one, so the AML hold on redemptions never applies.
- **Evidence:** read, executed. E r1_misc.log H; r3.log. T r2_misc.log C, D
- **Preconditions:** Default packages and only sweepstakes accounts
- **Evaluator:** MEDIUM
- **Tester:** MEDIUM
- **Tech Lead decision:** ACCEPT, MEDIUM. Only three automatic callers of open_case exist and none can fire at default prices; no staff route opens a case. Fix together with FM3-010.
- **Business impact:** No case file or hold for a suspicious player.
- **Financial impact:** Suspicious redemptions are paid.
- **Security impact:** Suspension is the only tool.
- **Legal impact (for counsel):** Possible AML-programme gap; counsel.
- **Remediation (documented only):** Add a staff route to open a case, with audit row and hold.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** READ by Tech Lead, executed by the agents
- **Origin:** (a) incomplete fix; earlier ids: FM-014
- **Priority:** 4

### FM3-041 [MEDIUM] Free-entry queue hides newer codes after 200

- **Source ids:** EV3-054
- **Module:** Free entry / back office
- **Code:** casino/sweeps.py:557-560 (amoe_queue); casino/web/backoffice.html:200-203
- **Description:** The queue lists the 200 oldest codes. Unused codes never close, so a card in hand may not be listed.
- **Evidence:** executed. E r3.log sweep 2. T r4.log
- **Preconditions:** 200 older codes still issued
- **Evaluator:** MEDIUM
- **Tester:** MEDIUM
- **Tech Lead decision:** ACCEPT, MEDIUM. 201 waiting, 200 listed.
- **Business impact:** Free entries cannot be processed.
- **Financial impact:** None direct.
- **Security impact:** None.
- **Legal impact (for counsel):** Weakens the no-purchase route; counsel.
- **Remediation (documented only):** Look up by code, page the list, expire old codes.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (c) old, never seen before; earlier ids: -
- **Priority:** 4

### FM3-042 [MEDIUM] Tiny redemptions hide later requests by other players

- **Source ids:** EV3-055
- **Module:** Redemption queue / approvals
- **Code:** casino/sweeps.py:724-729 (redemption_queue); casino/staff.py:277-282 (list_approvals)
- **Description:** The queue shows 200 rows. One player can fill it with 0.01 requests and hide later requests by others.
- **Evidence:** executed. E r3.log sweeps 3, 4. T r4.log
- **Preconditions:** 2.00 redeemable SC
- **Evaluator:** MEDIUM
- **Tester:** MEDIUM
- **Tech Lead decision:** ACCEPT, MEDIUM. 200 requests of 0.01 hid a later 50.00 request.
- **Business impact:** Honest players wait.
- **Financial impact:** Delayed prizes.
- **Security impact:** Cheap nuisance attack.
- **Legal impact (for counsel):** Payment-time promises.
- **Remediation (documented only):** Minimum amount, limit of open requests per player, paging.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (c) old, never seen before; earlier ids: -
- **Priority:** 7

### FM3-043 [MEDIUM] No payout destination exists

- **Type:** launch condition, not a code defect
- **Source ids:** EV3-056
- **Module:** Payments integration
- **Code:** casino/payments.py:81 (payout); casino/web/index.html:3437; casino/web/index.html:3457
- **Description:** No bank account, card or other destination is stored; payout() receives none.
- **Evidence:** read, executed. E r3.log sweep 5. T r4.log
- **Preconditions:** Real PSP
- **Evaluator:** MEDIUM
- **Tester:** MEDIUM
- **Tech Lead decision:** MODIFY, MEDIUM. payout() takes amount, currency and reference only. Reclassified as a launch condition: a payout cannot be built without it. It was FM-013 (HIGH) in round 1; MEDIUM is right today because nothing can be paid. The page's claim of a verified payout account is untrue now and belongs with the text fixes.
- **Business impact:** Real payouts cannot be addressed.
- **Financial impact:** Payouts cannot be tied to the paying card.
- **Security impact:** No ownership check.
- **Legal impact (for counsel):** Page claims a verified payout account that does not exist; counsel.
- **Remediation (documented only):** Verified payout method per player, return-to-source rule, change controls.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (d) known and left open; earlier ids: FM-013
- **Priority:** 2

### FM3-044 [MEDIUM] Unconfirmed purchase shown as approved

- **Source ids:** TS3-010
- **Module:** Store checkout
- **Code:** casino/web/index.html:3386-3389; casino/sweeps.py:291-293 (purchase); casino/api.py:508-512 (ui_purchase)
- **Description:** The idempotent replay returns the existing row whatever its status with HTTP 201; the page treats any 201 as success.
- **Evidence:** executed (API by me, browser by Tester). T ui2.log, screens/false_payment_approved.png, test_t1 retry_after_unconfirmed. E r1_misc.log I
- **Preconditions:** PSP timeout, then retry
- **Evaluator:** MEDIUM
- **Tester:** MEDIUM
- **Tech Lead decision:** ACCEPT, MEDIUM. Reproduced in a browser: second click shows 'Payment approved', the server has credited nothing.
- **Business impact:** False purchase confirmation; disputes.
- **Financial impact:** Customer believes $99.99 was charged and delivered.
- **Security impact:** None stated.
- **Legal impact (for counsel):** Misleading consumer payment message.
- **Remediation (documented only):** Return 202/409 for non-completed replays and check r.status in the page.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (b) caused by a fix; earlier ids: FM2-009
- **Priority:** 2

### FM3-045 [MEDIUM] Regulator report overstates active players

- **Source ids:** TS3-012
- **Module:** ETL regulatory
- **Code:** etl/jobs/gold_regulatory_report.py:26 (sum of active_players); etl/jobs/gold_ggr.py:18-19 (distinct players per game)
- **Description:** Distinct players are counted per game and then summed.
- **Evidence:** executed. T test_t7 multiplies_active_players. E r1_etl.log
- **Preconditions:** Player uses more than one game
- **Evaluator:** MEDIUM
- **Tester:** MEDIUM
- **Tech Lead decision:** ACCEPT, MEDIUM. One real player was reported as 5 active players.
- **Business impact:** Wrong regulatory figure.
- **Financial impact:** None stated.
- **Security impact:** None stated.
- **Legal impact (for counsel):** Inaccurate regulatory return.
- **Remediation (documented only):** Count distinct players from silver rounds at report grain.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (c) old, never seen before; earlier ids: -
- **Priority:** 4

### FM3-046 [MEDIUM] Sign-up bonus farming

- **Source ids:** TS3-013
- **Module:** Bonus abuse
- **Code:** casino/platform.py:173-195 (register); casino/coins.py:124-144 (credit); casino/platform.py:39 (signups_per_hour)
- **Description:** No duplicate-person check; the 2.00 locked SC convert into redeemable winnings with a few 1.00 bets and require no further play.
- **Evidence:** executed by Tester. T test_t4 signup_bonus_farm. E none (accepted from EV3-008)
- **Preconditions:** Many accounts; staff approve payouts
- **Evaluator:** MEDIUM
- **Tester:** MEDIUM
- **Tech Lead decision:** ACCEPT, MEDIUM. 1.57 SC per free account in 400 runs of a single-number bet; the exact expectation is 1.89.
- **Business impact:** Promo budget drained.
- **Financial impact:** About $36/hour per address at 20 sign-ups/hour; more with several addresses.
- **Security impact:** Multi-accounting.
- **Legal impact (for counsel):** One-entry-per-person promotion rules.
- **Remediation (documented only):** Identity uniqueness before bonus; minimum redemption; play-through on bonus winnings.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (d) known and left open; earlier ids: FM-036, FM2-014
- **Priority:** 2

### FM3-047 [MEDIUM] Wrong ledger key accepted at start

- **Source ids:** TS3-021
- **Module:** Configuration / ledger
- **Code:** casino/platform.py:148-171 (_ledger_key); casino/wallet.py:200-204 (Wallet.__init__); casino/games.py:283-284 (_load_seed)
- **Description:** Only a missing key file is refused. A mistyped CASINO_LEDGER_KEY signs new rows with another key and silently changes the active server seed away from its published hash.
- **Evidence:** executed. T test_t6 wrong_ledger_key, r2_misc.log E. E r1_misc.log D
- **Preconditions:** Mistyped key or trailing whitespace
- **Evaluator:** MEDIUM
- **Tester:** MEDIUM
- **Tech Lead decision:** ACCEPT, MEDIUM. Accepted, and wider than written: the wrong key also changed the server seed, so its hash no longer matches the one already published to players.
- **Business impact:** One typo makes the append-only ledger unverifiable for ever.
- **Financial impact:** None stated.
- **Security impact:** Tamper evidence lost.
- **Legal impact (for counsel):** Rounds cannot be verified against the commitment.
- **Remediation (documented only):** At start-up verify the legacy_cutoff MAC and sha256(derived seed) == seed_hash; exit on mismatch.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (a) incomplete fix; earlier ids: FM2-006
- **Priority:** 3

### FM3-048 [MEDIUM] Rollback with old signed heads undetected

- **Source ids:** TS3-023
- **Module:** Ledger / audit integrity
- **Code:** casino/wallet.py:160-167 (_verify_snapshot); casino/staff.py:239-257 (verify_audit)
- **Description:** Head signatures prove authenticity, not freshness. Old heads can be copied from any earlier snapshot of the database.
- **Evidence:** executed. T test_t6 rollback_with_old_signed_heads. E r1_misc.log C
- **Preconditions:** Write access and an older copy
- **Evaluator:** MEDIUM
- **Tester:** MEDIUM
- **Tech Lead decision:** ACCEPT, MEDIUM. Putting an older whole copy of the database back verified clean.
- **Business impact:** A tail of transactions plus staff actions can vanish.
- **Financial impact:** Any recent transactions (all-or-nothing from a point in time).
- **Security impact:** Needs file access and an older copy, not the key.
- **Legal impact (for counsel):** None stated.
- **Remediation (documented only):** Send signed heads periodically to a separate append-only store and compare. PSP reconciliation would show the missing payment.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (a) incomplete fix; earlier ids: FM-017
- **Priority:** 3

### FM3-049 [MEDIUM] Double-click credits twice

- **Source ids:** TS3-030
- **Module:** Back office UI
- **Code:** casino/web/backoffice.html:168-173 (credit)
- **Description:** A new idempotency key is generated per click and the button is not disabled.
- **Evidence:** executed in a browser. T ui3.log. E r1 ui.log
- **Preconditions:** Finance user double-clicks
- **Evaluator:** MEDIUM
- **Tester:** MEDIUM
- **Tech Lead decision:** ACCEPT, MEDIUM. Double-click in a browser: 201 and 201.
- **Business impact:** Duplicate staff credits, with no debit function to undo them (TS3-005).
- **Financial impact:** Up to the approval threshold.
- **Security impact:** None stated.
- **Legal impact (for counsel):** None stated.
- **Remediation (documented only):** One key per form opening; disable the button while pending.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (a) incomplete fix; earlier ids: FM2-023
- **Priority:** 2

### FM3-050 [MEDIUM] RG markers mix coins; limit hits unseen

- **Source ids:** TS3-031
- **Module:** ETL responsible gaming
- **Code:** etl/jobs/gold_rg_features.py:25-29 (stakes, net loss), 47-52 (markers); casino/sweeps.py:308-309 (purchase)
- **Description:** Stake escalation and net loss combine GC (no value) with SC. A sweepstakes purchase refused by the daily limit emits nothing, so limit_hits is always 0.
- **Evidence:** executed. T test_t7 rg_markers. E r1_etl.log, r1_misc.log J
- **Preconditions:** Sweepstakes mode
- **Evaluator:** MEDIUM
- **Tester:** MEDIUM
- **Tech Lead decision:** ACCEPT, MEDIUM. Gold and Sweeps stakes were added together in one figure (57,740).
- **Business impact:** False alerts, and real limit-chasing missed.
- **Financial impact:** None stated.
- **Security impact:** None stated.
- **Legal impact (for counsel):** RG monitoring.
- **Remediation (documented only):** Group by currency; emit payment.blocked in purchase().
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (a) incomplete fix; earlier ids: FM-029, FM-038
- **Priority:** 4

### FM3-051 [MEDIUM] Open round blocks seed rotation

- **Source ids:** TS3-039
- **Module:** Fairness / recovery
- **Code:** casino/games.py:324-338 (rotate_seed)
- **Description:** A single player who keeps a round open prevents rotation, so players cannot get the seed revealed.
- **Evidence:** executed, modelled. T test_t4 one_open_round, rotation_model.log, r2_misc.log F. E r1_misc.log F, G
- **Preconditions:** Any open table round
- **Evaluator:** MEDIUM
- **Tester:** LOW → MEDIUM
- **Tech Lead decision:** ACCEPT, MEDIUM. One open round blocks rotation; it is allowed after 25 hours. It matters because rotation is the remedy after a restore.
- **Business impact:** Rounds stay unverifiable.
- **Financial impact:** None stated.
- **Security impact:** None stated.
- **Legal impact (for counsel):** None stated.
- **Remediation (documented only):** Bind open rounds to their own seed id and allow rotation.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (a) incomplete fix; earlier ids: FM-026
- **Priority:** 5

### FM3-052 [MEDIUM] Deleted newest rows forgotten after a write

- **Source ids:** TS3-044
- **Module:** Ledger / audit integrity
- **Code:** casino/wallet.py:337-351 (post); casino/staff.py:225-237 (audit)
- **Description:** If the newest rows are deleted, the next normal write on the same accounts signs a new head and every check passes again.
- **Evidence:** executed. T r2_misc.log A, B; r4.log. E r3.log
- **Preconditions:** Write access; row still newest on every account it touched
- **Evaluator:** MEDIUM
- **Tester:** MEDIUM
- **Tech Lead decision:** ACCEPT, MEDIUM. A 50.00 SC staff credit was erased; one ordinary credit to the same player made every chain and the audit log verify again. The gap in audit ids remains as a trace.
- **Business impact:** Recent entries can vanish.
- **Financial impact:** A credit can be hidden after use.
- **Security impact:** Tamper evidence defeated; needs database write access.
- **Legal impact (for counsel):** Record-keeping.
- **Remediation (documented only):** Before writing, check that the last row matches the signed head; keep an outside copy of the heads.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (a) incomplete fix; earlier ids: FM-017, FM2-013
- **Priority:** 3

### FM3-053 [MEDIUM] A full disk damages an event file for good and stops all reporting afterwards

- **Source ids:** TL3-002
- **Module:** Event outbox / ETL
- **Code:** casino/infra.py EventBus.publish; casino/wallet.py flush_outbox (241-252); etl/jobs/bronze_ingest.py event_id check
- **Description:** If a write fails part way, half a line stays in the file. The retry is added to the same line. The first pipeline job then fails its 'event_id is not null' check on every later run.
- **Evidence:** t11_new2.log: one merged line after the disk filled and was freed. t12_etl.log: the pipeline stops after bronze_ingest on that lake and on a hand-made torn line.
- **Preconditions:** Disk full (one free account can cause it, F24) or a crash during a write
- **Evaluator:** Not raised
- **Tester:** Not raised
- **Tech Lead decision:** NEW, MEDIUM. Missed by both agents.
- **Business impact:** No regulator, AML or finance reports until someone repairs the file by hand
- **Financial impact:** Reporting only; the ledger was intact
- **Security impact:** Extends FM3-012 beyond the attack
- **Legal impact (for counsel):** Late or missing reports
- **Remediation (documented only):** Write to a temporary file or check the last byte before appending; quarantine bad lines instead of failing
- **Testing required:** Fault injection on short writes
- **Verification:** EXECUTED by Tech Lead; not checked by anyone else
- **Origin:** (c) old, never seen before; earlier ids: -
- **Priority:** 7

### FM3-054 [MEDIUM] Gaming tax is worked out per game with losses ignored, so it does not match the reported revenue

- **Source ids:** TL3-003
- **Module:** ETL tax
- **Code:** etl/jobs/gold_ggr.py (gaming_tax column); etl/jobs/gold_regulatory_report.py (sum of gaming_tax)
- **Description:** Tax is floored at zero for each game and day and then added up. A game that lost money does not reduce the tax base.
- **Evidence:** t12_etl.log: reported revenue 0, reported tax 1,500 at a 15% rate.
- **Preconditions:** Cash jurisdictions; the sweepstakes rate is 0 today
- **Evaluator:** Not raised
- **Tester:** Not raised
- **Tech Lead decision:** NEW, MEDIUM. Missed by both agents.
- **Business impact:** Tax return disagrees with its own revenue line
- **Financial impact:** Tax overstated
- **Security impact:** None
- **Legal impact (for counsel):** Whether offset is allowed depends on the jurisdiction: tax adviser
- **Remediation (documented only):** Make the base a per-jurisdiction rule and compute it at the level that rule sets
- **Testing required:** Winning and losing games on one day
- **Verification:** EXECUTED by Tech Lead; not checked by anyone else
- **Origin:** (c) old, never seen before; earlier ids: FM-029 (related)
- **Priority:** 4

### FM3-055 [MEDIUM] The read-only staff role can recover hidden player names and read suspension notes and free-entry codes

- **Source ids:** TL3-004
- **Module:** Back office access control
- **Code:** casino/api.py bo_players (search on lower(p.name)), bo_player
- **Description:** Names are masked for the viewer role, but the search matches the real name, so it can be guessed letter by letter. The profile also returns the suspension reason, AML cases and free-entry codes unmasked.
- **Evidence:** t9_controls.log: 'zelda quirkmeister' recovered in 265 searches from a masked 'Z*** Q***'; the note 'fraud ring - SAR filed' and a code were returned to the viewer.
- **Preconditions:** A viewer login
- **Evaluator:** Not raised
- **Tester:** Not raised
- **Tech Lead decision:** NEW, MEDIUM. Missed by both agents.
- **Business impact:** The masking promise does not hold
- **Financial impact:** None
- **Security impact:** Low-privilege access to personal data
- **Legal impact (for counsel):** Privacy and report confidentiality; counsel
- **Remediation (documented only):** Search names only for support and above; mask notes, cases and codes
- **Testing required:** Role matrix test on every back-office field
- **Verification:** EXECUTED by Tech Lead; not checked by anyone else
- **Origin:** (a) incomplete fix; earlier ids: FM-033
- **Priority:** 6

### FM3-056 [MEDIUM] Anyone can slow the site with the public configuration page

- **Source ids:** TL3-005
- **Module:** API / availability
- **Code:** casino/api.py config (353-376), serialize
- **Description:** /api/config needs no login, has no limit, takes about 25 ms and runs under the single global lock, so about 40 requests a second use the whole server.
- **Evidence:** t6_live.log: 20 clients raised a player's shot from 9 ms to a median of 409 ms.
- **Preconditions:** None
- **Evaluator:** Not raised
- **Tester:** Not raised
- **Tech Lead decision:** NEW, MEDIUM. Missed by both agents.
- **Business impact:** Lag for all players
- **Financial impact:** Lost play
- **Security impact:** Unauthenticated denial of service, weaker than FM3-006
- **Legal impact (for counsel):** None
- **Remediation (documented only):** Cache the answer, serve it outside the lock, add a per-address limit
- **Testing required:** Load test of every public route
- **Verification:** EXECUTED by Tech Lead; not checked by anyone else
- **Origin:** (c) old, never seen before; earlier ids: FM-058, FM2-028
- **Priority:** 1

### FM3-057 [MEDIUM] The only purchase limit can be raised by the player to any amount after 24 hours

- **Source ids:** TL3-006
- **Module:** Responsible gaming / fraud limits
- **Code:** casino/compliance.py set_deposit_limit; casino/api.py ui_limit
- **Description:** There is no operator ceiling. The $5,000 daily figure used in both agents' loss estimates is a default, not a cap.
- **Evidence:** t16_misc.log: 120 packages ($11,998.80) in one day after raising the limit; no AML case. t10_new.log: a limit of $10 billion was accepted.
- **Preconditions:** 24-hour wait
- **Evaluator:** Not raised
- **Tester:** Not raised
- **Tech Lead decision:** NEW, MEDIUM. Missed by both agents.
- **Business impact:** No affordability or fraud ceiling
- **Financial impact:** Raises exposure per account; redemption limits still apply
- **Security impact:** Helps the combined chain
- **Legal impact (for counsel):** Responsible-gaming rules; jurisdiction-dependent
- **Remediation (documented only):** Operator maximum, staff review above it
- **Testing required:** Raise, wait, purchase above the ceiling
- **Verification:** EXECUTED by Tech Lead; not checked by anyone else
- **Origin:** (c) old, never seen before; earlier ids: FM-038
- **Priority:** 4

### FM3-058 [MEDIUM] A '#' in the folder name makes backups empty while they report success, and breaks monitoring

- **Source ids:** TL3-009
- **Module:** Monitoring / deployment
- **Code:** casino/monitor.py _conn; tools/backup_db.py
- **Description:** The database path is put into a web-style address without escaping, so everything after '#' is dropped and a different, empty file is opened. The backup tool then copies that empty file and prints 'integrity ok'.
- **Evidence:** t10_new.log: in a folder named 'C# casino...' the monitor failed and the summary and health pages returned 500; a '%20' name also failed. t18_final.log: the backup tool exited 0 with 'integrity ok' and the backup had 0 tables.
- **Preconditions:** Such a folder name (possible on Windows, where the launcher uses its own folder)
- **Evaluator:** Not raised
- **Tester:** Not raised
- **Tech Lead decision:** NEW, MEDIUM. Missed by both agents.
- **Business impact:** No monitoring; backups that cannot restore anything
- **Financial impact:** Loss of all balances if the backup is ever needed
- **Security impact:** Silent loss of checks
- **Legal impact (for counsel):** None
- **Remediation (documented only):** Build the address with Path.as_uri(); make the backup tool compare row counts with the source
- **Testing required:** Folders with #, %, ? and spaces
- **Verification:** EXECUTED by Tech Lead; not checked by anyone else
- **Origin:** (c) old, never seen before; earlier ids: -
- **Priority:** 7

### FM3-059 [LOW] Broken audit chain raises no alert

- **Source ids:** EV3-039
- **Module:** Monitoring
- **Code:** casino/monitor.py:158-201 (run_once); casino/api.py:603 (bo_health)
- **Description:** The background monitor never checks the audit chain; it only shows when someone opens the page.
- **Evidence:** executed. E e01_ledger.log E1d. T test_v1 test_val_039
- **Preconditions:** Tampering or a fork
- **Evaluator:** LOW
- **Tester:** LOW
- **Tech Lead decision:** ACCEPT, LOW. verify_audit() False, alert list empty.
- **Business impact:** Late discovery.
- **Financial impact:** None stated.
- **Security impact:** Weak detection.
- **Legal impact (for counsel):** Audit trail.
- **Remediation (documented only):** Check it in run_once and send a critical alert.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (a) incomplete fix; earlier ids: FM2-013
- **Priority:** 7

### FM3-060 [LOW] Only 9 of 73 games have a two-sided check

- **Source ids:** EV3-040
- **Module:** Monitoring
- **Code:** casino/monitor.py:25-27 (EXPECTED_RTP); casino/monitor.py:258-288 (_games)
- **Description:** Slots, cards and jackpot games are only flagged above 100%. A game paying far too little, or 99% instead of 95%, is not noticed.
- **Evidence:** executed. E e12_act.log. T test_v1 test_val_040
- **Preconditions:** None
- **Evaluator:** LOW
- **Tester:** LOW
- **Tech Lead decision:** ACCEPT, LOW. 9 of 73 confirmed. The one-sided 'players win too much' check does cover all games.
- **Business impact:** Mis-set games go unseen.
- **Financial impact:** Slow leakage.
- **Security impact:** None stated.
- **Legal impact (for counsel):** Fairness monitoring.
- **Remediation (documented only):** Generate expected values from the exact calculation and the active setting.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (a) incomplete fix; earlier ids: FM-028
- **Priority:** 7

### FM3-061 [LOW] Malformed Unicode gives 500

- **Source ids:** EV3-041
- **Module:** API
- **Code:** casino/auth.py:36-37 (_hash); casino/api.py:404-421 (login)
- **Description:** A lone surrogate reaches encode() and raises.
- **Evidence:** executed. E e04_api.log. T test_v1 test_val_041_042
- **Preconditions:** None
- **Evaluator:** LOW
- **Tester:** LOW
- **Tech Lead decision:** ACCEPT, LOW. 500 reproduced.
- **Business impact:** Noise in error alerts.
- **Financial impact:** None stated.
- **Security impact:** Can trigger the error-spike alert.
- **Legal impact (for counsel):** None stated.
- **Remediation (documented only):** Reject surrogates in the request model.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (a) incomplete fix; earlier ids: FM-048, FM2-032
- **Priority:** 7

### FM3-062 [LOW] Empty name and year-1 birth dates accepted

- **Source ids:** EV3-042
- **Module:** Onboarding
- **Code:** casino/api.py:112-119 (SignupIn); casino/platform.py:190-194 (register)
- **Description:** No plausibility checks. A sanctions-rejected sweepstakes account is still enrolled and credited.
- **Evidence:** executed. E e04_api.log, e03_sweeps.log. T test_v1 041_042, 009
- **Preconditions:** None
- **Evaluator:** LOW
- **Tester:** LOW
- **Tech Lead decision:** ACCEPT, LOW. Empty name and year 0001 were accepted and shown as 'verified'.
- **Business impact:** Bad data.
- **Financial impact:** Phantom balances.
- **Security impact:** None stated.
- **Legal impact (for counsel):** Holding data of rejected people needs a retention rule.
- **Remediation (documented only):** Validate name and age range; credit only after KYC passes.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (c) old, never seen before; earlier ids: -
- **Priority:** 4

### FM3-063 [LOW] Double offered, then refused

- **Source ids:** EV3-043, TS3-033
- **Module:** Game rules / UI
- **Code:** casino/games.py:630-632 (act); casino/table_games.py:227-233 (Blackjack.view); casino/table_games.py:421 (BlackjackPro.view)
- **Description:** The view lists 'double' without checking the stake limit.
- **Evidence:** executed. E e05_games.log E17b. T test_t5 double_offered, ui3.log
- **Preconditions:** Stake above half the maximum
- **Evaluator:** LOW
- **Tester:** LOW
- **Tech Lead decision:** ACCEPT, LOW. 'double' offered at a 300.00 stake, then refused.
- **Business impact:** Player cannot make the move the game offers.
- **Financial impact:** Slightly worse return for high stakes.
- **Security impact:** None stated.
- **Legal impact (for counsel):** Fairness of rules.
- **Remediation (documented only):** Allow doubling to 2x the maximum, or hide the action and say why.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (c) old, never seen before; earlier ids: -
- **Priority:** 5

### FM3-064 [LOW] Round actions not idempotent; page sends no key

- **Source ids:** EV3-044, TS3-034
- **Module:** Game API
- **Code:** casino/api.py:484-488 (ui_act); casino/games.py:536-555 (_stored_round); casino/web/index.html:3168; casino/web/index.html:2878; casino/web/index.html:3237
- **Description:** A retried 'hit' after a lost response draws again. The API supports a key for new rounds but the page does not use it.
- **Evidence:** executed, read. E e12_act.log. T test_t5 retry_after_double, idempotency_ignores_coin; test_t8 ui_never_sends; test_v1 044
- **Preconditions:** Lost reply
- **Evaluator:** LOW
- **Tester:** LOW
- **Tech Lead decision:** ACCEPT, LOW. Seen in a browser: the play request carries no idempotency key.
- **Business impact:** Unwanted moves on bad networks.
- **Financial impact:** One stake.
- **Security impact:** None stated.
- **Legal impact (for counsel):** Disputes.
- **Remediation (documented only):** Send an action sequence number and a play key.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (a) incomplete fix; earlier ids: FM2-022
- **Priority:** 7

### FM3-065 [LOW] Stated returns wrong for some games

- **Source ids:** EV3-045
- **Module:** Game maths / docs
- **Code:** casino/table_games.py:15-16; casino/games.py:16-21; README.md:136; README.md:238; casino/web/index.html:2693
- **Description:** Documentation gives about 95.9% for the Pairs side bet and about 96% for Dragonfire Throne, Gold of the Titans and Bingo Big Spin Booster.
- **Correction to the agents' text:** The Gold of the Titans figure is not wrong at stakes up to 10.00.
- **Evidence:** calculated, simulated. E e05_games.log, e06_rtp_2400k.log. T test_v1 test_val_045, rtp.log
- **Preconditions:** None
- **Evaluator:** LOW
- **Tester:** LOW
- **Tech Lead decision:** ACCEPT, LOW. Accepted as corrected by the Tester.
- **Business impact:** Wrong figures in documentation; the exact-return test excludes the bespoke engines.
- **Financial impact:** None stated.
- **Security impact:** None stated.
- **Legal impact (for counsel):** Disclosure accuracy.
- **Remediation (documented only):** Correct the figures or the pays; add exact or large-sample tests for the bespoke engines.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** ACCEPTED on both agents' evidence; not re-run by Tech Lead
- **Origin:** (a) incomplete fix; earlier ids: FM2-030
- **Priority:** 5

### FM3-066 [LOW] Page text contradicts the server

- **Source ids:** EV3-046, TS3-042
- **Module:** UI / docs
- **Code:** casino/web/index.html:892; casino/web/index.html:1338; casino/web/index.html:1518; casino/web/index.html:3463; casino/web/backoffice.html:214; casino/web/backoffice.html:221; run.bat, run_trial.bat, reset.bat, Makefile (TS3-042 e, f)
- **Description:** Static text shows the literal '${GAME_COUNT}' in cash mode; the page allows 8-character passwords (server 10); stake buttons go down to 0.10 (minimum 1.00); staff help says fee 0-100 (server 0-50) and calls age_min 'Reserved' although platform.py L188 uses it.
- **Evidence:** read; part in a browser. E reading. T ui1.log, ui4.log
- **Preconditions:** None
- **Evaluator:** LOW
- **Tester:** LOW
- **Tech Lead decision:** ACCEPT, LOW. Text mismatches read.
- **Business impact:** Confusion.
- **Financial impact:** None stated.
- **Security impact:** None stated.
- **Legal impact (for counsel):** None stated.
- **Remediation (documented only):** Generate limits from /api/config.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** READ by Tech Lead, executed by the agents
- **Origin:** (c) old, never seen before; earlier ids: -
- **Priority:** 10

### FM3-067 [LOW] Docs and test tools drifted

- **Source ids:** EV3-047
- **Module:** Docs / tests
- **Code:** README.md:67; README.md:212; README.md:335; README.md:373; tools/stress_test.py:45; tools/browser_smoke.py:139-140; tools/e2e_audit.py:202; tools/e2e_audit.py:238; tools/e2e_audit.py:339; tools/e2e_audit.py:516
- **Description:** stress_test.py uses a 9-character password the server refuses, although README tells operators to run it before inviting people. browser_smoke.py expects shooter_rtp values that are now always empty. README contradicts itself on sweepstakes reconciliation. Three e2e checks cannot fail ('or True', literal True). Several tests send option 'side', which coin-flip ignores.
- **Correction to the agents' text:** Four checks cannot fail, not three.
- **Evidence:** executed, read. E e10_misc.log. T test_v1 test_val_047
- **Preconditions:** None
- **Evaluator:** LOW
- **Tester:** LOW
- **Tech Lead decision:** ACCEPT, LOW. Documentation drift.
- **Business impact:** False confidence.
- **Financial impact:** None stated.
- **Security impact:** None stated.
- **Legal impact (for counsel):** None stated.
- **Remediation (documented only):** Run the tools in CI; remove vacuous checks; reject unknown options.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** ACCEPTED on both agents' evidence; not re-run by Tech Lead
- **Origin:** (c) old, never seen before; earlier ids: -
- **Priority:** 9

### FM3-068 [LOW] Search text unescaped (self-inflicted only)

- **Source ids:** EV3-048
- **Module:** Web security
- **Code:** casino/web/index.html:3088-3096; casino/web/index.html:1267; casino/api.py:276-279
- **Description:** The search box value goes into innerHTML without escH. Only the person typing can trigger it, because no link or stored value fills the box, so it is self-inflicted today. It would run, because inline script is allowed, and could read the 12-hour token. All other user text I traced is escaped.
- **Evidence:** executed by Tester, read by me. E reading. T ui4.log
- **Preconditions:** User types the markup
- **Evaluator:** LOW
- **Tester:** LOW
- **Tech Lead decision:** ACCEPT, LOW. I tried to turn it into an attack on others: the search text comes only from typing and the address-bar pattern cannot set it, so it stays self-inflicted.
- **Business impact:** None today.
- **Financial impact:** Account takeover if an XSS appears.
- **Security impact:** Defence in depth.
- **Legal impact (for counsel):** None stated.
- **Remediation (documented only):** Escape the search text; move scripts to files and use nonces; consider HttpOnly cookies.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** READ by Tech Lead, executed by the agents
- **Origin:** (a) incomplete fix; earlier ids: FM-047
- **Priority:** 1

### FM3-069 [LOW] Stale approvals; suspended player credited

- **Source ids:** EV3-050, TS3-037
- **Module:** Back office
- **Code:** casino/platform.py:345-373 (bo_decide); casino/sweeps.py:539-555 (amoe_review)
- **Description:** Old requests stay executable, and decision-time state is not re-checked for credits.
- **Evidence:** executed. E e02_payments.log E39. T test_t8 approved_credit, test_t4 amoe_can_be_credited, test_v1 test_val_050
- **Preconditions:** Old or outdated request
- **Evaluator:** INFORMATIONAL → LOW
- **Tester:** LOW
- **Tech Lead decision:** ACCEPT, LOW. A credit was approved for a player suspended after the request.
- **Business impact:** Stale decisions.
- **Financial impact:** Funds remain unwithdrawable while suspended.
- **Security impact:** None stated.
- **Legal impact (for counsel):** None stated.
- **Remediation (documented only):** Expire requests; re-check at decision.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (a) incomplete fix; earlier ids: FM2-023
- **Priority:** 2

### FM3-070 [LOW] Double-click sends two deposits or withdrawals

- **Source ids:** EV3-052
- **Module:** Player UI (cash)
- **Code:** casino/web/index.html:1487-1505
- **Description:** Each click creates a new key, so a double-click on Deposit or Withdraw sends two operations.
- **Evidence:** executed in a browser. E r1 ui.log. T r2 ui5.log
- **Preconditions:** Cash account ["cash account" = cash mode, or a leftover account with location checking off]
- **Evaluator:** LOW
- **Tester:** LOW
- **Tech Lead decision:** ACCEPT, LOW. Cash mode only.
- **Business impact:** Complaints and refunds.
- **Financial impact:** Unintended second payment.
- **Security impact:** None.
- **Legal impact (for counsel):** Consumer protection.
- **Remediation (documented only):** Disable the button while busy and reuse the key.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** ACCEPTED on both agents' evidence; not re-run by Tech Lead
- **Origin:** (c) old, never seen before; earlier ids: -
- **Priority:** 2

### FM3-071 [LOW] Payout reported on the request date

- **Source ids:** EV3-053
- **Module:** ETL regulatory
- **Code:** etl/jobs/gold_regulatory_report.py:29-34 (run)
- **Description:** A cash withdrawal held for days is reported on the day it was requested, not paid.
- **Evidence:** executed. E r1_etl.log. T r2_etl.log
- **Preconditions:** Cash withdrawal held, then paid ["cash account" = cash mode, or a leftover account with location checking off]
- **Evaluator:** LOW
- **Tester:** LOW
- **Tech Lead decision:** ACCEPT, LOW. Requested 1 January, paid 4 January, reported on 1 January.
- **Business impact:** Daily figures do not match cash movement.
- **Financial impact:** None direct.
- **Security impact:** None.
- **Legal impact (for counsel):** Report accuracy; jurisdiction-dependent.
- **Remediation (documented only):** Report by paid date.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (c) old, never seen before; earlier ids: -
- **Priority:** 4

### FM3-072 [LOW] Partial settings change resets other fields

- **Source ids:** EV3-057
- **Module:** Settings validation
- **Code:** casino/sweeps.py:157 (_validate)
- **Description:** A setting sent with some fields missing gets factory values for them.
- **Evidence:** executed. E r3.log sweep 1. T r4.log
- **Preconditions:** Field missing, through the API or deleted in the page's JSON editor
- **Evaluator:** LOW
- **Tester:** LOW
- **Tech Lead decision:** ACCEPT, LOW. Changing one field restored the placeholder address and 5 SC.
- **Business impact:** Approved change does more than shown.
- **Financial impact:** Fee or limit can revert silently.
- **Security impact:** None.
- **Legal impact (for counsel):** The free-entry address can revert to the placeholder.
- **Remediation (documented only):** Merge with the current value and show the full result to the approver.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (c) old, never seen before; earlier ids: -
- **Priority:** 9

### FM3-073 [LOW] Prod starts with two-person control off or one admin

- **Source ids:** EV3-058
- **Module:** Start-up checks
- **Code:** casino/platform.py:65-85 (startup_problems)
- **Description:** Production starts with two-person control off, or with a single non-admin account.
- **Evidence:** executed. E r3.log sweep 6. T r4.log
- **Preconditions:** Operator setting for two-person mode; none for the missing-admin case
- **Evaluator:** LOW
- **Tester:** LOW
- **Tech Lead decision:** ACCEPT, LOW. No start-up problem with two-person control off and one account.
- **Business impact:** Weak control goes unnoticed.
- **Financial impact:** One person can mint and pay.
- **Security impact:** Control bypass by configuration.
- **Legal impact (for counsel):** Control evidence.
- **Remediation (documented only):** Require two active admins and an explicit acknowledgement to switch the control off.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (c) old, never seen before; earlier ids: FM-005 (related)
- **Priority:** 1

### FM3-074 [LOW] AML case lost in a crash

- **Source ids:** TS3-014
- **Module:** Payments / AML
- **Code:** casino/payments.py:194-208 (_complete_deposit); casino/sweeps.py:352-354 (_complete_purchase)
- **Description:** open_case() runs after the ledger transaction commits, and an idempotent retry returns early.
- **Evidence:** executed. T test_t1 kill_after_ledger_commit, r2_misc.log G. E r1_etl.log
- **Preconditions:** Crash in a millisecond window; cash account ["cash account" = cash mode, or a leftover account with location checking off]
- **Evaluator:** LOW
- **Tester:** MEDIUM → LOW
- **Tech Lead decision:** ACCEPT, LOW. Accepted at LOW.
- **Business impact:** Silent AML miss.
- **Financial impact:** None stated.
- **Security impact:** None stated.
- **Legal impact (for counsel):** Incomplete AML record.
- **Remediation (documented only):** Open the case inside the same atomic block.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** ACCEPTED on both agents' evidence; not re-run by Tech Lead
- **Origin:** (a) incomplete fix; earlier ids: FM-046, FM2-026
- **Priority:** 4

### FM3-075 [LOW] False tamper alarm after an upgrade

- **Source ids:** TS3-032
- **Module:** Upgrade
- **Code:** casino/wallet.py:166-167 (_verify_snapshot); casino/wallet.py:266-273 (_ensure_balance_row)
- **Description:** Missing cache rows are treated as drift.
- **Evidence:** executed. T test_t8 upgrade_without_balance_cache. E r1_misc.log E
- **Preconditions:** Database older than the balance cache
- **Evaluator:** LOW
- **Tester:** LOW
- **Tech Lead decision:** ACCEPT, LOW. Two accounts flagged after a simulated upgrade.
- **Business impact:** False alarm; accounts nobody touches stay flagged.
- **Financial impact:** None stated.
- **Security impact:** None stated.
- **Legal impact (for counsel):** None stated.
- **Remediation (documented only):** Seed all balance rows at start-up.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (b) caused by a fix; earlier ids: FM2-005
- **Priority:** 7

### FM3-076 [LOW] GC balance labelled SC

- **Source ids:** TS3-035
- **Module:** Player UI
- **Code:** casino/web/index.html (actRound, setBalance, coinSeg)
- **Description:** The round settles in its own coin but is displayed under the selected one.
- **Evidence:** read; browser by Tester. T ui3.log, screens/coin_switch.png. E reading only
- **Preconditions:** Coin switched with a round open
- **Evaluator:** LOW
- **Tester:** LOW
- **Tech Lead decision:** ACCEPT, LOW. Display only.
- **Business impact:** Player may believe they hold $149,000.
- **Financial impact:** Display only.
- **Security impact:** None stated.
- **Legal impact (for counsel):** Misleading balance.
- **Remediation (documented only):** Use r.coin to choose the balance and label.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** ACCEPTED on both agents' evidence; not re-run by Tech Lead
- **Origin:** (c) old, never seen before; earlier ids: -
- **Priority:** 10

### FM3-077 [LOW] Operational security gaps (part a: MEDIUM)

- **Source ids:** TS3-038
- **Module:** Security operations
- **Code:** casino/api.py:555-568 (staff_login); casino/api.py:340-342 (healthz); casino/api.py:652-655 (bo_sweeps_set); casino/platform.py:65-85 (startup_problems); casino/sweeps.py:145 (_validate)
- **Description:** (a) 5 failures lock every staff member at that address; (b) failed staff logins are not in the audit log; (c) malformed vip setting -> 500; (d) /healthz is OK with a dead database; (e) no start-up warning when a geo header is set but CASINO_TRUST_PROXY is not, so all visitors share one rate-limit address.
- **Evidence:** executed in part, read. T test_t3, test_t8. E r1_disk.log (healthz), reading; parts a, c, e under EV3-025/027
- **Preconditions:** Varies by part
- **Evaluator:** LOW; part a MEDIUM
- **Tester:** LOW; part a MEDIUM
- **Tech Lead decision:** MODIFY, LOW. Split: part (a) duplicates FM3-026 and part (c) duplicates FM3-028, and both are rated there. What remains (failed staff logins not in the audit log, /healthz green with a dead database, no proxy warning) is LOW. This removes the 'LOW but part MEDIUM' rating.
- **Business impact:** Lock-outs, blind spots.
- **Financial impact:** None stated.
- **Security impact:** Low.
- **Legal impact (for counsel):** None stated.
- **Remediation (documented only):** Address individually.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** READ by Tech Lead, executed by the agents
- **Origin:** (a) incomplete fix; earlier ids: FM-031, FM2-013
- **Priority:** 1

### FM3-078 [LOW] Recorded return differs from actual

- **Source ids:** TS3-040
- **Module:** Game maths
- **Code:** casino/games.py:128 (RTP_MAX_BP); casino/games.py:462 (play_game); casino/slots.py (paytables)
- **Description:** At the default setting the exact returns run from 94.10% (blue-dragon) to 97.48% (diamond-dash), yet every round is recorded as 9600.
- **Evidence:** calculated. T rtp.log. E reading; e11_exact.log
- **Preconditions:** None
- **Evaluator:** LOW
- **Tester:** LOW
- **Tech Lead decision:** ACCEPT, LOW. Accepted.
- **Business impact:** Recorded figure is inaccurate.
- **Financial impact:** Up to 1.5 points.
- **Security impact:** None stated.
- **Legal impact (for counsel):** Certified maths needed.
- **Remediation (documented only):** Store the designed return per game and scale from it.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** ACCEPTED on both agents' evidence; not re-run by Tech Lead
- **Origin:** (a) incomplete fix; earlier ids: FM-027
- **Priority:** 5

### FM3-079 [LOW] No constraints or tamper evidence on other tables

- **Source ids:** TS3-041
- **Module:** Database
- **Code:** casino/payments.py:21-58 (SCHEMA); casino/sweeps.py:85-104 (__init__); casino/games.py:45-102 (SCHEMA); casino/compliance.py:14-40 (SCHEMA)
- **Description:** No CHECK or foreign keys outside postings. Exclusions, staff roles, play-through and jackpot pools can be edited unnoticed; the jackpot liability is not in the ledger.
- **Evidence:** read; executed by Tester. T test_t6 missing_constraints, eligibility_state; test_t5 jackpot_pool. E reading only
- **Preconditions:** Database write access
- **Evaluator:** LOW
- **Tester:** LOW
- **Tech Lead decision:** ACCEPT, LOW. A redemption row with a negative amount, unknown player and nonsense status was accepted.
- **Business impact:** Weak last line of defence.
- **Financial impact:** None stated.
- **Security impact:** Needs file access.
- **Legal impact (for counsel):** None stated.
- **Remediation (documented only):** Add constraints; log role and exclusion changes in the chained audit; book jackpot contributions to a liability account.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (c) old, never seen before; earlier ids: -
- **Priority:** 3

### FM3-080 [LOW] Staff action and audit row saved separately

- **Source ids:** TS3-045
- **Module:** Back office / audit
- **Code:** casino/platform.py:380-383 (bo_review_withdrawal); casino/platform.py:424-426 (bo_review_redemption); casino/platform.py:430-435 (bo_review_amoe); casino/platform.py:399-400 (bo_suspend); casino/platform.py:390-392 (bo_resolve_aml_case)
- **Description:** The action is saved first and the audit row second. An error between them leaves no audit row.
- **Evidence:** executed. T crash_sweep.log, r4.log. E r3.log
- **Preconditions:** Crash or audit write error
- **Evaluator:** LOW
- **Tester:** LOW
- **Tech Lead decision:** ACCEPT, LOW. Redemption paid, zero audit rows, after an ordinary database error.
- **Business impact:** Gaps in the trail.
- **Financial impact:** None direct.
- **Security impact:** Unlogged staff action.
- **Legal impact (for counsel):** Record-keeping.
- **Remediation (documented only):** Write both in one transaction.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (a) incomplete fix; earlier ids: FM2-013
- **Priority:** 3

### FM3-081 [LOW] Cash model live for old accounts in sweepstakes-only prod

- **Source ids:** TS3-046
- **Module:** Configuration (cash mode)
- **Code:** casino/platform.py:177 (register); casino/api.py:458-464 (ui_deposit); casino/api.py:466-472 (ui_withdraw); casino/platform.py:40
- **Description:** Accounts created in cash mode can still deposit, play and withdraw when the site runs sweepstakes-only.
- **Evidence:** executed. T r2_misc.log C, r4.log. E r3.log
- **Preconditions:** Leftover cash accounts AND location checking off
- **Evaluator:** LOW
- **Tester:** MEDIUM → LOW
- **Tech Lead decision:** ACCEPT, LOW. An old cash account's deposit returned 201 under a sweepstakes-only setting. LOW is right; MEDIUM once a real cash licence is configured.
- **Business impact:** Unintended product stays open.
- **Financial impact:** Mock money only today.
- **Security impact:** None.
- **Legal impact (for counsel):** Unlicensed cash play if a real licence entry is added; counsel.
- **Remediation (documented only):** Refuse cash routes in sweepstakes-only mode; warn at start-up.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (c) old, never seen before; earlier ids: FM2-017 (related)
- **Priority:** 2

### FM3-082 [LOW] Stale approval overwrites a newer setting

- **Source ids:** TS3-047
- **Module:** Back office settings
- **Code:** casino/platform.py:365-369 (bo_decide); casino/platform.py:407-415 (bo_set_sweeps_setting)
- **Description:** Requests do not expire and are not compared with the live value, so an old one can overwrite a newer one.
- **Evidence:** executed. T r2_misc.log H. E r3.log
- **Preconditions:** Two overlapping requests
- **Evaluator:** LOW
- **Tester:** LOW
- **Tech Lead decision:** ACCEPT, LOW. The older request (5) overwrote the newer approved value (2).
- **Business impact:** Wrong setting goes live.
- **Financial impact:** Depends on the setting.
- **Security impact:** None.
- **Legal impact (for counsel):** None.
- **Remediation (documented only):** Refuse approval if the current value differs from the one shown.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (a) incomplete fix; earlier ids: FM2-008
- **Priority:** 9

### FM3-083 [LOW] A slow alert service freezes the game while staff look at the health page

- **Source ids:** TL3-007
- **Module:** Monitoring
- **Code:** casino/monitor.py _notify, fresh; casino/api.py bo_health
- **Description:** Alerts are sent inside the staff request while the global lock is held, with waits of 5 s for the webhook and 10 s for e-mail, per alert.
- **Evidence:** t11b.log: a player's shot waited 9.8 s while the health page was opened.
- **Preconditions:** Alert webhook or e-mail set up and slow; an alert starts or clears
- **Evaluator:** Not raised
- **Tester:** Not raised
- **Tech Lead decision:** NEW, LOW. Missed by both agents.
- **Business impact:** Freeze during an incident
- **Financial impact:** None
- **Security impact:** None
- **Legal impact (for counsel):** None
- **Remediation (documented only):** Send alerts only from the background thread
- **Testing required:** Slow and dead webhook
- **Verification:** EXECUTED by Tech Lead; not checked by anyone else
- **Origin:** (c) old, never seen before; earlier ids: FM-028
- **Priority:** 8

### FM3-084 [LOW] Support staff can lift a fraud suspension alone and without a reason

- **Source ids:** TL3-008
- **Module:** Back office
- **Code:** casino/platform.py bo_suspend; casino/api.py bo_suspend
- **Description:** Suspension is the only hold staff have in sweepstakes mode. The lowest active role can remove one set by an admin. The action is logged.
- **Evidence:** t9_controls.log: support reinstated a player an admin had suspended; reason stored as empty.
- **Preconditions:** A support login
- **Evaluator:** Not raised
- **Tester:** Not raised
- **Tech Lead decision:** NEW, LOW. Missed by both agents.
- **Business impact:** Hold released by mistake or collusion
- **Financial impact:** A payout can then be approved
- **Security impact:** Weak separation of duties
- **Legal impact (for counsel):** AML hold evidence
- **Remediation (documented only):** Require a reason and finance or admin role for fraud and AML suspensions
- **Testing required:** Role matrix
- **Verification:** EXECUTED by Tech Lead; not checked by anyone else
- **Origin:** (c) old, never seen before; earlier ids: -
- **Priority:** 1

### FM3-085 [LOW] Windows launchers have untested weak points

- **Source ids:** TL3-010
- **Module:** Windows launchers
- **Code:** run.bat, run_trial.bat, reset.bat (LF line endings; the other two use CRLF); run_trial.bat line 6 (checks only that python.exe exists); run.bat (no setlocal)
- **Description:** (1) Three of five launchers have Unix line endings; Windows batch files with labels and goto can misbehave with them. (2) If the first install is interrupted, run_trial.bat skips installing on every later run. (3) run.bat leaves its settings in the open command window. (4) reset.bat run while the server is up could delete the key file but not the open database, and still says 'removed'.
- **Evidence:** File check and reading only. NOT RUN: no Windows machine.
- **Preconditions:** Windows
- **Evaluator:** Not raised
- **Tester:** Not raised
- **Tech Lead decision:** NEW; REQUEST ADDITIONAL TESTING, LOW. Missed by both agents.
- **Business impact:** The owner may be unable to start or may lose the key file
- **Financial impact:** None
- **Security impact:** A lost key makes the ledger unverifiable
- **Legal impact (for counsel):** None
- **Remediation (documented only):** Save all .bat files with CRLF, mark them in .gitattributes, test the install by importing the packages, stop if files remain
- **Testing required:** Run all five launchers on Windows, including interrupted install, second start, and reset while running
- **Verification:** UNVERIFIED on Windows; files read only
- **Origin:** (c) old, never seen before; earlier ids: FM-034 (related)
- **Priority:** 7

### FM3-086 [LOW] Raising the play-through multiplier applies to coins already cleared

- **Source ids:** TL3-011
- **Module:** Sweepstakes settings
- **Code:** casino/sweeps.py overview (need = sc_required x playthrough_x)
- **Description:** The multiplier is applied to the lifetime total, so a change reaches back to old purchases.
- **Evidence:** t10_new.log: a player who had met 1x needed 204.00 more after the change to 3x.
- **Preconditions:** Two admins change the setting
- **Evaluator:** Not raised
- **Tester:** Not raised
- **Tech Lead decision:** NEW, LOW. Missed by both agents.
- **Business impact:** Complaints
- **Financial impact:** Prizes withheld
- **Security impact:** None
- **Legal impact (for counsel):** Unfair-terms question; counsel
- **Remediation (documented only):** Store the multiplier with each grant
- **Testing required:** Change with cleared and uncleared coins
- **Verification:** EXECUTED by Tech Lead; not checked by anyone else
- **Origin:** (c) old, never seen before; earlier ids: -
- **Priority:** 4

### FM3-087 [LOW] No alert when redemptions wait

- **Source ids:** TL3-012
- **Module:** Monitoring
- **Code:** casino/monitor.py run_once (counts held cash withdrawals only)
- **Description:** Redemptions waiting for review raise no alert, however old. The count is visible on the Prizes tab.
- **Evidence:** t10_new.log: no alert after 30 days.
- **Preconditions:** Sweepstakes mode
- **Evaluator:** Not raised
- **Tester:** Not raised
- **Tech Lead decision:** NEW, LOW. Missed by both agents.
- **Business impact:** Late prizes
- **Financial impact:** None
- **Security impact:** None
- **Legal impact (for counsel):** Payment-time promises
- **Remediation (documented only):** Alert on count and age
- **Testing required:** Old pending rows
- **Verification:** EXECUTED by Tech Lead; not checked by anyone else
- **Origin:** (a) incomplete fix; earlier ids: FM2-009
- **Priority:** 7

### FM3-088 [LOW] A winning 98% dice bet pays back less than the stake

- **Source ids:** TL3-013
- **Module:** Game rules
- **Code:** casino/games.py payout_for, play_dice
- **Description:** At target 98 a win on 100 pays 98, and at 97 it pays exactly 100, yet both are shown as wins. This is the Tester's passing test that had no finding.
- **Evidence:** t10_new.log: 98 on 100; return 96.04% at that stake.
- **Preconditions:** Target 97 or 98
- **Evaluator:** Not raised
- **Tester:** Not raised
- **Tech Lead decision:** NEW, LOW. Missed by both agents.
- **Business impact:** Complaints
- **Financial impact:** None material
- **Security impact:** None
- **Legal impact (for counsel):** Description of a 'win'
- **Remediation (documented only):** Limit the target to 96, or show the payout before the bet
- **Testing required:** All targets at several stakes
- **Verification:** EXECUTED by Tech Lead; not checked by anyone else
- **Origin:** (c) old, never seen before; earlier ids: -
- **Priority:** 5

### FM3-089 [LOW] Requests by staff who have left can still be approved

- **Source ids:** TL3-014
- **Module:** Back office approvals
- **Code:** casino/platform.py bo_decide; casino/staff.py set_active
- **Description:** Disabling a staff account does not cancel its open requests.
- **Evidence:** t10_new.log: a 9,000.00 SC credit requested by a disabled admin was approved.
- **Preconditions:** A second admin approves
- **Evaluator:** Not raised
- **Tester:** Not raised
- **Tech Lead decision:** NEW, LOW. Missed by both agents.
- **Business impact:** Leaver's request takes effect
- **Financial impact:** Up to the credit limit
- **Security impact:** Weak off-boarding
- **Legal impact (for counsel):** None
- **Remediation (documented only):** Cancel on disable; check at decision
- **Testing required:** Disable, then approve
- **Verification:** EXECUTED by Tech Lead; not checked by anyone else
- **Origin:** (a) incomplete fix; earlier ids: FM2-008
- **Priority:** 1

### FM3-090 [INFORMATIONAL] Grand jackpot share depends on stake

- **Source ids:** EV3-049
- **Module:** Game maths
- **Code:** casino/slots.py:233-264 (TitanGold)
- **Description:** The Grand pays in full from a 10.00 stake, so its share of the return shrinks as stakes rise above that.
- **Evidence:** calculated. E e14_grand.log. T rtp.log
- **Preconditions:** Stake above 10.00
- **Evaluator:** INFORMATIONAL
- **Tester:** INFORMATIONAL
- **Tech Lead decision:** ACCEPT, INFORMATIONAL. Design consequence.
- **Business impact:** None stated.
- **Financial impact:** None stated.
- **Security impact:** None stated.
- **Legal impact (for counsel):** Disclosure choice.
- **Remediation (documented only):** State return by stake in certified maths.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** ACCEPTED on both agents' evidence; not re-run by Tech Lead
- **Origin:** (c) old, never seen before; earlier ids: -
- **Priority:** 5

### FM3-091 [INFORMATIONAL] Play replies expose the hidden return setting

- **Source ids:** EV3-059
- **Module:** API disclosure
- **Code:** casino/games.py:462; casino/games.py:468; casino/games.py:472
- **Description:** Play and history replies contain the return setting the owner says is hidden.
- **Evidence:** executed. E r3.log sweep 7. T r4.log
- **Preconditions:** None
- **Evaluator:** INFORMATIONAL
- **Tester:** INFORMATIONAL
- **Tech Lead decision:** ACCEPT, INFORMATIONAL. Confirmed: 9600 in the reply.
- **Business impact:** Owner's assumption is wrong.
- **Financial impact:** None.
- **Security impact:** None.
- **Legal impact (for counsel):** Disclosure decision; counsel.
- **Remediation (documented only):** Decide on disclosure, then align the API.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** EXECUTED by Tech Lead
- **Origin:** (c) old, never seen before; earlier ids: -
- **Priority:** 5

### FM3-092 [INFORMATIONAL] Jackpot gives players an edge above a pool of about 10,318

- **Source ids:** TS3-043
- **Module:** Jackpot economics
- **Code:** casino/slots.py:233-264 (TitanGold)
- **Description:** Up to a 10.00 stake the return is 94.11% + pool x 5.71e-5 / 10.00. The Grand hits about once in 17,511 spins whatever the stake, so high stakes fill the pool faster than it empties.
- **Evidence:** calculated. T rtp.log. E own calculation (10,315)
- **Preconditions:** Pool above the threshold
- **Evaluator:** INFORMATIONAL
- **Tester:** INFORMATIONAL
- **Tech Lead decision:** ACCEPT, INFORMATIONAL. Known since round 2.
- **Business impact:** Advantage play; still funded by contributions, not a defect in itself.
- **Financial impact:** None stated.
- **Security impact:** None stated.
- **Legal impact (for counsel):** None stated.
- **Remediation (documented only):** Decide whether this is intended; model it before launch.
- **Testing required:** Turn the reproduction into an automated test that fails today and passes after the fix; re-run the related money, ledger and process-race checks.
- **Verification:** ACCEPTED on both agents' evidence; not re-run by Tech Lead
- **Origin:** (d) known and left open; earlier ids: FM2-024
- **Priority:** 5

## 4. Mapping of all 106 agent ids

TS3-007 also covers EV3-031 in part (FM3-032). TS3-011 was rated MEDIUM by both agents and sits inside a HIGH group.

| Agent id | Final id | Final severity | Decision |
|---|---|---|---|
| EV3-001 | FM3-001 | HIGH | ACCEPT |
| EV3-002 | FM3-014 | MEDIUM | DOWNGRADE |
| EV3-003 | FM3-002 | HIGH | ACCEPT |
| EV3-004 | FM3-015 | MEDIUM | DOWNGRADE |
| EV3-005 | FM3-003 | HIGH | ACCEPT |
| EV3-006 | FM3-016 | MEDIUM | ACCEPT |
| EV3-007 | FM3-004 | HIGH | ACCEPT |
| EV3-008 | FM3-005 | HIGH | ACCEPT |
| EV3-009 | FM3-017 | MEDIUM | ACCEPT |
| EV3-010 | FM3-006 | HIGH | ACCEPT |
| EV3-011 | FM3-007 | HIGH | MODIFY |
| EV3-012 | FM3-008 | HIGH | ACCEPT |
| EV3-013 | FM3-009 | HIGH | MODIFY |
| EV3-014 | FM3-018 | MEDIUM | ACCEPT |
| EV3-015 | FM3-010 | HIGH | ACCEPT |
| EV3-016 | FM3-011 | HIGH | MODIFY |
| EV3-017 | FM3-019 | MEDIUM | ACCEPT |
| EV3-018 | FM3-020 | MEDIUM | ACCEPT |
| EV3-019 | FM3-021 | MEDIUM | ACCEPT |
| EV3-020 | FM3-022 | MEDIUM | ACCEPT |
| EV3-021 | FM3-023 | MEDIUM | ACCEPT |
| EV3-022 | FM3-024 | MEDIUM | ACCEPT |
| EV3-023 | FM3-025 | MEDIUM | ACCEPT |
| EV3-024 | FM3-012 | HIGH | ACCEPT |
| EV3-025 | FM3-026 | MEDIUM | ACCEPT |
| EV3-026 | FM3-027 | MEDIUM | ACCEPT |
| EV3-027 | FM3-028 | MEDIUM | ACCEPT |
| EV3-028 | FM3-029 | MEDIUM | ACCEPT |
| EV3-029 | FM3-030 | MEDIUM | ACCEPT |
| EV3-030 | FM3-031 | MEDIUM | ACCEPT |
| EV3-031 | FM3-032 | MEDIUM | ACCEPT |
| EV3-032 | FM3-033 | MEDIUM | ACCEPT |
| EV3-033 | FM3-034 | MEDIUM | ACCEPT |
| EV3-034 | FM3-035 | MEDIUM | ACCEPT |
| EV3-035 | FM3-036 | MEDIUM | ACCEPT |
| EV3-036 | FM3-037 | MEDIUM | ACCEPT |
| EV3-037 | FM3-038 | MEDIUM | ACCEPT |
| EV3-038 | FM3-039 | MEDIUM | ACCEPT |
| EV3-039 | FM3-059 | LOW | ACCEPT |
| EV3-040 | FM3-060 | LOW | ACCEPT |
| EV3-041 | FM3-061 | LOW | ACCEPT |
| EV3-042 | FM3-062 | LOW | ACCEPT |
| EV3-043 | FM3-063 | LOW | ACCEPT |
| EV3-044 | FM3-064 | LOW | ACCEPT |
| EV3-045 | FM3-065 | LOW | ACCEPT |
| EV3-046 | FM3-066 | LOW | ACCEPT |
| EV3-047 | FM3-067 | LOW | ACCEPT |
| EV3-048 | FM3-068 | LOW | ACCEPT |
| EV3-049 | FM3-090 | INFORMATIONAL | ACCEPT |
| EV3-050 | FM3-069 | LOW | ACCEPT |
| EV3-051 | FM3-040 | MEDIUM | ACCEPT |
| EV3-052 | FM3-070 | LOW | ACCEPT |
| EV3-053 | FM3-071 | LOW | ACCEPT |
| EV3-054 | FM3-041 | MEDIUM | ACCEPT |
| EV3-055 | FM3-042 | MEDIUM | ACCEPT |
| EV3-056 | FM3-043 | MEDIUM | MODIFY |
| EV3-057 | FM3-072 | LOW | ACCEPT |
| EV3-058 | FM3-073 | LOW | ACCEPT |
| EV3-059 | FM3-091 | INFORMATIONAL | ACCEPT |
| TS3-001 | FM3-001 | HIGH | ACCEPT |
| TS3-002 | FM3-014 | MEDIUM | DOWNGRADE |
| TS3-003 | FM3-003 | HIGH | ACCEPT |
| TS3-004 | FM3-019 | MEDIUM | ACCEPT |
| TS3-005 | FM3-007 | HIGH | MODIFY |
| TS3-006 | FM3-005 | HIGH | ACCEPT |
| TS3-007 | FM3-009 | HIGH | MODIFY |
| TS3-008 | FM3-010 | HIGH | ACCEPT |
| TS3-009 | FM3-012 | HIGH | ACCEPT |
| TS3-010 | FM3-044 | MEDIUM | ACCEPT |
| TS3-011 | FM3-010 | HIGH | ACCEPT |
| TS3-012 | FM3-045 | MEDIUM | ACCEPT |
| TS3-013 | FM3-046 | MEDIUM | ACCEPT |
| TS3-014 | FM3-074 | LOW | ACCEPT |
| TS3-015 | FM3-016 | MEDIUM | ACCEPT |
| TS3-016 | FM3-021 | MEDIUM | ACCEPT |
| TS3-017 | FM3-024 | MEDIUM | ACCEPT |
| TS3-018 | FM3-004 | HIGH | ACCEPT |
| TS3-019 | FM3-025 | MEDIUM | ACCEPT |
| TS3-020 | FM3-036 | MEDIUM | ACCEPT |
| TS3-021 | FM3-047 | MEDIUM | ACCEPT |
| TS3-022 | FM3-039 | MEDIUM | ACCEPT |
| TS3-023 | FM3-048 | MEDIUM | ACCEPT |
| TS3-024 | FM3-034 | MEDIUM | ACCEPT |
| TS3-025 | FM3-027 | MEDIUM | ACCEPT |
| TS3-026 | FM3-031 | MEDIUM | ACCEPT |
| TS3-027 | FM3-038 | MEDIUM | ACCEPT |
| TS3-028 | FM3-030 | MEDIUM | ACCEPT |
| TS3-029 | FM3-031 | MEDIUM | ACCEPT |
| TS3-030 | FM3-049 | MEDIUM | ACCEPT |
| TS3-031 | FM3-050 | MEDIUM | ACCEPT |
| TS3-032 | FM3-075 | LOW | ACCEPT |
| TS3-033 | FM3-063 | LOW | ACCEPT |
| TS3-034 | FM3-064 | LOW | ACCEPT |
| TS3-035 | FM3-076 | LOW | ACCEPT |
| TS3-036 | FM3-028 | MEDIUM | ACCEPT |
| TS3-037 | FM3-069 | LOW | ACCEPT |
| TS3-038 | FM3-077 | LOW | MODIFY |
| TS3-039 | FM3-051 | MEDIUM | ACCEPT |
| TS3-040 | FM3-078 | LOW | ACCEPT |
| TS3-041 | FM3-079 | LOW | ACCEPT |
| TS3-042 | FM3-066 | LOW | ACCEPT |
| TS3-043 | FM3-092 | INFORMATIONAL | ACCEPT |
| TS3-044 | FM3-052 | MEDIUM | ACCEPT |
| TS3-045 | FM3-080 | LOW | ACCEPT |
| TS3-046 | FM3-081 | LOW | ACCEPT |
| TS3-047 | FM3-082 | LOW | ACCEPT |

Script check (`techlead/build/build.py`): 106 of 106 ids mapped, each once, in 78 groups; 14 new Tech Lead findings; 92 in total. Severities add up to 92.

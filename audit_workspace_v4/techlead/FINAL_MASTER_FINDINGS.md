# Final master findings, audit round 4 (Tech Lead)

68 findings: 0 CRITICAL, 3 HIGH, 17 MEDIUM, 37 LOW, 11 INFORMATIONAL.

- They cover all 67 agent ids (61 distinct findings) and nine Tech Lead ids (TL4-001 to 009). TL4-001 is merged into FM4-018.
- Without the 4 launch conditions (FM4-008, FM4-020, FM4-023, FM4-062): 3 HIGH, 15 MEDIUM, 36 LOW, 10 INFORMATIONAL.
- Origin: (a) incomplete fix 28; (b) caused by a fix 7; (c) old, not seen before 20; (d) known and left open 13.
- Paths are relative to `src/casino-demo`. `exp/` and `logs/` are in this folder; other evidence paths belong to the agents (`out/` = evaluator, `logs/t*`, `logs/v*` = tester).
- 'None stated' means that the agent's report gave nothing for that field.
- LC = launch condition (matters only when that mode or real money is switched on). D = defect in the present build.

## Summary table

| Id | Severity | Type | Title | Source ids | Decision | Origin |
|---|---|---|---|---|---|---|
| FM4-001 | HIGH | D | ETL stops after an olympus-gold round, or with an old jackpot pool | EV4-001 | ACCEPT | b |
| FM4-002 | HIGH | D | After an official restore: paid prizes and withdrawals can be paid again; exclusions, suspensions, cases, limits, closures and staff switch-offs are gone; the event files keep what the ledger lost | EV4-029, TS4-013, TS4-028 | ACCEPT | c |
| FM4-003 | HIGH | D | Names in non-Latin letters, blank names and '-' never match, so exclusion, suspension and duplicate checks do nothing; a non-Latin sanctions entry rejects every player with an empty name key | TS4-002 | ACCEPT | a |
| FM4-004 | MEDIUM | D | Play-through compared as lifetime totals: old play pays for coins bought later; also after a refund | EV4-002 | ACCEPT | d |
| FM4-005 | MEDIUM | D | Low-play AML rule avoided by splitting the request or by earlier play | EV4-003 | ACCEPT | a |
| FM4-006 | MEDIUM | D | One admin clears a compliance case, then pays a large prize alone; also by reject and ask again | EV4-004 | ACCEPT | a |
| FM4-007 | MEDIUM | D | Provider messages that arrive too early or whose amount does not fit are used up and cannot be worked on | EV4-005, TS4-003 | ACCEPT | a |
| FM4-008 | MEDIUM | LC | Cash chargebacks, provider-side refunds and returned cash payouts are never booked | EV4-006 | ACCEPT | a |
| FM4-009 | MEDIUM | D | Production starts without a trusted source for the player's state | EV4-009 | MODIFY | d |
| FM4-010 | MEDIUM | D | Nightly AML finding opens a case only once per player and rule, for ever | EV4-010 | ACCEPT | a |
| FM4-011 | MEDIUM | D | Another spelling of the birth date defeats self-exclusion, suspension and one account per person | TS4-001 | ACCEPT | a |
| FM4-012 | MEDIUM | D | Late charge confirmation for a failed purchase is ignored without an alert | TS4-004 | ACCEPT | a |
| FM4-013 | MEDIUM | D | A prize returned by a closed card goes to the same card again | TS4-005 | ACCEPT | a |
| FM4-014 | MEDIUM | D | Rows can be changed unnoticed with file access: newest ledger or staff-log rows (with old signed heads put back); role, payout account and play-through values | TS4-007, TS4-008 | ACCEPT | a |
| FM4-015 | MEDIUM | D | The fixed win limit lowers the return at high stakes; Mines goes on after the limit is reached | TS4-010 | ACCEPT | a |
| FM4-016 | MEDIUM | D | One admin pays past an open or reported case: split payments, reported status ignored, older approval still valid | TS4-029 | ACCEPT | a |
| FM4-017 | MEDIUM | D | Prize and cash-out amounts are shown that are never paid | EV4-030 | ACCEPT | a |
| FM4-018 | MEDIUM | D | The 'Time for a break?' message does not stop play: autoplay, the SPACE key and Reef Blaster's AUTO go on behind it | EV4-032, TS4-032, TL4-001 | UPGRADE | a |
| FM4-019 | MEDIUM | D | Debt of a lost dispute cannot be settled | TS4-006 | UPGRADE | a |
| FM4-020 | MEDIUM | LC | Cash mode: large payouts go out without review, and old cash accounts stay open | TL4-007 | NEW IN ROUND 4 (known since round 3) | d |
| FM4-021 | LOW | D | Polling the summary delays the staff-log check and the outside record | EV4-007 | ACCEPT | c |
| FM4-022 | LOW | D | Staff take-backs have no total limit | EV4-008 | ACCEPT | a |
| FM4-023 | LOW | LC | Cash withdrawals ignore 'return to source' | EV4-011 | ACCEPT | a |
| FM4-024 | LOW | D | Crash between start anchor and commit blocks the next start | EV4-012 | ACCEPT | b |
| FM4-025 | LOW | D | Closed account cannot collect less than 10 SC | EV4-013 | ACCEPT | b |
| FM4-026 | LOW | D | Free-entry coins credited to a self-excluded or closed account | EV4-014 | ACCEPT | c |
| FM4-027 | LOW | D | Referral reward stays after the friend's purchases are refunded | EV4-015 | MODIFY | c |
| FM4-028 | LOW | D | Take-back without a grant reference uses today's play-through factor | EV4-016 | ACCEPT | c |
| FM4-029 | LOW | D | Tax list counts per account, not per person | EV4-017 | ACCEPT | c |
| FM4-030 | LOW | D | Regulator report says 'reconciled' while payments are missing at the provider | EV4-018 | ACCEPT | a |
| FM4-031 | LOW | D | Pipeline page can hide responsible-gaming alerts | EV4-019 | ACCEPT | c |
| FM4-032 | LOW | D | Own-data file is incomplete; deletion is a manual decision | EV4-020 | ACCEPT | a |
| FM4-033 | LOW | D | Upgrade can put a saved return below the allowed minimum | EV4-021 | ACCEPT | b |
| FM4-034 | LOW | D | Tests, tools and texts promise more than they check | EV4-022 | ACCEPT | a |
| FM4-035 | LOW | D | Live database and event files are readable by other local accounts | EV4-028 | ACCEPT | c |
| FM4-036 | LOW | D | Sign-up opens with the birth date 1990-01-01 filled in | EV4-031 | ACCEPT | c |
| FM4-037 | LOW | D | Self-excluded player can double an open blackjack hand | TS4-009 | ACCEPT | d |
| FM4-038 | LOW | D | Deletion request can be marked done, nothing is deleted | TS4-011 | ACCEPT | a |
| FM4-039 | LOW | D | Failed staff sign-ins are not in the staff log and raise no alert | TS4-012 | ACCEPT | d |
| FM4-040 | LOW | D | Events relayed late are reported on the wrong day | TS4-014 | ACCEPT | c |
| FM4-041 | LOW | D | AML rule skipped after a crash right after booking | TS4-015 | ACCEPT | a |
| FM4-042 | LOW | D | Waiting period ignores card purchases made after the prize request | TS4-016 | ACCEPT | a |
| FM4-043 | LOW | D | Partly lost dispute removes the whole sale from the summary | TS4-017 | ACCEPT | a |
| FM4-044 | LOW | D | Refund message with another amount is booked at our amount | TS4-018 | ACCEPT | a |
| FM4-045 | LOW | D | Interrupted upgrade reveals the seed of a round that is still open | TS4-019 | ACCEPT | b |
| FM4-046 | LOW | D | X-Forwarded-For is trusted from local connections | TS4-020 | ACCEPT | c |
| FM4-047 | LOW | D | New authenticator secret reuses the same mask | TS4-021 | ACCEPT | c |
| FM4-048 | LOW | D | Different people with similar names are refused as the same person | TS4-022 | ACCEPT | b |
| FM4-049 | LOW | D | Referral reward not paid while the referrer is suspended | TS4-030 | ACCEPT | c |
| FM4-050 | LOW | D | A round cancelled by a restore still counts as play-through | TS4-031 | ACCEPT | b |
| FM4-051 | LOW | D | Grand jackpot shown in full at stakes that pay only a part | TS4-033 | UPGRADE | d |
| FM4-052 | LOW | D | A hand-made mark lets an old database copy pass the start check | TL4-002 | NEW | a |
| FM4-053 | LOW | D | The demo launcher opens the trial's data with the production rules off | TL4-003 | NEW | c |
| FM4-054 | LOW | D | Windows: the pipeline and the launchers have untested weak points | TL4-004 | NEW; REQUEST ADDITIONAL TESTING | a |
| FM4-055 | LOW | D | A staff action is saved even when its log entry fails | TL4-005 | NEW IN ROUND 4 (known since round 3) | d |
| FM4-056 | LOW | D | Impossible sign-up data is accepted; broken text gives error 500 | TL4-006 | NEW IN ROUND 4 (known since round 3) | d |
| FM4-057 | LOW | D | Database backstops: nonsense rows accepted, false alarm after an upgrade | TL4-008 | NEW IN ROUND 4 (known since round 3) | d |
| FM4-058 | INFORMATIONAL | D | Support staff read detail and reported status of compliance cases | EV4-023 | ACCEPT | c |
| FM4-059 | INFORMATIONAL | D | Return of the games: not shown on the page, but the play answer and history contain the setting | EV4-024, TS4-024 | ACCEPT | d |
| FM4-060 | INFORMATIONAL | D | Self-exclusion from 1 day, never permanent | EV4-025 | ACCEPT | c |
| FM4-061 | INFORMATIONAL | D | One process, one lock, one SQLite file | EV4-026 | ACCEPT | d |
| FM4-062 | INFORMATIONAL | LC | Launch conditions: simulated payment, identity, sanctions and location vendors; draft rules; uncertified maths | EV4-027, TS4-027 | ACCEPT | d |
| FM4-063 | INFORMATIONAL | D | Search box runs typed markup | EV4-033 | ACCEPT | d |
| FM4-064 | INFORMATIONAL | D | Jackpot pick is a show; near misses are made up by the page | EV4-034 | ACCEPT | c |
| FM4-065 | INFORMATIONAL | D | A huge offset gives error 500 on two staff lists | TS4-023 | ACCEPT | c |
| FM4-066 | INFORMATIONAL | D | Closing an account needs no password | TS4-025 | ACCEPT | c |
| FM4-067 | INFORMATIONAL | D | Hourly reality check exists only in the page's memory | TS4-026 | ACCEPT | a |
| FM4-068 | INFORMATIONAL | D | The staff tool can switch off the last admin | TL4-009 | NEW | c |

## Findings

### FM4-001 [HIGH] ETL stops after an olympus-gold round, or with an old jackpot pool

- **Source ids:** EV4-001
- **Module:** ETL / jackpot ledger
- **File, function, lines:** `etl/jobs/gold_ggr.py`:28-32; `casino/games.py`:875-882; `etl/run_pipeline.py`:17-45
- **Description:** The jackpot pool is now a ledger account of its own. Every olympus-gold round moves the seed, the 1% contribution, wins and restarts between house:game_revenue and house:jackpot_pool. gold_ggr still requires SUM(game_revenue postings) to equal stakes minus payouts. The first jackpot round breaks that equality permanently (the lake keeps all history), the check is 'critical', and run_all raises straight after gold_ggr, also with strict=False (the back-office button).
- **Correction to the agents' text:** Ten folders are written, of which nine are results and one is _schemas; that explains 10 against 9.
- **Technical evidence:** Executed by both (PySpark). E: `evaluator/scripts/etl_jackpot.py`, `evaluator_r1/r1_etl.txt`. T: `logs/v2.txt`, `v3b.txt`. Tech Lead: `logs/t1_etl.log`, `logs/t6_pipe.log`
- **Preconditions:** One such round, or a pool that existed before the ledger entry
- **Agents' severity:** first/last by Evaluator and Tester: HIGH / HIGH -> HIGH / HIGH
- **Tech Lead decision:** ACCEPT, HIGH. Three play-money rounds of olympus-gold stop the reports after the first of nine results. A Grand win found by offline search and an old pool do the same. On the real staff page the answer is a bare 'Internal Server Error', so no new compliance case is imported either. Not CRITICAL: the ledger itself is correct.
- **Business impact:** All batch reporting stops from the first day on which one player plays one round of one catalogue game.
- **Financial impact:** PSP breaks and liabilities are no longer reported; no direct loss of player funds.
- **Security impact:** Batch AML findings (rapid deposits, structuring, low wagering) stop becoming cases.
- **Legal and compliance:** (1) confirmed technical failure of the reporting control; (4) reporting duties depend on the licence.
- **Reproduction:** Run scripts/etl_jackpot.py.
- **Recommended remediation:** In gold_ggr.py compare all money of the games: include account kind 'jackpot_pool' next to 'game_revenue', or leave out transaction types starting with 'jackpot'. I ran both; both work with normal rounds, a real Grand win and an old pool. Add a jackpot round to the pipeline test, and give staff a readable message when the pipeline stops.
- **Verification status:** EXECUTED by Tech Lead
- **Confidence:** High
- **Origin:** (b) caused by a fix; earlier findings: FM3-036 (its fix caused this), FM3-029

### FM4-002 [HIGH] After an official restore: paid prizes and withdrawals can be paid again; exclusions, suspensions, cases, limits, closures and staff switch-offs are gone; the event files keep what the ledger lost

- **Source ids:** EV4-029, TS4-013, TS4-028
- **Module:** Backup and restore / payouts / player protection
- **File, function, lines:** `tools/backup_db.py`:80-111, 10; `casino/platform.py`:218-234; `README.md`:354-357
- **Description:** After a restore with the official tool the database no longer knows payments, prizes and protective changes made since the backup. Nothing stops play or payouts, and nothing warns.
- **Technical evidence:** Executed by both. E: `evaluator_r1/r1_restore.txt`, `r1_etl.txt`, `evaluator_r3/r3_verify.txt`. T: `logs/t6.txt`, `tester_r2/r2_restore.txt`, `r2_after.txt`, `tester_r4/r4_events.txt`. Tech Lead: `logs/t2_restore.log`
- **Preconditions:** A restore, and payments or protective changes since the backup. Automatic second payment only in cash mode; staff approve in sweepstakes mode
- **Agents' severity:** first/last by Evaluator and Tester: EV4-029: MEDIUM / HIGH<br>TS4-013: MEDIUM / MEDIUM<br>TS4-028: HIGH / HIGH -> EV4-029: HIGH / HIGH<br>TS4-013: MEDIUM / MEDIUM<br>TS4-028: HIGH / HIGH
- **Tech Lead decision:** ACCEPT, HIGH. With a provider that keeps its own memory, 2,000 SC were paid as 4,000.00 (a staff approval was needed), and a cash withdrawal of 400.00 as 800.00 without any approval. Exclusion, suspension and loss limit were gone; alerts empty and ledger check clean. Not CRITICAL: a player cannot cause a restore. The mitigation in the tool's help text does not count, because the message on screen and README do not repeat it.
- **Business impact:** Prizes can be paid twice; excluded people can play again; purchases are charged but missing.
- **Financial impact:** At most everything paid between backup and restore; automatic in cash mode, with a staff approval in sweepstakes mode.
- **Security impact:** Suspensions and switched-off staff accounts come back to life.
- **Legal and compliance:** (2) potential exposure for exclusions and customer money; (5) counsel.
- **Reproduction:** exp/t2_restore.py
- **Recommended remediation:** After a restore keep play, purchases and payouts closed until a signed review. The review lists the differences between the kept replaced-<time>/casino.db and the restored database (payments, redemptions, exclusions, limits, closures, suspensions, cases, staff). If that file is unreadable, use the event files, which hold no loss limits or closures, plus the provider's list. Re-book or block each difference. Put the duty in README, GUIDE and the closing message.
- **Verification status:** EXECUTED by Tech Lead
- **Confidence:** High
- **Origin:** (c) old, not seen before; earlier findings: FM3-003, FM3-030 (restore)

### FM4-003 [HIGH] Names in non-Latin letters, blank names and '-' never match, so exclusion, suspension and duplicate checks do nothing; a non-Latin sanctions entry rejects every player with an empty name key

- **Source ids:** TS4-002
- **Module:** Identity / player protection
- **File, function, lines:** `casino/compliance.py`:46; `casino/identity.py`:12, 17; `casino/compliance.py`:130
- **Description:** The name key keeps only Latin characters. For other scripts it is empty and `same_name` returns False. The sanctions check uses the same key. The server also accepts an empty name, which the simulated KYC marks 'verified'.
- **Correction to the agents' text:** The sanctions part is a launch condition of its own (mock list).
- **Technical evidence:** Executed by both. T: `logs/t1.txt`, `t4.txt`, `tester_r2/r2_misc.txt`. E: `evaluator_r1/r1_identity.txt`. Tech Lead: `logs/t3_core.log`
- **Preconditions:** None for such names. Sanctions part: the list is a mock with two Latin names
- **Agents' severity:** first/last by Evaluator and Tester: HIGH / HIGH -> HIGH / HIGH
- **Tech Lead decision:** ACCEPT, HIGH. Three real-world names (Chinese, Cyrillic, Arabic) all give an empty key. An excluded player signed up again honestly, over HTTP, with the one-account rule on. Nguyen and Lukasz with accents work. HIGH holds without the sanctions part, which rests on a mock list.
- **Business impact:** Self-exclusion does not follow these players.
- **Financial impact:** Repeated bonuses.
- **Security impact:** Control bypass.
- **Legal and compliance:** As TS4-001; also (2) sanctions-screening exposure. A real identity vendor would reduce this, but the local check is described as the safeguard until then.
- **Reproduction:** tests/t1_identity_payments.py dob_format_bypass; tests/t4_http.py misc
- **Recommended remediation:** Keep all letters of all scripts when building the key (Unicode casefold), compare the untransformed name as well, and refuse a name without at least two letters. An entry with an empty key must never match everybody. Real identity checks remain necessary.
- **Verification status:** EXECUTED by Tech Lead
- **Confidence:** High
- **Origin:** (a) incomplete fix; earlier findings: FM3-005, FM3-046

### FM4-004 [MEDIUM] Play-through compared as lifetime totals: old play pays for coins bought later; also after a refund

- **Source ids:** EV4-002
- **Module:** Sweepstakes redemption; cash withdrawals
- **File, function, lines:** `casino/sweeps.py`:320-332; `casino/payments.py`:275-280; `casino/coins.py`:24
- **Description:** sc_required and sc_wagered are lifetime counters and 'met' is wagered >= required. Everything wagered beyond the requirement (recycled winnings, bonus coins) is a credit against future purchases. New Sweeps Coins can then be redeemed with no play at all, although the published rule says that Sweeps Coins must be played 1x before redemption. The cash withdrawal rule works in the same way.
- **Technical evidence:** Executed by both. E: `out/exp1.txt`, `exp7.txt`, `evaluator_r3/r3_held.txt`. T: `logs/v1.txt`, `v5.txt`, `tester_r2/r2_misc.txt`. Tech Lead: `logs/t3_core.log`
- **Preconditions:** Player has earlier play above the requirement
- **Agents' severity:** first/last by Evaluator and Tester: MEDIUM / MEDIUM -> MEDIUM / MEDIUM
- **Tech Lead decision:** ACCEPT, MEDIUM. Required 20,000, played 40,108: the 100 SC of a second package could be redeemed with no play. A new player was refused. Known since round 3 and not mentioned in the developer's list.
- **Business impact:** Published rule and behaviour differ.
- **Financial impact:** p9999 costs $99.99 and returns 100 SC = $100, so card money can be cycled at no cost apart from processing fees. In sweepstakes mode production adds staff review, a 14-day wait and return to card; cash mode paid automatically in the test configuration (production defaults add the waiting period and a verified payout account there too).
- **Security impact:** Weakens a control against cash-out of stolen cards.
- **Legal and compliance:** (2) potential exposure under AML and card-scheme rules; (5) counsel to confirm the rule text.
- **Reproduction:** Run scripts/exp1.py section 2 and scripts/exp7.py section 1.
- **Recommended remediation:** Record the play-through per grant, first in first out, or lower the played counter when a requirement is used up or refunded.
- **Verification status:** EXECUTED by Tech Lead
- **Confidence:** High
- **Origin:** (d) known and left open; earlier findings: FM3-014

### FM4-005 [MEDIUM] Low-play AML rule avoided by splitting the request or by earlier play

- **Source ids:** EV4-003
- **Module:** AML rules
- **File, function, lines:** `casino/aml.py`:57-71; `casino/sweeps.py`:695
- **Description:** The rule looks at one request at a time (amount >= low_play_min_usd, 200.00) and at lifetime SC played.
- **Technical evidence:** Executed by both. E: `out/exp1.txt`. T: `logs/v1.txt` (lifetime part with a counter set by SQL). Tech Lead: `logs/t3_core.log`
- **Preconditions:** Player splits the request
- **Agents' severity:** first/last by Evaluator and Tester: MEDIUM / MEDIUM (split), LOW (lifetime) -> MEDIUM / MEDIUM
- **Tech Lead decision:** ACCEPT, MEDIUM. One request of 380 SC is held with a case; two of 190 SC pass without one.
- **Business impact:** The control works only against people who do not know the threshold.
- **Financial impact:** Up to 5 open requests of 199 SC each go to ordinary review.
- **Security impact:** Known-threshold evasion.
- **Legal and compliance:** (2) structuring is a standard AML pattern; the programme must be set by the compliance officer.
- **Reproduction:** Run scripts/exp1.py section 3.
- **Recommended remediation:** Judge the sum of requests over a window (for example 30 days) and play since the last purchase, not one request and lifetime play.
- **Verification status:** EXECUTED by Tech Lead
- **Confidence:** High
- **Origin:** (a) incomplete fix; earlier findings: FM3-010

### FM4-006 [MEDIUM] One admin clears a compliance case, then pays a large prize alone; also by reject and ask again

- **Source ids:** EV4-004
- **Module:** Back office / payouts
- **File, function, lines:** `casino/platform.py`:537-546, 639-646; `casino/compliance.py`:301
- **Description:** A payout above 1,000.00 past an open case needs a second admin. The same admin may close the case alone ('cleared') and then approve. For a request whose status is pending_review (case opened after the request) no second person is asked. A request that is already 'held' keeps the second-person rule, but can be rejected and requested again.
- **Technical evidence:** Executed by both. E: `out/exp8.txt`, `evaluator_r1/r1_money.txt`. T: `logs/v1.txt`, `v5.txt` (HTTP). Tech Lead: `logs/t3_core.log`
- **Preconditions:** One admin; the held variant needs the player to ask again
- **Agents' severity:** first/last by Evaluator and Tester: MEDIUM / MEDIUM -> MEDIUM / MEDIUM
- **Tech Lead decision:** ACCEPT, MEDIUM. The first approval asked for a second admin; the same admin then cleared the case and paid 2,500.00. Separate route from TS4-029, same control: fix together.
- **Business impact:** The two-person rule on compliance payouts is not a real barrier for an insider.
- **Financial impact:** Up to the daily limit of the player (3,000.00 plus 2,000.00 per VIP tier) per decision.
- **Security impact:** Insider collusion with one player needs one admin only.
- **Legal and compliance:** (1) the documented control does not hold in this path; (2) segregation of duties.
- **Reproduction:** Run scripts/exp8.py.
- **Recommended remediation:** Two people to clear a case while a payout waits or was refused in the last days; the person who cleared it may not pay.
- **Verification status:** EXECUTED by Tech Lead
- **Confidence:** High
- **Origin:** (a) incomplete fix; earlier findings: FM3-022, FM3-023

### FM4-007 [MEDIUM] Provider messages that arrive too early or whose amount does not fit are used up and cannot be worked on

- **Source ids:** EV4-005, TS4-003
- **Module:** Webhooks / disputes
- **File, function, lines:** `casino/disputes.py`:279-307, 210-250, 248; `casino/monitor.py`:208, 413-422
- **Description:** An unmatched message is stored under its event id, so redelivery answers 'duplicate' and is never applied. There is no screen or endpoint to read, retry or close psp_events (searched: only the monitor's counter reads the table). A dispute for the full price of a partly refunded purchase is unmatched, and so is a dispute that arrives while the purchase is pending. The player is not suspended, no case is opened, the chargeback is not booked. The warning never clears, and further messages send no notification for up to six hours.
- **Correction to the agents' text:** The words 'consumed for ever' hold for repeats of the same event id only.
- **Technical evidence:** Executed by both. E: `out/exp2.txt`, `exp8.txt`, `evaluator_r1/r1_money.txt`. T: `logs/t1.txt`, `v1.txt`, `v1b.txt`, `v4.txt`. Tech Lead: `logs/t3_core.log`
- **Preconditions:** Message out of order, or amount differs (for example after a partial refund). Final only for repeats of the same event id
- **Agents' severity:** first/last by Evaluator and Tester: EV4-005: MEDIUM / MEDIUM<br>TS4-003: MEDIUM / MEDIUM -> EV4-005: MEDIUM / MEDIUM<br>TS4-003: MEDIUM / MEDIUM
- **Tech Lead decision:** ACCEPT, MEDIUM. A dispute for the full price after a partial refund, and one that came while the purchase was pending, are used up: the repeat is a 'duplicate'. An alert for unmatched messages does exist, which keeps this at MEDIUM.
- **Business impact:** Finance has to query the database by hand.
- **Financial impact:** The loss is the disputed amount plus prizes paid from its coins; the books keep showing the sale.
- **Security impact:** None beyond fraud exposure.
- **Legal and compliance:** (2) card-scheme dispute handling.
- **Reproduction:** Run scripts/exp2.py sections 7a and 7b.
- **Recommended remediation:** Keep unmatched messages open, retry them when the purchase changes state, and give staff a work list with 'apply' and 'close with reason'.
- **Verification status:** EXECUTED by Tech Lead
- **Confidence:** High
- **Origin:** (a) incomplete fix; earlier findings: FM3-007

### FM4-008 [MEDIUM] Cash chargebacks, provider-side refunds and returned cash payouts are never booked

- **Source ids:** EV4-006
- **Module:** Cash payments
- **File, function, lines:** `casino/disputes.py`:214-226
- **Description:** For cash deposits the code suspends the player and opens a case, returns 'unmatched' and leaves the booking to finance 'by hand'. No function books a cash chargeback: a staff debit posts to admin_adjustments, not to psp_clearing. Cash payouts returned by the bank and cash refunds have no path either.
- **Technical evidence:** Executed. Chargeback by both; returned payout and refund read by E, executed by T. E: `out/exp7.txt`. T: `logs/v1.txt`. Tech Lead: `logs/t4_low.log`
- **Preconditions:** Cash mode on (off by default in production)
- **Agents' severity:** first/last by Evaluator and Tester: MEDIUM / MEDIUM -> MEDIUM / MEDIUM
- **Tech Lead decision:** ACCEPT, MEDIUM. A cash chargeback stays unmatched and the clearing account does not move; only the player is suspended. No effect while cash mode is off.
- **Business impact:** Cash mode cannot be reconciled after the first chargeback.
- **Financial impact:** Ledger overstates provider funds by each chargeback.
- **Security impact:** None stated.
- **Legal and compliance:** (3) missing evidence that cash gaming is ready; relevant only if cash mode is launched.
- **Reproduction:** Run scripts/exp7.py section 2.
- **Recommended remediation:** Book cash chargebacks, provider refunds and returned payouts like the sweepstakes ones before cash mode is opened.
- **Verification status:** EXECUTED by Tech Lead
- **Confidence:** High
- **Origin:** (a) incomplete fix; earlier findings: FM3-007

### FM4-009 [MEDIUM] Production starts without a trusted source for the player's state

- **Source ids:** EV4-009
- **Module:** Geolocation / start-up checks
- **File, function, lines:** `casino/platform.py`:92-128
- **Description:** Blocked states are the main location control of the sweepstakes model. The state comes from the sign-up form unless CASINO_GEO_REGION_HEADER is set. The start-up check demands the country header but says nothing about the region header.
- **Technical evidence:** Executed by both. E: `out/exp7.txt`. T: `logs/v1.txt` (HTTP). Tech Lead: `logs/t4_low.log`
- **Preconditions:** Region header not set
- **Agents' severity:** first/last by Evaluator and Tester: MEDIUM / MEDIUM -> MEDIUM / MEDIUM
- **Tech Lead decision:** MODIFY, MEDIUM. Confirmed: no start-up problem is reported without the region header. The defect is the silent start check (MEDIUM). The missing location vendor behind it is a launch condition and is listed under EV4-027.
- **Business impact:** The operator may believe that location is verified.
- **Financial impact:** None direct.
- **Security impact:** A resident of a blocked state picks another state.
- **Legal and compliance:** (1) missing safeguard; (4) state restrictions depend on the jurisdiction.
- **Reproduction:** Run scripts/exp7.py.
- **Recommended remediation:** Refuse to start in production without CASINO_GEO_REGION_HEADER, or ask for an explicit acknowledgement as for the other mocks.
- **Verification status:** EXECUTED by Tech Lead
- **Confidence:** High
- **Origin:** (d) known and left open; earlier findings: FM3-009

### FM4-010 [MEDIUM] Nightly AML finding opens a case only once per player and rule, for ever

- **Source ids:** EV4-010
- **Module:** AML
- **File, function, lines:** `casino/platform.py`:628-637
- **Description:** Any earlier case with the same batch rule, also one cleared long ago, stops new cases.
- **Technical evidence:** Executed by both. E: `out/exp9.txt`. T: `logs/v1.txt`. Tech Lead: `logs/t4_low.log`
- **Preconditions:** Second finding of the same kind
- **Agents' severity:** first/last by Evaluator and Tester: MEDIUM / MEDIUM -> MEDIUM / MEDIUM
- **Tech Lead decision:** ACCEPT, MEDIUM. A year after the first case was cleared, the same finding opened 0 cases.
- **Business impact:** New suspicious behaviour is only visible to somebody who reads the pipeline page.
- **Financial impact:** Payouts are not held.
- **Security impact:** None stated.
- **Legal and compliance:** (2) ongoing monitoring duty; the compliance officer must decide.
- **Reproduction:** Run scripts/exp9.py.
- **Recommended remediation:** Suppress only while a case is open or for the same day's finding.
- **Verification status:** EXECUTED by Tech Lead
- **Confidence:** High
- **Origin:** (a) incomplete fix; earlier findings: FM3-010, FM3-040

### FM4-011 [MEDIUM] Another spelling of the birth date defeats self-exclusion, suspension and one account per person

- **Source ids:** TS4-001
- **Module:** Identity / player protection
- **File, function, lines:** `casino/compliance.py`:92-115, 117; `casino/identity.py`:31
- **Description:** The check looks for the normalised date (`date.fromisoformat(dob).isoformat()`), but the INSERT stores the date exactly as typed. Python 3.11+ accepts `19900101`, `1990-W01-1` and `1990W011`, so a player stored in another spelling is never found by `WHERE dob=?`.
- **Technical evidence:** Executed by both. T: `logs/t1.txt`, `t10.txt`, `t11.txt`, `tester_r2/r2_browser.txt`. E: `evaluator_r1/r1_identity.txt`. Tech Lead: `logs/t3_core.log`
- **Preconditions:** Direct API call for the first account, before the exclusion
- **Agents' severity:** first/last by Evaluator and Tester: MEDIUM / HIGH -> MEDIUM / MEDIUM
- **Tech Lead decision:** ACCEPT, MEDIUM. 19950505 and the week form 1996-W01-1 are accepted and never match the usual form. The Tester's reduction from HIGH is right: it needs a deliberate direct API call before the exclusion.
- **Business impact:** The main exclusion promise can be bypassed. The page's date field sends the ISO form, so the account that is later excluded must have been opened through a direct API call. A player who signed up normally cannot use this bypass after excluding.
- **Financial impact:** Repeated welcome bonuses, referral rewards and daily limits per person.
- **Security impact:** No account takeover; control bypass.
- **Legal and compliance:** (1) confirmed failure of the platform's own control; (2) exposure under self-exclusion and AML duties; (4) depends on the jurisdiction.
- **Reproduction:** tests/t10_cash_http.py http_identity; tests/t11_dob_unlimited.py; tests/t1_identity_payments.py dob_format_bypass
- **Recommended remediation:** Parse the date once and store only YYYY-MM-DD; migrate old rows.
- **Verification status:** EXECUTED by Tech Lead
- **Confidence:** High
- **Origin:** (a) incomplete fix; earlier findings: FM3-005

### FM4-012 [MEDIUM] Late charge confirmation for a failed purchase is ignored without an alert

- **Source ids:** TS4-004
- **Module:** Webhooks / payments
- **File, function, lines:** `casino/disputes.py`:309-346
- **Description:** `charge.succeeded` for a purchase in status 'failed' returns 'ignored'. No alert is raised.
- **Technical evidence:** Executed by both. T: `logs/t1.txt`, `v4.txt`. E: `evaluator_r1/r1_money.txt`. Tech Lead: `logs/t3_core.log`
- **Preconditions:** Purchase (or redemption) already marked failed
- **Agents' severity:** first/last by Evaluator and Tester: MEDIUM / MEDIUM -> MEDIUM / MEDIUM
- **Tech Lead decision:** ACCEPT, MEDIUM. charge.succeeded on a failed purchase returns 'ignored' and raises no alert of its own.
- **Business impact:** Customer paid and received nothing; support is not told.
- **Financial impact:** One purchase per event. The daily settlement comparison should find it later if the pipeline runs with a real settlement file.
- **Security impact:** None stated.
- **Legal and compliance:** (2) consumer-payment exposure.
- **Reproduction:** tests/t1_identity_payments.py late_messages
- **Recommended remediation:** Credit or refund, and raise an alert.
- **Verification status:** EXECUTED by Tech Lead
- **Confidence:** High
- **Origin:** (a) incomplete fix; earlier findings: FM3-007

### FM4-013 [MEDIUM] A prize returned by a closed card goes to the same card again

- **Source ids:** TS4-005
- **Module:** Payouts
- **File, function, lines:** `casino/payouts.py`:90-102, 104
- **Description:** Payouts with status 'returned' do not count as money given back to the card, so the next request is split to the same card again. Staff cannot choose another destination.
- **Technical evidence:** Executed by both. T: `logs/t1.txt`. E: `evaluator_r1/r1_money.txt`. Tech Lead: `logs/t4_low.log`
- **Preconditions:** Card closed; only the part owed to the card, until 180 days have passed
- **Agents' severity:** first/last by Evaluator and Tester: MEDIUM / MEDIUM -> MEDIUM / MEDIUM
- **Tech Lead decision:** ACCEPT, MEDIUM. Three returns in a row went to the same card (99.99 to the card, 50.01 to the bank).
- **Business impact:** Player cannot be paid until the return-to-source period (180 days) ends.
- **Financial impact:** Delayed payout; provider fees.
- **Security impact:** None stated.
- **Legal and compliance:** (2) prize-fulfilment exposure.
- **Reproduction:** tests/t1_identity_payments.py closed_card
- **Recommended remediation:** After one return from a card, send the rest to the payout account, after a review.
- **Verification status:** EXECUTED by Tech Lead
- **Confidence:** High
- **Origin:** (a) incomplete fix; earlier findings: FM3-013, FM3-043

### FM4-014 [MEDIUM] Rows can be changed unnoticed with file access: newest ledger or staff-log rows (with old signed heads put back); role, payout account and play-through values

- **Source ids:** TS4-007, TS4-008
- **Module:** Ledger integrity / database
- **File, function, lines:** `casino/wallet.py`:115; `casino/staff.py`:343; `casino/anchors.py`:25, 82; `casino/staff.py`:38; `casino/payouts.py`:21; `casino/coins.py`:24
- **Description:** Requires write access to casino.db but NOT the key. Old rows of chain_heads / audit_head are validly signed, so they can be put back. The anchor file checks only the row at the newest anchored position. If other accounts wrote later rows, deleting a quiet account's rows is invisible.
- **Correction to the agents' text:** TS4-008 alone stays LOW; the group carries the severity of TS4-007.
- **Technical evidence:** Executed by both. T: `logs/t2.txt`, `tester_r2/r2_sev.txt`. E: `evaluator_r1/r1_ops.txt`. Tech Lead: `logs/t4_low.log`
- **Preconditions:** Write access to casino.db (service account or root)
- **Agents' severity:** first/last by Evaluator and Tester: TS4-007: MEDIUM / MEDIUM<br>TS4-008: LOW / MEDIUM -> TS4-007: MEDIUM / MEDIUM<br>TS4-008: LOW / LOW
- **Tech Lead decision:** ACCEPT, MEDIUM. After the newest rows were deleted, the old signed heads put back and the balances recomputed: no broken chain, no alert, restart accepted, and the prize could be paid again. My first attempt was caught because I had left the cached balance. Role and played-counter edits raise nothing (that part alone is LOW).
- **Business impact:** The tamper-evidence claim holds for changes in the middle, not for the newest rows per account.
- **Financial impact:** An insider with file access can duplicate the value of recent transactions. No remote path was found.
- **Security impact:** Insider / host compromise only.
- **Legal and compliance:** (1) the control does not fully do what it claims; (3) evidence value of the ledger.
- **Reproduction:** tests/t2_tamper_play.py ledger_delete_with_old_heads, audit_tail
- **Recommended remediation:** Send the anchor outside the machine after every payout and at least hourly, compare total row counts and the highest row ids, and keep the key and anchors with someone other than the database administrator. Signing more tables does not stop a person who holds the key.
- **Verification status:** EXECUTED by Tech Lead
- **Confidence:** High
- **Origin:** (a) incomplete fix; earlier findings: FM3-048, FM3-052, FM3-079

### FM4-015 [MEDIUM] The fixed win limit lowers the return at high stakes; Mines goes on after the limit is reached

- **Source ids:** TS4-010
- **Module:** Games
- **File, function, lines:** `casino/games.py`:741
- **Description:** The cap is a fixed 100,000.00, so at high stakes it cuts wins the published return includes. The back office shows the uncapped return.
- **Correction to the agents' text:** The clerk's 1 in 408 for the ninth gem is right; '1 in 200' is wrong.
- **Technical evidence:** Executed (simulation) and calculated (Mines) by both. T: `logs/t3_exact.txt`, `t3_sim.txt`, `tester_r2/r2_cap1.txt`, `r2_cap2.txt`, `r2_misc.txt`. E: `evaluator_r1/r1_cap_*.txt`. Tech Lead: `logs/t9_more.log`
- **Preconditions:** Stake above about 100.00
- **Agents' severity:** first/last by Evaluator and Tester: MEDIUM / MEDIUM -> MEDIUM / MEDIUM
- **Tech Lead decision:** ACCEPT, MEDIUM. Exact Mines figures at 500.00: aiming for the ninth gem with 10 mines returns 0.49 instead of 0.97, and with three mines cleared 0.087. The game lets the player go on although nothing can be gained.
- **Business impact:** Players at high stakes get a worse game than the published figure.
- **Financial impact:** In favour of the house; dispute risk.
- **Security impact:** None stated.
- **Legal and compliance:** (2) and (4) return disclosure. The rules page and game info do mention the largest win.
- **Reproduction:** tests/t3_rtp.py (no arguments = exact; `<game> <n>` = simulation)
- **Recommended remediation:** End the round when the limit is reached and lower the maximum stake per game so that the limit is out of reach, or publish the return at each stake.
- **Verification status:** EXECUTED by Tech Lead
- **Confidence:** High
- **Origin:** (a) incomplete fix; earlier findings: FM3-036

### FM4-016 [MEDIUM] One admin pays past an open or reported case: split payments, reported status ignored, older approval still valid

- **Source ids:** TS4-029
- **Module:** Back office / payouts
- **File, function, lines:** `casino/platform.py`:537-546; `casino/api.py`:915
- **Description:** Payouts up to 1,000.00 past an open or 'reported' case need one admin, and each payment is judged alone. An approval given earlier stays valid when new cases appear.
- **Technical evidence:** Executed by both. T: `tester_r2/r2_misc.txt`, `r2_misc_b.txt` (HTTP). E: `evaluator_r3/r3_ts029.txt`. Tech Lead: `logs/t3_core.log`
- **Preconditions:** One admin, up to 1,000.00 each; or an older approval
- **Agents' severity:** first/last by Evaluator and Tester: MEDIUM / MEDIUM -> MEDIUM / MEDIUM
- **Tech Lead decision:** ACCEPT, MEDIUM. Run with two-person control on: 3 x 1,000.00 paid with an open case by one admin, and 900.00 paid on a case the same admin had marked 'reported'. This settles the clerk's point 11.
- **Business impact:** The second-person rule does not hold.
- **Financial impact:** Up to the player's daily limit per day.
- **Security impact:** One insider is enough.
- **Legal and compliance:** (1) the documented control does not hold; (4) AML duties.
- **Reproduction:** exp/t3_core.py
- **Recommended remediation:** Count payouts past a case per player over time; block every payout while a case is 'reported'; bind an approval to the list of cases it saw.
- **Verification status:** EXECUTED by Tech Lead
- **Confidence:** High
- **Origin:** (a) incomplete fix; earlier findings: FM3-023

### FM4-017 [MEDIUM] Prize and cash-out amounts are shown that are never paid

- **Source ids:** EV4-030
- **Module:** Player page / games
- **File, function, lines:** `casino/web/index.html`:2623, 2596, 2456, 2249, 2372; `casino/games.py`:741
- **Description:** Buttons and pay tables show amounts above the win limit of 100,000.00.
- **Correction to the agents' text:** The lower limits on stake given in round 4 (20.37 for the lowest slot) were not re-run by me.
- **Technical evidence:** Executed by both (Chromium); 1.5-point figure calculated. E: `evaluator_r3/r3_browser.txt`, `r3_vp.txt`. T: `tester_r4/r4_browser.txt`, `r4_more.txt`. Tech Lead: `logs/ui.log`
- **Preconditions:** Stake above 20.37 for the lowest slot; any stake in Mines if enough gems are found (E had said above about 100.00)
- **Agents' severity:** first/last by Evaluator and Tester: MEDIUM / MEDIUM -> MEDIUM / MEDIUM
- **Tech Lead decision:** ACCEPT, MEDIUM. The Mines button went from 81,515.00 to 197,970.00 after the ninth gem and paid 100,000.00.
- **Business impact:** Complaints and disputes about wins.
- **Financial impact:** None for the ledger; the server pays the limit.
- **Security impact:** None.
- **Legal and compliance:** (2) consumer protection; (4), (5).
- **Reproduction:** exp/ui.js
- **Recommended remediation:** Limit every shown amount to what can be paid at the chosen stake.
- **Verification status:** EXECUTED by Tech Lead
- **Confidence:** High
- **Origin:** (a) incomplete fix; earlier findings: FM3-036

### FM4-018 [MEDIUM] The 'Time for a break?' message does not stop play: autoplay, the SPACE key and Reef Blaster's AUTO go on behind it

- **Source ids:** EV4-032, TS4-032, TL4-001
- **Module:** Player page / player protection
- **File, function, lines:** `casino/web/index.html`:1368, 2519 (agents cite 2515)
- **Description:** The hourly 'Time for a break?' message does not stop play. Autoplay, the SPACE key and the AUTO mode of Reef Blaster go on behind it.
- **Technical evidence:** Executed by both (Chromium). Same logs as EV4-031. Tech Lead: `logs/ui.log`
- **Preconditions:** Autoplay running after an hour of play
- **Agents' severity:** first/last by Evaluator and Tester: LOW / LOW; TS4-032 not checked -> LOW / LOW; TS4-032 LOW / LOW
- **Tech Lead decision:** UPGRADE, MEDIUM. Upgraded and merged. Both agents saw at most a few autoplay rounds or key presses. I found a third path that needs no input at all: the AUTO mode of Reef Blaster went on firing behind the message, 26 shots and 260 SC in 20 seconds, with no end. SPACE played 4 more rounds (confirmed independently). A reality check that lets real-value play run on by itself does not do its job.
- **Business impact:** The main reminder of the player protection does not interrupt play.
- **Financial impact:** Player stakes 13 SC a second at 10 SC a shot without any input.
- **Security impact:** None.
- **Legal and compliance:** (4) whether a reality check is required; (2) if it is.
- **Reproduction:** exp/uisrv.py with exp/ui.js
- **Recommended remediation:** When the check is due: stop autoplay and the shooter's AUTO, block all game keys and shots while any message is open, and refuse rounds on the server until the player has answered.
- **Verification status:** EXECUTED by Tech Lead
- **Confidence:** High
- **Origin:** (a) incomplete fix; earlier findings: FM3-037

### FM4-019 [MEDIUM] Debt of a lost dispute cannot be settled

- **Source ids:** TS4-006
- **Module:** Disputes
- **File, function, lines:** `casino/disputes.py`:78, 83, 113
- **Description:** Debt is computed from the disputes only. Coins taken back later, or money repaid, do not reduce it.
- **Technical evidence:** Executed by both. T: `logs/t1.txt`, `tester_r2/r2_sev.txt`. E: `evaluator_r1/r1_money.txt`. Tech Lead: `logs/t4_low.log`
- **Preconditions:** Lost dispute with coins already used
- **Agents' severity:** first/last by Evaluator and Tester: LOW / MEDIUM -> LOW / LOW
- **Tech Lead decision:** UPGRADE, MEDIUM. The downgrade to LOW is not justified. There is no way to settle the debt. A staff debit of the owed 100 SC did not reduce it and the next 100 SC were refused as well, so the player pays twice. That is limited financial exposure to a customer, which is the definition of MEDIUM.
- **Business impact:** The account stays held for ever, or the player pays twice.
- **Financial impact:** Up to the disputed amount per player.
- **Security impact:** None stated.
- **Legal and compliance:** (2) consumer exposure.
- **Reproduction:** tests/t1_identity_payments.py debts
- **Recommended remediation:** Let a staff debit, or an amount held back from a prize, reduce the debt, and close it at zero.
- **Verification status:** EXECUTED by Tech Lead
- **Confidence:** High
- **Origin:** (a) incomplete fix; earlier findings: FM3-007

### FM4-020 [MEDIUM] Cash mode: large payouts go out without review, and old cash accounts stay open

- **Source ids:** TL4-007
- **Module:** Cash mode
- **File, function, lines:** casino/payments.py:228-272; casino/platform.py; etl/jobs/gold_regulatory_report.py:36
- **Description:** There is no amount above which a cash withdrawal is looked at. A cash account made earlier can still deposit and play when the site is set to sweepstakes only, and the start check does not mention it. The regulator report uses the day of the request and not of the payment.
- **Technical evidence:** 300,000.00 paid at once (balance and wagering set by me). Old cash account under sweepstakes-only: deposit 201, round 201.
- **Preconditions:** See the description
- **Agents' severity:** not raised
- **Tech Lead decision:** NEW IN ROUND 4 (known since round 3), MEDIUM. Neither agent raised it.
- **Business impact:** A stolen account or a game error is paid out before anyone looks.
- **Financial impact:** Not limited per request.
- **Security impact:** No circuit breaker.
- **Legal and compliance:** (4) licence and AML duties.
- **Reproduction:** exp/t8_fm3.py 035 073
- **Recommended remediation:** Review above a limit and for a first withdrawal; close leftover cash accounts to deposits and play; report on the payment date.
- **Verification status:** EXECUTED by Tech Lead; report date read
- **Confidence:** High
- **Origin:** (d) known and left open; earlier findings: FM3-035, FM3-081, FM3-071 (not fixed, not listed as open)

### FM4-021 [LOW] Polling the summary delays the staff-log check and the outside record

- **Source ids:** EV4-007
- **Module:** Monitoring
- **File, function, lines:** `casino/monitor.py`:178-185, 302-311; `casino/api.py`:803
- **Description:** The summary endpoint runs the hash-chain check through chain_status() and resets the shared timer. The staff-log check, the anchor comparison and the writing of a new anchor run only when that timer is older than 300 s in the monitor's own loop. A read that comes after the 300 s but before the monitor's next 60 s tick therefore cancels all three for another five minutes; polling the summary every few seconds does so nearly every time.
- **Technical evidence:** Executed by both, plus a model. E: `out/exp3.txt`, `evaluator_r1/r1_monitor.txt`. T: `logs/v7.txt`, `v8.txt`, `v10_*.txt`, `tester_r2/r2_health.txt`. Tech Lead: `logs/t9_more.log`
- **Preconditions:** Signed-in staff member running a polling script; large database
- **Agents' severity:** first/last by Evaluator and Tester: MEDIUM / MEDIUM -> LOW / LOW
- **Tech Lead decision:** ACCEPT, LOW. When staff read the summary first, a changed staff log raised no alert; without the read it did. LOW is justified: a signed-in staff member must poll on purpose, and the shipped health page shows the staff-log state itself.
- **Business impact:** Tampering can go unnoticed; the anchors get old.
- **Financial impact:** A stale anchor also accepts an older database copy (loss of the latest transactions unnoticed).
- **Security impact:** The lowest role can disable a detection control.
- **Legal and compliance:** (2) record-integrity controls.
- **Reproduction:** Run scripts/exp3.py section 5.
- **Recommended remediation:** Keep separate timers for the ledger check and the staff-log and anchor check.
- **Verification status:** EXECUTED by Tech Lead
- **Confidence:** High
- **Origin:** (c) old, not seen before; earlier findings: FM3-059

### FM4-022 [LOW] Staff take-backs have no total limit

- **Source ids:** EV4-008
- **Module:** Back office adjustments
- **File, function, lines:** `casino/platform.py`:580-595
- **Description:** Credits have a 24-hour cumulative cap per person. Take-backs are checked one by one against 1,000.00, so one finance user can empty any account in steps.
- **Technical evidence:** Executed by both. E: `out/exp1.txt`. T: `logs/v1.txt` (HTTP). Tech Lead: `logs/t4_low.log`
- **Preconditions:** Finance or admin account
- **Agents' severity:** first/last by Evaluator and Tester: MEDIUM / LOW -> LOW / LOW
- **Tech Lead decision:** ACCEPT, LOW. Five debits of 1,000.00 by one finance user, no approval. LOW is justified: every debit is logged and can be credited back; nobody gains money.
- **Business impact:** Player disputes; visible in the audit log only afterwards.
- **Financial impact:** Whole player balances.
- **Security impact:** Insider or stolen finance session can destroy player value (audited, compensating entries, reversible by a credit).
- **Legal and compliance:** (2) segregation of duties.
- **Reproduction:** Run scripts/exp1.py section 6.
- **Recommended remediation:** Give debits the same 24-hour limit as credits.
- **Verification status:** EXECUTED by Tech Lead
- **Confidence:** High
- **Origin:** (a) incomplete fix; earlier findings: FM3-007

### FM4-023 [LOW] Cash withdrawals ignore 'return to source'

- **Source ids:** EV4-011
- **Module:** Cash payouts
- **File, function, lines:** `casino/payments.py`:228-272
- **Description:** The setting CASINO_RETURN_TO_SOURCE only affects prize redemptions. Cash deposits keep no card reference, and withdrawals go to the bank account.
- **Technical evidence:** Part executed by both, part read. E: `out/exp7.txt`. T: `logs/v1.txt`
- **Preconditions:** Cash mode on
- **Agents' severity:** first/last by Evaluator and Tester: MEDIUM / LOW -> LOW / LOW
- **Tech Lead decision:** ACCEPT, LOW. Cash mode only. It becomes MEDIUM and a launch condition if cash is opened.
- **Business impact:** README statement is wrong for cash mode.
- **Financial impact:** Card money can leave to another instrument.
- **Security impact:** Stolen-card cash-out path.
- **Legal and compliance:** (2) card-scheme and AML expectations; only if cash mode is launched.
- **Reproduction:** Run scripts/exp7.py.
- **Recommended remediation:** Store the card reference of a deposit and use the same split as for prizes.
- **Verification status:** READ by Tech Lead, executed by an agent
- **Confidence:** Medium to high
- **Origin:** (a) incomplete fix; earlier findings: FM3-013

### FM4-024 [LOW] Crash between start anchor and commit blocks the next start

- **Source ids:** EV4-012
- **Module:** Anchors / start-up
- **File, function, lines:** `casino/platform.py`:218-230
- **Description:** The anchor is written and synced before the transaction commits. If expire_open_rounds has added postings and the process dies or the commit fails, the anchor describes rows that do not exist.
- **Technical evidence:** Executed by both (T: real kill -9). E: `out/exp4.txt`. T: `logs/v1.txt`. Tech Lead: `logs/t4_low.log`
- **Preconditions:** Crash in a very short window AND an abandoned round that expires at that start
- **Agents' severity:** first/last by Evaluator and Tester: LOW / LOW -> LOW / LOW
- **Tech Lead decision:** ACCEPT, LOW. Confirmed with an abandoned round that expires at that start; without one the start succeeds, which explains the 'next start OK' line the clerk found.
- **Business impact:** Outage that needs manual repair of the signed file; no documented procedure.
- **Financial impact:** None stated.
- **Security impact:** Encourages switching the check off.
- **Legal and compliance:** None stated.
- **Reproduction:** Run scripts/exp4.py.
- **Recommended remediation:** Write the anchor after the commit, or accept an anchor that is exactly one uncommitted step ahead.
- **Verification status:** EXECUTED by Tech Lead
- **Confidence:** High
- **Origin:** (b) caused by a fix; earlier findings: FM3-048

### FM4-025 [LOW] Closed account cannot collect less than 10 SC

- **Source ids:** EV4-013
- **Module:** Prizes
- **File, function, lines:** `casino/sweeps.py`:688-693
- **Description:** Excluded players and players of closed states are exempt from the minimum, players who closed their account are not. max_open also applies to people who leave.
- **Technical evidence:** Executed by both. E: `out/exp3.txt`. T: `logs/v1.txt`. Tech Lead: `logs/t4_low.log`
- **Preconditions:** Closed account with a small balance
- **Agents' severity:** first/last by Evaluator and Tester: LOW / LOW -> LOW / LOW
- **Tech Lead decision:** ACCEPT, LOW. A closed account with 5 SC got 'below_minimum'.
- **Business impact:** Complaints.
- **Financial impact:** Under $10 per player.
- **Security impact:** None stated.
- **Legal and compliance:** (2) consumer protection.
- **Reproduction:** Run scripts/exp3.py.
- **Recommended remediation:** No minimum for closed accounts.
- **Verification status:** EXECUTED by Tech Lead
- **Confidence:** High
- **Origin:** (b) caused by a fix; earlier findings: FM3-042

### FM4-026 [LOW] Free-entry coins credited to a self-excluded or closed account

- **Source ids:** EV4-014
- **Module:** Free entry / responsible gaming
- **File, function, lines:** `casino/sweeps.py`:618-637
- **Description:** Suspension is checked, self-exclusion and closure are not.
- **Technical evidence:** Executed by both. E: `out/exp1.txt`. T: `logs/v1.txt`. Tech Lead: `logs/t4_low.log`
- **Preconditions:** Card sent before the exclusion
- **Agents' severity:** first/last by Evaluator and Tester: LOW / LOW -> LOW / LOW
- **Tech Lead decision:** ACCEPT, LOW. A card approved after the exclusion was credited.
- **Business impact:** Inducement to an excluded player; staff get no warning.
- **Financial impact:** 5 SC per card.
- **Security impact:** None stated.
- **Legal and compliance:** (4) depends on the exclusion rules; counsel may prefer to honour cards mailed before the exclusion.
- **Reproduction:** Run scripts/exp1.py section 17.
- **Recommended remediation:** Hold the credit until the exclusion ends, or as counsel decides.
- **Verification status:** EXECUTED by Tech Lead
- **Confidence:** High
- **Origin:** (c) old, not seen before; earlier findings: none

### FM4-027 [LOW] Referral reward stays after the friend's purchases are refunded

- **Source ids:** EV4-015
- **Module:** Promotions
- **File, function, lines:** `casino/sweeps.py`:578
- **Description:** Refunds and chargebacks do not reverse the 25 SC reward (nor the first-purchase task).
- **Technical evidence:** Executed by both. E: `out/exp5.txt`. T: `logs/v1.txt`, `v1b.txt`. Tech Lead: `logs/t5_ref.log`
- **Preconditions:** Refund approved by staff
- **Agents' severity:** first/last by Evaluator and Tester: LOW / LOW -> LOW / LOW
- **Tech Lead decision:** MODIFY, LOW. Confirmed, and the condition is wider: it also happens through lost disputes with no staff act. The debate's comfort that the coins are locked is wrong: the 25 SC are redeemable after one play-through. Still LOW: it takes $1,000 of purchases.
- **Business impact:** Promotion abuse.
- **Financial impact:** $25 per friend; needs refunds approved by staff or successful chargebacks.
- **Security impact:** Collusion.
- **Legal and compliance:** None stated.
- **Reproduction:** Run scripts/exp5.py.
- **Recommended remediation:** Reverse the reward when the friend's net purchases fall below the threshold, or record a debt.
- **Verification status:** EXECUTED by Tech Lead
- **Confidence:** High
- **Origin:** (c) old, not seen before; earlier findings: FM3-007

### FM4-028 [LOW] Take-back without a grant reference uses today's play-through factor

- **Source ids:** EV4-016
- **Module:** Coins
- **File, function, lines:** `casino/coins.py`:117
- **Description:** After a change of playthrough_x, a staff take-back lowers the requirement by the new factor instead of the one of the coins.
- **Technical evidence:** Executed by both. E: `out/exp3.txt`. T: `logs/v1.txt`
- **Preconditions:** Factor was changed in between
- **Agents' severity:** first/last by Evaluator and Tester: LOW / LOW -> LOW / LOW
- **Tech Lead decision:** ACCEPT, LOW. Read only by me: without a grant reference the present factor is used.
- **Business impact:** Rule applied wrongly after a change.
- **Financial impact:** Small.
- **Security impact:** None stated.
- **Legal and compliance:** None stated.
- **Reproduction:** Run scripts/exp3.py.
- **Recommended remediation:** Consume grants newest first with their own factor.
- **Verification status:** READ by Tech Lead, executed by an agent
- **Confidence:** Medium to high
- **Origin:** (c) old, not seen before; earlier findings: FM3-086

### FM4-029 [LOW] Tax list counts per account, not per person

- **Source ids:** EV4-017
- **Module:** Tax report
- **File, function, lines:** `casino/privacy.py`:108
- **Description:** Two accounts of one person (same name and birth date) are not added up.
- **Technical evidence:** Executed by both. E: `out/exp7.txt`. T: `logs/v1.txt`, `v5.txt`
- **Preconditions:** Person with several accounts: needs TS4-001, TS4-002, older accounts or the setting off
- **Agents' severity:** first/last by Evaluator and Tester: LOW / LOW -> LOW / LOW
- **Tech Lead decision:** ACCEPT, LOW. Follows from one row per account. It matters more while TS4-001 and TS4-002 are open.
- **Business impact:** Under-reporting.
- **Financial impact:** None direct.
- **Security impact:** None stated.
- **Legal and compliance:** (4)(5) US information reporting thresholds: tax adviser.
- **Reproduction:** Run scripts/exp7.py.
- **Recommended remediation:** Group with identity.accounts_of.
- **Verification status:** READ by Tech Lead, executed by an agent
- **Confidence:** Medium to high
- **Origin:** (c) old, not seen before; earlier findings: FM3-037

### FM4-030 [LOW] Regulator report says 'reconciled' while payments are missing at the provider

- **Source ids:** EV4-018
- **Module:** ETL
- **File, function, lines:** `etl/jobs/gold_regulatory_report.py`:53
- **Description:** Movements we booked but the provider does not list are left out of the flag, with no age limit.
- **Technical evidence:** Executed by both. E: `evaluator/scripts/etl_more.py`. T: `logs/v2.txt`. Tech Lead: `logs/t6_pipe.log`
- **Preconditions:** Missing provider record
- **Agents' severity:** first/last by Evaluator and Tester: LOW / LOW -> LOW / LOW
- **Tech Lead decision:** ACCEPT, LOW. The report said reconciled=True with a missing_at_psp break.
- **Business impact:** False comfort for whoever files the report.
- **Financial impact:** A credited deposit that the provider never settled stays 'reconciled'.
- **Security impact:** None stated.
- **Legal and compliance:** (4) report content.
- **Reproduction:** Run scripts/etl_more.py.
- **Recommended remediation:** Set 'reconciled' to false for every open break of that day.
- **Verification status:** EXECUTED by Tech Lead
- **Confidence:** High
- **Origin:** (a) incomplete fix; earlier findings: FM3-029

### FM4-031 [LOW] Pipeline page can hide responsible-gaming alerts

- **Source ids:** EV4-019
- **Module:** Back office API
- **File, function, lines:** `casino/api.py`:1017-1024
- **Description:** read() takes the first 200 rows and rg_alert is filtered afterwards; break lists are cut at 200 without a note.
- **Technical evidence:** Read by E; the same expression executed by T (`logs/v2.txt`). Endpoint never run with more than 200 rows. Tech Lead: `logs/t6_pipe.log`
- **Preconditions:** More than 200 rows
- **Agents' severity:** first/last by Evaluator and Tester: LOW / LOW -> LOW / LOW
- **Tech Lead decision:** ACCEPT, LOW. Run at the real endpoint: 251 rows with 9 true alerts, and the page showed 0. This closes the gap both agents named.
- **Business impact:** Alerts are lost once there are more than 200 player days.
- **Financial impact:** None stated.
- **Security impact:** None stated.
- **Legal and compliance:** (2) responsible gaming.
- **Reproduction:** Create more than 200 rg_features rows with the alert after row 200.
- **Recommended remediation:** Filter for alerts first, then limit.
- **Verification status:** EXECUTED by Tech Lead
- **Confidence:** High
- **Origin:** (c) old, not seen before; earlier findings: FM3-029

### FM4-032 [LOW] Own-data file is incomplete; deletion is a manual decision

- **Source ids:** EV4-020
- **Module:** Privacy
- **File, function, lines:** `casino/privacy.py`:86-105
- **Description:** The file lacks the US state, referral data, free-entry requests, reward claims, declined payment attempts and privacy requests. Deletion only records the request (documented).
- **Technical evidence:** Executed, rest read. E: `out/exp5.txt`. T: `logs/v1.txt` (HTTP). Tech Lead: `logs/t9_more.log`
- **Preconditions:** Player asks for data
- **Agents' severity:** first/last by Evaluator and Tester: LOW / LOW -> LOW / LOW
- **Tech Lead decision:** ACCEPT, LOW. The export has eight sections. No session, limit, exclusion, case or free-entry records.
- **Business impact:** Incomplete answers to access requests.
- **Financial impact:** None stated.
- **Security impact:** None stated.
- **Legal and compliance:** (4)(5) state privacy laws.
- **Reproduction:** GET /api/my-data.
- **Recommended remediation:** Add the missing tables; define a retention schedule.
- **Verification status:** EXECUTED by Tech Lead
- **Confidence:** High
- **Origin:** (a) incomplete fix; earlier findings: FM3-037

### FM4-033 [LOW] Upgrade can put a saved return below the allowed minimum

- **Source ids:** EV4-021
- **Module:** Games / migration
- **File, function, lines:** `casino/games.py`:349-356
- **Description:** The one-time conversion multiplies a saved setting by designed/9600 without a limit: 7500 on blue-dragon becomes 7352, under the 75% minimum. The payout itself does not change.
- **Technical evidence:** Read and calculated by E; executed by T (`logs/v1.txt`). Tech Lead: `logs/t9_more.log`
- **Preconditions:** Old database with a low setting
- **Agents' severity:** first/last by Evaluator and Tester: LOW / LOW -> LOW / LOW
- **Tech Lead decision:** ACCEPT, LOW. A saved 75% becomes as low as 73.52%, below the allowed minimum.
- **Business impact:** The page refuses to save the shown value again.
- **Financial impact:** None stated.
- **Security impact:** None stated.
- **Legal and compliance:** (4) a minimum return may be a licence term.
- **Reproduction:** Upgrade a database with a 75% setting.
- **Recommended remediation:** Clamp or flag for staff.
- **Verification status:** EXECUTED by Tech Lead
- **Confidence:** High
- **Origin:** (b) caused by a fix; earlier findings: FM3-078

### FM4-034 [LOW] Tests, tools and texts promise more than they check

- **Source ids:** EV4-022
- **Module:** Tests / docs
- **File, function, lines:** `tools/e2e_audit.py`:202, 238; `README.md`:67, 76
- **Description:** Two e2e checks end in 'or True' and cannot fail. sweeps_pipeline_check.py depends on random player ids and fails when the player loses too much. GUIDE.md says both 'back it up by copying' and 'do not copy casino.db by hand'. README still speaks of 100 tests and nine games. The checkout says 'Purchases are final' while refunds exist.
- **Technical evidence:** Executed / read by both. E: `out/sweeps_pipeline.txt`, `e2e.txt`. T: `logs/v3.txt` (9 of 40 runs failed)
- **Preconditions:** None
- **Agents' severity:** first/last by Evaluator and Tester: LOW / LOW -> LOW / LOW
- **Tech Lead decision:** ACCEPT, LOW. Agents' evidence is enough. The shipped tests also miss EV4-001.
- **Business impact:** False alarms and false comfort.
- **Financial impact:** None stated.
- **Security impact:** None stated.
- **Legal and compliance:** Purchase wording: (5) counsel.
- **Reproduction:** Run the tool several times.
- **Recommended remediation:** Remove 'or True', fix the seed, correct the texts.
- **Verification status:** READ by Tech Lead, executed by an agent
- **Confidence:** Medium to high
- **Origin:** (a) incomplete fix; earlier findings: FM3-067

### FM4-035 [LOW] Live database and event files are readable by other local accounts

- **Source ids:** EV4-028
- **Module:** Deployment / data exposure
- **File, function, lines:** `casino/platform.py`:138; `casino/infra.py`:72
- **Description:** The database, its journal files and the event files are created readable for other accounts of the machine.
- **Technical evidence:** Executed by both. E: `evaluator_r1/r1_seed.txt`. T: `tester_r2/r2_misc.txt`. Tech Lead: `logs/t4_low.log`
- **Preconditions:** Another local account, default umask (Linux, macOS)
- **Agents' severity:** first/last by Evaluator and Tester: LOW / LOW -> LOW / LOW
- **Tech Lead decision:** ACCEPT, LOW. Files 0644, key 0600.
- **Business impact:** Personal data exposed on a shared machine.
- **Financial impact:** None.
- **Security impact:** Local reading of names and birth dates.
- **Legal and compliance:** (2) privacy.
- **Reproduction:** exp/t5_ref.py
- **Recommended remediation:** Create the data folder 0700. On Windows the 0600 setting has no effect: use folder permissions there.
- **Verification status:** EXECUTED by Tech Lead
- **Confidence:** High
- **Origin:** (c) old, not seen before; earlier findings: none

### FM4-036 [LOW] Sign-up opens with the birth date 1990-01-01 filled in

- **Source ids:** EV4-031
- **Module:** Player page
- **File, function, lines:** `casino/web/index.html`:858
- **Description:** The birth date field starts at 1990-01-01.
- **Technical evidence:** Executed by both (Chromium). E: `evaluator_r3/r3_browser.txt`. T: `tester_r4/r4_browser.txt`
- **Preconditions:** None
- **Agents' severity:** first/last by Evaluator and Tester: LOW / LOW -> LOW / LOW
- **Tech Lead decision:** ACCEPT, LOW. The preset date is in the page source.
- **Business impact:** Wrong dates in the records; weak age question.
- **Financial impact:** None.
- **Security impact:** Weakens the one-person check.
- **Legal and compliance:** (2) age check; (5).
- **Reproduction:** Open the sign-up form.
- **Recommended remediation:** Start with an empty field.
- **Verification status:** READ by Tech Lead, executed by an agent
- **Confidence:** Medium to high
- **Origin:** (c) old, not seen before; earlier findings: none

### FM4-037 [LOW] Self-excluded player can double an open blackjack hand

- **Source ids:** TS4-009
- **Module:** Player protection
- **File, function, lines:** `casino/games.py`:805-815
- **Description:** Finishing a round is allowed on purpose. 'double' is not finishing: it takes a second stake.
- **Technical evidence:** Executed by both (E: all three blackjack games). T: `logs/t2.txt`. E: `evaluator_r1/r1_money.txt`. Split: read only. Tech Lead: `logs/t8_fm3.log`
- **Preconditions:** Hand begun before the exclusion
- **Agents' severity:** first/last by Evaluator and Tester: LOW / MEDIUM -> LOW / LOW
- **Tech Lead decision:** ACCEPT, LOW. Still possible: 100 became 200. Round 3 rated it MEDIUM (FM3-024). I accept LOW because it needs a hand that was open at the moment of the exclusion and one extra stake. The developer did not list it as open. Counsel should confirm.
- **Business impact:** New wagering after exclusion.
- **Financial impact:** One extra stake per open round (up to the maximum stake).
- **Security impact:** None stated.
- **Legal and compliance:** (1) the platform's own rule is not kept; (4) jurisdiction-dependent.
- **Reproduction:** tests/t2_tamper_play.py excluded_play
- **Recommended remediation:** Allow only hit and stand after an exclusion.
- **Verification status:** EXECUTED by Tech Lead
- **Confidence:** High
- **Origin:** (d) known and left open; earlier findings: FM3-024

### FM4-038 [LOW] Deletion request can be marked done, nothing is deleted

- **Source ids:** TS4-011
- **Module:** Privacy
- **File, function, lines:** `casino/privacy.py`:58, 76
- **Description:** No function or tool erases or masks personal data. Marking the request done only changes its status.
- **Technical evidence:** Executed by T (`logs/t4.txt`); read by E
- **Preconditions:** Player asks for deletion
- **Agents' severity:** first/last by Evaluator and Tester: LOW / MEDIUM -> LOW / LOW
- **Tech Lead decision:** ACCEPT, LOW. The status can be set to done with nothing deleted. LOW: no staff member is told that the system deletes.
- **Business impact:** Staff may believe the duty is fulfilled.
- **Financial impact:** None stated.
- **Security impact:** Personal data kept longer than promised.
- **Legal and compliance:** (1) the function does not do what the page says ('delete ... as far as the law allows'); (4), (5) retention duties for counsel.
- **Reproduction:** tests/t4_http.py misc
- **Recommended remediation:** Add a masking step that keeps legally required records, and show staff what was erased.
- **Verification status:** READ by Tech Lead, executed by an agent
- **Confidence:** Medium to high
- **Origin:** (a) incomplete fix; earlier findings: FM3-037

### FM4-039 [LOW] Failed staff sign-ins are not in the staff log and raise no alert

- **Source ids:** TS4-012
- **Module:** Security
- **File, function, lines:** `casino/staff.py`:253; `casino/api.py`:765
- **Description:** Only successful sign-ins are written to the staff log.
- **Technical evidence:** Executed by both. T: `logs/t4.txt`. E: `evaluator_r1/r1_ops.txt`. Tech Lead: `logs/t5_ref.log`
- **Preconditions:** None
- **Agents' severity:** first/last by Evaluator and Tester: LOW / MEDIUM -> LOW / LOW
- **Tech Lead decision:** ACCEPT, LOW. Five failures, no staff-log row, no alert. Known since round 3 and not listed as open by the developer. LOW: the limit on attempts works.
- **Business impact:** Password guessing against staff goes unnoticed.
- **Financial impact:** None stated.
- **Security impact:** Detection gap. Guessing itself is limited (5 tries, then 429).
- **Legal and compliance:** (3) missing audit evidence.
- **Reproduction:** tests/t4_http.py misc
- **Recommended remediation:** Log failures (throttled) and alert on repeated failures.
- **Verification status:** EXECUTED by Tech Lead
- **Confidence:** High
- **Origin:** (d) known and left open; earlier findings: FM3-077

### FM4-040 [LOW] Events relayed late are reported on the wrong day

- **Source ids:** TS4-014
- **Module:** ETL / reporting
- **File, function, lines:** `casino/infra.py`:61-66; `casino/wallet.py`:273
- **Description:** `event_ts` is set when the event is written to the lake, not when the business event happened. The pipeline derives report days from it.
- **Technical evidence:** Executed by both. T: `logs/t6.txt`. E through the pipeline: `evaluator_r1/r1_etl.txt`
- **Preconditions:** Relay failure across midnight UTC
- **Agents' severity:** first/last by Evaluator and Tester: LOW / MEDIUM -> LOW / LOW
- **Tech Lead decision:** ACCEPT, LOW. Agents' runs through the pipeline are enough.
- **Business impact:** Daily, monthly and tax-period figures shift after an outage near midnight.
- **Financial impact:** Period shift, not a loss.
- **Security impact:** None stated.
- **Legal and compliance:** (2) regulatory report accuracy.
- **Reproduction:** tests/t6_ops.py mid_night
- **Recommended remediation:** Store the business time in the outbox and use it as event_ts; keep the relay time separately.
- **Verification status:** READ by Tech Lead, executed by an agent
- **Confidence:** Medium to high
- **Origin:** (c) old, not seen before; earlier findings: FM3-053

### FM4-041 [LOW] AML rule skipped after a crash right after booking

- **Source ids:** TS4-015
- **Module:** AML
- **File, function, lines:** `casino/sweeps.py`:410; `casino/payments.py`:211-226
- **Description:** The rule runs after the commit and is not repeated on retry.
- **Technical evidence:** Executed by T (`logs/t5.txt`, `t10.txt`); read by E
- **Preconditions:** Crash in a very short window
- **Agents' severity:** first/last by Evaluator and Tester: LOW / LOW -> LOW / LOW
- **Tech Lead decision:** ACCEPT, LOW. The rule check stands after the money commit (read). Large single payments are now inside it.
- **Business impact:** A missing case only in a very short time window.
- **Financial impact:** None stated.
- **Security impact:** None stated.
- **Legal and compliance:** (2) monitoring gap.
- **Reproduction:** tests/t5_races.py aml_gap; tests/t10_cash_http.py cash_aml_gap
- **Recommended remediation:** Open the case in the same transaction, or have the health check re-run the rules over recent payments.
- **Verification status:** READ by Tech Lead, executed by an agent
- **Confidence:** Medium to high
- **Origin:** (a) incomplete fix; earlier findings: FM3-074

### FM4-042 [LOW] Waiting period ignores card purchases made after the prize request

- **Source ids:** TS4-016
- **Module:** Payouts
- **File, function, lines:** `casino/payouts.py`:122, 134
- **Description:** The hold date is fixed at the request.
- **Technical evidence:** Executed by both. T: `logs/t1.txt`. E: `evaluator_r1/r1_money.txt`. Tech Lead: `logs/t4_low.log`
- **Preconditions:** Purchase after the prize request
- **Agents' severity:** first/last by Evaluator and Tester: LOW / LOW -> LOW / LOW
- **Tech Lead decision:** ACCEPT, LOW. A later card purchase did not extend the wait; the prize was paid.
- **Business impact:** A later chargeback is not covered.
- **Financial impact:** One purchase per case.
- **Security impact:** None stated.
- **Legal and compliance:** None stated.
- **Reproduction:** tests/t1_identity_payments.py hold_ignores_pending
- **Recommended remediation:** Recompute the hold when staff approve.
- **Verification status:** EXECUTED by Tech Lead
- **Confidence:** High
- **Origin:** (a) incomplete fix; earlier findings: FM3-013

### FM4-043 [LOW] Partly lost dispute removes the whole sale from the summary

- **Source ids:** TS4-017
- **Module:** Reporting
- **File, function, lines:** `casino/disputes.py`:210-240; `casino/api.py`:806
- **Description:** The purchase becomes 'charged_back' whatever the amount.
- **Technical evidence:** Executed by both. T: `logs/t1.txt`. E: `evaluator_r1/r1_money.txt`
- **Preconditions:** Partial dispute
- **Agents' severity:** first/last by Evaluator and Tester: LOW / LOW -> LOW / LOW
- **Tech Lead decision:** ACCEPT, LOW. Agents' evidence is enough.
- **Business impact:** Wrong management figures; the ledger is right.
- **Financial impact:** Display only.
- **Security impact:** None stated.
- **Legal and compliance:** None stated.
- **Reproduction:** tests/t1_identity_payments.py partial_lost
- **Recommended remediation:** Count by ledger or by the refunded amount.
- **Verification status:** READ by Tech Lead, executed by an agent
- **Confidence:** Medium to high
- **Origin:** (a) incomplete fix; earlier findings: FM3-007

### FM4-044 [LOW] Refund message with another amount is booked at our amount

- **Source ids:** TS4-018
- **Module:** Webhooks / payments
- **File, function, lines:** `casino/disputes.py`:309-346, 168
- **Description:** The amount in the message is not compared.
- **Technical evidence:** Executed by both. T: `logs/t1.txt`. E: `evaluator_r1/r1_money.txt`. Tech Lead: `logs/t4_low.log`
- **Preconditions:** Provider sends another amount
- **Agents' severity:** first/last by Evaluator and Tester: LOW / LOW -> LOW / LOW
- **Tech Lead decision:** ACCEPT, LOW. A message over 2,000 was booked as the full 5,000.
- **Business impact:** A difference is found only by the settlement comparison.
- **Financial impact:** Up to one refund.
- **Security impact:** None stated.
- **Legal and compliance:** None stated.
- **Reproduction:** tests/t1_identity_payments.py refund_amount
- **Recommended remediation:** Refuse and alert when amount or currency differ.
- **Verification status:** EXECUTED by Tech Lead
- **Confidence:** High
- **Origin:** (a) incomplete fix; earlier findings: FM3-007

### FM4-045 [LOW] Interrupted upgrade reveals the seed of a round that is still open

- **Source ids:** TS4-019
- **Module:** Migration / fairness
- **File, function, lines:** `casino/games.py`:361-362, 416
- **Description:** ALTER and UPDATE of open_rounds.seed_id are two separate commits. If the process stops between them, seed_id stays empty, and the next start reveals the seed.
- **Technical evidence:** Executed. T ran the kill (`logs/t8.txt`, `t8b.txt`); E ran only the state (`evaluator_r1/r1_seed.txt`)
- **Preconditions:** Crash at one statement of an upgrade
- **Agents' severity:** first/last by Evaluator and Tester: LOW / LOW -> LOW / LOW
- **Tech Lead decision:** ACCEPT, LOW. Needs a crash at one statement of a one-time upgrade.
- **Business impact:** A player could compute the mine positions.
- **Financial impact:** One open round per player; needs a crash at one exact statement during one upgrade.
- **Security impact:** Outcome prediction in that case.
- **Legal and compliance:** None stated.
- **Reproduction:** tests/t8_mfa_rng_mig.py old_db, mig_seed
- **Recommended remediation:** Do both in one transaction; treat an empty seed_id as 'do not reveal'.
- **Verification status:** READ by Tech Lead, executed by an agent
- **Confidence:** Medium to high
- **Origin:** (b) caused by a fix; earlier findings: FM3-078

### FM4-046 [LOW] X-Forwarded-For is trusted from local connections

- **Source ids:** TS4-020
- **Module:** Security
- **File, function, lines:** `casino/api.py`:282; `run.bat`:28; `run_trial.bat`:51; `Makefile`:18
- **Description:** uvicorn itself rewrites the client address for connections from 127.0.0.1.
- **Technical evidence:** Executed by both. T: `logs/t9.txt`. E: `evaluator_r1/r1_http.txt`
- **Preconditions:** Local client or tunnel
- **Agents' severity:** first/last by Evaluator and Tester: LOW / LOW -> LOW / LOW
- **Tech Lead decision:** ACCEPT, LOW. Follows from uvicorn's default; relevant with a tunnel on the owner's PC.
- **Business impact:** Per-address limits can be avoided by local clients or behind a local tunnel that passes the header on unchanged.
- **Financial impact:** None stated.
- **Security impact:** Weakens guessing limits; the per-user limit remains.
- **Legal and compliance:** None stated.
- **Reproduction:** tests/t9_xff_etl.py
- **Recommended remediation:** Start uvicorn with --no-proxy-headers.
- **Verification status:** READ by Tech Lead, executed by an agent
- **Confidence:** Medium to high
- **Origin:** (c) old, not seen before; earlier findings: FM3-026

### FM4-047 [LOW] New authenticator secret reuses the same mask

- **Source ids:** TS4-021
- **Module:** Security
- **File, function, lines:** `casino/staff.py`:199, 202
- **Description:** The stored value is secret XOR a fixed mask per user name.
- **Technical evidence:** Executed by both. T: `logs/t8.txt`. E: `evaluator_r1/r1_ops.txt`
- **Preconditions:** Two database copies and the old secret
- **Agents' severity:** first/last by Evaluator and Tester: LOW / LOW -> LOW / LOW
- **Tech Lead decision:** ACCEPT, LOW. Needs two database copies and the old secret.
- **Business impact:** Re-enrolment after a leaked phone secret does not help if the database leaks too.
- **Financial impact:** None stated.
- **Security impact:** Needs two database copies and the old secret.
- **Legal and compliance:** None stated.
- **Reproduction:** tests/t8_mfa_rng_mig.py mfa
- **Recommended remediation:** Use authenticated encryption with a random nonce.
- **Verification status:** READ by Tech Lead, executed by an agent
- **Confidence:** Medium to high
- **Origin:** (c) old, not seen before; earlier findings: none

### FM4-048 [LOW] Different people with similar names are refused as the same person

- **Source ids:** TS4-022
- **Module:** Identity
- **File, function, lines:** `casino/identity.py`:17
- **Description:** Names that are 75-88% alike count as equal.
- **Technical evidence:** Executed by T (`logs/t1.txt`); read by E. Tech Lead: `logs/t9_more.log`
- **Preconditions:** Same birth date, similar name
- **Agents' severity:** first/last by Evaluator and Tester: LOW / LOW -> LOW / LOW
- **Tech Lead decision:** ACCEPT, LOW. Maria and Mario Garcia, John and Joan Smith count as one person.
- **Business impact:** Real customers are turned away and told to contact support.
- **Financial impact:** Lost customers.
- **Security impact:** None stated.
- **Legal and compliance:** None stated.
- **Reproduction:** tests/t1_identity_payments.py dob_format_bypass
- **Recommended remediation:** Send near matches to review.
- **Verification status:** EXECUTED by Tech Lead
- **Confidence:** High
- **Origin:** (b) caused by a fix; earlier findings: FM3-005

### FM4-049 [LOW] Referral reward not paid while the referrer is suspended

- **Source ids:** TS4-030
- **Module:** Promotions
- **File, function, lines:** `casino/sweeps.py`:578
- **Description:** A friend qualifies while the referrer is suspended: the reward is not paid and no list shows it. It is paid only when the friend buys again.
- **Technical evidence:** Executed by both. T: `tester_r2/r2_misc.txt`. E: `evaluator_r3/r3_verify.txt`
- **Preconditions:** Referrer suspended when the friend qualifies; lost only if the friend never buys again
- **Agents' severity:** first/last by Evaluator and Tester: LOW / LOW -> LOW / LOW
- **Tech Lead decision:** ACCEPT, LOW. Agents' runs are enough.
- **Business impact:** Complaints.
- **Financial impact:** One reward.
- **Security impact:** None.
- **Legal and compliance:** (2) promotion rules.
- **Reproduction:** tester_r2/r2_misc.txt
- **Recommended remediation:** Try again when the suspension is lifted.
- **Verification status:** READ by Tech Lead, executed by an agent
- **Confidence:** Medium to high
- **Origin:** (c) old, not seen before; earlier findings: none

### FM4-050 [LOW] A round cancelled by a restore still counts as play-through

- **Source ids:** TS4-031
- **Module:** Restore / sweepstakes
- **File, function, lines:** `casino/games.py`:396-409
- **Description:** A round cancelled after a restore gives the stake back but keeps the played counter.
- **Technical evidence:** Executed by both. T: `tester_r2/r2_restore.txt`. E: `evaluator_r3/r3_verify.txt`. Tech Lead: `logs/t9_more.log`
- **Preconditions:** Restore with an open SC round
- **Agents' severity:** first/last by Evaluator and Tester: LOW / LOW -> LOW / LOW
- **Tech Lead decision:** ACCEPT, LOW. After the cancelled round the balance was back and the played counter stayed at 5,000.
- **Business impact:** Small error after a restore.
- **Financial impact:** Play-through lowered by one stake per open round.
- **Security impact:** None.
- **Legal and compliance:** None.
- **Reproduction:** exp/t9_more.py
- **Recommended remediation:** Take the stake off the counter, as the normal expiry does.
- **Verification status:** EXECUTED by Tech Lead
- **Confidence:** High
- **Origin:** (b) caused by a fix; earlier findings: FM3-003

### FM4-051 [LOW] Grand jackpot shown in full at stakes that pay only a part

- **Source ids:** TS4-033
- **Module:** Player page
- **File, function, lines:** `casino/web/index.html`:2220-2223
- **Description:** The Grand is shown in full at every stake, although below 10.00 only a part is paid.
- **Technical evidence:** Display executed, payout part read, by T only (`tester_r4/r4_browser.txt`). Tech Lead: `logs/ui.log`
- **Preconditions:** Stake below 10.00
- **Agents' severity:** first/last by Evaluator and Tester: - / INFO -> - / INFO
- **Tech Lead decision:** UPGRADE, LOW. Confirmed: 5,000.00 is shown at stakes of 1, 10 and 500, but at 1.00 only a tenth can be won. The same kind of wrong amount as EV4-030, softened by the game's description, so LOW and not only an observation.
- **Business impact:** Complaints.
- **Financial impact:** None for the ledger.
- **Security impact:** None.
- **Legal and compliance:** (2) consumer protection.
- **Reproduction:** exp/ui.js
- **Recommended remediation:** Show the amount for the chosen stake.
- **Verification status:** EXECUTED by Tech Lead
- **Confidence:** High
- **Origin:** (d) known and left open; earlier findings: FM3-090

### FM4-052 [LOW] A hand-made mark lets an old database copy pass the start check

- **Source ids:** TL4-002
- **Module:** Integrity / restore
- **File, function, lines:** casino/platform.py:218-234 (start_session); casino/anchors.py
- **Description:** The start check refuses an old copy of casino.db. It accepts the same copy when it holds a table named backup_info with one row, because that mark is not signed.
- **Technical evidence:** A plain old copy was refused. With one CREATE TABLE and one row it started, the old balance was back, alerts were empty; only a 'database_restored' line in the staff log remains.
- **Preconditions:** See the description
- **Agents' severity:** not raised
- **Tech Lead decision:** NEW, LOW. Neither agent raised it.
- **Business impact:** Weakens the fix for FM3-048.
- **Financial impact:** An old balance or an unpaid prize returns.
- **Security impact:** Needs write access to the file.
- **Legal and compliance:** None.
- **Reproduction:** exp/t2_restore.py
- **Recommended remediation:** Sign the mark with the ledger key and raise an alert after every restore.
- **Verification status:** EXECUTED by Tech Lead
- **Confidence:** High
- **Origin:** (a) incomplete fix; earlier findings: FM3-048

### FM4-053 [LOW] The demo launcher opens the trial's data with the production rules off

- **Source ids:** TL4-003
- **Module:** Launchers
- **File, function, lines:** run.bat; run_trial.bat; Makefile
- **Description:** Both launchers use the folder demo-data. A double-click on run.bat opens the trial's real accounts in development mode without a warning.
- **Technical evidence:** Same folder under the settings of run.bat: a second account of the same person was accepted (201; 403 in the trial), a cash account could be opened, /docs was public.
- **Preconditions:** See the description
- **Agents' severity:** not raised
- **Tech Lead decision:** NEW, LOW. Neither agent raised it.
- **Business impact:** The trial's rules are off without anybody noticing.
- **Financial impact:** Bonus coins for second accounts.
- **Security impact:** Staff who have a second factor still need it.
- **Legal and compliance:** None.
- **Reproduction:** exp/t7_modes.py
- **Recommended remediation:** Use two folders, and store the mode in the database so that another mode is refused.
- **Verification status:** EXECUTED by Tech Lead on Linux with the same settings; launchers not run on Windows
- **Confidence:** High
- **Origin:** (c) old, not seen before; earlier findings: none

### FM4-054 [LOW] Windows: the pipeline and the launchers have untested weak points

- **Source ids:** TL4-004
- **Module:** Launchers / Windows
- **File, function, lines:** run.bat; run_trial.bat; reset.bat; create_staff.bat; run_tests.bat
- **Description:** By reading: (1) PySpark on Windows normally needs winutils and HADOOP_HOME to write files, but the text names only Java; (2) the port check looks for the English word LISTENING, which is translated on some Windows versions; (3) installation uses requirements.txt and not the lock file; (4) file mode 0600 protects nothing on Windows; (5) no launcher exists for backup and restore.
- **Technical evidence:** Read only. No Windows machine was available to anyone in four audits.
- **Preconditions:** See the description
- **Agents' severity:** not raised
- **Tech Lead decision:** NEW; REQUEST ADDITIONAL TESTING, LOW. Neither agent raised it.
- **Business impact:** Reports may not run at all on the owner's computer.
- **Financial impact:** None.
- **Security impact:** The ledger key is readable for other accounts of the PC if the folder allows it.
- **Legal and compliance:** None.
- **Reproduction:** Run each launcher on the owner's Windows computer with a new and an existing folder.
- **Recommended remediation:** Test on Windows, name the prerequisites, install from the lock file, add backup and restore launchers.
- **Verification status:** UNVERIFIED on Windows; files read
- **Confidence:** Medium
- **Origin:** (a) incomplete fix; earlier findings: FM3-085, FM3-066, FM3-067

### FM4-055 [LOW] A staff action is saved even when its log entry fails

- **Source ids:** TL4-005
- **Module:** Back office / staff log
- **File, function, lines:** casino/platform.py (bo_review_redemption and others)
- **Description:** The payout is saved first and the staff-log row second.
- **Technical evidence:** With a failing log write the prize was paid and the staff log had 0 rows for it.
- **Preconditions:** See the description
- **Agents' severity:** not raised
- **Tech Lead decision:** NEW IN ROUND 4 (known since round 3), LOW. Neither agent raised it.
- **Business impact:** Gap in the trail of staff actions; the money entry itself exists.
- **Financial impact:** None direct.
- **Security impact:** An unlogged staff action.
- **Legal and compliance:** (3) recordkeeping.
- **Reproduction:** exp/t8_fm3.py 034
- **Recommended remediation:** Write an 'about to' row before the payout and the result after it.
- **Verification status:** EXECUTED by Tech Lead
- **Confidence:** High
- **Origin:** (d) known and left open; earlier findings: FM3-080 (not fixed, not listed as open)

### FM4-056 [LOW] Impossible sign-up data is accepted; broken text gives error 500

- **Source ids:** TL4-006
- **Module:** Sign-up
- **File, function, lines:** casino/api.py (SignupIn); casino/auth.py:36-37
- **Description:** An empty name and a birth date in the year 1 are accepted with the one-account rule on. A person refused by the sanctions check still gets coins on the account. A broken Unicode character in a name field or password gives error 500.
- **Technical evidence:** 201 for the empty name and for 0001-01-01. Rejected person: 200 locked SC and 150,000.00 GC. 500 at sign-up and sign-in.
- **Preconditions:** See the description
- **Agents' severity:** not raised
- **Tech Lead decision:** NEW IN ROUND 4 (known since round 3), LOW. Neither agent raised it.
- **Business impact:** Bad records; false error alarms.
- **Financial impact:** Coins on an account that cannot use them.
- **Security impact:** None found.
- **Legal and compliance:** (2) weak age and identity data.
- **Reproduction:** exp/t10_fm3b.py
- **Recommended remediation:** Refuse empty names and ages over 120, credit nothing before the checks pass, answer 422 for broken text.
- **Verification status:** EXECUTED by Tech Lead
- **Confidence:** High
- **Origin:** (d) known and left open; earlier findings: FM3-061, FM3-062 (not fixed, not listed as open)

### FM4-057 [LOW] Database backstops: nonsense rows accepted, false alarm after an upgrade

- **Source ids:** TL4-008
- **Module:** Database
- **File, function, lines:** casino/sweeps.py; casino/payments.py; casino/wallet.py (_verify_snapshot)
- **Description:** Tables outside the ledger have no value checks. Missing rows in the balance cache count as a broken chain.
- **Technical evidence:** A redemption of -5 with status 'nonsense' for an unknown player was accepted. After removing the cache table two sound accounts were reported as broken.
- **Preconditions:** See the description
- **Agents' severity:** not raised
- **Tech Lead decision:** NEW IN ROUND 4 (known since round 3), LOW. Neither agent raised it.
- **Business impact:** Weak last line of defence; false alarm.
- **Financial impact:** None direct.
- **Security impact:** Needs file access or a program error.
- **Legal and compliance:** None.
- **Reproduction:** exp/t8_fm3.py 075
- **Recommended remediation:** Add CHECK and foreign key rules; rebuild missing cache rows from the ledger before checking.
- **Verification status:** EXECUTED by Tech Lead
- **Confidence:** High
- **Origin:** (d) known and left open; earlier findings: FM3-075, FM3-079

### FM4-058 [INFORMATIONAL] Support staff read detail and reported status of compliance cases

- **Source ids:** EV4-023
- **Module:** Roles
- **File, function, lines:** `casino/platform.py`:752-756
- **Description:** Support sees rule, detail and status, including 'reported'. Viewers see only a count per player.
- **Technical evidence:** Executed by both. E: `out/exp5.txt`. T: `logs/v1.txt` (HTTP)
- **Preconditions:** Support account
- **Agents' severity:** first/last by Evaluator and Tester: INFO / LOW to INFO -> INFO / INFO
- **Tech Lead decision:** ACCEPT, INFORMATIONAL. Depends on the operator's rules about reported cases; counsel.
- **Business impact:** More people than needed know about reports.
- **Financial impact:** None stated.
- **Security impact:** Tipping-off risk.
- **Legal and compliance:** (5) confidentiality of suspicious-activity reports.
- **Reproduction:** Run scripts/exp5.py.
- **Recommended remediation:** Limit reported status and details to finance and admin.
- **Verification status:** READ by Tech Lead, executed by an agent
- **Confidence:** Medium to high
- **Origin:** (c) old, not seen before; earlier findings: FM3-055

### FM4-059 [INFORMATIONAL] Return of the games: not shown on the page, but the play answer and history contain the setting

- **Source ids:** EV4-024, TS4-024
- **Module:** Player information / data exposure
- **File, function, lines:** `casino/api.py`:703
- **Description:** The back office states 'Players are not shown these figures'. Only 'Provably fair' is shown, and the operator can lower slots to 75%.
- **Technical evidence:** Executed by both, page read. T: `logs/t4.txt`. E: `evaluator_r1/r1_ops.txt`
- **Preconditions:** None
- **Agents' severity:** first/last by Evaluator and Tester: EV4-024: INFO / INFO<br>TS4-024: INFO / LOW -> EV4-024: INFO / INFO<br>TS4-024: INFO / INFO
- **Tech Lead decision:** ACCEPT, INFORMATIONAL. A decision for the owner: show the return to everybody or to nobody.
- **Business impact:** Trust.
- **Financial impact:** None stated.
- **Security impact:** Information exposure.
- **Legal and compliance:** (4) many cash-gaming licences require disclosure; (5) consumer-protection view for sweepstakes.
- **Reproduction:** Open any game.
- **Recommended remediation:** Show the current return in the game information.
- **Verification status:** READ by Tech Lead, executed by an agent
- **Confidence:** Medium to high
- **Origin:** (d) known and left open; earlier findings: FM3-091

### FM4-060 [INFORMATIONAL] Self-exclusion from 1 day, never permanent

- **Source ids:** EV4-025
- **Module:** Responsible gaming
- **File, function, lines:** `casino/api.py`:115; `casino/compliance.py`:249
- **Description:** Accepted range is 1 to 3650 days.
- **Technical evidence:** Executed by both. E: `out/exp5.txt`. T: `logs/v1.txt` (HTTP)
- **Preconditions:** Jurisdiction-dependent
- **Agents' severity:** first/last by Evaluator and Tester: INFO / INFO -> INFO / INFO
- **Tech Lead decision:** ACCEPT, INFORMATIONAL. Depends on the jurisdiction.
- **Business impact:** None stated.
- **Financial impact:** None stated.
- **Security impact:** None stated.
- **Legal and compliance:** (4) minimum periods are set by the jurisdiction.
- **Reproduction:** POST /api/self-exclusion.
- **Recommended remediation:** Make the periods a jurisdiction setting; offer a permanent option.
- **Verification status:** READ by Tech Lead, executed by an agent
- **Confidence:** Medium to high
- **Origin:** (c) old, not seen before; earlier findings: FM3-037

### FM4-061 [INFORMATIONAL] One process, one lock, one SQLite file

- **Source ids:** EV4-026
- **Module:** Architecture
- **File, function, lines:** `casino/platform.py`:236
- **Description:** Requests are serialised by one lock; the pipeline and a large own-data export hold it (the page warns about the pipeline). There is no failover. Ledger key and anchors lie next to the database by default (documented).
- **Technical evidence:** Executed / read. E: `out/exp6.txt`. T: `logs/v3.txt`. Tech Lead: `logs/t9_more.log`
- **Preconditions:** Load
- **Agents' severity:** first/last by Evaluator and Tester: INFO / INFO -> INFO / INFO
- **Tech Lead decision:** ACCEPT, INFORMATIONAL. With 20 clients logging in, a game round took 41 ms on average and 133 ms at most. Fine for a small trial.
- **Business impact:** Limits growth and availability.
- **Financial impact:** None stated.
- **Security impact:** Whoever controls the host can rewrite database, key and anchors.
- **Legal and compliance:** (2) recordkeeping and continuity.
- **Reproduction:** Start two servers.
- **Recommended remediation:** Planned move to a server database; keep key and anchors on another system before launch.
- **Verification status:** EXECUTED by Tech Lead
- **Confidence:** High
- **Origin:** (d) known and left open; earlier findings: FM3-038

### FM4-062 [INFORMATIONAL] Launch conditions: simulated payment, identity, sanctions and location vendors; draft rules; uncertified maths

- **Source ids:** EV4-027, TS4-027
- **Module:** Integrations
- **File, function, lines:** `casino/payments.py`:69; `casino/compliance.py`:130
- **Description:** Payment provider, identity check, sanctions list and location are simulated; jurisdictions are examples; rules text, blocked states and mailing address are drafts; no password reset or e-mail check; game maths not certified by a laboratory.
- **Technical evidence:** Read by both
- **Preconditions:** None
- **Agents' severity:** first/last by Evaluator and Tester: EV4-027: INFO / INFO<br>TS4-027: INFO / INFO -> EV4-027: INFO / INFO<br>TS4-027: INFO / INFO
- **Tech Lead decision:** ACCEPT, INFORMATIONAL. Launch conditions, not defects. No real money or prizes before each is replaced and tested.
- **Business impact:** No launch with real money or prizes before these are replaced.
- **Financial impact:** None stated.
- **Security impact:** None stated.
- **Legal and compliance:** (3) missing evidence; (5) counsel.
- **Reproduction:** None stated.
- **Recommended remediation:** Replace each and repeat the payment, identity and location tests against the real sandbox of the vendor.
- **Verification status:** READ by Tech Lead, executed by an agent
- **Confidence:** Medium to high
- **Origin:** (d) known and left open; earlier findings: FM3-011, FM3-009

### FM4-063 [INFORMATIONAL] Search box runs typed markup

- **Source ids:** EV4-033
- **Module:** Player page
- **File, function, lines:** `casino/web/index.html`:3182
- **Description:** The search text goes into the page without escaping.
- **Technical evidence:** Executed by both (Chromium). Same logs as EV4-031
- **Preconditions:** Victim must type or paste the text
- **Agents' severity:** first/last by Evaluator and Tester: INFO / INFO -> INFO / INFO
- **Tech Lead decision:** ACCEPT, INFORMATIONAL. The same line as in round 3; not fixed and not listed as open.
- **Business impact:** None today.
- **Financial impact:** None today.
- **Security impact:** Could read the session token if a way to fill the box appears.
- **Legal and compliance:** None.
- **Reproduction:** Read: index.html line 3182.
- **Recommended remediation:** Use the existing escH.
- **Verification status:** READ by Tech Lead, executed by an agent
- **Confidence:** Medium to high
- **Origin:** (d) known and left open; earlier findings: FM3-068

### FM4-064 [INFORMATIONAL] Jackpot pick is a show; near misses are made up by the page

- **Source ids:** EV4-034
- **Module:** Player page / games
- **File, function, lines:** `casino/web/index.html`:2322 (agents cite 2321)
- **Description:** The jackpot pick has a fixed result, and the page makes up near misses.
- **Technical evidence:** Read by E; executed by T (`tester_r4/r4_browser.txt`)
- **Preconditions:** Jurisdiction-dependent
- **Agents' severity:** first/last by Evaluator and Tester: INFO / INFO -> INFO / INFO
- **Tech Lead decision:** ACCEPT, INFORMATIONAL. No money effect; counsel for the made-up near misses.
- **Business impact:** Complaints about fairness.
- **Financial impact:** None.
- **Security impact:** None.
- **Legal and compliance:** (4), (5) near misses.
- **Reproduction:** tester_r4/r4_browser.txt
- **Recommended remediation:** Say that the prize is already decided, and show no made-up near misses.
- **Verification status:** READ by Tech Lead, executed by an agent
- **Confidence:** Medium to high
- **Origin:** (c) old, not seen before; earlier findings: none

### FM4-065 [INFORMATIONAL] A huge offset gives error 500 on two staff lists

- **Source ids:** TS4-023
- **Module:** API
- **File, function, lines:** `casino/api.py`:911, 926
- **Description:** No upper limit on `offset`.
- **Technical evidence:** Executed by both. T: `logs/t4.txt`. E: `evaluator_r1/r1_ops.txt`. Tech Lead: `logs/t4_low.log`
- **Preconditions:** Staff account
- **Agents' severity:** first/last by Evaluator and Tester: INFO / LOW -> INFO / INFO
- **Tech Lead decision:** ACCEPT, INFORMATIONAL. Error 500 on both lists; staff only.
- **Business impact:** Staff only.
- **Financial impact:** None stated.
- **Security impact:** None stated.
- **Legal and compliance:** None stated.
- **Reproduction:** tests/t4_http.py fuzz
- **Recommended remediation:** Limit the value.
- **Verification status:** EXECUTED by Tech Lead
- **Confidence:** High
- **Origin:** (c) old, not seen before; earlier findings: none

### FM4-066 [INFORMATIONAL] Closing an account needs no password

- **Source ids:** TS4-025
- **Module:** Security
- **File, function, lines:** `casino/api.py`:751
- **Description:** A session token is enough.
- **Technical evidence:** Executed by both. T: `logs/t4.txt`. E: `evaluator_r1/r1_ops.txt`
- **Preconditions:** Open session
- **Agents' severity:** first/last by Evaluator and Tester: INFO / LOW -> INFO / INFO
- **Tech Lead decision:** ACCEPT, INFORMATIONAL. Agents' runs are enough.
- **Business impact:** Somebody at an unlocked device can close the account.
- **Financial impact:** None stated.
- **Security impact:** Minor.
- **Legal and compliance:** None stated.
- **Reproduction:** tests/t4_http.py misc
- **Recommended remediation:** Ask for the password.
- **Verification status:** READ by Tech Lead, executed by an agent
- **Confidence:** Medium to high
- **Origin:** (c) old, not seen before; earlier findings: none

### FM4-067 [INFORMATIONAL] Hourly reality check exists only in the page's memory

- **Source ids:** TS4-026
- **Module:** Player protection
- **File, function, lines:** `casino/web/index.html`:1368
- **Description:** The server does not track session length; a reload restarts the hour.
- **Technical evidence:** Read by both; persistence never executed
- **Preconditions:** None
- **Agents' severity:** first/last by Evaluator and Tester: INFO / INFO -> INFO / INFO
- **Tech Lead decision:** ACCEPT, INFORMATIONAL. The server does not know the reality check. The fix for EV4-032 should put it there.
- **Business impact:** Weak control for cash play.
- **Financial impact:** None stated.
- **Security impact:** None stated.
- **Legal and compliance:** (4) jurisdiction-dependent.
- **Reproduction:** None stated.
- **Recommended remediation:** Keep the session start on the server.
- **Verification status:** READ by Tech Lead, executed by an agent
- **Confidence:** Medium to high
- **Origin:** (a) incomplete fix; earlier findings: FM3-037

### FM4-068 [INFORMATIONAL] The staff tool can switch off the last admin

- **Source ids:** TL4-009
- **Module:** Staff tool
- **File, function, lines:** tools/create_staff.py
- **Description:** --disable works against a running server and also for the last active admin.
- **Technical evidence:** Run: the last admin was switched off; the staff log stayed sound.
- **Preconditions:** See the description
- **Agents' severity:** not raised
- **Tech Lead decision:** NEW, INFORMATIONAL. Neither agent raised it.
- **Business impact:** Nobody can approve until a new admin is made with the tool.
- **Financial impact:** None.
- **Security impact:** None: it needs access to the machine.
- **Legal and compliance:** None.
- **Reproduction:** exp/t7_modes.py
- **Recommended remediation:** Refuse to switch off the last active admin.
- **Verification status:** EXECUTED by Tech Lead
- **Confidence:** High
- **Origin:** (c) old, not seen before; earlier findings: none


# Consolidated findings for the Tech Lead (audit round 4)

Compiled by a neutral clerk from the frozen reports, the validation report and debate rounds 1 to 4. Nothing was re-rated, added or dropped. Subject: `src/casino-demo`. The discussion behind each entry is in `AGENT_DEBATE_AND_RESOLUTION.md`.

## 1. In short

- 67 ids make 61 distinct findings: 0 CRITICAL, 3 HIGH, 14 MEDIUM, 33 LOW, 11 INFO.
- The three HIGH findings: F01 (EV4-001) reports stop after a jackpot round; F02 (EV4-029) a restore allows double payment and cancels player protection; F03 (TS4-002) names in non-Latin letters defeat exclusion.
- Both sides agree on every finding that both have seen. Two have been seen only by their author: F50 (TS4-032) (LOW) and F61 (TS4-033) (INFO).
- Neither side rejected a finding of the other.
- The Evaluator's report concludes that the platform is not ready for real money or prizes. The Tester's files state no overall verdict.

## 2. Counts, computed from the table in section 3

| Set | Rows | CRITICAL | HIGH | MEDIUM | LOW | INFO |
|---|---|---|---|---|---|---|
| Evaluator, frozen report (EV4-001 to 027) | 27 | 0 | 1 | 10 | 11 | 5 |
| Tester, frozen report (TS4-001 to 027) | 27 | 0 | 2 | 12 | 11 | 2 |
| Evaluator ids, final | 34 | 0 | 2 | 8 | 17 | 7 |
| Tester ids, final | 33 | 0 | 2 | 8 | 17 | 6 |
| All ids, final | 67 | 0 | 4 | 16 | 34 | 13 |
| **Distinct findings** (highest severity in the group) | 61 | 0 | 3 | 14 | 33 | 11 |
| Distinct findings checked by both sides | 59 | 0 | 3 | 14 | 32 | 10 |

- 67 ids less 5 merged (TS4-003, 008, 013, 024, 027) less 1 (EV4-029 and TS4-028 have one root) = 61.
- The agents' own totals (rounds 3 and 4) match these numbers.

## 3. All findings

**How to read the table.** E = Evaluator, T = Tester. "First" is the first severity each side gave, "final" the last. R1 to R4 = debate rounds. Paths of evidence: `out/` and `evaluator/scripts/` are in `evaluator/`, `logs/` is in `tester/`, and `evaluator_r*/` and `tester_r*/` are in `debate/`. "Executed by both" means each side ran its own script. Source lines are relative to `src/casino-demo`. Remedies are in the agents' own texts under the same id.

| No. | Ids | Title | Module | File:line | Severity, first: E / T | Severity, final: E / T | Validation | Evidence | Preconditions | Agreement |
|---|---|---|---|---|---|---|---|---|---|---|
| F01 | EV4-001 | ETL stops after an olympus-gold round, or with an old jackpot pool | ETL / jackpot ledger | `etl/jobs/gold_ggr.py`:28-32; `casino/games.py`:875-882; `etl/run_pipeline.py`:17-45 | HIGH / HIGH | HIGH / HIGH | Phase 4: CONFIRMED | Executed by both (PySpark). E: `evaluator/scripts/etl_jackpot.py`, `evaluator_r1/r1_etl.txt`. T: `logs/v2.txt`, `v3b.txt` | One such round, or a pool that existed before the ledger entry | Agreed; Tester widened the trigger, Evaluator confirmed it |
| F02 | EV4-029<br>TS4-013<br>TS4-028 | After an official restore: paid prizes and withdrawals can be paid again; exclusions, suspensions, cases, limits, closures and staff switch-offs are gone; the event files keep what the ledger lost | Backup and restore / payouts / player protection | `tools/backup_db.py`:80-111, 10; `casino/platform.py`:218-234; `README.md`:354-357 | EV4-029: MEDIUM / HIGH<br>TS4-013: MEDIUM / MEDIUM<br>TS4-028: HIGH / HIGH | EV4-029: HIGH / HIGH<br>TS4-013: MEDIUM / MEDIUM<br>TS4-028: HIGH / HIGH | EV4-029: Round 2: CONFIRMED (new in R1)<br>TS4-013: Round 1: AGREE<br>TS4-028: Round 3: CONFIRMED (new in R2) | Executed by both. E: `evaluator_r1/r1_restore.txt`, `r1_etl.txt`, `evaluator_r3/r3_verify.txt`. T: `logs/t6.txt`, `tester_r2/r2_restore.txt`, `r2_after.txt`, `tester_r4/r4_events.txt` | A restore, and payments or protective changes since the backup. Automatic second payment only in cash mode; staff approve in sweepstakes mode | Agreed. One root cause; EV4-029 and TS4-028 HIGH, TS4-013 MEDIUM and merged |
| F03 | TS4-002 | Names in non-Latin letters, blank names and '-' never match, so exclusion, suspension and duplicate checks do nothing; a non-Latin sanctions entry rejects every player with an empty name key | Identity / player protection | `casino/compliance.py`:46; `casino/identity.py`:12, 17; `casino/compliance.py`:130 | HIGH / HIGH | HIGH / HIGH | Round 1: AGREE | Executed by both. T: `logs/t1.txt`, `t4.txt`, `tester_r2/r2_misc.txt`. E: `evaluator_r1/r1_identity.txt` | None for such names. Sanctions part: the list is a mock with two Latin names | Agreed; Evaluator's extension confirmed by the Tester |
| F04 | EV4-002 | Play-through compared as lifetime totals: old play pays for coins bought later; also after a refund | Sweepstakes redemption; cash withdrawals | `casino/sweeps.py`:320-332; `casino/payments.py`:275-280; `casino/coins.py`:24 | MEDIUM / MEDIUM | MEDIUM / MEDIUM | Phase 4: CONFIRMED | Executed by both. E: `out/exp1.txt`, `exp7.txt`, `evaluator_r3/r3_held.txt`. T: `logs/v1.txt`, `v5.txt`, `tester_r2/r2_misc.txt` | Player has earlier play above the requirement | Agreed; refund path added by the Tester and confirmed by the Evaluator |
| F05 | EV4-003 | Low-play AML rule avoided by splitting the request or by earlier play | AML rules | `casino/aml.py`:57-71; `casino/sweeps.py`:695 | MEDIUM / MEDIUM (split), LOW (lifetime) | MEDIUM / MEDIUM | Phase 4: CONFIRMED | Executed by both. E: `out/exp1.txt`. T: `logs/v1.txt` (lifetime part with a counter set by SQL) | Player splits the request | Agreed; Tester's MEDIUM is for splitting, LOW for the lifetime part |
| F06 | EV4-004 | One admin clears a compliance case, then pays a large prize alone; also by reject and ask again | Back office / payouts | `casino/platform.py`:537-546, 639-646; `casino/compliance.py`:301 | MEDIUM / MEDIUM | MEDIUM / MEDIUM | Phase 4: CONFIRMED | Executed by both. E: `out/exp8.txt`, `evaluator_r1/r1_money.txt`. T: `logs/v1.txt`, `v5.txt` (HTTP) | One admin; the held variant needs the player to ask again | Agreed; separate from TS4-029, fix together |
| F07 | EV4-005<br>TS4-003 | Provider messages that arrive too early or whose amount does not fit are used up and cannot be worked on | Webhooks / disputes | `casino/disputes.py`:279-307, 210-250, 248; `casino/monitor.py`:208, 413-422 | EV4-005: MEDIUM / MEDIUM<br>TS4-003: MEDIUM / MEDIUM | EV4-005: MEDIUM / MEDIUM<br>TS4-003: MEDIUM / MEDIUM | EV4-005: Phase 4: CONFIRMED<br>TS4-003: Round 1: AGREE | Executed by both. E: `out/exp2.txt`, `exp8.txt`, `evaluator_r1/r1_money.txt`. T: `logs/t1.txt`, `v1.txt`, `v1b.txt`, `v4.txt` | Message out of order, or amount differs (for example after a partial refund). Final only for repeats of the same event id | Agreed, merged; found by both sides separately |
| F08 | EV4-006 | Cash chargebacks, provider-side refunds and returned cash payouts are never booked | Cash payments | `casino/disputes.py`:214-226 | MEDIUM / MEDIUM | MEDIUM / MEDIUM | Phase 4: CONFIRMED | Executed. Chargeback by both; returned payout and refund read by E, executed by T. E: `out/exp7.txt`. T: `logs/v1.txt` | Cash mode on (off by default in production) | Agreed |
| F09 | EV4-009 | Production starts without a trusted source for the player's state | Geolocation / start-up checks | `casino/platform.py`:92-128 | MEDIUM / MEDIUM | MEDIUM / MEDIUM | Phase 4: CONFIRMED | Executed by both. E: `out/exp7.txt`. T: `logs/v1.txt` (HTTP) | Region header not set | Agreed |
| F10 | EV4-010 | Nightly AML finding opens a case only once per player and rule, for ever | AML | `casino/platform.py`:628-637 | MEDIUM / MEDIUM | MEDIUM / MEDIUM | Phase 4: CONFIRMED | Executed by both. E: `out/exp9.txt`. T: `logs/v1.txt` | Second finding of the same kind | Agreed; an existing test asserts part of it |
| F11 | TS4-001 | Another spelling of the birth date defeats self-exclusion, suspension and one account per person | Identity / player protection | `casino/compliance.py`:92-115, 117; `casino/identity.py`:31 | MEDIUM / HIGH | MEDIUM / MEDIUM | Round 1: AGREE | Executed by both. T: `logs/t1.txt`, `t10.txt`, `t11.txt`, `tester_r2/r2_browser.txt`. E: `evaluator_r1/r1_identity.txt` | Direct API call for the first account, before the exclusion | Agreed; Tester revised HIGH to MEDIUM |
| F12 | TS4-004 | Late charge confirmation for a failed purchase is ignored without an alert | Webhooks / payments | `casino/disputes.py`:309-346 | MEDIUM / MEDIUM | MEDIUM / MEDIUM | Round 1: AGREE | Executed by both. T: `logs/t1.txt`, `v4.txt`. E: `evaluator_r1/r1_money.txt` | Purchase (or redemption) already marked failed | Agreed; different defect from EV4-005 |
| F13 | TS4-005 | A prize returned by a closed card goes to the same card again | Payouts | `casino/payouts.py`:90-102, 104 | MEDIUM / MEDIUM | MEDIUM / MEDIUM | Round 1: AGREE | Executed by both. T: `logs/t1.txt`. E: `evaluator_r1/r1_money.txt` | Card closed; only the part owed to the card, until 180 days have passed | Agreed; text narrowed by the Evaluator |
| F14 | TS4-007<br>TS4-008 | Rows can be changed unnoticed with file access: newest ledger or staff-log rows (with old signed heads put back); role, payout account and play-through values | Ledger integrity / database | `casino/wallet.py`:115; `casino/staff.py`:343; `casino/anchors.py`:25, 82; `casino/staff.py`:38; `casino/payouts.py`:21; `casino/coins.py`:24 | TS4-007: MEDIUM / MEDIUM<br>TS4-008: LOW / MEDIUM | TS4-007: MEDIUM / MEDIUM<br>TS4-008: LOW / LOW | TS4-007: Round 1: AGREE<br>TS4-008: Round 1: AGREE | Executed by both. T: `logs/t2.txt`, `tester_r2/r2_sev.txt`. E: `evaluator_r1/r1_ops.txt` | Write access to casino.db (service account or root) | Agreed, merged; TS4-007 MEDIUM, TS4-008 LOW |
| F15 | TS4-010 | The fixed win limit lowers the return at high stakes; Mines goes on after the limit is reached | Games | `casino/games.py`:741 | MEDIUM / MEDIUM | MEDIUM / MEDIUM | Round 1: AGREE | Executed (simulation) and calculated (Mines) by both. T: `logs/t3_exact.txt`, `t3_sim.txt`, `tester_r2/r2_cap1.txt`, `r2_cap2.txt`, `r2_misc.txt`. E: `evaluator_r1/r1_cap_*.txt` | Stake above about 100.00 | Agreed; two statements reworded |
| F16 | TS4-029 | One admin pays past an open or reported case: split payments, reported status ignored, older approval still valid | Back office / payouts | `casino/platform.py`:537-546; `casino/api.py`:915 | MEDIUM / MEDIUM | MEDIUM / MEDIUM | Round 3: CONFIRMED (new in R2) | Executed by both. T: `tester_r2/r2_misc.txt`, `r2_misc_b.txt` (HTTP). E: `evaluator_r3/r3_ts029.txt` | One admin, up to 1,000.00 each; or an older approval | Agreed; separate from EV4-004 |
| F17 | EV4-030 | Prize and cash-out amounts are shown that are never paid | Player page / games | `casino/web/index.html`:2623, 2596, 2456, 2249, 2372; `casino/games.py`:741 | MEDIUM / MEDIUM | MEDIUM / MEDIUM | Round 4: CONFIRMED (new in R3) | Executed by both (Chromium); 1.5-point figure calculated. E: `evaluator_r3/r3_browser.txt`, `r3_vp.txt`. T: `tester_r4/r4_browser.txt`, `r4_more.txt` | Stake above 20.37 for the lowest slot; any stake in Mines if enough gems are found (E had said above about 100.00) | Agreed; the Tester's wider scope was not checked by the Evaluator |
| F18 | EV4-007 | Polling the summary delays the staff-log check and the outside record | Monitoring | `casino/monitor.py`:178-185, 302-311; `casino/api.py`:803 | MEDIUM / MEDIUM | LOW / LOW | Phase 4: PARTIALLY CONFIRMED | Executed by both, plus a model. E: `out/exp3.txt`, `evaluator_r1/r1_monitor.txt`. T: `logs/v7.txt`, `v8.txt`, `v10_*.txt`, `tester_r2/r2_health.txt` | Signed-in staff member running a polling script; large database | Agreed at LOW (both had MEDIUM) |
| F19 | EV4-008 | Staff take-backs have no total limit | Back office adjustments | `casino/platform.py`:580-595 | MEDIUM / LOW | LOW / LOW | Phase 4: CONFIRMED | Executed by both. E: `out/exp1.txt`. T: `logs/v1.txt` (HTTP) | Finance or admin account | Agreed at LOW |
| F20 | EV4-011 | Cash withdrawals ignore 'return to source' | Cash payouts | `casino/payments.py`:228-272 | MEDIUM / LOW | LOW / LOW | Phase 4: PARTIALLY CONFIRMED | Part executed by both, part read. E: `out/exp7.txt`. T: `logs/v1.txt` | Cash mode on | Agreed at LOW; MEDIUM and a launch condition if cash goes live |
| F21 | EV4-012 | Crash between start anchor and commit blocks the next start | Anchors / start-up | `casino/platform.py`:218-230 | LOW / LOW | LOW / LOW | Phase 4: CONFIRMED | Executed by both (T: real kill -9). E: `out/exp4.txt`. T: `logs/v1.txt` | Crash in a very short window AND an abandoned round that expires at that start | Agreed; precondition added by the Tester |
| F22 | EV4-013 | Closed account cannot collect less than 10 SC | Prizes | `casino/sweeps.py`:688-693 | LOW / LOW | LOW / LOW | Phase 4: CONFIRMED | Executed by both. E: `out/exp3.txt`. T: `logs/v1.txt` | Closed account with a small balance | Agreed |
| F23 | EV4-014 | Free-entry coins credited to a self-excluded or closed account | Free entry / responsible gaming | `casino/sweeps.py`:618-637 | LOW / LOW | LOW / LOW | Phase 4: CONFIRMED | Executed by both. E: `out/exp1.txt`. T: `logs/v1.txt` | Card sent before the exclusion | Agreed |
| F24 | EV4-015 | Referral reward stays after the friend's purchases are refunded | Promotions | `casino/sweeps.py`:578 | LOW / LOW | LOW / LOW | Phase 4: CONFIRMED | Executed by both. E: `out/exp5.txt`. T: `logs/v1.txt`, `v1b.txt` | Refund approved by staff | Agreed |
| F25 | EV4-016 | Take-back without a grant reference uses today's play-through factor | Coins | `casino/coins.py`:117 | LOW / LOW | LOW / LOW | Phase 4: CONFIRMED | Executed by both. E: `out/exp3.txt`. T: `logs/v1.txt` | Factor was changed in between | Agreed |
| F26 | EV4-017 | Tax list counts per account, not per person | Tax report | `casino/privacy.py`:108 | LOW / LOW | LOW / LOW | Phase 4: CONFIRMED | Executed by both. E: `out/exp7.txt`. T: `logs/v1.txt`, `v5.txt` | Person with several accounts: needs TS4-001, TS4-002, older accounts or the setting off | Agreed |
| F27 | EV4-018 | Regulator report says 'reconciled' while payments are missing at the provider | ETL | `etl/jobs/gold_regulatory_report.py`:53 | LOW / LOW | LOW / LOW | Phase 4: CONFIRMED | Executed by both. E: `evaluator/scripts/etl_more.py`. T: `logs/v2.txt` | Missing provider record | Agreed |
| F28 | EV4-019 | Pipeline page can hide responsible-gaming alerts | Back office API | `casino/api.py`:1017-1024 | LOW / LOW | LOW / LOW | Phase 4: PARTIALLY CONFIRMED | Read by E; the same expression executed by T (`logs/v2.txt`). Endpoint never run with more than 200 rows | More than 200 rows | Agreed |
| F29 | EV4-020 | Own-data file is incomplete; deletion is a manual decision | Privacy | `casino/privacy.py`:86-105 | LOW / LOW | LOW / LOW | Phase 4: CONFIRMED | Executed, rest read. E: `out/exp5.txt`. T: `logs/v1.txt` (HTTP) | Player asks for data | Agreed |
| F30 | EV4-021 | Upgrade can put a saved return below the allowed minimum | Games / migration | `casino/games.py`:349-356 | LOW / LOW | LOW / LOW | Phase 4: CONFIRMED | Read and calculated by E; executed by T (`logs/v1.txt`) | Old database with a low setting | Agreed |
| F31 | EV4-022 | Tests, tools and texts promise more than they check | Tests / docs | `tools/e2e_audit.py`:202, 238; `README.md`:67, 76 | LOW / LOW | LOW / LOW | Phase 4: CONFIRMED | Executed / read by both. E: `out/sweeps_pipeline.txt`, `e2e.txt`. T: `logs/v3.txt` (9 of 40 runs failed) | None | Agreed |
| F32 | EV4-028 | Live database and event files are readable by other local accounts | Deployment / data exposure | `casino/platform.py`:138; `casino/infra.py`:72 | LOW / LOW | LOW / LOW | Round 2: CONFIRMED (new in R1) | Executed by both. E: `evaluator_r1/r1_seed.txt`. T: `tester_r2/r2_misc.txt` | Another local account, default umask (Linux, macOS) | Agreed; event files added by the Tester |
| F33 | EV4-031 | Sign-up opens with the birth date 1990-01-01 filled in | Player page | `casino/web/index.html`:858 | LOW / LOW | LOW / LOW | Round 4: CONFIRMED (new in R3) | Executed by both (Chromium). E: `evaluator_r3/r3_browser.txt`. T: `tester_r4/r4_browser.txt` | None | Agreed |
| F34 | EV4-032 | Autoplay goes on behind the 'Time for a break?' message | Player page / player protection | `casino/web/index.html`:1368, 2519 (agents cite 2515) | LOW / LOW | LOW / LOW | Round 4: CONFIRMED (new in R3) | Executed by both (Chromium). Same logs as EV4-031 | Autoplay running after an hour of play | Agreed; '9 further rounds at most' corrected (see TS4-032) |
| F35 | TS4-006 | Debt of a lost dispute cannot be settled | Disputes | `casino/disputes.py`:78, 83, 113 | LOW / MEDIUM | LOW / LOW | Round 1: AGREE | Executed by both. T: `logs/t1.txt`, `tester_r2/r2_sev.txt`. E: `evaluator_r1/r1_money.txt` | Lost dispute with coins already used | Agreed; Tester revised to LOW |
| F36 | TS4-009 | Self-excluded player can double an open blackjack hand | Player protection | `casino/games.py`:805-815 | LOW / MEDIUM | LOW / LOW | Round 1: AGREE | Executed by both (E: all three blackjack games). T: `logs/t2.txt`. E: `evaluator_r1/r1_money.txt`. Split: read only | Hand begun before the exclusion | Agreed; Tester revised to LOW |
| F37 | TS4-011 | Deletion request can be marked done, nothing is deleted | Privacy | `casino/privacy.py`:58, 76 | LOW / MEDIUM | LOW / LOW | Round 1: AGREE | Executed by T (`logs/t4.txt`); read by E | Player asks for deletion | Agreed; Tester revised to LOW and withdrew 'staff are misled' |
| F38 | TS4-012 | Failed staff sign-ins are not in the staff log and raise no alert | Security | `casino/staff.py`:253; `casino/api.py`:765 | LOW / MEDIUM | LOW / LOW | Round 1: AGREE | Executed by both. T: `logs/t4.txt`. E: `evaluator_r1/r1_ops.txt` | None | Agreed; Tester revised to LOW and withdrew 'no trace' |
| F39 | TS4-014 | Events relayed late are reported on the wrong day | ETL / reporting | `casino/infra.py`:61-66; `casino/wallet.py`:273 | LOW / MEDIUM | LOW / LOW | Round 1: AGREE | Executed by both. T: `logs/t6.txt`. E through the pipeline: `evaluator_r1/r1_etl.txt` | Relay failure across midnight UTC | Agreed; Tester revised to LOW |
| F40 | TS4-015 | AML rule skipped after a crash right after booking | AML | `casino/sweeps.py`:410; `casino/payments.py`:211-226 | LOW / LOW | LOW / LOW | Round 1: AGREE | Executed by T (`logs/t5.txt`, `t10.txt`); read by E | Crash in a very short window | Agreed |
| F41 | TS4-016 | Waiting period ignores card purchases made after the prize request | Payouts | `casino/payouts.py`:122, 134 | LOW / LOW | LOW / LOW | Round 1: AGREE | Executed by both. T: `logs/t1.txt`. E: `evaluator_r1/r1_money.txt` | Purchase after the prize request | Agreed |
| F42 | TS4-017 | Partly lost dispute removes the whole sale from the summary | Reporting | `casino/disputes.py`:210-240; `casino/api.py`:806 | LOW / LOW | LOW / LOW | Round 1: AGREE | Executed by both. T: `logs/t1.txt`. E: `evaluator_r1/r1_money.txt` | Partial dispute | Agreed |
| F43 | TS4-018 | Refund message with another amount is booked at our amount | Webhooks / payments | `casino/disputes.py`:309-346, 168 | LOW / LOW | LOW / LOW | Round 1: AGREE | Executed by both. T: `logs/t1.txt`. E: `evaluator_r1/r1_money.txt` | Provider sends another amount | Agreed |
| F44 | TS4-019 | Interrupted upgrade reveals the seed of a round that is still open | Migration / fairness | `casino/games.py`:361-362, 416 | LOW / LOW | LOW / LOW | Round 1: AGREE | Executed. T ran the kill (`logs/t8.txt`, `t8b.txt`); E ran only the state (`evaluator_r1/r1_seed.txt`) | Crash at one statement of an upgrade | Agreed |
| F45 | TS4-020 | X-Forwarded-For is trusted from local connections | Security | `casino/api.py`:282; `run.bat`:28; `run_trial.bat`:51; `Makefile`:18 | LOW / LOW | LOW / LOW | Round 1: AGREE | Executed by both. T: `logs/t9.txt`. E: `evaluator_r1/r1_http.txt` | Local client or tunnel | Agreed |
| F46 | TS4-021 | New authenticator secret reuses the same mask | Security | `casino/staff.py`:199, 202 | LOW / LOW | LOW / LOW | Round 1: AGREE | Executed by both. T: `logs/t8.txt`. E: `evaluator_r1/r1_ops.txt` | Two database copies and the old secret | Agreed |
| F47 | TS4-022 | Different people with similar names are refused as the same person | Identity | `casino/identity.py`:17 | LOW / LOW | LOW / LOW | Round 1: AGREE | Executed by T (`logs/t1.txt`); read by E | Same birth date, similar name | Agreed |
| F48 | TS4-030 | Referral reward not paid while the referrer is suspended | Promotions | `casino/sweeps.py`:578 | LOW / LOW | LOW / LOW | Round 3: CONFIRMED (new in R2) | Executed by both. T: `tester_r2/r2_misc.txt`. E: `evaluator_r3/r3_verify.txt` | Referrer suspended when the friend qualifies; lost only if the friend never buys again | Agreed; title softened |
| F49 | TS4-031 | A round cancelled by a restore still counts as play-through | Restore / sweepstakes | `casino/games.py`:396-409 | LOW / LOW | LOW / LOW | Round 3: CONFIRMED (new in R2) | Executed by both. T: `tester_r2/r2_restore.txt`. E: `evaluator_r3/r3_verify.txt` | Restore with an open SC round | Agreed |
| F50 | TS4-032 | The SPACE key plays on behind the 'Time for a break?' message, without limit | Player page / player protection | `casino/web/index.html`:3270, 1378 | - / LOW | - / LOW | UNCHECKED (new in R4) | Executed by T only (`tester_r4/r4_browser.txt`) | Player presses SPACE; jurisdiction-dependent | **NOT CHECKED by the Evaluator** |
| F51 | EV4-023 | Support staff read detail and reported status of compliance cases | Roles | `casino/platform.py`:752-756 | INFO / LOW to INFO | INFO / INFO | Phase 4: CONFIRMED | Executed by both. E: `out/exp5.txt`. T: `logs/v1.txt` (HTTP) | Support account | Agreed at INFO; T first said LOW to INFO |
| F52 | EV4-024<br>TS4-024 | Return of the games: not shown on the page, but the play answer and history contain the setting | Player information / data exposure | `casino/api.py`:703 | EV4-024: INFO / INFO<br>TS4-024: INFO / LOW | EV4-024: INFO / INFO<br>TS4-024: INFO / INFO | EV4-024: Phase 4: PARTIALLY CONFIRMED<br>TS4-024: Round 1: AGREE | Executed by both, page read. T: `logs/t4.txt`. E: `evaluator_r1/r1_ops.txt` | None | Agreed, merged; found by both sides from two angles |
| F53 | EV4-025 | Self-exclusion from 1 day, never permanent | Responsible gaming | `casino/api.py`:115; `casino/compliance.py`:249 | INFO / INFO | INFO / INFO | Phase 4: CONFIRMED | Executed by both. E: `out/exp5.txt`. T: `logs/v1.txt` (HTTP) | Jurisdiction-dependent | Agreed |
| F54 | EV4-026 | One process, one lock, one SQLite file | Architecture | `casino/platform.py`:236 | INFO / INFO | INFO / INFO | Phase 4: CONFIRMED | Executed / read. E: `out/exp6.txt`. T: `logs/v3.txt` | Load | Agreed |
| F55 | EV4-027<br>TS4-027 | Launch conditions: simulated payment, identity, sanctions and location vendors; draft rules; uncertified maths | Integrations | `casino/payments.py`:69; `casino/compliance.py`:130 | EV4-027: INFO / INFO<br>TS4-027: INFO / INFO | EV4-027: INFO / INFO<br>TS4-027: INFO / INFO | EV4-027: Phase 4: DUPLICATE, substance confirmed<br>TS4-027: Round 1: AGREE | Read by both | None | Agreed, merged; launch condition, not a defect |
| F56 | EV4-033 | Search box runs typed markup | Player page | `casino/web/index.html`:3182 | INFO / INFO | INFO / INFO | Round 4: CONFIRMED (new in R3) | Executed by both (Chromium). Same logs as EV4-031 | Victim must type or paste the text | Agreed |
| F57 | EV4-034 | Jackpot pick is a show; near misses are made up by the page | Player page / games | `casino/web/index.html`:2322 (agents cite 2321) | INFO / INFO | INFO / INFO | Round 4: CONFIRMED (new in R3) | Read by E; executed by T (`tester_r4/r4_browser.txt`) | Jurisdiction-dependent | Agreed |
| F58 | TS4-023 | A huge offset gives error 500 on two staff lists | API | `casino/api.py`:911, 926 | INFO / LOW | INFO / INFO | Round 1: AGREE | Executed by both. T: `logs/t4.txt`. E: `evaluator_r1/r1_ops.txt` | Staff account | Agreed; Tester revised to INFO |
| F59 | TS4-025 | Closing an account needs no password | Security | `casino/api.py`:751 | INFO / LOW | INFO / INFO | Round 1: AGREE | Executed by both. T: `logs/t4.txt`. E: `evaluator_r1/r1_ops.txt` | Open session | Agreed; Tester revised to INFO |
| F60 | TS4-026 | Hourly reality check exists only in the page's memory | Player protection | `casino/web/index.html`:1368 | INFO / INFO | INFO / INFO | Round 1: AGREE | Read by both; persistence never executed | None | Agreed |
| F61 | TS4-033 | Grand jackpot shown in full at stakes that pay only a part | Player page | `casino/web/index.html`:2220-2223 | - / INFO | - / INFO | UNCHECKED (new in R4) | Display executed, payout part read, by T only (`tester_r4/r4_browser.txt`) | Stake below 10.00 | **NOT CHECKED by the Evaluator** |

## 4. Launch conditions, as opposed to defects

| Item | Recorded as |
|---|---|
| Simulated payment, identity, sanctions and location vendors; draft rules text, blocked states and mailing address; uncertified game maths; no password reset or e-mail check | EV4-027 / TS4-027, launch condition |
| Sanctions part of TS4-002 | Launch condition on its own (mock list). The HIGH rests on exclusion and suspension |
| Cash mode: EV4-006, EV4-011 | Defects that matter only if cash is switched on. EV4-011 then becomes MEDIUM and a launch condition |
| Missing erasure tool (TS4-011) | Launch condition according to the Evaluator; LOW defect in the table |
| Key and anchor file on another system, failover | Before launch, according to the Evaluator (EV4-026) |

All other rows are recorded as defects, control gaps or observations in the platform itself.

## 5. Rejected or withdrawn

**Rejected or withdrawn findings: none.** These parts were withdrawn or corrected:

| Id | Withdrawn or corrected part | By |
|---|---|---|
| EV4-007 | Row "Overview page as shipped: 10 to 77 min". That page reads `/health`, which writes the record. Also "nearly every time" (true only for large databases) | Withdrawn by E in R3 and R1 |
| EV4-011 | MEDIUM while cash is off | E, R1 |
| EV4-024 | "Players are not told": the API sends the figure, the page does not show it | E, R1 |
| EV4-029 | MEDIUM; and the statement that the tool only says "check the ledger" (its help text names the duty to compare payments) | E, R3 |
| EV4-030 | Precondition "stake above about 100.00" | Corrected by T in R4; E has not answered |
| EV4-032 | "At most 9 further rounds" | Corrected by T in R4; E has not answered |
| TS4-001 | HIGH | T, R2 |
| TS4-003 | "Lost for good": a new event id is applied | T, Phase 4 |
| TS4-006 | Account "held for ever": only the debt is kept back | T, R2 |
| TS4-008 | MEDIUM; signing three more tables would not stop a person with this access | T, R2 |
| TS4-010 | "Worse than the published figure": no return is published to players | T, R2 |
| TS4-011 | "Staff may believe the duty is fulfilled" | T, R2 |
| TS4-012 | "No trace": the web server's access log has the address and the 401 | T, R2 |
| TS4-030 | Title "lost" became "not paid while the referrer is suspended" | T, R4 |

**Withdrawn or extended remedies**

| Id | First remedy | Recorded remedy |
|---|---|---|
| TS4-013 | Let the pipeline drop events after the restore point. **Withdrawn as harmful:** these are real payments | Compare the event files and the provider with the restored database; re-book or block |
| TS4-028 | Rebuild exclusions, limits and closures from the event files. **Withdrawn as incomplete:** loss limits, closures and staff switch-offs are not in them | Read the kept `replaced-<time>/casino.db` first, the event files as fallback; keep play and payouts closed until a signed review |
| EV4-001 | Include jackpot pool movements in the comparison | Also cover the opening entry for an old pool |
| EV4-004 | Second person for clearing a case | Also cover the reject-and-ask-again route; fix with TS4-029 |
| EV4-028 | Database 0600, folder 0700 | Must also cover the event files; the 0700 folder does |

## 6. Checked by nobody but the author

| Item | Author | Open part |
|---|---|---|
| **TS4-032, TS4-033** | T | The whole finding. The payout part of TS4-033 was only read |
| EV4-030, wider scope | T | Stake 20.37 for the lowest slot, "any stake" in Mines, 52-game list, stated odds |
| Round 4 corrections to preconditions and titles | T | EV4-003, 005, 012, 017, 030 and 032: the Evaluator had no later turn. The runs behind 003, 005, 012 and 017 are from Phase 4 |
| EV4-034, run of 180 picks | T | E had read the code only |
| TS4-011, TS4-015, TS4-022 | T | Executed by T; E only read the code |
| TS4-019, kill at 117 write statements | T | E reproduced only the resulting state |
| EV4-021, EV4-019 | T | Executed only by T; for EV4-019 only the expression, not the endpoint |
| EV4-006, returned payout and refund | T | E had read this part |
| EV4-029, 20 cash players paid twice (40,000 to 80,000) | T | E confirmed the effect with one player (527.50 to 1,055.00) |
| EV4-007, 48-hour figures | E | A model with measured pass lengths, not a real run |
| EV4-030, 1.5 points of return in video poker | E | Calculated with a textbook frequency |
| TS4-009 in the two other blackjack games; TS4-014 through the pipeline | E | T accepted both without a new run |

## 7. The 17 financial questions

| # | Question | E, report | T, report | Final E / T | Reason recorded |
|---|---|---|---|---|---|
| 1 | Unique id per transaction | PASS | PASS | PASS / PASS | |
| 2 | Idempotent operations | PASS | PASS | PASS / PASS | |
| 3 | Traceable wallet changes | PASS | PASS | PASS / PASS | |
| 4 | Ledger cannot be silently changed | PARTIAL | PARTIAL | PARTIAL / PARTIAL | TS4-007; E also EV4-007 |
| 5 | Reversals are compensating entries | PARTIAL | PASS | PARTIAL / PARTIAL | EV4-006 |
| 6 | Concurrency safe | PASS | PASS | PASS / PASS | |
| 7 | Decimal-safe | PASS | PASS | PASS / PASS | |
| 8 | Promotional separate from redeemable | PARTIAL | PASS | PARTIAL, accepts PASS / PASS | PASS with a pointer to EV4-002 |
| 9 | Cash separate from non-cash | PASS | PASS | PASS / PASS | |
| 10 | Pending not available | PASS | PASS | PASS / PASS | |
| 11 | Provider records reconcilable | PARTIAL | PARTIAL | PARTIAL / PARTIAL | EV4-001, 005, 018 |
| 12 | No partial state after failure | PASS | PARTIAL | PARTIAL / PARTIAL | EV4-012, TS4-015, 019; E also EV4-029 |
| 13 | Messages authenticated and replay-safe | PASS | PARTIAL | PARTIAL / PARTIAL | Authentication holds; valid messages are lost (EV4-005) |
| 14 | Adjustments authorised and auditable | PARTIAL | PARTIAL | PARTIAL / PARTIAL | EV4-004, 008, TS4-029 |
| 15 | Outcomes cannot create credits | PASS | PASS | PASS / PASS | |
| 16 | Redemption not processed twice | PASS | PARTIAL | PARTIAL / PARTIAL | Holds in normal running; fails after a restore (EV4-029) or with file access (TS4-007) |
| 17 | Complete audit trail | PARTIAL | PARTIAL | PARTIAL / PARTIAL | TS4-007, 012 |

Final: 8 PASS on both sides, 8 PARTIAL on both sides, question 8 settled as PASS. No FAIL. The Evaluator's last text on question 8 reads "PARTIAL, I accept PASS".

## 8. Questions for counsel (none decided by the audit)

1. Is the promotion model lawful in each state, and is free entry (5 SC per card) equal to entry with a purchase? (4, 5)
2. Is a self-declared state of residence enough, and which states must be blocked? (EV4-009) (4, 5)
3. What must happen when excluded people can play again after a restore or under a non-Latin name? (EV4-029/TS4-028, TS4-001, TS4-002) (2, 4, 5)
4. Which exclusion periods are required, must a permanent one exist, may an excluded player double an open hand, and must a card mailed before the exclusion be honoured? (EV4-025, TS4-009, EV4-014) (4, 5)
5. Does the published play-through rule bind per purchase or over a lifetime? Is "Purchases are final" acceptable while refunds exist? (EV4-002, EV4-022) (2, 5)
6. AML duties: thresholds, repeated findings, who may close a case, who may see reported cases (tipping off). (EV4-003, 004, 010, 023, TS4-029) (2, 4, 5)
7. Are made-up near misses and shown amounts above the payable maximum allowed? (EV4-030, EV4-034, TS4-033) (2, 4, 5)
8. Must the return be shown, also where the win limit lowers it, and is a minimum return prescribed? (EV4-021, EV4-024, TS4-010, TS4-024) (4, 5)
9. Is a reality check required, and must it stop play? (EV4-032, TS4-026, TS4-032) (4)
10. Tax reporting and withholding per person. (EV4-017) (4, 5)
11. Access and deletion requests, retention periods. (EV4-020, TS4-011) (4, 5)
12. Accuracy of regulator reports. (EV4-001, EV4-018, TS4-013, TS4-014) (4)
13. Funds owed to players after lost messages, returned prizes, small balances of closed accounts. (EV4-005, EV4-013, TS4-004, 005, 006) (2, 5)

Numbers in brackets are the classes of the brief: 2 potential exposure, 4 jurisdiction-dependent, 5 for counsel. The jurisdiction files are fictional, and the assumption is a US sweepstakes operator, 18+.

## 9. Coverage gaps

| Area | Evaluator | Tester |
|---|---|---|
| Browser | None in Phase 1; targeted Chromium runs in R3 | All games once, one shot per shooting game; later targeted runs. No mobile, touch or accessibility test |
| Source read | Most test bodies and the browser tools not read. Parts of `index.html` unread in Phase 1, read in R3 with drawing code and styles skimmed | GUIDE.md, the simulator, most existing tests and older browser tools only searched or partly read |
| Load | Two processes only | Four processes; no long load test |
| Upgrades, restores | One restore path | Older database rebuilt by hand; interrupted restore and full disk not reached |
| Back office | Read, API tested | Tabs opened, not every action clicked |
| Return of games | Exact for 47 slots; two feature slots re-run | Exact for simple games; feature slots only simulated |
| Launchers on Windows | Not run | Not run |

**Shared blind spots**
- No real vendor, settlement file or licence rules. A real provider's behaviour after a restore is unverified.
- Same source, same simulated vendors, same machine; agreement is not proof.
- Chromium only. No Windows. No penetration test, host, TLS or proxy review. No long-running test.
- No restore of a database really made by an earlier version, and none under load.
- EV4-019 was never run at the endpoint with more than 200 rows.
- No natural Grand win was seen; the Tester forced jackpot wins through the code.

## 10. Inconsistencies between the documents

1. **Older severities remain in frozen files.** The Evaluator's report and summary still show EV4-007, 008 and 011 as MEDIUM. The Tester's findings file still shows ten older ratings (TS4-001, 006, 008, 009, 011, 012, 014, 023, 024, 025).
2. **Question 5.** Round 1 lists the Tester as PASS, but the Tester's validation report had already changed it to PARTIAL.
3. **Wrong id.** The Tester's cash paragraph names TS4-025 for the server-side reality check; it is TS4-026.
4. **EV4-001 output count.** The Evaluator says 10 gold outputs, the Tester nine. The Tester's log and the pipeline code show nine.
5. **Missing logs.** No output is saved for the Evaluator's `etl_jackpot.py`, `etl_more.py` and `race.py`; only the scripts and the report text exist. The Tester's logs cover EV4-001 and EV4-018 independently.
6. **EV4-030, one game missing.** The Tester's log also lists `olympus-gold` (Grand, "above stake 100.00"), but the round 4 table does not, and no reason is given.
7. **EV4-030, odds.** "About 1 of 200 rounds" at 500.00 has no saved log. Plain arithmetic for 10 mines gives about 1 in 408 (9 gems needed). "3 in a million" for the other case agrees with the arithmetic.
8. **EV4-032 and TS4-032.** Round 3 says at most 9 further rounds; round 4 shows no limit with the SPACE key.
9. **EV4-007.** The withdrawn round 1 row contradicted the Evaluator's own Phase 1 sentence that the page polls `/health`.
10. **EV4-012.** The Evaluator's `out/exp3.txt` shows "next start OK" with nothing to expire. The report does not mention it; the Tester added this precondition later.
11. **TS4-029.** The Tester's service-level log (`r2_misc.txt`) shows the same admin releasing the reported case, because the script left the two-person switch off. The HTTP log and round 3 show the refusal that round 2 reports.
12. **TS4-013.** Round 1 shows one `missing_at_psp` break after a restore, round 2 shows none. The set-ups differ (lost purchase against lost prize).
13. **Implied agreement.** The Tester never states separately that TS4-024 and EV4-023 are INFO, nor accepts the narrower texts of TS4-005 and TS4-007. Round 4 only says that the severities in the table are correct and no status changes.
14. **Table in round 3.** Its rows for EV4-003, 005, 006, 012, 017 and 030 to 034 are outdated by round 4. Section 3 above uses round 4.
15. **Stale coverage notes.** The Tester's gap list still names the pipeline after a restore, late events, multi-hand double and jackpot wins; rounds 1 and 2 closed these at least in part. The Evaluator's "no browser was run" is outdated by round 3.
16. **Freezing.** The four round files were frozen together after round 4, not one by one. The validation report, execution results and coverage gaps are in no freeze file.
17. **Two debate logs contain a script crash** (`r3_verify.txt` for TS4-029, `r1_ops.txt` for TS4-019). Both checks were repeated in other logs (`r3_ts029.txt`, `r1_seed.txt`).

## 11. References checked by the clerk

A script compared 118 file:line references with the source, looking for the named function or text in the cited lines. Most are the agents' own; the clerk added some where a finding named only a function. All 90 source files match `src.sha256`, and all seven frozen files match their checksums.

Wrong references, both in `casino/web/index.html`, cited in round 3:

| Function | Cited | Actual |
|---|---|---|
| `jackpotPick` (EV4-034) | 2321 | 2322 |
| `wireAuto` (EV4-032) | 2515 | 2519 |

The table in section 3 shows the actual lines.

# AGENT DEBATE AND RESOLUTION — clerk's record (Phase 5)

**Prepared by:** neutral clerk. This is a faithful record, not an adjudication. Nothing here re-rates, rejects or discards a finding. Severities/statuses are quoted from the agents' own documents; "clerk note" lines are factual observations only (file/line checks, internal inconsistencies), never verdicts.
**Sources (all under `/home/user/gluejobs/audit_workspace/`):** `evaluator/AUDIT_REPORT_EVALUATOR.md` (EV-001..038, frozen, original severities), `tester/TESTER_INDEPENDENT_FINDINGS.md` (TS-001..036, frozen), `tester/TESTER_VALIDATION_REPORT.md`, `tester/TEST_EXECUTION_RESULTS.md`, `tester/TESTER_COVERAGE_GAPS.md`, `debate/ROUND1_EVALUATOR.md`, `debate/ROUND2_TESTER.md`, `debate/ROUND3_EVALUATOR_FINAL.md`, `debate/ROUND4_TESTER_FINAL.md`. Source code `src_original/casino-demo` read-only (used only to confirm cited lines; confirmations noted at end).
Abbreviations: E = Evaluator, T = Tester. R1..R4 = debate rounds. Companion file: `debate/CONSOLIDATED_FINDINGS_FOR_TECH_LEAD.md`.

---

## 1. Debate timeline

| Step | Document | What happened |
|---|---|---|
| Phase 1 | `evaluator/AUDIT_REPORT_EVALUATOR.md`; `tester/TESTER_INDEPENDENT_FINDINGS.md` | Independent work. E: 38 findings (1 CRIT, 12 HIGH, 21 MED, 3 LOW, 1 INFO). T: 36 findings (2 CRIT, 9 HIGH, 12 MED, 9 LOW, 4 INFO). T did not read E's material. |
| Phase 4 | `tester/TESTER_VALIDATION_REPORT.md` | T validated every EV: 31 CONFIRMED, 7 PARTIALLY CONFIRMED (EV-001, 010, 012, 013, 014, 019, 024), 0 REJECTED/UNVERIFIED/NEEDS-INVESTIGATION/DUPLICATE. 11 severity disagreements listed (§3 of that file). T lists "Evaluator misses": TS-001, 002, 003, 008, 009(role part), 012, 016, 019, 029. |
| R1 | `debate/ROUND1_EVALUATOR.md` | E conceded: EV-001 CRIT→HIGH; EV-002 wording; EV-012 →MEDIUM; EV-013 →UNRATED/counsel; EV-014 →LOW as deployed/MEDIUM if scaled (exec-summary "real double-pay exposure" withdrawn); EV-016 →LOW; EV-019 "design sound" withdrawn; EV-020 unit; EV-021 →LOW; EV-035 →MEDIUM; EV-037 list corrected. Maintained: EV-010 (HIGH production / MEDIUM current trial), EV-028 MEDIUM. E reproduced TS-001 (40/40) and TS-002 (1.1467/1.167) → AGREE CRITICAL; agreed TS-003 HIGH (not CRITICAL), TS-008→MEDIUM, TS-032→INFO; TS-036 not examined. |
| R2 | `debate/ROUND2_TESTER.md` | T revised own calls: TS-003 HIGH→MEDIUM (nginx test), TS-008 HIGH→MEDIUM, TS-005 HIGH→MEDIUM, TS-009 standalone MEDIUM, TS-032→INFO; accepted EV-010 dual rating, EV-028 MEDIUM. T computed exact RTP of fruit-fiesta-100 = 1.14988 (`tester/results/exact_rtp.py/.txt`). T added **TS-037** (CRITICAL), TS-038..041. |
| R3 | `debate/ROUND3_EVALUATOR_FINAL.md` | E agreed with T's R2 revisions; reproduced TS-037 (identical sequences); treated TS-001+TS-037 as one root cause; agreed TS-038/039/040/041; added **EV-039/040/041**; issued the FINAL DISPOSITION TABLE (all EV and TS rows). Listed residual items for Tech Lead: EV-010 headline, EV-001 presentation, one-step differences EV-008/017/026/031/TS-030. |
| R4 | `debate/ROUND4_TESTER_FINAL.md` | T conceded EV-008/TS-022 (HIGH), EV-017/TS-024 (MEDIUM), EV-026/TS-030 (MEDIUM), EV-010 headline (HIGH). T maintained EV-031 LOW–MEDIUM, EV-001 separate readiness list, EV-039 LOW, TS-021 MEDIUM. Agreed one root cause TS-001+TS-037 with two remediation lines. Added **TS-042** (LOW). Ran exact RTP sweep (`tester/results/exact_rtp_all.py/.txt`). Added coverage-gap row (bespoke slots/table games RTP UNVERIFIED). **No Evaluator round followed R4**, so R4's new positions (EV-039 LOW, TS-021 MEDIUM, TS-042, EV-001 separate list, concern about "AGREED ≠ closed") have no recorded Evaluator reply. |

## 2. Concessions by each side (as recorded)

### 2.1 Evaluator concessions
| # | Item | From → To | Round | Source |
|---|---|---|---|---|
| E1 | EV-001 | CRITICAL → HIGH (release blocker, disclosed; "CRITICAL reserved for implemented exploitable flaws") | R1 | ROUND1 §Part 1 |
| E2 | EV-002 | wording: "1.5M redeemable SC instantly" → "minted liability, behind 1× play-through" (HIGH kept) | R1 | ROUND1 |
| E3 | EV-012 | HIGH → MEDIUM (legal part moved to counsel bucket) | R1 | ROUND1 |
| E4 | EV-013 | HIGH → UNRATED – COUNSEL | R1 | ROUND1 |
| E5 | EV-014 | MEDIUM → LOW as deployed / MEDIUM if scaled; exec-summary "real double-pay exposure" withdrawn | R1 | ROUND1 |
| E6 | EV-016 | MEDIUM → LOW | R1 | ROUND1 |
| E7 | EV-019 / §3 | "RNG design is sound" withdrawn; EV-019 stays MEDIUM | R1 | ROUND1 |
| E8 | EV-020 | unit error ("2.52 billion units" → $2.52 billion = 2.52×10¹¹ minor units); severity MEDIUM unchanged | R1 | ROUND1 |
| E9 | EV-021 | MEDIUM → LOW | R1 | ROUND1 |
| E10 | EV-035 | LOW → MEDIUM | R1 | ROUND1 |
| E11 | EV-037 | "monitor RTP z-test" claim corrected (6 classic games + shooters only) | R1 | ROUND1 |
| E12 | EV-010 | wording "no hold control" → "no automated hold/velocity control; relies on manual review"; accepts dual rating HIGH pre-production / MEDIUM current trial | R1/R3 | ROUND1, ROUND3 |
| E13 | TS-001, TS-002 | missed; reproduced; AGREE CRITICAL | R1 | ROUND1 |
| E14 | TS-003/008/032 and others | accepted T's severity (TS-003 MEDIUM after nginx test; TS-008 MEDIUM; TS-032 INFO) | R1/R3 | ROUND1, ROUND3 |
| E15 | EV-010 presentation | accepts showing both columns | R3 | ROUND3 |
| E16 | EV-001 presentation | "No objection" to also recording as readiness precondition | R3 | ROUND3 |

Maintained by E (not conceded): EV-010 headline HIGH (T later conceded), EV-028 MEDIUM (T later agreed), EV-008 HIGH (T later conceded), EV-017/EV-026 MEDIUM (T later conceded), EV-031 MEDIUM and EV-039 LOW–MEDIUM (open).

### 2.2 Tester concessions
| # | Item | From → To | Round | Source |
|---|---|---|---|---|
| T1 | TS-003 | HIGH ("arguably CRITICAL" aside withdrawn) → MEDIUM (HIGH if app port exposed directly / non-buffering L4) after nginx test | R2 | ROUND2 §1 |
| T2 | TS-008 | HIGH → MEDIUM (+ promoted aggravator to TS-040) | R2 | ROUND2 |
| T3 | TS-005 | HIGH → MEDIUM | R2 | ROUND2 §2 |
| T4 | TS-009 | standalone HIGH → MEDIUM (HIGH only as part of EV-011) | R2 | ROUND2 §2 |
| T5 | TS-032 | LOW → INFO | R2 | ROUND2 |
| T6 | EV-010 | MEDIUM → accepts dual rating HIGH pre-production / MEDIUM trial | R2 | ROUND2 |
| T7 | EV-028 | LOW-for-demo → MEDIUM | R2 | ROUND2 |
| T8 | EV-008 / TS-022 | MEDIUM–HIGH → HIGH | R4 | ROUND4 §4 |
| T9 | EV-017 / TS-024 | LOW → MEDIUM (T's original LOW; validation said LOW–MEDIUM) | R4 | ROUND4 §4 |
| T10 | EV-026 / TS-030 | LOW → MEDIUM | R4 | ROUND4 §4 |
| T11 | EV-010 headline | MEDIUM current-state headline → HIGH headline (dual column retained, mitigations printed beside it) | R4 | ROUND4 §4 |
| T12 | TS-016 | MEDIUM (original) → LOW–MEDIUM (accepted in R1/R2 as "fine") | R2 | ROUND1/ROUND2 |
| T13 | TS-036 / TS-030 etc. | accepted E's table rows as listed ("Everything else … as listed there") | R4 | ROUND4 §7 |

Maintained by T (not conceded): EV-031 LOW–MEDIUM; EV-001 separate "readiness precondition" list in addition to HIGH; EV-039 LOW (E: LOW–MEDIUM); TS-021 MEDIUM (E table: LOW–MEDIUM); EV-020 should not rise; TS-001 CRITICAL, TS-002 CRITICAL, TS-007/010/011 HIGH.

---

## 3. Per-finding debate record

Format: **Finding** · E position · T position · evidence · counterarguments · additional testing · final state · remaining uncertainty · recommended disposition *as recorded by the agents*. "Original" = severity in the frozen Phase-1/4 documents.

### 3.1 Findings where severity/status/wording differed at some stage

#### EV-001 / TS-004 — Mock PSP/KYC/sanctions/geo, no real adapters
- **E:** original CRITICAL (disclosed readiness blocker) → R1 HIGH. **T:** TS-004 HIGH ("CRITICAL if ever deployed with real payouts"); Validation: PARTIALLY CONFIRMED, opinion HIGH "NOT PRODUCTION READY – missing integrations".
- **Evidence:** `platform.py:83` unconditional `MockPSP`; `compliance.py:93-98`; `api.py:227-236`; `run_trial.bat` sets `CASINO_ENV=prod` + three ALLOW_MOCK flags; tests `test_ev001_*` (`tester/tests/test_validate_ev.py`), `test_prod_with_mock_acknowledgements_still_issues_free_money`, `test_deposit_endpoint_has_no_real_payment_instrument` (`test_audit_sec.py`).
- **Counterarguments:** T: disclosed absence ≠ defect in implemented logic; CRITICAL bucket should be kept for TS-001/002. E accepted (R1). T kept "not lower": trial launcher puts app in prod mode while UI says "⚡ Instant KYC check" (`index.html:852`) and "Provably fair".
- **Additional testing:** none beyond validation.
- **Final:** severity HIGH both (AGREED). **Presentation UNRESOLVED – TECH LEAD DECISION REQUIRED:** E = HIGH only (no objection to extra list); T = HIGH + separate "readiness precondition" list outside the scale (R3 §EV-001, R4 §4/§7).
- **Remaining uncertainty:** none on facts. **Recorded disposition:** HIGH, release blocker; T asks executive view to state platform cannot be certified until integrations exist.

#### EV-002 / TS-006 — Two-person bypass via unguarded sweeps settings
- **E:** HIGH. **T:** HIGH (TS-006; Validation CONFIRMED). **Wording difference:** E's "1.5M redeemable SC instantly" vs T: minted SC carry 1× play-through (`playthrough_not_met` reproduced).
- **Evidence:** `platform.py:249` (missing `wheel`, `tasks`, `streak`, `amoe`, `age_min`), `:251-258`; tests `test_single_admin_cannot_mint_via_unprotected_wheel_setting`, `test_two_person_keys_cover_all_money_settings`, `test_ev002_unguarded_settings_mint_sc`.
- **Final:** AGREED HIGH with corrected wording (R1, R3: "minted, not instantly cashable"). **Disposition:** HIGH.

#### EV-007 / TS-004 / TS-034 — No refund/chargeback/webhook/capture
- **E:** HIGH. **T:** Validation CONFIRMED; overlaps EV-001; "HIGH acceptable as production blocker, would be MEDIUM for a demo". TS-034 original INFO; R3 table records TS-034 HIGH (prod) = EV-007.
- **Final:** R3 table: HIGH (prod); MEDIUM for demo; CODE-READING; AGREED. **Clerk note:** T's frozen file rates TS-034 INFORMATIONAL; the HIGH(prod) value appears only in E's R3 table and T's R4 §7 states "Everything else … as listed there". No explicit T statement re-rating TS-034 was found.

#### EV-008 / TS-022 — State/location self-declared; country-level geo only
- **E:** HIGH. **T:** TS-022 MEDIUM (Validation: "MEDIUM-HIGH; disclosed and gated").
- **Evidence:** `api.py:227-236`, `sweeps.py:177-188`; `test_ev008_blocked_state_signup_rejected_but_declared_accepted`, `test_blocked_state_is_self_declared_only`.
- **Counterargument (T):** disclosed/gated by `CASINO_ALLOW_NO_GEO`. **Concession:** T conceded HIGH in R4 (central legal control; consistency with production lens used for EV-010/EV-001).
- **Final:** HIGH, AGREED. **Remaining uncertainty:** legal sufficiency UNVERIFIED (counsel).

#### EV-010 (related TS-014, TS-032) — Purchase → 1× play → cash-out loop
- **E:** HIGH (production) / MEDIUM (current no-money trial). **T:** Validation PARTIALLY CONFIRMED, MEDIUM now/HIGH with real PSP → R2 accepts dual rating; proposed MEDIUM in current-state table → R4 conceded HIGH headline.
- **Evidence:** `sweeps.py:259-303, 480-522`; `coins.py:76-93`; `manual_review` default true (`sweeps.py:56`); `test_ev010_purchase_play_redeem_loop` (11 rounds → paid, 0 AML cases).
- **Counterarguments:** T: manual review + limits + mock PSP = no real card exposure today; E accepted wording change to "no automated hold/velocity control; relies on manual review".
- **Final:** HIGH headline with MEDIUM current-trial column, mitigations printed next to it. R3 listed this as unresolved; R4 §7 marks **AGREED (presentation closed)**.
- **Remaining uncertainty:** magnitude requires real PSP/chargeback model (UNVERIFIED). **Clerk note:** AUDIT_STATE.md (written before R4) still lists "EV-010 headline" as unresolved; R4 supersedes.

#### EV-012 — Runtime-adjustable undisclosed RTP + "Provably fair"
- **E:** original HIGH → R1 MEDIUM. **T:** PARTIALLY CONFIRMED, MEDIUM (mitigations: two-person default `platform.py:201`, `game_settings_history`, next-round only).
- **Final:** MEDIUM, AGREED; legal element → counsel (EV-013). E retains note: `CASINO_TWO_PERSON=0` disables control; banner "Provably fair" (`index.html:1537`) beside hidden RTP is a consumer-claim risk. T: the real RTP-integrity failure is TS-002.

#### EV-013 / TS-014 — Sweepstakes structure items (SC ≈ $1 per package dollar etc.)
- **E:** original HIGH → R1 UNRATED – COUNSEL. **T:** TS-014 MEDIUM in frozen file; Validation PARTIALLY CONFIRMED "NEEDS COUNSEL, no code severity"; R3 table TS-014 = UNRATED – COUNSEL.
- **Final:** AGREED, no numeric severity. **Remaining uncertainty:** entirely legal.

#### EV-014 / TS-012 — Non-CAS payout approval; double payout; multi-worker limit races
- **E:** original MEDIUM, exec summary "real double-pay exposure" → R1 LOW as deployed / MEDIUM if >1 process. **T:** Validation PARTIALLY CONFIRMED (LOW documented / MEDIUM scaled); TS-012 MEDIUM (conditional on >1 process).
- **Evidence:** E: 15/30 service-level threads; T: 13/30 and 10/30 threads, **30/30** two `Platform` instances; HTTP through real lock **0/20** (`tester/results/ev014_live.py/.txt`); E client-disconnect test **0/8** (R1; `r2.py` — script not found in workspace, see §6). Tests `test_ev014_threaded_double_payout_single_platform`, `test_ev014_two_processes_style_double_payout`, `test_two_workers_*`.
- **Additional testing:** T examined and found NOT reachable: `uvicorn --reload`, health monitor thread, `tools/create_staff.py`.
- **Final:** AGREED (LOW as deployed/MEDIUM if scaled out). **Sequencing note both agents recorded:** any fix for TS-003 that removes serialisation first makes EV-014/TS-012 live. **Remaining uncertainty:** true multi-process (OS-level) not tested.

#### EV-016 — `Wallet.post` no currency validation
- **E:** original MEDIUM → R1 LOW. **T:** Validation CONFIRMED, opinion LOW (latent: no live path). Final LOW AGREED. **Clerk note:** T's Validation cites "TS-018" for this item; TS-018 in the frozen file concerns idempotent-replay mismatches, not currency (cross-reference as recorded; related test `test_currency_mismatch_between_legs_is_rejected`).

#### EV-017 / TS-024 — Small-stake rounding / RTP / zero-pay "win"
- **E:** MEDIUM. **T:** TS-024 LOW (Validation: LOW–MEDIUM). R3 table: MEDIUM (T: LOW–MEDIUM). R4: **T conceded MEDIUM** on new evidence (UI allows 0.01 stake, `index.html:926 min="0.01"`; coin-flip RTP exactly 50% at 1 unit; dice-98 pays 0 on "win").
- **Final:** MEDIUM, AGREED.

#### EV-019 (and TS-001 interplay) — Plaintext RNG seed in DB; "design sound" statement
- **E:** MEDIUM; §3 said design "sound". **T:** PARTIALLY CONFIRMED; design unsound (TS-001). E withdrew "sound" (R1). Test `test_ev019_seed_plaintext_predicts_outcome`. T R2: remains MEDIUM after TS-001 fix.
- **Final:** MEDIUM AGREED.

#### EV-020 / TS-035 — No max-win/bankroll; jackpot not ledgered
- **E:** MEDIUM; unit error conceded (E8). **T:** TS-035 original INFO; R3 table MEDIUM = EV-020. R4 §5.4: T does not think it should rise (p ≈ 1.9×10⁻⁷, EV-neutral).
- **Final:** MEDIUM (agreed). **Clerk note:** T's frozen file lists TS-035 as INFORMATIONAL; MEDIUM appears in E's R3 table; T's R4 does not contest.

#### EV-021 / TS-041 — Compliance side-effects outside money transaction
- **E:** original MEDIUM → R1 LOW. **T:** Validation CONFIRMED, opinion LOW–MEDIUM. TS-041 (new, LOW) is a related second-order effect (`compliance.py:83-89`).
- **Final:** EV-021 LOW AGREED; TS-041 LOW AGREED. 

#### EV-024 / TS-019 — Rate limiting / XFF / lockout DoS
- **E:** MEDIUM (code-reading, flagged as possibly unverified). **T:** PARTIALLY CONFIRMED, **reproduced** both halves (XFF 10/10 vs limit 3 with `trust_proxy=True`; username lockout). TS-019 original MEDIUM; R3 table "MEDIUM–LOW = EV-024 part".
- **Final:** MEDIUM AGREED. **Remaining uncertainty:** real proxy header handling UNVERIFIED.

#### EV-026 / TS-030 — Viewer reads PII
- **E:** MEDIUM. **T:** TS-030 LOW (CODE-READING-ONLY in frozen file) → R4 **conceded MEDIUM** (reproduced via `test_ev026_viewer_reads_pii`).
- **Final:** MEDIUM AGREED. **Clerk note:** T's frozen file says TS-030 was code-reading-only; R4 says reproduced by `test_ev026` (a later test).

#### EV-028 — Deployment/DR/migrations/supply chain
- **E:** MEDIUM (maintained R1). **T:** original LOW–MEDIUM (demo) → R2 AGREE MEDIUM (production-readiness scope). `test_ev028_unpinned_deps`. AGREED.

#### EV-031 — Self-excluded/suspended players cannot redeem
- **E:** MEDIUM (jurisdiction-dependent). **T:** LOW–MEDIUM (CONFIRMED behaviour, `test_ev031_selfexcluded_cannot_redeem_cash_can_withdraw`).
- **T reasoning (R4):** no funds lost; exclusion expires; cash path allows withdrawal; policy is a legal question; same player can shorten exclusion today (TS-011). **E (R3):** lists as minor, not material.
- **Final:** **UNRESOLVED – TECH LEAD DECISION REQUIRED (degree only: E MEDIUM / T LOW–MEDIUM).** Legal significance for counsel.

#### EV-035 / TS-033 — Test-suite quality gaps
- **E:** original LOW → R1 MEDIUM. **T:** Validation raised to MEDIUM (suite accepts 117% RTP: `tests/test_video_slots.py:241`, `0.7 < paid/(stake*n) < 1.3`); TS-033 frozen = INFO; R3 table MEDIUM = EV-035. Final MEDIUM AGREED. **Clerk note:** T's frozen TS-033 severity INFO differs from the MEDIUM in R3 table; not contested in R4.

#### EV-037 — Positive observations
- **E:** INFO; claim "monitor … RTP z-test alerts" corrected (R1) because `monitor.py:25 EXPECTED_RTP` lists 6 classic games (+ shooters). T Validation: CONFIRMED with overstatement. Final INFO AGREED. Related TS-021.

#### EV-039 — PCI-scope claim vs UI collecting PAN/CVC in operator DOM (NEW, E, R3)
- **E:** LOW–MEDIUM, CODE-READING (confidence Medium); remediation: PSP-hosted fields; correct doc claim. **T (R4):** PARTIALLY CONFIRMED, LOW. Verified: `payments.py:3-5` claim true of the server; `index.html:3340-3375` has `ckNum/ckExp/ckCvc` + Luhn + 6 test PANs → `tok_*`; POST sends only `package_id`, `idempotency_key`, `card_token` (`:3374`); banner "TEST MODE", code comment says hosted fields will replace form; real PAN rejected client-side. Valid part: self-XSS/no CSP (EV-033) could read inputs once real cards used.
- **Final:** **UNRESOLVED – TECH LEAD DECISION REQUIRED (degree only; E LOW–MEDIUM / T LOW).** T: record as pre-production item bundled with EV-007. No E reply recorded after R4.

#### EV-040 / TS-042 — `create_staff --reset` re-activates disabled staff; no audit of operator; false audit row for non-existent user
- **E (R3):** LOW (`tools/create_staff.py` reset branch). **T (R4):** CONFIRMED LOW (l.62 `active=1`, l.63 session delete, l.64 audit actor "system"); shell access implies DB write (EV-015) so bounded ("some would say INFO"). **TS-042 (T, new, LOW, CODE-READING):** no `rowcount` check → success message + `staff_password_reset` audit row for non-existent username.
- **Final:** EV-040 AGREED LOW. TS-042 recorded by T only; **no Evaluator response** (raised in the last round). 

#### EV-041 — Front-end money logic reviewed (INFO)
- **E (R3):** INFO. **T (R4):** CONFIRMED INFO with wording caveat: client contributes **no entropy** (never sends `client_seed`) → TS-037. Final: INFO with TS-037 cross-reference, AGREED.

#### TS-001 + TS-037 — Cross-account identical outcomes; UI never sends `client_seed`
- **T:** TS-001 CRITICAL (REPRODUCED; 78 GC scouts found seed `x77`, SC account won 97.00 SC). TS-037 CRITICAL (R2; `index.html` has 0 occurrences of `client_seed`; `PlayIn.client_seed` default `"demo"` `api.py:135`; two independent UI-style players identical).
- **E:** missed originally (called RNG design "sound"); R1 reproduced TS-001 40/40 (victim SC 2.00 → 27.38; `r1.py` not in workspace); R3 reproduced TS-037 (identical 25-round sequence `hthhhhhtthtthththhhhththt`). Agrees CRITICAL; one root cause (player id absent from RNG derivation; global seed; per-player nonce `games.py:385`, `_next_nonce` `:295`).
- **Precision (T, R4 §2):** UI-side fix (random client_seed) does **not** close TS-001 (API accepts arbitrary client seeds; colluding accounts can agree). → one CRITICAL for headline counting; **two remediation lines** (primary per-player/per-round server entropy or commit-reveal; hygiene: UI random seed). Both IDs kept.
- **Tests:** `test_audit_game.py::test_outcome_is_not_shared_across_accounts_for_same_client_seed_and_nonce`, `::test_scout_accounts_find_guaranteed_win_for_sc_account`; `test_round2.py::test_ts037_*`.
- **Final:** AGREED CRITICAL. **Remaining uncertainty:** game-agnostic reuse needs same game/interpretation at same nonce (T).

#### TS-002 — Fruit Fiesta 100 RTP ≈ 114.99%
- **T:** CRITICAL; statistical 1.107–1.171 → exact 1.14988 (`tester/results/exact_rtp.py/.txt`, base 0.3988 + scatter 0.1281; P(trigger) 4.52%; free-spin value 1.0539×stake; before final integer floor). **E:** missed (marked all slot RTP UNVERIFIED); R1 MC 1.1467/1.167; R3 reviewed script (calibrated on five ≈96% slots: 0.958/0.958/0.952/0.954/0.966), did not independently re-derive free-spin value 1.0539.
- **Cause:** constant `0.983` at `slots.py:689`; unmonitored (`monitor.py:25`), test band 0.7–1.3 (`test_video_slots.py:241`).
- **Final:** AGREED CRITICAL. **R4 scope limit (T):** exact for ClassicBlitz/FruitMachine engines only; bespoke engines (dragon-throne, olympus-gold, abyss-treasure, bingo-reels, vault-breaker, solar-scarab, bingo-boost), table games, shooters-with-variance are Monte-Carlo only (UNVERIFIED, not cleared). New coverage-gap row proposed by T.
- **Clerk note:** R4 states the exact sweep covers "44" games ("43 between 0.9410 and 0.9747; fruit-fiesta-100 = 1.1499"). `tester/results/exact_rtp_all.txt` contains **47** game rows (46 other than fruit-fiesta-100; min 0.9410, max 0.9747 across those 46; one row >1.0). Min/max/value agree; the game count differs (44 vs 47).

#### TS-003 — Unauthenticated half-open request freezes platform (global lock)
- **T:** original HIGH ("arguably CRITICAL for availability") → R2 MEDIUM (HIGH if directly exposed / non-buffering L4). **E:** R1 "AGREE (HIGH)", challenged "arguably CRITICAL" (proxy mitigation); R3 AGREE MEDIUM.
- **Evidence:** `api.py:192` `await lock.acquire()` then `call_next`; `tester/results/slowloris_probe.py`; direct uvicorn: timeout; E's nginx 1.24 default: `/healthz` 0.021 s with a held half-open POST (T's run: 0.004 s); 3 s byte-trickle via nginx 0.003 s (E). T's nginx config `tester/results/nginx.conf`.
- **Not tested (both):** Caddy, ALB, Cloudflare. T: trial `run_trial.bat` binds 127.0.0.1 but GUIDE.md l.32 suggests a proxy/tunnel for friends.
- **Final:** MEDIUM (HIGH if directly exposed) AGREED. Fix must not simply drop the lock (EV-014/TS-012).

#### TS-005 / EV-027 — Insecure defaults/destructive tooling
- **T:** TS-005 HIGH → R2 MEDIUM (E's EV-027 MEDIUM "better calibration"). Final MEDIUM AGREED. (`platform.py:27` `env="dev"`; `Makefile` `make demo` `rm -rf $(DATA)`.)

#### TS-008 / TS-040 — Approval does not re-check suspension; hold reason not persisted
- **T:** TS-008 HIGH → R1 E proposed MEDIUM ("a human approves; profile shows suspension") → R2 T revised MEDIUM, with new aggravator **TS-040 MEDIUM** (reviewer queue `backoffice.html:173` shows amount/player/date only; `payments` table has no `hold_reason`; `payments.py:153-165` computes, `_insert` ~L220-228 does not store).
- **Evidence:** `test_withdrawal_approval_rechecks_suspension`, `test_sweeps_redemption_approval_rechecks_suspension`. E did **not** execute TS-008 (code reading R1) but checked schema/queue in R3 for TS-040.
- **Final:** TS-008 MEDIUM, TS-040 MEDIUM, AGREED. **Uncertainty:** real reviewer behaviour unknowable.

#### TS-009 / EV-011 — AML hold releasable by `finance`; one approval clears all cases; escalated stops blocking
- **T:** TS-009 HIGH → R2 standalone MEDIUM (HIGH as part of EV-011). **E:** EV-011 HIGH. `api.py:553-556` (finance) vs `:539-540` (admin); `payments.py:186-187`. Tests `test_withdrawal_release_clears_unrelated_aml_cases`, `test_finance_role_can_release_aml_held_cash_withdrawal_but_sweeps_needs_admin`, `test_ev011_reject_escalates_and_stops_blocking`. Final AGREED.

#### TS-016 — `redemption.fee_pct` 100 wedges payout
- **T:** original MEDIUM. **E:** R1 reproduced (`r3.py`; 500, redemption left `paying`, PSP row 1), "AGREE LOW–MEDIUM" (needs bad two-person setting; config-error class). R3 table: LOW–MEDIUM, "reproduced by both; AGREED". Tests `test_redemption_fee_pct_over_100_or_100_is_rejected_by_validation`, `test_redemption_100pct_fee_does_not_wedge_payout`.

#### TS-021 — Monitoring blind spots
- **T:** original MEDIUM (TS-012..023 block). **E R3 table:** LOW–MEDIUM "AGREED; corrected in EV-037". **T R4 §5.1:** MEDIUM — RTP z-test (`monitor.py` `_games`, `MIN_ROUNDS_FOR_RTP_CHECK`, `RTP_Z_LIMIT=4`) would have flagged a 115% game within ~3,000 rounds if listed in `EXPECTED_RTP`, which has only 6 games; also nothing for house-negative, issuance velocity, ledger↔round mismatch (TS-017).
- **Final:** **UNRESOLVED – TECH LEAD DECISION REQUIRED (degree only; E-table LOW–MEDIUM / T MEDIUM).** No E reply after R4. **Clerk note:** E's R3 row says "AGREED" with LOW–MEDIUM although T's frozen severity was MEDIUM.

#### TS-032 — Weak withdrawal wagering requirement
- **T:** LOW → R1 E proposed INFO ("design choice") → R2 T revised INFORMATIONAL. AGREED. Related wagering logic inside EV-010.

#### TS-029 — Mock sanctions screening trivially bypassed
- **T:** LOW (HIGH if mock reaches prod). **E:** R1 AGREE ("subsumed by EV-001 but worth listing"). Test `test_sanctions_screen_bypass_variants`. AGREED.

#### TS-036 — Bool accepted as amount
- **T:** INFO. **E:** not examined R1; R3 "verified: `stake: true` accepted and coerced to 1 (HTTP 201)". T R4: `{"amount": true}` → 201; `bo_credit` bool guard is dead code. INFO AGREED. **Clerk note:** wording differs (E: `stake`; T: `amount`); field names as recorded, not reconciled.

#### TS-038 / TS-039 — ETL AML feature mixes currencies; `gold.player_balances` ignores SC/GC (NEW, T R2)
- **T:** TS-038 LOW–MEDIUM (reproduced with Spark: ratio 301.6, flag false; `gold_aml_features.py:47`), TS-039 MEDIUM (reproduced; `gold_player_balances.py:16` pivots only `cash`,`pending_withdrawal`). **E (R3):** code-read, AGREE; TS-039 overlaps EV-038 but distinct. Output `tester/results/etl_probe.txt`.

### 3.2 Agreed without recorded severity dispute (E and T mapped / same value)
| E ID | T ID | Notes |
|---|---|---|
| EV-003 | TS-007 | HIGH both. Sub-threshold credits; same user mints and approves redemption. |
| EV-004 | TS-011 | HIGH both; `compliance.py:158-165`. |
| EV-005 | TS-010 | HIGH both; T cash path + sweeps path (`test_ev005_sweeps_redemption_stuck_paying`) by fault injection (mock PSP never raises). |
| EV-009 | — (T noted payee binding within TS-004) | E-only separate finding; T validated CONFIRMED. |
| EV-015 | TS-017 | MEDIUM both. |
| EV-018 | TS-015 | MEDIUM both. |
| EV-022 | TS-010 (second half) | MEDIUM; T: declined attempts deleted `test_ev022_declined_attempts_deleted`. |
| EV-023 | TS-018 | MEDIUM both. |
| EV-025 | TS-020, TS-026 | MEDIUM; TS-020 MEDIUM, TS-026 LOW (within EV-025). |
| EV-029 | TS-023 | MEDIUM both. |
| EV-030 | TS-013 | MEDIUM; T measured ≈$1.35 per account (`tester/results/bonus_farm.txt`). |
| EV-033 | TS-027 | LOW both. |
| EV-034 | TS-025 | LOW both. |
| EV-036 | — | E-only; T CONFIRMED by code; legal significance → counsel. |
| EV-038 | — (TS-039 overlaps) | E-only; T CONFIRMED by code. |

### 3.3 Evaluator-only findings (no T counterpart in the frozen TS list)
EV-006 (recon misses duplicate payouts; T reproduced with Spark `tester/results/ev006_recon.txt`, HIGH agreed), EV-009 (HIGH), EV-032 (MEDIUM, code-read), EV-036 (MEDIUM), EV-038 (MEDIUM), EV-016 (LOW), EV-039/040/041 (R3). All were validated by T (EV-001..038: Validation report; EV-039..041: R4). None rejected.

### 3.4 Tester-only findings (not in E's original report) and E's recorded response
| T ID | T severity (final) | E response | Status |
|---|---|---|---|
| TS-001 | CRITICAL | R1 reproduced, AGREE | AGREED |
| TS-002 | CRITICAL | R1 reproduced; R3 AGREE (exact) | AGREED |
| TS-003 | MEDIUM (HIGH if exposed) | R1 AGREE HIGH → R3 AGREE MEDIUM | AGREED |
| TS-008 | MEDIUM | R1 AGREE-WITH-CHANGE (code reading only) | AGREED |
| TS-009 | MEDIUM standalone | R1 AGREE | AGREED |
| TS-012 | MEDIUM conditional | R1 AGREE (not executed by E; code visible `payments.py:100-118`) | AGREED |
| TS-016 | LOW–MEDIUM | reproduced by E | AGREED |
| TS-019 | MEDIUM–LOW | = EV-024 part | AGREED |
| TS-028 | LOW | AGREE (code reading) | AGREED |
| TS-029 | LOW as mock | AGREE | AGREED |
| TS-031 | LOW | AGREE (`sweeps.py:311-314`) | AGREED |
| TS-032 | INFO | AGREE | AGREED |
| TS-036 | INFO | verified R3 | AGREED |
| TS-037 | CRITICAL | reproduced R3 | AGREED |
| TS-038 | LOW–MEDIUM | R3 AGREE (code read) | AGREED |
| TS-039 | MEDIUM | R3 AGREE | AGREED |
| TS-040 | MEDIUM | R3 AGREE | AGREED |
| TS-041 | LOW | R3 AGREE | AGREED |
| TS-021 | MEDIUM (T) | R3 table LOW–MEDIUM | UNRESOLVED (degree) |
| TS-042 | LOW | none recorded (raised in R4, final round) | NOT YET REVIEWED BY EVALUATOR |

---

## 4. Residual differences left for the Tech Lead (as recorded by the agents)
1. **EV-001 presentation** — HIGH only (E) vs HIGH + separate "readiness precondition" list (T); E "no objection".
2. **EV-031** — E MEDIUM / T LOW–MEDIUM (R4 §7).
3. **EV-039** — E LOW–MEDIUM / T LOW (R4 §7).
4. **TS-021** — E-table LOW–MEDIUM / T MEDIUM (R4 §7).
Closed in R4 (AGREED): EV-010 headline, EV-008/TS-022, EV-017/TS-024, EV-026/TS-030, EV-040, EV-041, TS-001+TS-037, TS-002, TS-036.
**T's R4 caveat on "AGREED":** none of the rows is "closed"; scope limit on TS-002 (only 44/47 blitz/fruit games exact) must accompany any RTP-verified statement.

## 5. Clerk's list of inconsistencies between agents' documents
1. **Exact-RTP game count:** R4 says 44 games (43 + fruit-fiesta-100); `tester/results/exact_rtp_all.txt` has 47 rows (46 + fruit-fiesta-100). Min/max/fruit-fiesta values agree.
2. **E's frozen report still shows pre-debate severities** (EV-001 CRIT; 12 HIGH; EV-012/013 HIGH; EV-014/016/021 MEDIUM; EV-035 LOW), summary table (§16) 1/12/21/3/1. Final values exist only in debate files (R1/R3). Files were not edited, per instructions. Likewise `AUDIT_STATE.md` (pre-R4) lists EV-010 headline as unresolved and describes E's list with "1 CRIT".
3. **TS-033, TS-034, TS-035:** frozen T severity INFO (all three); R3 table gives MEDIUM, HIGH (prod), MEDIUM. T's R4 does not contest; no explicit T re-rating statement found.
4. **TS-021:** R3 "AGREED LOW–MEDIUM" while T's frozen severity MEDIUM and R4 re-asserts MEDIUM.
5. **TS-030:** frozen = CODE-READING-ONLY; R4 = reproduced by `test_ev026`.
6. **TS-036 wording:** `stake: true` (E R3) vs `{"amount": true}` (T).
7. **EV-016 cross-ref:** T Validation cites TS-018 (idempotency) for the currency finding.
8. **R3 vs R4 residual lists:** R3 listed EV-008/017/026/031/TS-030 as one-step differences; R4 closed all but EV-031 and listed new open items EV-039, TS-021.
9. **E scratch scripts** (`r1.py`, `r2.py`, `r3.py`, nginx run) cited in R1/R3 were not found under `audit_workspace/` (searched); E's evidence for those experiments exists only as prose in the round files. T's evidence files exist in `tester/results/` and `tester/tests/`.
10. **TS-003 timings:** E nginx 0.021 s vs T nginx 0.004 s (different runs; both ≪ direct timeout).

## 6. Code-reference spot checks by the clerk (read-only)
Confirmed present at cited lines in `src_original/casino-demo`: `casino/games.py:385` (`seeds = (self.server_seed, client_seed, nonce)`), `:295-298` (`_next_nonce`); `casino/slots.py:689` (`fruit-fiesta-100 … 0.983`); `casino/api.py:135` (`client_seed` default `"demo"`), `:192` (`await lock.acquire()`), `:539-540`/`:553-556` (admin vs finance); `casino/platform.py:83` (`MockPSP`), `:249` (`TWO_PERSON_SETTINGS`); `casino/sweeps.py:56` (redemption defaults line; `manual_review` is within that settings block — not individually verified); `casino/compliance.py:83-89` (bus.publish); `tools/create_staff.py:62-64`; `casino/web/index.html:3340` (TEST_CARDS), `:926` (`min="0.01"`), `:3374`, `:1308-1314`, `:3442` ("verified payout account"), `:1537` ("Provably fair"), 0 occurrences of `client_seed`; `casino/monitor.py:25`; `tests/test_video_slots.py:241`; `etl/jobs/gold_aml_features.py:47`; `etl/jobs/gold_player_balances.py:16`; `casino/payments.py:3-5`, `:119-123`, `:153-165` (hold_reason computed). Not individually re-checked: remaining line numbers cited by agents.

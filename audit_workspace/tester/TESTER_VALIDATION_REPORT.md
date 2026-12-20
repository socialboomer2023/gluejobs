# TESTER — Validation of the Evaluator's findings (Phase 4)

Inputs: `evaluator/AUDIT_REPORT_EVALUATOR.md` (EV-001..038), `EVALUATOR_EXECUTIVE_SUMMARY.md`. My own findings (TS-001..036, frozen) are in `TESTER_INDEPENDENT_FINDINGS.md`.
Method: for each EV finding I re-read the cited code, then wrote/ran a test in `tester/sandbox/audit_tests/test_validate_ev.py` (copied to `tester/tests/`; PASS = Evaluator's claim reproduced) or reused an earlier TS test; extra live/Spark scripts in `tester/results/` (`ev014_live.py`, `ev006_recon.py`). No app code changed. This is my opinion, not a certification; the Tech Lead decides.

## 1. Status counts (38 findings)
| Status | Count | IDs |
|---|---|---|
| CONFIRMED | 29 | EV-002, 003, 004, 005, 006, 007, 008, 009, 011, 015, 016, 017, 018, 020, 021, 022, 023, 025, 026, 027, 028, 029, 030, 031, 032, 033, 034, 036, 038 |
| PARTIALLY CONFIRMED | 7 | EV-001, 010, 012, 013, 014, 019, 024 |
| REJECTED | 0 | — |
| UNVERIFIED (sub-claims) | 0 whole findings | (EV-035 "README says 100 tests" is wrong in detail → see note; EV-037 positive observation list partly overstated) |
| NEEDS FURTHER INVESTIGATION | 0 | — |
| DUPLICATE (EV vs EV) | 0 | EV-022 second half overlaps EV-005 (noted) |
| Other | EV-035 CONFIRMED (counted below), EV-037 informational | |
Totals add to 38 with EV-035 and EV-037 counted as CONFIRMED (total CONFIRMED = 31, PARTIALLY = 7). **Final: CONFIRMED 31, PARTIALLY CONFIRMED 7, REJECTED 0, UNVERIFIED 0, NEEDS FURTHER INVESTIGATION 0, DUPLICATE 0.**
Severity disagreements: 11 (listed in §3). Not one Evaluator finding was a false positive; their weak points are severity/impact framing and **what they missed** (§4).

## 2. Per-finding validation
Format: status · my evidence · severity opinion · disagreement · remaining uncertainty · cross-ref.

**EV-001 (CRITICAL, mocks disclosed)** — PARTIALLY CONFIRMED. Facts reproduced: `MockPSP` unconditional (`platform.py:83`), same name+DOB registers twice, any `tok_*` charges (`test_ev001_*`, TS-004/013). But the sole CRITICAL is a *disclosed* absence of integrations, not a defect in implemented logic: README/GUIDE label them mocks, `startup_problems` refuses prod unless three explicit acknowledgements are set, and `run_trial.bat` is a documented closed-trial launcher (`test_ev001_prod_needs_three_acks_and_trial_bat_sets_them`). **Severity opinion: HIGH as a release blocker (my TS-004), reported as "NOT PRODUCTION READY – missing integrations", not as a CRITICAL defect.** Reason: using the CRITICAL bucket for "feature not built" dilutes it; the *real* CRITICALs (TS-001 predictable outcomes, TS-002 >100% RTP game) are not in the Evaluator's report. Genuine aggravators the Evaluator under-stated: the player UI markets "⚡ Instant KYC check" (index.html:852) while KYC is a mock, and the `ALLOW_MOCK_*` acknowledgement lets a "prod"-labelled instance credit coins/cash for free (TS-004). Uncertainty: none factually. 

**EV-002 (HIGH)** — CONFIRMED (= TS-006). Reproduced with `tasks` and `amoe` (and `wheel` in TS-006) under `two_person=True`: HTTP 200 while `packages` returned `pending_approval`; `task:free` claim credited ≥1,000,000.00 SC; trial balance 0; audit detail only `{key}`. **Impact correction:** the minted SC carry the 1× play-through (`coins.issue` adds `sc_required`), so `redeem` immediately raised `playthrough_not_met`; "sc_redeemable = 1.5M" is a balance label, not instantly cashable — actual extraction is bounded by wagering ~1.5M SC (cheap at 98% dice, ≈1% cost) and daily redemption limits/finance review (admin passes the finance gate, as they say). Severity HIGH agreed.

**EV-003 (HIGH)** — CONFIRMED (= TS-007). Reproduced end-to-end: 5×1,000.00 SC credits, 0 approvals, player satisfied play-through, same finance token approved the redemption → `paid`. Agree HIGH (insider fraud, no MFA). Note: needed ~14 high-stake bets, so not "instant" but trivial.

**EV-004 (HIGH)** — CONFIRMED (= TS-011, service + HTTP). Agree HIGH.

**EV-005 (HIGH)** — CONFIRMED (= TS-010). I had tested cash and deposit; for this validation I executed the **sweeps** path too: PSP exception → redemption `paying`, `sc_pending` 5.00 retained, both approve and reject now raise (`test_ev005_sweeps_redemption_stuck_paying`). Agree HIGH. Caveat: the failure is injected (monkeypatch), mock PSP never raises.

**EV-006 (HIGH)** — CONFIRMED. Executed with Spark: after a paid withdrawal plus a second PSP payout row with the same merchant_ref, `recon_psp_breaks` = 0 and the rule is `severity="warning"` (`results/ev006_recon.txt`). Agree HIGH, with note that the control is manual-run and the duplicate is only *possible* via EV-014/PSP error.

**EV-007 (HIGH)** — CONFIRMED (absence confirmed by grep; TS-004, TS-034). Overlaps EV-001 ("integration missing") — severity HIGH acceptable as a *production* blocker, would be MEDIUM for a demo. 

**EV-008 (HIGH)** — CONFIRMED (= TS-022; `test_ev008_*`: CA→403, TX→201). I rate MEDIUM-HIGH: it is disclosed and gated behind `CASINO_ALLOW_NO_GEO`; legal sufficiency UNVERIFIED. No hard disagreement.

**EV-009 (HIGH)** — CONFIRMED. UI text at `index.html:3442` says "paid to your verified payout account"; code has no payee concept (`psp.payout(amount,currency,ref)`). Agree HIGH (misleading consumer statement + ATO/laundering). Missed by me as a separate item (I noted missing payee binding inside TS-004) — good catch.

**EV-010 (HIGH)** — PARTIALLY CONFIRMED. Reproduced: p4999 → 11 rounds → play-through met → redeem → approve → paid, 0 AML cases. **But** the framing "no hold control" overstates: `manual_review=True` by default (the Evaluator's own repro needed a finance approval), daily/weekly limits apply, and with `MockPSP` no card is actually charged. The exposure (card-to-cash loop, chargeback fraud) only materialises with a real PSP. **Severity opinion: MEDIUM now, HIGH once a real PSP is connected.** Related: TS-014.

**EV-011 (HIGH)** — CONFIRMED (= TS-009). Reproduced: rejecting a withdrawal sets the case `escalated`, `open_cases()` → [] (hold lifted for the next withdrawal); approving clears all. My TS-009 adds the role inconsistency (finance can release cash AML holds; sweeps needs admin). Agree HIGH.

**EV-012 (HIGH)** — PARTIALLY CONFIRMED. Facts true: RTP settable 75–96% (`test_ev012_*`), `shooter_rtp: {}`, "✔ Provably fair" banner (`index.html:1537`). Mitigations the report omits: changes are two-person controlled by default, logged in `game_settings_history`, only apply to the next round, limited to blitz slots/scratch/shooters, and the back office shows the design (~96%) explicitly. Provable fairness proves derivation, not RTP — fair observation, but non-disclosure of RTP is a jurisdiction/legal question (UNVERIFIED). **Severity opinion: MEDIUM.** More important: the Evaluator did not test any RTP of slots and therefore missed that one slot already pays >100% (TS-002) — the actual RTP-integrity issue.

**EV-013 (HIGH, legal exposure)** — PARTIALLY CONFIRMED. Facts verified (package SC ≈1.00–1.05 SC per $; 18+ single age; placeholder rules/address; state list date) — same as TS-014. Whether it is legally exposed is UNVERIFIED (needs counsel); a numeric severity on a legal question is not meaningful from code testing. Opinion: report as "NEEDS COUNSEL", not as a HIGH defect.

**EV-014 (MEDIUM)** — PARTIALLY CONFIRMED (skeptical check requested). Reproduced at service level: 2 threads on one `Platform` → double PSP payout in 13/30 and 10/30 trials (Evaluator 15/30); two `Platform` instances on one DB (≈2 workers) → **30/30**; ledger posted once (idempotent key), PSP twice. **Through the real HTTP stack (uvicorn + global asyncio lock) → 0/20** double payouts, always `[200, 409]` (`results/ev014_live.txt`). So the asyncio lock *does* mask it for the shipped single-process deployment; the finding is a latent defect (needs >1 worker, a second process such as a CLI/job, or removal of the lock). README forbids multiple workers but nothing enforces it. **Severity opinion: LOW for the documented deployment, MEDIUM if scaled out** — i.e. the Evaluator's MEDIUM is defensible only as conditional; their Executive Summary's "real double-pay exposure" (item 5) is overstated. Related: TS-012 (same root cause for limits: deposit limit exceeded 25/25 with two workers). Remaining uncertainty: real PSP idempotency would make the second payout a no-op.

**EV-015 (MEDIUM)** — CONFIRMED (= TS-017). Agree MEDIUM. (I additionally showed no alert fires even though `game_rounds` ≠ ledger.)

**EV-016 (MEDIUM)** — CONFIRMED (`test_ev016`; GC→SC legs posted as "USD", trial balance 0; TS-018). Latent (no code path creates it), **severity opinion LOW**.

**EV-017 (MEDIUM)** — CONFIRMED (numbers match exactly: coin-flip 1→50%, 3→83.3%, 5→90%, 10→95%; dice 98 @100 = 96.04%; TS-024). I rate LOW–MEDIUM (consumer-fairness; no ledger impact); not worth a disagreement.

**EV-018 (MEDIUM)** — CONFIRMED (= TS-015) and the extra claim verified: a self-excluded player cannot `act()` on an open round (`round`s stay open) (`test_ev018`). Agree.

**EV-019 (MEDIUM)** — PARTIALLY CONFIRMED. Verified: seed is plaintext in `server_seeds`; with DB read access I predicted the next dice roll exactly (`test_ev019`). But the Evaluator's gaming assessment calls the design "sound" and treats the single global seed only as a DB-read exposure; they **missed that the global seed + player-chosen client seed + per-player nonce lets any account's observed outcome be reused by another account without any DB access** (TS-001, CRITICAL). So EV-019's impact is understated and EV-012/§3 conclusion "design is sound for provably-fair" should be withdrawn.

**EV-020 (MEDIUM)** — CONFIRMED. Re-derived: `GemMines.mult(12,13)` = 5,044,291; probability of 13 safe picks = 1/5,200,300; EV 0.97 (consistent). No max-win/payout cap anywhere in `games.py`. Correction of the arithmetic: at max stake 500.00 (50,000 minor units) the payout is 2.52×10¹¹ minor units = **$2.52 billion**, not "2.52 billion units". Severity MEDIUM acceptable (probability 1.9×10⁻⁷ per round; bankroll risk is real for a cash operator).

**EV-021 (MEDIUM)** — CONFIRMED by code (`payments.py:134-136` AML case after commit; `compliance.py` direct `bus.publish`; TS-023). Opinion LOW–MEDIUM.

**EV-022 (MEDIUM)** — CONFIRMED: declined deposit leaves 0 `payments` rows (`test_ev022`); crash-after-PSP half = TS-010 (reproduced by fault injection). 

**EV-023 (MEDIUM)** — CONFIRMED (TS-018 + `PlayIn` has no idempotency key). Opinion MEDIUM agreed.

**EV-024 (MEDIUM)** — PARTIALLY CONFIRMED. The Evaluator labelled this CODE-READING/UNVERIFIED; I **reproduced** both halves: (a) with `trust_proxy=True` rotating spoofed `X-Forwarded-For` → 10/10 signups vs limit 3, while default config ignores the header (3/10); real exposure depends on the proxy stripping/appending headers (UNVERIFIED); (b) username lockout DoS (TS-019) and staff lockout reproduced. Agree MEDIUM.

**EV-025 (MEDIUM)** — CONFIRMED (TS-020, TS-026; login timing 38 ms vs 7 ms; no reset endpoint — grep). Agree.

**EV-026 (MEDIUM)** — CONFIRMED (`test_ev026`: viewer sees dob/name/ledger; TS-030, which I rated LOW). Opinion: MEDIUM acceptable if real PII.

**EV-027 (MEDIUM)** — CONFIRMED (Makefile `demo` does `rm -rf $(DATA)` with `DATA ?= demo-data`, also used by `make api`; `reset.bat` deletes with no prompt; TS-005). Good extra (destructive tooling) not in my list.

**EV-028 (MEDIUM)** — CONFIRMED (requirements `>=` only, no CI/Docker/lockfile). Opinion LOW for a demo, MEDIUM for production.

**EV-029 (MEDIUM)** — CONFIRMED (= TS-023). Their extra: "ggr_daily gaming_tax computed for GC rows" is true in code but impact is 0 today (US-SWEEPS `gaming_tax_rate` 0.0). README.md:330 does say sweeps are "not covered yet" — their documentation-inconsistency remark checks out. Agree.

**EV-030 (MEDIUM)** — CONFIRMED. They marked the extraction figure UNVERIFIED; I measured it: 600 same-identity accounts, no purchases, two 1.00 SC bets each → 807.50 SC redeemable (**≈$1.35 per account**, theory ≈$1.9) (`results/bonus_farm.txt`, TS-013). Combined with TS-001 it is far worse.

**EV-031 (MEDIUM, juris.)** — CONFIRMED (`test_ev031`: sweeps `redeem` blocked by self-exclusion, cash withdrawal not). Opinion LOW–MEDIUM; the policy answer is for counsel.

**EV-032 (MEDIUM)** — CONFIRMED by code (only deposit limit + exclusion; and exclusion is weak, TS-011). Not executed beyond reading.

**EV-033 (LOW)** — CONFIRMED (TS-027). **EV-034 (LOW)** — CONFIRMED (TS-025; `level:abc` and ≥2⁶³ deposit-limit → 500). 

**EV-035 (LOW)** — CONFIRMED in substance (TS-033) but under-reached: they didn't state that the suite accepts a **117%-RTP slot** (`0.7<RTP<1.3`) or lacks cross-account RNG tests. Sub-claim "README says 100 tests" confirmed (README.md:67) vs 177 actual. Severity: I'd raise to MEDIUM because it let CRITICALs through.

**EV-036 (MEDIUM)** — CONFIRMED by code (free-text note, finance single approval, no evidence fields); legal significance for counsel.

**EV-037 (INFO)** — CONFIRMED as a list of strengths, with one overstatement: "monitor with … RTP z-test alerts" covers only 6 games + shooters (monitor.py:25), not the slots (TS-002).

**EV-038 (MEDIUM)** — CONFIRMED by code (`house:sales:USD` booked at purchase, SC `sc_liability` only in a dashboard query, `psp_clearing` never settled). Medium-high confidence agreed; accounting-policy question.

## 3. Disagreements to raise with the Tech Lead
| # | Finding | Evaluator | My opinion | Why |
|---|---|---|---|---|
| 1 | EV-001 | CRITICAL | HIGH (release blocker; not a CRITICAL defect) | Disclosed mocks, explicit startup acknowledgements; keeps CRITICAL reserved for TS-001/002. Aggravator: "Instant KYC" UI claim |
| 2 | EV-014 | MEDIUM; exec summary calls it a "real double-pay exposure" | LOW (documented single process; **0/20** via HTTP), MEDIUM if scaled | Masked by asyncio lock, shown by live uvicorn test; service-level 10–13/30, two-instance 30/30 |
| 3 | EV-010 | HIGH | MEDIUM now / HIGH with real PSP | Manual review + limits; mock PSP |
| 4 | EV-012 | HIGH | MEDIUM | Two-person, logged, next-round only; disclosure is legal question |
| 5 | EV-013 | HIGH | NEEDS COUNSEL (no code severity) | Legal conclusion unverifiable |
| 6 | EV-016 | MEDIUM | LOW | Latent, no live code path |
| 7 | EV-002 impact wording | "1.5M redeemable SC instantly" | HIGH but SC still behind 1× play-through + limits | `playthrough_not_met` reproduced |
| 8 | EV-035 | LOW | MEDIUM | Allowed TS-001/002 etc. to pass green |
| 9 | EV-019 / §3 "RNG design is sound" | MEDIUM / sound | Design unsound for unpredictability (TS-001 CRITICAL) | Cross-account outcome reuse reproduced |
| 10 | EV-020 arithmetic | "2.52 billion payout units" | $2.52 billion = 2.52×10¹¹ minor units | Unit error only; severity unchanged |
| 11 | EV-028 / EV-021 | MEDIUM | LOW-MEDIUM for a demo | Context |
Also: EV-037's claim that the monitor RTP z-test protects the games is overstated (6 games only).

## 4. Evaluator MISSES (my findings not in the Evaluator's report)
- **TS-001 CRITICAL** — outcomes shared across accounts (global seed, player client_seed, per-player nonce); scout exploit reproduced. (Evaluator saw the single seed only as DB-read exposure and wrote "design is sound".)
- **TS-002 CRITICAL** — Fruit Fiesta 100 RTP ≈ 111–117%; Evaluator marked all slot RTP UNVERIFIED.
- **TS-003 HIGH** — one half-open unauthenticated request freezes the whole platform (global lock held while reading the body). Evaluator noted "one slow request stalls everyone" but not the unauthenticated trivial DoS.
- **TS-008** approval does not re-check suspension (HIGH/MED).
- **TS-009 (role part)** finance can release AML-held cash withdrawals vs admin for sweeps (EV-011 covers the clearing part only).
- **TS-012** multi-worker race on deposit/redemption limits (EV-014 covers payout only) and IntegrityError 500 on same-key race.
- **TS-016** `redemption.fee_pct` unvalidated → payout wedged in `paying` after PSP record.
- **TS-019** (partly in EV-024 as code-reading) login/staff lockout DoS — reproduced here.
- **TS-029** sanctions-screen bypass variants (EV-001 only says 2-name list).
- **TS-007/TS-006** exist as EV-003/EV-002 (matched).
- TS-028 no body-size limit; TS-031 `_claim` swallows exceptions; TS-032 weak wagering requirement; TS-024 detail "win flagged with payout < stake" (EV-017 partly).

## 5. Evaluator findings I did NOT find on my own
EV-009 (UI promises a verified payout account), EV-006 (recon blind to duplicates — I only noted recon is warning-only), EV-014 as a payout race, EV-020 (no max-win; I only noted jackpot pool), EV-027 (destructive `make demo`/`reset.bat`), EV-029 doc inconsistency, EV-031 (exclusion blocks redemption), EV-032 (thin RG tooling), EV-036 (AMOE evidence), EV-038 (no bank/SC liability accounting), EV-019 predictable-via-DB angle, EV-022 declined attempts deleted, EV-023 `/api/play` has no idempotency key. I confirmed all of them.

## 6. Does the Evaluator's remediation suffice? 
Mostly yes and sensible. Gaps: (a) none of their remedies fixes TS-001 (needs per-player entropy/commit-reveal) or TS-002 (recalibrate + per-game RTP tests/monitoring); (b) EV-014 remedy is right (conditional UPDATE + PSP idempotency) but should be paired with removing the global asyncio lock *only after* it exists, and with TS-003's request-timeout fix; (c) EV-004 remedy should say "never reduce"; (d) EV-006 remedy should add a PSP-side per-merchant_ref sum/count check **and** make it a scheduled critical check.

## 7. Remaining uncertainty
Legal items (EV-008, 012, 013, 031, 036, 038) cannot be settled by testing. EV-024 real-world impact depends on the proxy. EV-032 and EV-028 are code/inventory observations. RTP of table games and some slots remains UNVERIFIED (see TESTER_COVERAGE_GAPS.md). My validation tests are service-level plus one live local uvicorn; no browser testing.

## 8. Artifacts
`tester/sandbox/audit_tests/test_validate_ev.py` (23 tests, all pass = claims reproduced), `tester/tests/test_validate_ev.py`, `tester/results/ev014_live.{py,txt}`, `tester/results/ev006_recon.{py,txt}`, `TEST_EXECUTION_RESULTS.md` (appended Phase 4 section).

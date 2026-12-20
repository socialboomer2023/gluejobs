# ROUND 3 — Evaluator final response and disposition (Phase 5)

Read `debate/ROUND2_TESTER.md`. New checks by me this round (scratch scripts, sandbox code unchanged): nginx-in-front test, TS-037 reproduction with UI-style requests, review of `tester/results/exact_rtp.py`, code checks for TS-038..041, bool-amount test (TS-036), last-sweep review of `index.html` checkout/redeem logic and tooling. Not a certification; evidence decides.

## (a) Response to each Round-2 item

| Item | My check | Result |
|---|---|---|
| **TS-003 → MEDIUM (nginx)** | Installed nginx 1.24 (default config, request buffering on) in front of a uvicorn sandbox app. One half-open `POST /api/login` (Content-Length 1000, 5 bytes sent): `/healthz` via nginx **0.021 s**; direct to uvicorn **timeout**. A 3-second byte-trickle via nginx: 0.003 s. | **AGREE MEDIUM** (HIGH if the app port is exposed directly or behind a non-buffering L4 balancer). Not tested: Caddy/ALB/Cloudflare. Fix must not just drop the lock (EV-014/TS-012). |
| **TS-008 → MEDIUM; TS-040** | Reviewer queue (`backoffice.html:173`) shows amount/player/date only; `payments` table has no `hold_reason` column (schema; `payments.py:153-165` computes it but `_insert` doesn't store it). | **AGREE** TS-008 MEDIUM and TS-040 MEDIUM. |
| **TS-005 → MEDIUM; TS-032 INFO** | Consistent with my EV-027 (MEDIUM). | AGREE. |
| **TS-002 exact 1.14988** | Reviewed `exact_rtp.py`: payline cells sit on different reels so line EV is exact over strip marginals; scatter-count distribution via per-reel window convolution; free-spin retrigger DP with cap. Same method gives 0.958/0.958/0.952/0.954/0.966 for five designed-≈96% slots, so it is calibrated. My Monte-Carlo (1.1467, 1.167) and the Tester's brackets it. Caveat: assumes `evaluate`/`line_win` paths used by `ClassicBlitz.play` and no additional bonus mechanics beyond what the script models (I did not independently re-derive free-spin value 1.0539). | **AGREE: ≥1.14 exact-ish; CRITICAL stands.** |
| **TS-037 CRITICAL** | `grep -c client_seed index.html` = **0**; `/api/play` wrapper (`index.html:1308-1314`) adds only `coin`; `PlayIn.client_seed="demo"`. Reproduced: two independent UI-style players (no client_seed), 25 coin-flip rounds each → **identical sequences** (`hthhhhhtthtthththhhhththt`). | **AGREE CRITICAL.** I treat TS-001+TS-037 as **one root cause** (player_id absent from the RNG derivation; global seed; per-player nonce) with two manifestations (attacker-chosen seeds; default shared seed). Count once as CRITICAL for headline purposes, keep both IDs for traceability. |
| **TS-038** | `gold_aml_features.py:47` sums `stake` over all rounds incl. GC; deposits from payments; ratio meaningless for sweeps. | **AGREE LOW–MEDIUM.** |
| **TS-039** | `gold_player_balances.py:16` pivots only `cash`,`pending_withdrawal`; SC/GC kinds excluded from "customer_liability". | **AGREE MEDIUM** (overlaps EV-038 but distinct reporting defect). |
| **TS-041** | `compliance.py:83-89` publishes events before `enroll`; code reading. | **AGREE LOW.** |
| **EV-010 presentation** | Tester accepts dual rating, proposes MEDIUM in the "current state" table and HIGH in "before production". | I accept showing both columns. Difference is only which value is the *headline*; I hold HIGH as the audit's (production-readiness) headline. Presentation only → listed for Tech Lead. |
| **EV-001 class** | Both HIGH; Tester also wants it recorded outside the numeric scale as a "readiness precondition". | No objection to recording both; listed for Tech Lead (presentation). |
| **TS-009 standalone MEDIUM** | `api.py:553-556` finance vs `:539-540` admin. | AGREE. |

## Last sweep — items neither agent covered

* **EV-039 (LOW–MEDIUM): PCI-scope claim contradicts the UI.** `payments.py:3-5` states raw card data never reaches the platform "SAQ-A scope". The checkout (`index.html:3346-3375`) collects the full card number, expiry and CVC in operator-served DOM fields (`ckNum/ckExp/ckCvc`) and maps test PANs to tokens in JS (`TEST_CARDS`, `:3340`). The PAN is not transmitted today (VERIFIED-BY-CODE-READING) but the pattern is non-PSP-hosted fields; wiring a real PSP to this form would place the page in higher PCI scope, and any XSS (EV-033) could read card inputs. Remediation: PSP-hosted fields/iframes; correct the doc claim. Confidence Medium.
* **EV-040 (LOW): `tools/create_staff.py --reset` silently re-activates a disabled staff account** (`UPDATE staff_users SET salt=?, pw_hash=?, active=1`), logs `staff_password_reset` but not the activation or the operator; password resets run with no old-password/second-person control. Code reading. (`tools/create_staff.py` reset branch.)
* **EV-041 (INFO): front-end money logic review.** Beyond pattern search I read the checkout and redeem handlers: amounts sent are cents derived from user input and re-validated server-side (`AmountIn gt=0`, balance/limit checks); no client-trusted balance/price; card "tokens" come from a client lookup table (mock). No client-side money manipulation found. Remaining un-reviewed: animation/game rendering code (not security-relevant).
* **TS-036 verified:** `stake: true` is accepted and coerced to 1 (HTTP 201) — INFO, no impact.
* ETL/config re-sweep: nothing new beyond EV-029/TS-038/TS-039; `.gitignore` excludes `demo-data/`; no secrets in tree; no CI/Docker (EV-028).

## (b) FINAL DISPOSITION TABLE

Legend: AGREED = both sides at the stated severity; "(T: x)" = Tester's differing view where a minor difference remains. Status values: CONFIRMED (reproduced by ≥1 agent), CODE-READING (not executed), COUNSEL (legal question).

### Critical root cause
| ID | Finding | Final severity | Status |
|---|---|---|---|
| TS-001 / TS-037 | Same (client_seed, nonce) ⇒ same outcome across accounts; UI never sends client_seed so all UI players share the "demo" stream | **CRITICAL** (one root cause, two IDs) | CONFIRMED by both; AGREED |
| TS-002 | Fruit Fiesta 100 RTP ≈114.99% (exact), unmonitored, test band 0.7–1.3 | **CRITICAL** | CONFIRMED exact; AGREED |

### Evaluator findings
| ID | Finding | Final severity | Status |
|---|---|---|---|
| EV-001 | Mock PSP/KYC/sanctions/geo; no adapters | HIGH (release blocker; also list as readiness precondition) | CONFIRMED; **presentation: UNRESOLVED – TECH LEAD DECISION REQUIRED** (HIGH vs HIGH+outside-scale) |
| EV-002 | Two-person bypass via unguarded settings | HIGH | CONFIRMED; AGREED (wording: minted, not instantly cashable) |
| EV-003 | Finance SoD / sub-threshold credits | HIGH | CONFIRMED; AGREED |
| EV-004 | Self-exclusion shortenable | HIGH | CONFIRMED; AGREED |
| EV-005 | Payout stuck in `paying`, no recovery | HIGH | CONFIRMED; AGREED |
| EV-006 | Recon misses duplicate payouts | HIGH | CONFIRMED; AGREED |
| EV-007 | No refund/chargeback/webhook/capture | HIGH (prod); MEDIUM for demo | CODE-READING; AGREED |
| EV-008 | Self-declared state; no state geolocation | HIGH (T: MEDIUM–HIGH, disclosed/gated) | CONFIRMED; minor difference, not material |
| EV-009 | No payout destination; UI "verified payout account" | HIGH | CONFIRMED; AGREED |
| EV-010 | Purchase→1× play→cash-out loop | HIGH pre-production / MEDIUM current no-money trial | CONFIRMED; AGREED on dual rating; **headline presentation: UNRESOLVED – TECH LEAD DECISION REQUIRED** (E: HIGH headline; T: MEDIUM current-state table) |
| EV-011 | AML case handling (clear-all, escalated stops blocking) | HIGH | CONFIRMED; AGREED |
| EV-012 | Adjustable/undisclosed RTP + "Provably fair" | MEDIUM (legal part → counsel) | CODE-READING; AGREED |
| EV-013 | Sweepstakes structure items | UNRATED – COUNSEL | COUNSEL; AGREED |
| EV-014 | Non-CAS payout approval; double payout | LOW as deployed / MEDIUM if scaled out; precondition for removing the lock | CONFIRMED service-level (10–15/30; 30/30 two instances), 0/20 & 0/8 via HTTP; AGREED |
| EV-015 | Ledger/audit chain not tamper-proof | MEDIUM | CONFIRMED; AGREED |
| EV-016 | No currency validation in `post` | LOW | CONFIRMED; AGREED |
| EV-017 | Small-stake rounding/RTP, zero-pay "win" | MEDIUM (T: LOW–MEDIUM) | CONFIRMED; minor difference |
| EV-018 | Open rounds never expire; block rotation | MEDIUM | CONFIRMED; AGREED |
| EV-019 | Plaintext RNG seed in DB | MEDIUM | CONFIRMED; AGREED ("design sound" withdrawn) |
| EV-020 | No max-win/bankroll; jackpot not ledgered (max ≈$2.52B) | MEDIUM | CONFIRMED; AGREED |
| EV-021 | Non-atomic compliance side effects | LOW | CODE-READING; AGREED |
| EV-022 | Failed attempts deleted; pending after PSP success | MEDIUM | CONFIRMED; AGREED |
| EV-023 | Idempotency weaknesses | MEDIUM | CONFIRMED; AGREED |
| EV-024 | Rate limiting/XFF/lockout | MEDIUM | CONFIRMED (T reproduced); AGREED |
| EV-025 | Auth/session weaknesses | MEDIUM | CONFIRMED; AGREED |
| EV-026 | Viewer reads PII; PII plaintext | MEDIUM (T: LOW–MEDIUM) | CONFIRMED; minor difference |
| EV-027 | Insecure defaults/destructive tooling | MEDIUM | CONFIRMED; AGREED |
| EV-028 | Deployment/DR/supply chain | MEDIUM (production) | CODE-READING; AGREED |
| EV-029 | ETL circular checks/mixing currencies | MEDIUM | CODE-READING; AGREED |
| EV-030 | Bonus farming / multi-accounting | MEDIUM (measured ≈$1.35/account) | CONFIRMED; AGREED |
| EV-031 | Restricted players can't redeem | MEDIUM (T: LOW–MEDIUM; counsel) | CONFIRMED; minor difference |
| EV-032 | Thin RG tooling | MEDIUM | CODE-READING; AGREED |
| EV-033 | Self-XSS name; no CSP | LOW | CONFIRMED; AGREED |
| EV-034 | Unhandled 500s | LOW | CONFIRMED; AGREED |
| EV-035 | Test-suite gaps (accepts 117% RTP) | MEDIUM | CONFIRMED; AGREED |
| EV-036 | AMOE evidence/control | MEDIUM (counsel significance) | CODE-READING; AGREED |
| EV-037 | Positive controls (monitor RTP claim corrected) | INFO | AGREED |
| EV-038 | No bank/clearing recon; SC liability unrecognised | MEDIUM | CODE-READING; AGREED |
| EV-039 | **NEW** PCI-scope claim vs UI collecting PAN/CVC in operator DOM | LOW–MEDIUM | CODE-READING |
| EV-040 | **NEW** `create_staff --reset` re-activates disabled accounts, no operator/second-person | LOW | CODE-READING |
| EV-041 | **NEW** front-end money logic reviewed; no client manipulation | INFO | CODE-READING |

### Tester findings
| ID | Final severity | Mapping / status |
|---|---|---|
| TS-001 | CRITICAL | root cause with TS-037; AGREED |
| TS-002 | CRITICAL | exact 1.14988; AGREED |
| TS-003 | MEDIUM (HIGH if directly exposed / non-buffering front end) | nginx-default verified by both; AGREED |
| TS-004 | HIGH | = EV-001/EV-007 |
| TS-005 | MEDIUM | = EV-027; AGREED |
| TS-006 | HIGH | = EV-002 |
| TS-007 | HIGH | = EV-003 |
| TS-008 | MEDIUM | AGREED; aggravated by TS-040 |
| TS-009 | MEDIUM standalone (HIGH as part of EV-011) | AGREED |
| TS-010 | HIGH | = EV-005/EV-022 |
| TS-011 | HIGH | = EV-004 |
| TS-012 | MEDIUM (conditional on >1 process) | same root as EV-014; AGREED |
| TS-013 | MEDIUM | = EV-030 |
| TS-014 | UNRATED – COUNSEL | = EV-013 |
| TS-015 | MEDIUM | = EV-018 |
| TS-016 | LOW–MEDIUM | reproduced by both; AGREED |
| TS-017 | MEDIUM | = EV-015 |
| TS-018 | MEDIUM | = EV-023 |
| TS-019 | MEDIUM–LOW | = EV-024 part |
| TS-020 | MEDIUM | = EV-025 |
| TS-021 | LOW–MEDIUM | monitoring blind spots; corrected in EV-037; AGREED |
| TS-022 | HIGH (T: MEDIUM–HIGH) | = EV-008 |
| TS-023 | MEDIUM | = EV-029 |
| TS-024 | MEDIUM (T: LOW–MEDIUM) | = EV-017 |
| TS-025 | LOW | = EV-034 |
| TS-026 | LOW | username enumeration; within EV-025 |
| TS-027 | LOW | = EV-033 |
| TS-028 | LOW | no body-size limit; code reading; AGREED |
| TS-029 | LOW as mock (HIGH if mock reaches prod) | AGREED |
| TS-030 | MEDIUM (T: LOW) | = EV-026; minor difference |
| TS-031 | LOW | AGREED |
| TS-032 | INFO | AGREED |
| TS-033 | MEDIUM | = EV-035 |
| TS-034 | HIGH (prod) | = EV-007 |
| TS-035 | MEDIUM | = EV-020 |
| TS-036 | INFO | verified (bool→1, no impact) |
| TS-037 | CRITICAL | reproduced by both; see root cause above |
| TS-038 | LOW–MEDIUM | AGREED (code read; T executed with Spark) |
| TS-039 | MEDIUM | AGREED; overlaps EV-038 |
| TS-040 | MEDIUM | AGREED |
| TS-041 | LOW | AGREED |

## Summary of what is genuinely unresolved
Nothing about *facts* or *severity of a defect* remains disputed. Left for the Tech Lead (all presentation/degree, flagged **UNRESOLVED – TECH LEAD DECISION REQUIRED**):
1. **EV-010 headline** — HIGH (production-readiness headline, Evaluator) vs MEDIUM in the current-state table with HIGH in before-production table (Tester). Both ratings agreed to exist.
2. **EV-001 classification** — HIGH on the severity scale (both) with Tester additionally wanting a separate "readiness precondition" class outside the scale.
3. One-step degree differences that are not material: EV-008, EV-017, EV-026, EV-031, TS-030.
Other points I did not test: Caddy/ALB behaviour for TS-003, multi-process deployment beyond service-level tests, legal significance of EV-012/013/031/036, ETL at scale.

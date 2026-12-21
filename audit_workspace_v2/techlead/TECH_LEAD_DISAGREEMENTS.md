# TECH LEAD - DISAGREEMENTS, OVERRULINGS AND RESOLUTION OF THE CLERK'S INCONSISTENCIES (round 2)

Decision vocabulary: ACCEPT / REJECT / MODIFY / DOWNGRADE / UPGRADE / REQUEST ADDITIONAL TESTING / UNRESOLVED. 'FM2-xxx' = final id in FINAL_MASTER_FINDINGS.md. Evidence decides; where I executed something myself it is stated.

## 1. The disputed / unresolved items handed to the Tech Lead

| # | Item | Evaluator | Tester | Decision | Rationale |
|---|---|---|---|---|---|
| D1 | **EV2-003 / EV2-004 headline** (HIGH as launch blocker vs MEDIUM as code defect) | Rated HIGH; conceded dual rating (EV2-004) | Dual rating; proposed a separate 'launch blockers' section; Evaluator never replied (no Round 5) | **MODIFY - adopt the Tester's presentation**: these are READINESS GATES (HIGH), reported separately and NOT counted in defect totals; code-defect rating MEDIUM. Same convention as round 1 (FM-010/011/012). | The facts are agreed. A mock PSP/KYC/geo is a statement about scope, not a bug; but a gate can still hide real defects, so each gate lists its code-level gaps (FM2-004: claims and AMOE ignore the request's geolocation). EV2-018 (cash-model controls) is NOT a gate (cash model off by default) and EV2-015 is a pre-production control (FM2-020). |
| D2 | **EV2-029** fairness method string vs grammar | LOW | LOW-MEDIUM | **UPGRADE to MEDIUM (FM2-018)** | The agents agree on facts. The published method is false for ~90% of games and the same grammar ambiguity was exploited (FM2-001), so the assurance is not merely mis-documented but demonstrably unreliable. It falls to LOW once FM2-001 and a tested verifier ship. Consumer-protection implications: counsel. |
| D3 | **TS2-001 label**: HIGH (production readiness) vs MEDIUM (single-process default) | HIGH (after reproducing) | HIGH readiness / MEDIUM default | **ACCEPT HIGH (FM2-002); overrule the 'MEDIUM default' headline** | I reproduced it with two forked processes: cash 30/30 double success, 45 PSP payouts for 30 withdrawals; sweeps (production model) 20/20 double approval, 40 PSP payouts for 20 redemptions with a CLEAN ledger (trial balance 0, chain intact, no negative balance). The single-process default is protected only by an asyncio.Lock; no start-up guard exists; the project's stated target is multi-instance Aurora. A control that exists only as a README sentence is not a control. |
| D4 | **EV2-015** (MEDIUM readiness / LOW defect) | MEDIUM | LOW defect / MEDIUM readiness | **MODIFY: MEDIUM pre-production control (FM2-020), not counted as a code defect** | TL review of backoffice.html found no XSS sink; the gap is MFA/session/CSP hardening, which is a baseline for a back office that releases money. |
| D5 | **TS2-009** severity (Tester conceded LOW-MEDIUM; Evaluator did not see R4) | LOW-MEDIUM | MEDIUM -> LOW-MEDIUM | **MODIFY to MEDIUM (FM2-017)** | Silent, a common operator typo ('production'), disables start-up gates and the sweeps-only switch. Agents' value was an interim band; my rule resolves it to MEDIUM. |
| D6 | **TS2-018** fold into TS2-017 | enabler, fold | fold | **ACCEPT fold** | Injectivity of the message is the root cause; character restriction is a secondary control (fragile while pids are UUIDs). |
| D7 | **EV2-010** production frequency (U) | MEDIUM | MEDIUM; 1%/1%/22% at 2/10/46 plays/s (tiny ledger) | **ACCEPT MEDIUM; frequency closed by my run: 16% false results at ~41 plays/s on an untampered ledger** | Mechanism is deterministic; production rate remains U but the fix is trivial (one read transaction). |
| D8 | **EV2-002** severity | HIGH -> MEDIUM | PARTIALLY CONFIRMED, MEDIUM | **ACCEPT MEDIUM (FM2-015)** | Margin 1-5% only on the two largest packs; blackjack-with-splits U; legal consideration for counsel. Evaluator's initial HIGH was inflated by using combined scenarios. |
| D9 | **EV2-019 / TS2-002** | LOW / AGREE | MEDIUM multi-instance | **MODIFY: merge into FM2-016 MEDIUM; the 'declined rows deleted' half of EV2-019 is stale** | FM-019 added payment_attempts; only 'pending not counted' stands. |
| D10 | **TS2-016 vs EV2-021** | LOW-MEDIUM | LOW -> LOW-MEDIUM | **UPGRADE to MEDIUM (FM2-006)** | Neither agent saw the silent regeneration of ledger.key (TL executed): a missing key silently splits the chain and changes the committed seed hash. |
| D11 | **EV2-001 / TS2-003** | MEDIUM | MEDIUM | **DOWNGRADE to LOW (FM2-021)** but flagged as a regression | No value extraction path (orphans have no credentials; response does not leak the id; coins locked/GC). Damage is data/ledger pollution. I executed it through HTTP (2 orphans from 2 rejected signups). Priority stays high because it is a regression of two fixes and hit by honest typos. |
| D12 | Agents' 'LOW-MEDIUM' band (EV2-012, 018, 021, 030, TS2-009) | | | **Resolved: EV2-012 LOW, EV2-018 LOW, EV2-021 MEDIUM, EV2-030 MEDIUM, TS2-009 MEDIUM** | Rule: MEDIUM when the trigger is likely/deterministic AND it removes a financial/legal/detective control on the production path. |
| D13 | **Concurrency disconnect hypothesis** (lock released on client disconnect) | raised | not reproduced (both) | **UNRESOLVED -> REQUEST ADDITIONAL TESTING** | Tested for one Starlette/anyio/uvicorn version only; other cancellation paths (half-closed body, shutdown mid-request, proxy timeouts) not tested. Not needed for FM2-002 since the multi-process race is independent. |
| D14 | **TS2-015 break-even (~10,166)** | verified only P(Grand) | derived by 1.5M-round MC | **ACCEPT LOW; REQUEST ADDITIONAL TESTING** | One-sided derivation; not re-run by me. |

## 2. Decision on every source finding

| Source id | Decision | Final id / severity | Note |
|---|---|---|---|
| EV2-001 | DOWNGRADE (merge with TS2-003) | FM2-021 LOW | regression |
| EV2-002 | ACCEPT (MEDIUM) | FM2-015 MEDIUM | counsel flag |
| EV2-003 | ACCEPT as READINESS GATE | FM2-003 HIGH-GATE | |
| EV2-004 | ACCEPT as GATE + MEDIUM code defect (claims/AMOE geo) | FM2-004 HIGH-GATE | |
| EV2-005 | ACCEPT + EXTEND (monitor, redemptions) | FM2-009 MEDIUM | |
| EV2-006 | ACCEPT | FM2-011 MEDIUM | executed by me |
| EV2-007 | ACCEPT | FM2-012 MEDIUM | executed by me |
| EV2-008 | ACCEPT | FM2-013 MEDIUM | |
| EV2-009 | ACCEPT, merge, UPGRADE as cluster | FM2-005 MEDIUM | executed |
| EV2-010 | ACCEPT | FM2-007 MEDIUM | executed; regression of FM-017 |
| EV2-011 | ACCEPT (merge TS2-013) | FM2-022 LOW | |
| EV2-012 | DOWNGRADE | FM2-023 LOW | |
| EV2-013 | ACCEPT (absorbs EV2-020) | FM2-024 LOW | |
| EV2-014 | ACCEPT (merge TS2-010) | FM2-014 MEDIUM | |
| EV2-015 | MODIFY | FM2-020 MEDIUM pre-production | |
| EV2-016 | ACCEPT | FM2-025 LOW | |
| EV2-017 | ACCEPT | FM2-026 LOW | |
| EV2-018 | DOWNGRADE | FM2-027 LOW | |
| EV2-019 | MODIFY (half stale) | FM2-016 MEDIUM (cluster) | |
| EV2-020 | n/a (reserved, merged into EV2-013) | FM2-024 | |
| EV2-021 | UPGRADE (merge TS2-016) | FM2-006 MEDIUM | |
| EV2-022 | ACCEPT LOW; concurrency consequence moved | FM2-028 LOW / FM2-002 | |
| EV2-023 | ACCEPT | FM2-034 INFO | |
| EV2-024 | ACCEPT | FM2-029 LOW | Spark path run only via the existing tests |
| EV2-025 | ACCEPT INFO; REQUEST ADDITIONAL TESTING | FM2-035 INFO | |
| EV2-026 | ACCEPT INFO (counsel) | FM2-036 INFO | |
| EV2-027 | ACCEPT; REQUEST ADDITIONAL TESTING | FM2-030 LOW | RTPS wording superseded |
| EV2-028 | **REJECT** (withdrawn by author; RTPS dead data) | FM2-037 | |
| EV2-029 | UPGRADE | FM2-018 MEDIUM | |
| EV2-030 | UPGRADE | FM2-019 MEDIUM | |
| TS2-001 | ACCEPT HIGH; overrule 'MEDIUM default' | FM2-002 HIGH | executed by me |
| TS2-002 | ACCEPT | FM2-016 MEDIUM | executed by me (20/20) |
| TS2-003 | = EV2-001 | FM2-021 | |
| TS2-004 | ACCEPT | FM2-005 MEDIUM | executed |
| TS2-005 | = EV2-008 | FM2-013 | |
| TS2-006 | = EV2-006 | FM2-011 | |
| TS2-007 | = EV2-007 | FM2-012 | |
| TS2-008 | = EV2-005 | FM2-009 | |
| TS2-009 | MODIFY (up) | FM2-017 MEDIUM | |
| TS2-010 | = EV2-014 | FM2-014 | |
| TS2-011 | ACCEPT | FM2-031 LOW | |
| TS2-012 | ACCEPT | FM2-032 LOW | executed by me (client-log) |
| TS2-013 | = EV2-011 | FM2-022 | |
| TS2-014 | ACCEPT | FM2-033 LOW | policy |
| TS2-015 | ACCEPT; REQUEST ADDITIONAL TESTING | FM2-024 LOW | |
| TS2-016 | = EV2-021 (UPGRADE) | FM2-006 | |
| TS2-017 | ACCEPT CRITICAL (scope UPGRADED) | FM2-001 CRITICAL | executed by me (service + HTTP) |
| TS2-018 | ACCEPT fold | FM2-001 | |
| TS2-019 | ACCEPT INFO | FM2-037 | |
| TL2-001 | boost-stream alias (new) | FM2-001 | executed |
| TL2-002 | silent ledger.key regeneration (new) | FM2-006 | executed |
| TL2-003 | resolver reverses on 'no PSP record' (new) | FM2-010 MEDIUM | executed (mock) |
| TL2-004 | approver sees no proposed values (new) | FM2-008 MEDIUM | code-read |
| TL2-005 | monitor blind to stuck purchases/redemptions (new) | FM2-009 | code-read |
| TL2-006 | sweeps double-pay invisible to the ledger (new evidence) | FM2-002 | executed |
| TL2-007 | sweeps limit races (new) | FM2-016 | code-read |
| TL2-008 | limiter key growth; trust_proxy default trap (new) | FM2-028 | code-read |
| TL2-009 | signup orphans are a regression (8 vs 10, regex) (attribution) | FM2-021 | executed |
| TL2-010 | /api/play has no idempotency key (new, known open in AUDIT_FIXES) | FM2-022 | code-read |

## 3. Challenges to the agents (substantive)

**Evaluator.** (1) Missed the only CRITICAL (TS2-017) and wrote 'no way for a client to alter outcomes'; (2) asserted `BEGIN IMMEDIATE` protects concurrency - wrong, it covers only the posting block, not the check-then-act; (3) used 'tests pass' as a fairness argument although 314 tests pass with a CRITICAL present; (4) EV2-002 rated HIGH on a compound scenario; (5) EV2-028 was an unverified claim (grep would have shown dead data); (6) EV2-012/018/021 inflated, EV2-010 and EV2-009 under-rated; (7) gave no Round-5 reply on the open items, so two 'agreed' states rest on one side only. Strength: clean code references (clerk spot-check matched), honest withdrawals, independent reproduction of TS2-001/017.

**Tester.** (1) Found TS2-017 only in Round 2 although it is the largest finding - Phase 1 did not stress the RNG grammar; (2) TS2-002 first claimed 'no busy_timeout' from a test artefact (shared connection) - retracted; (3) TS2-015 break-even initially 9,070, later 10,166 (CI 9,344-10,987) - the number is still one-sided; (4) TS2-009 MEDIUM, then conceded; TS2-001 headline HIGH vs MEDIUM-default hedged; (5) frozen reports carry stale lines/figures and wrong Phase-A line references; (6) coverage gaps listed honestly but material (table-game RTP except baccarat/blackjack, hold&spin/bingo math, ETL beyond common/recon). Strength: strongest executable evidence (two-process races, 12/12 HTTP exploit, 1,500-account simulation).

**Both missed:** silent key regeneration (FM2-006), approval UI hiding values (FM2-008), resolver in-flight hazard (FM2-010), monitor blindness to sweeps stuck items (FM2-009), the sweeps double-pay leaves no ledger trace (FM2-002), the boost-stream alias, and that EV2-001 is a direct regression of two remediations. Neither examined the remediation as a *diff* (what each fix introduced).

## 4. Resolution of the clerk's 12 inconsistencies (CONSOLIDATED_FINDINGS section 7)

1. **Validation counts vs duplicate map.** Resolved: of the 22 frozen Evaluator findings 8 are duplicates of Tester findings (EV2-001, 005, 006, 007, 008, 011, 014, 021), 2 are PARTIALLY CONFIRMED (EV2-002, 004), 12 CONFIRMED (22 = 8+2+12). 'REJECTED 0' is stale: EV2-028 (a later addition) is rejected.
2. **Evaluator frozen report/summary stale** (HIGH 3/MEDIUM 10/LOW 9, 'no CRITICAL', 'tests pass', 'cash model only with CASINO_ENV=dev', '§13'). Resolved: those statements are SUPERSEDED by FINAL_MASTER_FINDINGS; the §13 and §1 statements the Evaluator did not list are wrong too (CRITICAL exists; any env other than exactly 'prod' enables the cash model).
3. **Tester frozen report stale** (TS2-002 wording, TS2-009, TS2-015 figures, TS2-018, TS2-001, 'CRITICAL 0'). Resolved: superseded; final values are those in this record. Coverage-gaps items 2 and 5 are overtaken (baccarat ran; disconnect tested).
4. **Line references.** I checked: Evaluator refs correct; Tester Phase-A refs for platform.py/games.py wrong. FINAL_MASTER_FINDINGS uses verified lines (platform.py:43-61, :115-128, :228, :371; games.py:572-575; payments.py:222-264; sweeps.py:552-600).
5. **EV2-027 vs EV2-028.** Resolved: the EV2-027 sentence that 'the UI advertises specific RTPs' is withdrawn with EV2-028; EV2-027 stands only for the test-coverage point.
6. **Round-3 UNRESOLVED vs Round-4.** Resolved by this document (section 1): TS2-009, TS2-018, EV2-015, EV2-010 frequency, EV2-003/004, EV2-029 are all decided; only D13/D14 remain as REQUEST ADDITIONAL TESTING.
7. **304 vs 314 tests.** Resolved by execution: 266 passed (everything except test_slot_rtp_exact.py, including the 10 tests of test_ui_flow and the Spark tests) + 48 passed (test_slot_rtp_exact.py) = 314. test_ui_flow.py contains exactly 10 tests, which equals the Evaluator's 304 + 10; the 10-test difference is therefore exactly test_ui_flow.py. Whether the Evaluator's 304 included the Spark tests is not stated in its files and I could not determine it (the Evaluator also says Spark was not executed); it does not affect any finding.
8. **Evidence labels.** TS2-012: executed (Tester) and re-executed by me (client-log 500). EV2-002: 'C + simulated'. EV2-016: trigger is the referee's GET /api/me; wording corrected in FM2-025.
9. **'Every paid package credits free SC'.** Wrong for p199 (sc 0); EV2-002's conclusion unaffected (it concerns p4999/p9999).
10. **Tester R2 duplicated TS2-017 block.** Cosmetic; content consistent; no action.
11. **TS2-I01 vs TS2-019.** Unrelated; TS2-I01 (negative-results note) is context, not a finding; TS2-019 = FM2-037 INFO.
12. **Numbers cross-checked.** Agree with the clerk; I additionally re-derived 70/37 = 1.89 SC/account (agents 1.90/2.47 simulated), banker EV 0.9895 (agents 0.9909 +-0.0019) and the 1,906 SC = 53*36-2 figure.

## 5. Not decided / flagged to counsel (no legal conclusions drawn)
Consideration in bundled free SC (FM2-015), state eligibility and blocked list, AMOE rules/address, tax reporting, AML/SAR duties, privacy/retention, responsible-gaming duties (FM2-033), chargeback/consumer obligations (FM2-003), SC as money in reports (FM2-036), and whether the 'provably fair' statements raise a consumer-protection issue (FM2-018). Jurisdiction assumption (inherited from the agents): a US sweepstakes operator; JUR-A/JUR-B are fictional cash jurisdictions. Nothing in this record states that the platform is legally compliant.

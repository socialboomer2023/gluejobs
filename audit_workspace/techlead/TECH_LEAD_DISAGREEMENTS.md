# TECH LEAD - DISAGREEMENTS, UNRESOLVED ITEMS AND OVERRULINGS

Final IDs refer to `FINAL_MASTER_FINDINGS.md` (FM-xxx). Evidence decides; agreement between the agents is NOT evidence (the clerk records 52 of 57 rows "AGREED", yet both agents missed FM-003, FM-042, FM-043, FM-058 and the Evaluator had wrongly certified the RNG design as sound).

## 0. Decision rules I applied (so the outcomes are consistent)
1. **One severity per finding, defined for the question asked: production use with real money / redeemable prizes.** Dual ratings ("HIGH prod / MED demo") are collapsed to the production rating; the demo context is stated in prose. This applies to EV-007, EV-010, EV-014/TS-012, TS-003, TS-029, TS-034.
2. **Severity measures defects; absence of scoped integrations is a gate**, listed separately (G-1 integrations, G-2 payment lifecycle, G-3 location) in the Executive Summary. Gates do not get "fixed" in remediation sequencing, they are prerequisites.
3. **Legal questions are not resolved by me.** Items needing counsel get UNRATED-COUNSEL or a technical severity limited to the engineering element; jurisdiction assumption: US federal/state sweepstakes and gambling law for `US-SWEEPS`; `JUR-A/JUR-B` are fictional.
4. **"Verified" means I executed or read the code myself.** Items I re-executed: FM-001, FM-002 (MC), FM-003, FM-004, FM-005, FM-008, test suite (164 passed). Others rest on code reading plus the agents' evidence, stated per finding.

## 1. The five open items the clerk handed over

| # | Item | Evaluator | Tester | Tech Lead decision | Rationale |
|---|---|---|---|---|---|
| U1 | **EV-001 classification** (FM-010) | HIGH; no objection to an extra list | HIGH + separate "readiness precondition" list | **MODIFY: severity HIGH + GATE presentation (Tester's presentation, Evaluator's severity).** Original CRITICAL (Evaluator) is REJECTED. | A documented, banner-disclosed mock is scope, not a defect; but nobody can run real money on it, so it must appear as a blocking gate rather than compete with defects for fixing order. The Evaluator's "no objection" concession is accepted; the Tester's demand is reasonable and costs nothing. |
| U2 | **EV-031** (FM-037) | MEDIUM | LOW-MED | **ACCEPT MEDIUM (Evaluator).** | Suspended and region-blocked players have no route to their SC at all and operators have no close-and-refund tool; the "self-excluded" example the Tester weighed is escapable via FM-008, which understates the issue. The legal policy (must restricted players be paid?) goes to counsel; the engineering gap (no workflow) is real. |
| U3 | **EV-039** (FM-049) | LOW-MED | LOW (bundle with EV-007) | **ACCEPT LOW (Tester).** | Mock-stage artefact whose fix (PSP-hosted fields) is already forced by G-1/G-2. I reject LOW-MED because a docstring-vs-mock mismatch cannot outrank real exploitable items; but I record that DOM-hosted PAN fields + FM-003 would be unacceptable in production. |
| U4 | **TS-021** (FM-028) | LOW-MED (R3 table) | MEDIUM | **ACCEPT MEDIUM (Tester).** | Concrete evidence of impact: the monitor covers 6 of ~73 games so FM-002 (115% RTP) and FM-005 (SC minting) would be invisible. The Evaluator's "AGREED" in R3 was a table-keeping artefact (clerk item 4). |
| U5 | **TS-042** (merged into FM-050) | no response | LOW | **ACCEPT LOW; treat the missing Evaluator response as accepted on code evidence.** | I read tools/create_staff.py:62-64: UPDATE with no rowcount check, then audit "staff_password_reset" and print success - confirmed. |

## 2. Other disputes / dual ratings

| Item | Positions | Decision | Reason |
|---|---|---|---|
| **EV-010** headline vs trial (FM-014) | E: HIGH prod / MED trial; T conceded HIGH headline | **HIGH (single rating)** | Rule 1. Agrees with both agents' final headline; I additionally found the package economics (FM-042) that make the loop profitable to the player at ordinary RTP, which neither agent costed. |
| **EV-014 / TS-012** (FM-015) | both: LOW as deployed / MED if scaled | **MODIFY -> MEDIUM** | Code names Aurora/multi-instance as the target; the lock is itself the cause of FM-004 and invites removal; failure mode = duplicate cash payout. Overrules both agents' "LOW as deployed" because the compensating control is fragile by their own evidence. |
| **TS-003** (FM-004) | both MED (HIGH if exposed directly / non-buffering LB); T orig. HIGH | **UPGRADE -> HIGH** | I re-ran on direct uvicorn: one half-open POST froze /healthz. The README recommends Caddy/Cloudflare; only nginx was tested. Request additional testing (Caddy/ALB/Cloudflare) - severity falls to MEDIUM only if a body-buffering proxy is demonstrated in the target topology. |
| **TS-033/034/035** (FM-027, FM-011, FM-022) | frozen INFO; R3 table MED / HIGH(prod) / MED; no explicit Tester re-rating | **Use MEDIUM / HIGH / MEDIUM** | Decided on merits: green suite hid 117% RTP (033); no refund/chargeback/webhook path is HIGH for real money (034); unfunded jackpot/no max win is MEDIUM (035). The silence of the Tester is not a concession; the frozen INFO ratings are overruled. |
| **EV-006** (FM-016) | E HIGH | **DOWNGRADE -> MEDIUM** | Detective control with a real logic gap, but circular (settlement file is generated from the platform's own mock ledger) and batch-only; HIGH overstates present exposure vs FM-009/011. Must still be fixed before go-live. |
| **EV-012** (FM-024) | orig. HIGH -> MED agreed | **ACCEPT MEDIUM** | Staff-set RTP is two-person approved and audited; the weakness is disclosure/"provably fair" marketing (counsel) and FM-001, which I rate separately. |
| **EV-013 / TS-014** (FM-044) | UNRATED-COUNSEL both | **ACCEPT** | Legal. The financial facet (SC > price) is split out as FM-042 so counsel cannot absorb it. |
| **TS-038** (FM-030) | LOW-MED both | **UPGRADE -> MEDIUM** | In sweeps mode stakes are GC-dominated, making the only automated AML feature meaningless. |
| **TS-016** (FM-051) | LOW-MED both | **DOWNGRADE -> LOW** | Requires an approved admin misconfiguration; recoverable class (as FM-009). |
| **TS-029** | LOW mock / HIGH if mock reaches prod | **MERGED into FM-010 (gate)** | Dual rating collapses; it is the same absence. |
| **EV-021 / TS-041** | LOW | **ACCEPT LOW** | Ledger uses a transactional outbox; only compliance side effects are outside it. |
| **EV-033 / TS-027** (FM-047) | LOW | **MODIFY wording** | Correct only for the player-side self-XSS; the staff-side injection is FM-003 (HIGH). |
| **TS-030 / EV-026** (FM-033) | conceded MED | **ACCEPT MEDIUM** | Reproduced; "code-reading only" label in clerk item 5 is obsolete. |

## 3. Clerk's inconsistency list - resolutions
1. **44 vs 47 exact-RTP games:** I counted 47 numeric rows in `tester/results/exact_rtp_all.txt` (46 + fruit-fiesta-100; one >100%). The file governs; the R4 text "44" is wrong. No effect on conclusions.
2. **Frozen reports carry pre-debate severities:** both frozen reports are superseded by FINAL_MASTER_FINDINGS.md; `AUDIT_STATE.md` is not authoritative for severities.
3. **TS-033/034/035:** see table above (MEDIUM/HIGH/MEDIUM).
4. **TS-021:** MEDIUM.
5. **TS-030:** reproduced (val::test_ev026); treat as EXEC.
6. **TS-036 wording:** both `stake: true` and `amount: true` coerce (pydantic lax int); INFO unchanged.
7. **EV-016 cross-ref to TS-018:** mis-reference; EV-016 stands alone as FM-045 (currency validation) and TS-018 belongs to FM-018.
8. **Evaluator scratch scripts r1/r2/r3 and the nginx run are not in the workspace:** this is an evidence-quality failure of the Evaluator. I did not rely on them: the claims they supported (TS-001 reproduction, TS-003 live freeze, TS-016) were re-executed by me or have Tester artefacts. Anything resting only on those scripts is flagged "UNVERIFIED (E prose)" - there is none left in FM-001..058.
9. **TS-003 timings 0.021 s vs 0.004 s:** immaterial (both far below the direct-exposure timeout).

## 4. Where I overrule or call out the Evaluator
- **EV-001 originally CRITICAL** - overruled (HIGH + gate). Rating a disclosed mock as CRITICAL dilutes the CRITICAL class.
- **EV-019/EV-012 "design is sound" on the RNG** - was wrong; FM-001 is a CRITICAL the Evaluator not only missed but affirmatively cleared. The withdrawal in R1/R3 is noted; it shows the RNG construction was not cross-account tested.
- **EV-006 HIGH** - downgraded. **EV-014 (LOW as deployed)** - raised. EV-020 contained a unit error, corrected in debate (credit to the debate process).
- **Missed by the Evaluator:** TS-002 (115% RTP), TS-003, TS-008, TS-016, TS-021 and, together with the Tester, FM-003/042/043/058.
- **Evidence hygiene:** unpreserved scripts, a pre-debate frozen report with stale severities. The Evaluator's executive summary should not be circulated without the severity table above.
- Credit: EV-002, EV-004, EV-011 and the sweeps-model analysis (EV-008/009/010/013/036) are strong and were confirmed by my own reading.

## 5. Where I overrule or call out the Tester
- **Validation report recorded 0 REJECTED among 38 Evaluator findings.** A validator that never rejects or downgrades (only 7 "partially confirmed", none re-rated by the validator itself) is anchoring; severity corrections came out of debate pressure, not validation. My own review changed the agents' consensus severity on 5 items (EV-006 down; EV-014/TS-012, TS-003, TS-038 up; TS-016 down) and added 4 findings, so the "nothing wrong, nothing missing" image of the validation is not supported. (I also found no outright false EV finding: the zero-rejection result is accurate on facts, weak on calibration.)
- **TS-003 tested nginx only** while the README recommends Caddy/Cloudflare; the MEDIUM rating was therefore under-evidenced. Overruled to HIGH pending proxies.
- **TS-002 scope:** exact enumeration only for engine games (47); statements like "RTP verified" must not be generalised. Bespoke slot engines and table games remain UNVERIFIED (MC +/-3-11%). I add that blackjack/video-poker optimal-play RTP was not exact-verified by anyone.
- **TS-005 original HIGH** was correctly conceded to MEDIUM.
- **Frozen INFO ratings for TS-033/034/035** were wrong for a real-money question and the Tester never re-rated them explicitly.
- **Missed by the Tester (despite 70+ security tests):** FM-003 stored XSS into the back office - their XSS test covered only the player UI name; also FM-043, FM-042, FM-058. The back-office HTML was reviewed for `esc()` presence but not for the entity-decoding trap in `onclick` interpolations.
- Credit: TS-001/037, TS-002, TS-003, TS-006, TS-009 are excellent, well-evidenced findings; the exact enumeration method is sound (I reviewed it).

## 6. Additional testing requested (not performed by anyone)
- Caddy / AWS ALB / Cloudflare behaviour for FM-004; real proxy XFF behaviour for FM-031.
- Multi-process (uvicorn workers), kill -9 mid-payout, WAL/BEGIN IMMEDIATE timeouts for FM-009/FM-015.
- Exact RTP for bespoke slot engines, blackjack variants, video poker, baccarat, roulette multi-bet; statistical RNG battery (NIST/Dieharder/TestU01) and lab certification.
- Browser-level DAST of both HTML files (only my targeted CDP test of the back-office onclick path exists).
- ETL at scale / schema drift; backup/restore.

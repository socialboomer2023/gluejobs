# FINAL EXECUTIVE SUMMARY - Tech Lead, second-round audit (WINDFALL)

## Production-readiness decision
**NOT READY FOR PRODUCTION** (real-money or real-prize operation).
Reasons, in order: (1) one CRITICAL defect that lets any player create redeemable value deterministically (FM2-001); (2) one HIGH defect that silently double-pays when more than one process runs (FM2-002); (3) every real-money integration is a mock by design - PSP, identity, sanctions, geolocation, chargebacks/webhooks (readiness gates FM2-003/004); (4) legal structure of the sweepstakes model is unassessed and for qualified counsel.
For a **closed, no-money trial** the position is *READY ONLY AFTER CRITICAL FIXES*: fix FM2-001, rotate the seed, add the single-writer guard, fix the environment allow-list and the missing-key refusal (roadmap 'Immediate'). The start-up gate already forces the operator to acknowledge the mocks.

## Where the platform stands
- Round 1 produced 58 findings. After remediation: **18 fixed, 22 partially fixed, 16 not fixed, 2 observations** (REMEDIATION_VERIFICATION.md). Of the 16 not fixed, 14 were left by recorded decision or need an external integration; FM-013 (payout destination binding) and FM-014 (purchase-to-cash-out velocity hold) are open with no recorded decision.
- Round 2 (two independent agents + clerk + Tech Lead re-verification) yields **37 final findings: 1 CRITICAL, 1 HIGH, 16 MEDIUM, 13 LOW, 4 INFORMATIONAL, plus 2 READINESS GATES** (HIGH).
- The remediation introduced new problems: false CRITICAL ledger alarms (FM2-007), orphan signups (FM2-021), silent key regeneration (FM2-006), a resolver that can pay twice (FM2-010) and a maker-checker screen that hides the values being approved (FM2-008).

## Risk ratings (as of this snapshot)
| Area | Rating | Basis |
|---|---|---|
| Technical | MEDIUM | Sound layered design; single-writer assumption unguarded (FM2-002); verification and monitoring gaps |
| Financial | HIGH (CRITICAL until FM2-001 is fixed) | Deterministic value creation (FM2-001), duplicate PSP payouts across processes (FM2-002), package margin and farming (FM2-014/015) |
| Security | MEDIUM | No XSS/injection found; no MFA, fail-open env flag, blind approvals, in-process limiters |
| Legal / regulatory | HIGH - UNASSESSED | Identity/geo/chargeback absent; sweepstakes structure, AMOE, tax, AML, privacy, RG for counsel. No legal conclusion is drawn; the platform must not be described as compliant |
| Ledger integrity | MEDIUM | Strong design; hv=0 downgrade, cache/empty-account blind spots, key lifecycle, false alarms |
| Gaming integrity | CRITICAL until FM2-001 is fixed, then MEDIUM | Predictable outcomes; published fairness method false for most games; no certification |

## Sweepstakes vs cash gaming
- **Sweepstakes (US-SWEEPS, the production default `sweeps_only`)**: the code-level controls are largely in place (ring-fenced pending SC, locked bonus, 1x play-through, daily/weekly redemption limits, manual review, AML holds, two-person settings). Blocking defects: FM2-001, FM2-002 (executed on the redemption path with a clean ledger), FM2-011/012 (SoD and AML gaps on prizes), FM2-014/019 (no identity de-dup, no per-player detection), FM2-009 (stranded purchases), plus all gates and the counsel items (consideration, state list, AMOE rules, tax).
- **Cash gaming (JUR-A/JUR-B, fictional)**: not a production candidate. Controls are thin (auto-pay when no hold, no destination binding, lifetime wagering test), there is no licence, PSP or KYC. It is disabled by default in prod but reachable by a mistyped `CASINO_ENV` (FM2-017). Treat as out of scope until a licensed-cash programme exists.

## Critical and high final findings
- **FM2-001 CRITICAL** - RNG message grammars overlap: a player pre-computes a later round and bets the maximum (executed through the HTTP API: free account -> 70.00 SC redeemable).
- **FM2-002 HIGH** - No compare-and-set on payout/redemption approval: duplicate PSP payouts with two processes (executed: 45 payouts for 30 withdrawals; 40 for 20 redemptions with a clean ledger).
- **FM2-003 HIGH (gate)** - No chargeback/refund/webhook handling.
- **FM2-004 HIGH (gate)** - Identity, age, state and location are self-declared/mock; claims and AMOE ignore request geolocation.

## Key overrulings
1. Evaluator's claim that no client can alter outcomes: wrong (FM2-001). 'Tests pass' is not evidence of fairness (314 pass with the CRITICAL present).
2. Tester's 'MEDIUM in the default single-process setup' for TS2-001: overruled to HIGH.
3. EV2-003/EV2-004: presented as readiness gates, not counted as defects (adopting the Tester's proposal).
4. EV2-029 upgraded to MEDIUM; EV2-021 upgraded to MEDIUM (silent key regeneration, found by the Tech Lead); EV2-030 and TS2-009 resolved up to MEDIUM; EV2-001/TS2-003 downgraded to LOW (regression, no value path); EV2-012/018 downgraded to LOW; EV2-028 rejected; EV2-019 half stale.
5. FM-001 is PARTIALLY FIXED, not fixed: the RNG fix did not make the construction sound.

## What is genuinely strong
Integer double-entry ledger with DB-level append-only triggers, keyed chain and signed heads; atomic units of work with an event outbox; ring-fenced pending funds; deterministic idempotency; maker-checker with funder-cannot-release; AML cases only an admin can close; fail-closed start-up for mocks; hardened request handling; exact-RTP tests for 47 slots; a candid fix log that lists what was not done.

## Verification summary
Executed by the Tech Lead: RNG collision (pure + service + HTTP), ledger downgrade/cache/key-loss, two-process races for cash withdrawals, sweeps redemptions and deposit limits, SoD/AML gaps, stuck-resolver hazard, orphan signup, false chain alarms, half-open POST, 500 on client-log, full existing suite (266 + 48 = 314 passed). Code-read only: sweeps limit races, approval screen, monitor coverage, limiter growth. Unverified: multi-block previews, progressive break-even, disconnect hypothesis, index.html in full, real PSP semantics, legal questions.

## Limitations
Single Tech Lead pass; legal items are issue-spotting; mock integrations only; full list in TECH_LEAD_FINAL_REVIEW.md section 6.

## Files
`/home/user/gluejobs/audit_workspace_v2/techlead/`: TECH_LEAD_FINAL_REVIEW.md, TECH_LEAD_DISAGREEMENTS.md, FINAL_MASTER_FINDINGS.md, REMEDIATION_VERIFICATION.md, FINAL_EXECUTIVE_SUMMARY.md, FINAL_REMEDIATION_ROADMAP.md; evidence scripts in `sandbox/`.

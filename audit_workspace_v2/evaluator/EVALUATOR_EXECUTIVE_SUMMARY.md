# EVALUATOR v2 — Executive Summary (not legal advice; single-reviewer, unverified by a second party)

Scope: WINDFALL snapshot `audit_workspace_v2/src_fixed/casino-demo`. Existing tests: 304 passed (test_ui_flow not run).
Counts (22 findings; EV2-020 id intentionally merged into EV2-013): CRITICAL 0 · HIGH 3 (002, 003, 004) · MEDIUM 10 (001, 005, 006, 007, 008, 012, 014, 015, 018, 021) · LOW 9 (009, 010, 011, 013, 016, 017, 019, 022, 023) · INFO 0.

Top findings
1. EV2-002 (HIGH) Paid packages bundle redeemable SC at ≥1 SC/$ with a 1x playthrough → arithmetic positive expectation on large packages, fraud cash-out channel, and legal consideration question.
2. EV2-003 (HIGH) No chargeback/refund/clawback or PSP webhook handling at all.
3. EV2-004 (HIGH) Age, identity, state and geolocation are self-declared/mock; blocked-state control bypassable.
4. EV2-001 (MEDIUM, executed) Signup commits player + 150,000 GC/2 SC bonus before credentials validate → orphan accounts.
5. EV2-006/007/008/012 Back-office control gaps: AMOE approvals outside segregation of duties; redemption AML escalation inconsistent; unkeyed audit chain (tamper-and-recompute executed); credit-only admin tooling.
6. EV2-021 Ledger key doubles as seed root and sits beside the DB → predictable outcomes for a key holder.

Ledger core is sound by design (double-entry, idempotency, append-only triggers, keyed chain); no way to create/destroy value through the API was found. Platform is explicitly mock-integrated (PSP/KYC/geo) and not production-ready for real money.
Report: `/home/user/gluejobs/audit_workspace_v2/evaluator/AUDIT_REPORT_EVALUATOR.md`. Limitations: see §17 of the report.

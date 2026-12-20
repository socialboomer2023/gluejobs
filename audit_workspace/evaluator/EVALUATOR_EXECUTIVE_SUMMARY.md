# Evaluator Executive Summary — WINDFALL Casino/Sweepstakes Platform

**Scope:** `/home/user/gluejobs/audit_workspace/src_original/casino-demo` (read-only). **Full report:** `/home/user/gluejobs/audit_workspace/evaluator/AUDIT_REPORT_EVALUATOR.md`.
**Status:** Evaluator's own findings only; **not independently verified or certified**. Labels: VERIFIED-BY-EXECUTION / VERIFIED-BY-CODE-READING / UNVERIFIED.

## Bottom line
A thoughtfully built **demo/closed-trial prototype** with a solid ledger core, but **not production-ready for real money**. Real PSP, KYC/age, sanctions and geolocation do not exist (disclosed mocks), and beyond that I found concrete control defects in payouts, reconciliation, AML case handling, admin dual-control and responsible gaming. Nothing here should be read as a legal conclusion; legal items are flagged for counsel.

## Counts (38 findings)
CRITICAL 1 · HIGH 12 · MEDIUM 21 · LOW 3 · INFO 1

## Top findings (all reproduced unless noted)
1. **EV-001 CRITICAL (disclosed blocker):** PSP/KYC/sanctions/geo are mocks; production wiring is `MockPSP` unconditionally; same name+DOB registers twice; any `tok_*` pays.
2. **EV-002 HIGH:** One admin bypasses the two-person rule by editing unguarded settings (`wheel`, `tasks`, `streak`, `amoe`) — a player then claimed **1.5 million redeemable SC** instantly; trial balance stayed 0; audit log records no values.
3. **EV-004 HIGH:** A self-excluded player can shorten their exclusion from 10 years to 1 day by calling the endpoint again.
4. **EV-005 HIGH:** A PSP error during payout leaves the withdrawal in `paying` forever; funds stuck in `pending_withdrawal`; no recovery path (cash reproduced; sweeps same pattern).
5. **EV-006 HIGH:** PSP reconciliation does **not** detect a duplicated payout (0 breaks reproduced); recon is warning-only and manual. Combined with **EV-014** (double-payout race when not serialised: 15/30 trials) this is a real double-pay exposure.
6. **EV-010 HIGH:** Buy $49.99 package → wager 51 SC once (11 rounds) → redeem and get paid, with no AML case, no payout destination, no hold — a card-to-cash conversion path. **EV-009:** UI promises a "verified payout account" that does not exist.
7. **EV-011 HIGH:** Approving one withdrawal clears *all* AML cases; rejecting turns a case "escalated", which stops blocking later withdrawals.
8. **EV-003 HIGH:** Finance can credit SC in unlimited sub-threshold chunks and approve its own payout (reproduced).
9. **EV-007 HIGH:** No refund/chargeback/webhook/capture lifecycle at all.
10. **EV-008 / EV-012 / EV-013 HIGH:** state is self-declared; RTP is operator-adjustable (75–96 %), hidden from players under a "Provably fair" banner; sweepstakes structure items (SC scaling with price, AMOE evidence, age/state lists) need counsel.

## Ledger/financial integrity in one paragraph
Strengths: integer minor units, double-entry with zero-sum check, idempotent keys, atomic bet+win+round+outbox, cached balance with drift monitoring, hash chain. Weaknesses: immutability is app-level only and recomputable (demonstrated), no account-vs-transaction currency check (demonstrated), no max-win/bankroll controls or ledgered jackpot pool, no bank/clearing/safeguarding reconciliation, SC liability not booked. Small-stake rounding drops RTP well below stated (coin-flip 50 % at 0.01).

## Sweepstakes vs cash gaming
* **Sweepstakes (GC/SC):** functional and well-modelled in the ledger; blocked by EV-002/003/008/009/010/013/030/036. Trial only.
* **Cash:** fictional jurisdictions only, no real licence rules; payout/AML/RG defects (EV-004/005/011/032) apply; evaluable only as a prototype.

## What I could not verify
Slot/blitz/bingo/hold-and-spin RTP and caps (relied on repo tests, which pass: 164 + 13 e2e + 286 audit checks); front-end logic beyond pattern review; multi-process deployment; any real vendor behaviour; the external state-law list. See limitations in the full report.

## Readiness view (Evaluator's opinion, not a certification)
**NOT READY FOR PRODUCTION** (real money or real prize payouts). Closed no-money trial is consistent with the platform's own documentation. Immediate: fix EV-002, EV-004, EV-005, EV-006, EV-011; before production: real integrations (EV-001/007/008/009), AML/payout controls (EV-010), game-integrity disclosures (EV-012), DR/infra (EV-028), counsel review (EV-013).

## Deliverables
* `/home/user/gluejobs/audit_workspace/evaluator/AUDIT_REPORT_EVALUATOR.md`
* `/home/user/gluejobs/audit_workspace/evaluator/EVALUATOR_EXECUTIVE_SUMMARY.md`

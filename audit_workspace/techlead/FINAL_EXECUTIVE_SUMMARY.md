# FINAL EXECUTIVE SUMMARY - Tech Lead

**Product:** WINDFALL casino/sweepstakes demo (FastAPI, SQLite double-entry ledger, PySpark ETL, HTML UI). Self-described demo/trial with mocked PSP, KYC, sanctions and geolocation.
**Question:** production readiness with real money / redeemable prizes.

## Readiness decision
# NOT READY FOR PRODUCTION
Not "ready only after critical fixes": besides two CRITICAL and twelve HIGH findings, three scope gates (real PSP/KYC/geo integrations, payment lifecycle, location control) are absent by design and cannot be "fixed" in the existing code. The platform is an honest, well-structured trial; it must not take real money or issue redeemable prizes in its current state. This is a technical opinion; it is **not** a legal compliance assessment and I do not declare the platform legally compliant.

## Risk ratings
| Dimension | Rating | Why (key IDs) |
|---|---|---|
| Technical | **HIGH risk** | Sound core, fragile edges: global-lock availability flaw (FM-004), stuck payment states (FM-009), single-writer SQLite, no CI/DR (FM-035). |
| Financial | **CRITICAL** | Predictable outcomes across accounts (FM-001), a 115% RTP game (FM-002), SC minting by one admin (FM-005), SoD gaps (FM-006), package SC > price (FM-042), no chargeback/refund handling (FM-011). Exposure is bounded only by redemption caps and by how few accounts an attacker creates - and account creation is unconstrained (FM-036). |
| Security | **HIGH risk** | Stored XSS into the back office (FM-003), unauthenticated total-freeze (FM-004), no MFA, in-memory/spoofable rate limits (FM-031, FM-032), no password lifecycle (FM-043). Good basics: hashed sessions, role checks, IDOR guards. |
| Legal / regulatory | **UNASSESSED - HIGH exposure indicators** (for counsel) | Self-exclusion voidable (FM-008), AML hold logic (FM-007), self-declared state/location (FM-012), sweepstakes structure and AMOE (FM-044, FM-039), RTP disclosure vs "provably fair" (FM-024), restricted-player payouts (FM-037). Jurisdiction assumption: US state-by-state; counsel must confirm everything here. |
| Ledger integrity | **MODERATE risk** (best-rated area) | Double-entry, atomic, outbox, drift alarms hold; I verified balances/chains stay valid even while exploits drain value. Weaknesses are around the ledger: unkeyed chain and unprotected metadata (FM-017), no reconciliation to a real PSP/bank (FM-016, FM-020), idempotency not payload-bound (FM-018). |
| Game integrity | **CRITICAL** | FM-001, FM-002, plus unfunded jackpot and no max-win (FM-022), plaintext seed (FM-023), unmonitored RTP (FM-028), table games/bespoke engines unverified. |

## Sweepstakes (GC/SC) vs cash gaming
| Model | Status | Notes |
|---|---|---|
| **Sweepstakes (GC/SC, US-SWEEPS)** - the productised model (prod forces `sweeps_only`) | **NOT READY** | Carries all CRITICAL/HIGH items; additionally FM-042, FM-044 (counsel), FM-039, FM-037, FM-036, FM-014. SC separation from GC and the locked-bonus bucket work as designed; the legal characterisation is for counsel. |
| **Cash gaming (USD deposits/withdrawals, JUR-A/B)** - legacy model, disabled by default in prod | **NOT READY - and less hardened/tested** | Same engine/RNG defects (FM-001/002) plus FM-007, FM-009, FM-011, FM-015, FM-040, FM-041; only fictional jurisdictions are configured; no real licence logic. Do not enable. |

## Critical and high findings
CRITICAL: **FM-001** Identical outcomes across accounts (RNG) - **FM-002** Fruit Fiesta 100 RTP ~115%.
HIGH: **FM-003** stored XSS into back office - **FM-004** unauthenticated global-lock freeze - **FM-005** SC minting via unguarded settings - **FM-006** finance SoD gap - **FM-007** AML hold control defeated - **FM-008** self-exclusion voidable - **FM-009** stuck payouts, no recovery - **FM-010** mock integrations (GATE G-1) - **FM-011** no refund/chargeback/webhook (GATE G-2) - **FM-012** self-declared state/geo (GATE G-3) - **FM-013** payout without destination binding - **FM-014** purchase-play-redeem loop without AML/velocity controls.

## Key overrulings (detail in TECH_LEAD_DISAGREEMENTS.md)
- EV-001 CRITICAL -> HIGH **and** a readiness gate (Tester's presentation upheld).
- TS-003 MEDIUM -> HIGH (reproduced on direct uvicorn; Caddy/ALB/Cloudflare untested).
- EV-014/TS-012 "LOW as deployed" -> MEDIUM; EV-006 HIGH -> MEDIUM; TS-038 -> MEDIUM; TS-016 -> LOW.
- EV-031 MEDIUM (Evaluator) and TS-021 MEDIUM (Tester) upheld; EV-039 LOW (Tester).
- Frozen INFO ratings for TS-033/034/035 overruled (MEDIUM/HIGH/MEDIUM).
- Dual ratings collapsed to the production rating. Evaluator's "RNG design is sound" statement declared wrong.
- Four findings neither agent found: stored XSS into staff (FM-003), package economics (FM-042), no password lifecycle (FM-043), no play/financial velocity limits (FM-058).

## Verified strong
Ledger core, atomic round settlement, outbox, drift/chain/stuck-payment monitoring, session separation and hashing, role enforcement, fail-closed prod startup, honest trial banners, large reproducible test suite (164 pass - though it passes while the CRITICAL defects exist, FM-027).

## Gating conditions before any production re-assessment
G-1 production PSP/KYC/sanctions/geolocation with certified RNG and lab-tested maths; G-2 payment lifecycle (webhooks, refunds, chargebacks, reconciliation); G-3 state-level location; plus closure of all CRITICAL and HIGH findings, written counsel advice, and an independent re-test.

## Limitations
Legal questions unresolved by design; RTP not cleared for bespoke engines/table games; no multi-process, proxy (other than nginx), load, DR or real-vendor testing; see TECH_LEAD_FINAL_REVIEW.md section 7.

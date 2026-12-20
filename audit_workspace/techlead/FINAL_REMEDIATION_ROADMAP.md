# FINAL REMEDIATION ROADMAP (documented proposals only - no source was changed)

Order follows the priority list: security exposure > financial manipulation > ledger integrity > legal exposure > game integrity > accounts/data > operations > performance > architecture > cosmetic. IDs refer to FINAL_MASTER_FINDINGS.md. Every item needs the "testing required" listed there, and an independent re-test before go-live.

## A. IMMEDIATE (before any further trial exposure beyond trusted testers; days)
Containment measures that use existing product capability or take hours:
1. **FM-002** Set the operator RTP so Fruit Fiesta 100 (and all adjustable games) are below 100% - or remove `fruit-fiesta-100` from `allowed_games` for US-SWEEPS - until the scale constant is recalibrated by exact enumeration. Correct the README claim.
2. **FM-001** Take SC play off cash-equivalent redemption (or disable redemption) until per-player entropy is implemented; rotate the server seed after the fix. Proposed change: derive round entropy from server seed + player id + server-generated round id + client seed + nonce.
3. **FM-003** Proposed change: replace inline `onclick` string interpolation in `backoffice.html` with `data-*` + event listeners; restrict usernames to a safe charset; deploy a strict CSP. Interim: staff must not open profiles of unknown usernames, or disable the Credit button.
4. **FM-005** Add `wheel`, `streak`, `tasks`, `amoe` (and `age_min`) to the two-person list; hard caps on issued SC/GC per claim.
5. **FM-004** Run only behind a proxy verified to buffer request bodies; add server read timeouts; exempt `/healthz` from the global lock.
6. **FM-008** Make self-exclusion extend-only.
7. **FM-007** Stop closing all cases on any approval; require admin for AML release.

## B. BEFORE PRODUCTION (gates + all remaining HIGH + selected MEDIUM; weeks to months)
1. **Gates G-1..G-3 (FM-010, 011, 012, 013):** PSP adapter with signed webhooks, refunds, chargebacks, clawbacks, hosted card fields; KYC/ID + sanctions/PEP with ongoing screening; state-level geolocation; verified payout instrument per player; remove the "allow mock" path in prod.
2. **FM-009, FM-015, FM-019, FM-040:** explicit payment state machine, resolver tooling, conditional (CAS) transitions, persisted declines, eligibility re-check on approval.
3. **FM-006, FM-014, FM-036, FM-042:** maker-checker on all value creation, per-staff/day caps; velocity/structuring rules; identity uniqueness; re-price packages and cap SC per package/redemption versus purchase value.
4. **FM-016, FM-020, FM-021, FM-029, FM-030:** reconciliation against real PSP/bank files with duplicate detection and hard-fail; liability model incl. SC; per-currency ETL.
5. **FM-017, FM-018:** HMAC-keyed, externally anchored hash chain covering all transaction fields; append-only storage controls; request-fingerprint idempotency; round<->ledger reconciliation.
6. **FM-022, FM-023, FM-024, FM-025, FM-026, FM-028, FM-027:** funded jackpot liability accounts and max-win caps; seed in KMS/HSM; RTP disclosure/certification; round expiry; full-catalogue exact-RTP CI gates and monitor coverage; concurrency/cross-account tests.
7. **FM-031, FM-032, FM-043, FM-033, FM-034:** shared-store rate limiting with correct proxy-hop parsing; staff/payout MFA; account lifecycle (change/reset/recovery/session revocation); PII least-privilege; secure defaults.
8. **Counsel items:** FM-044, FM-037, FM-038, FM-039, FM-024, FM-049 - obtain written advice per state; implement the resulting policy.
9. **Independent verification:** accredited RNG/game-maths certification; independent penetration test; re-test of every CRITICAL/HIGH.

## C. SHORT-TERM (first release cycle after go-live conditions are met)
FM-035 (managed database, migrations, CI/SCA/SAST, pinned lockfile, backup/restore drills); FM-045, FM-046, FM-041, FM-047, FM-048, FM-050, FM-052, FM-053, FM-058 (currency validation, outbox for compliance events, hold-reason persistence, input bounds, velocity limits); FM-051, FM-055.

## D. LONG-TERM
Move off single-writer SQLite and the global lock to a transactional RDBMS with row-level concurrency; event-sourced ledger exports and WORM storage; real-time anomaly and RG intervention platform; formal model risk process for game maths; periodic external audit.

## Sequencing notes
- Do not remove the global lock (FM-004) before CAS transitions exist (FM-015): doing so converts a MEDIUM into a HIGH duplicate-payout defect.
- After FM-001 is fixed, rotate seeds and re-run the cross-account test as an acceptance gate.
- Legal advice should be obtained in parallel with section B, as it may change product design (SC bundling, AMOE, restricted-player payouts).

# FINAL REMEDIATION ROADMAP (proposed changes are documented only - nothing was changed in the code)

Ordering follows the Tech Lead's priority scale (security exposure, monetary manipulation, ledger integrity, legal, game integrity, ...). Each item names the finding, the proposed change, and an acceptance test.

## 1. IMMEDIATE (before any further exposure of the platform, even a closed trial)
| # | Finding | Proposed change | Acceptance |
|---|---|---|---|
| 1 | FM2-001 CRITICAL | Replace both hash message formats with ONE injective, domain-separated encoding (version, purpose/game, length-prefixed player id and client seed, nonce, block); route the `:boost` derivation through it; restrict `client_seed` to `[A-Za-z0-9_-]{0,32}`; correct `fairness()['method']`. Rotate the server seed after deployment. Forensics: list accounts whose first round was a floats-game followed by a high-multiplier stream-game win; hold their redemptions. | Property test: no two (game, entropy, nonce, block) tuples give the same message; `tl_rng.py` and `tl_api.py` fail to predict; control-rate ~1/37 |
| 2 | FM2-002 HIGH | Enforce one writer now (exclusive lock file or lease row at start-up; refuse to start otherwise) and add CAS status transitions `UPDATE ... WHERE status=...` before every PSP call; PSP payout idempotency key = payment id. | `tl_race.py` / `tl_race2.py`: 0 duplicate PSP payouts, 0 negative pending |
| 3 | FM2-017 | Environment allow-list {prod, dev, test}, strip+lower, hard exit otherwise. | env matrix test |
| 4 | FM2-006 | Refuse to start if the DB has hv=1 rows or `enc1:` seeds and the key is missing/mismatched (signed fingerprint); document custody and backup of `ledger.key`. | key-loss drill refuses to start |
| 5 | FM2-008 | Show old->new values in the approval card/summary/audit; bind payload hash; expire pending approvals; ceiling on package sc/price. | UI + tamper test |
| 6 | FM2-021 | One shared validator; create player, credentials and bonus in one transaction; remove existing orphans. | no player row without user row |

## 2. BEFORE PRODUCTION (gates and high-priority defects)
1. **Gates (FM2-003/004, FM-010..012, FM-049):** real PSP with signed, idempotent, replay-protected webhooks; chargeback/refund states and ledger clawback; identity verification with uniqueness; device/IP geolocation applied to every coin/money action including claims and AMOE; hosted payment fields (PCI scope per QSA).
2. **Ledger integrity:** FM2-005 (reject hv=0 regression, verify cache and emptied accounts, off-box signed heads); FM2-007 (single read snapshot, two-strike alerting); FM2-013 (protect the staff audit log like the ledger, approver on payment rows, audit inside the action's transaction).
3. **Money controls:** FM2-009 (purchase resolver + monitoring of purchases/redemptions), FM2-010 (resolver age/in-flight guards, PSP cancel), FM2-011 (AMOE in the maker/approver table), FM2-012 (AML re-check inside `review_redemption`; AML count in queue), FM2-016 (reserve limits inside the transaction), FM2-014/FM-036 (identity de-dup, signup/redemption velocity rules), FM2-015 (pricing/play-through redesign after counsel), FM-013 (destination binding), FM-014 (velocity holds).
4. **Game integrity:** FM2-018 (published verifier, CI-tested against every game), FM2-019 (per-player/cohort anomaly detection with auto-hold), FM2-030 (exact RTP for hold&spin/bingo/bespoke engines), independent RNG review/lab certification, FM-024 disclosures.
5. **Security:** FM2-020 (MFA for staff, IP allow-list, drop `unsafe-inline`; review all index.html sinks), FM-032 (player MFA/breach screening), FM2-028 (shared limiter store; proxy-misconfiguration check).
6. **Counsel (no conclusions drawn here):** bundling of free SC (consideration), state list and eligibility, AMOE rules and address, tax reporting, AML/SAR, privacy/retention/DSAR, responsible-gaming duties and the forfeiture policy (FM2-033), SC in regulatory reports (FM2-036), consumer-protection view of the 'provably fair' statements.
7. **Operations:** backup/restore of DB + key + seed together; scheduled PSP recon with alerting on `duplicate_at_psp`/`missing_in_ledger`; run ETL out of process.

## 3. SHORT-TERM (hardening, 1-3 months)
FM2-022 (request hash bound to keys; optional round id on /api/play; prefix staff keys), FM2-023 (required credit key, reversal flow), FM2-024 (jackpot pool as ledger liability; EV test), FM2-025/026 (move referral to a write path; post fee leg; throttle open-round), FM2-027 (cash-model limits if ever enabled), FM2-029 (DQ on all balance kinds), FM2-031/032 (vendor screening; input validation to 4xx), FM2-035 (deterministic tie-break), CI with the full suite and the two-process race harness, migration tooling.

## 4. LONG-TERM
Multi-writer database (Aurora/PostgreSQL) with row-level CAS and `SELECT ... FOR UPDATE`; chart of accounts with account types and per-currency trial balances (FM2-034); bank-statement reconciliation and fund-safeguarding model (FM-020); responsible-gaming programme (loss/time limits, reality checks, cooling-off; FM-038); field-level PII encryption and retention; key management in a KMS with separate MAC/seed keys; formal threat model and penetration test; load/soak and chaos testing of payout paths.

## 5. Test additions required by this audit
Two-process race harness (cash and sweeps) in CI; RNG grammar uniqueness/property test and verifier test; downgrade/cache/emptied-account ledger tests; key-loss drill; approval-card UI test; monitor false-positive soak; signup fuzz; resolver in-flight test against a PSP sandbox; AMOE/redemption SoD and AML tests; env-matrix test.

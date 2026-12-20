# TECH LEAD FINAL REVIEW - WINDFALL casino/sweepstakes demo platform

Scope: FastAPI + SQLite double-entry ledger + PySpark ETL + HTML UI (`src_original/casino-demo`, read-only; my experiments ran on a copy in `techlead/sandbox`). Question: **is it production-ready with real money/prizes?** Inputs: Evaluator (EV-001..041), Tester (TS-001..042), 4 debate rounds, clerk's consolidation (57 rows / 83 IDs). Outputs: FINAL_MASTER_FINDINGS.md (58 FM findings: 2 CRITICAL, 12 HIGH, 29 MEDIUM, 10 LOW, 4 INFO, 1 counsel), TECH_LEAD_DISAGREEMENTS.md, FINAL_EXECUTIVE_SUMMARY.md, FINAL_REMEDIATION_ROADMAP.md.

## 1. Bottom line
The accounting core is better than most demos and genuinely sound at the application level. Everything that sits around it - randomness, game maths, back-office controls, payments lifecycle, compliance controls - is not production-grade, and two defects (FM-001, FM-002) let a player extract money from the house without breaking a single ledger invariant. **Decision: NOT READY FOR PRODUCTION.** It is a competent trial/demo, honestly bannered as one.

## 2. What I re-verified myself (not trusting the agents)
| Area | What I did | Result |
|---|---|---|
| Ledger (wallet.py, money.py) | Read all; ran 164-test suite; ran exploit scripts and checked `trial_balance()==0`, `verify_chain()==[]` afterwards; grepped all UPDATE/DELETE on postings | Double-entry, zero-sum legs, atomic units of work, transactional outbox: sound. No app path mutates postings. Metadata outside hash; no DB-level immutability (FM-017). |
| RNG / outcome integrity (games.py 295/385, slots.py:27) | Re-produced TS-001/037 (scout/main) | **Confirmed** - identical outcome vectors; +1,267,700 vs +1,238 net over 40 rounds. FM-001. |
| Fruit Fiesta 100 (slots.py:689) | Independent MC 60k spins + reviewed exact-enumeration method | **Confirmed** ~115-117% (exact 1.1499). Other fruit slots 0.95-0.99. Peg Drop 0.9705/0.9706/0.9728, wheel 0.96, dice 0.97 verified analytically. FM-002. |
| Payments (payments.py) | Full read | Status machine conservative ('paying' before PSP) - no silent re-pay; but no resolver (FM-009), non-CAS approvals (FM-015), AML case clearing (FM-007), no suspension re-check (FM-040). |
| Sweeps / coins | Full read; probe `tl_probe.py` | SC/GC/locked/pending accounts well separated; mint via unguarded settings (FM-005); package economics (FM-042); self-exclusion shorten (FM-008). |
| Security (api/auth/security/staff) | Full read; live probes | Role checks present on every back-office route; tokens hashed at rest; IDOR guards. New: stored XSS into back office (FM-003, reproduced in headless Chrome); global-lock DoS (FM-004, reproduced); absent password lifecycle (FM-043). |
| Compliance | Full read | KYC/sanctions/geo are mocks (FM-010 gate); self-exclusion/AML control logic defects. |
| Monitor | Full read | Real strengths (trial balance, cache-drift, chain, negative balance, stuck payments); blind to game maths (FM-028). |
| ETL | Read recon/GGR/balances/regulatory | Circular checks and currency mixing (FM-016, 021, 029, 030). Spark execution relied on Tester probes. |

## 3. The 17 financial-audit questions
| # | Question | Verdict | Basis |
|---|---|---|---|
| 1 | Unique transaction identifiers? | **PASS** | uuid4 PKs for transactions/postings; `idempotency_key` UNIQUE (wallet.py SCHEMA, post). |
| 2 | Idempotency? | **PARTIAL** | Keys enforced at ledger and per-player at payment/purchase/redeem; replay returns original. But payload not bound to key, no key on /api/play, staff keys global (FM-018). |
| 3 | Mutations traceable? | **PARTIAL** | Every ledger transaction typed, referenced, evented. Operational rows (payments, redemptions, settings, limits, exclusions) are updated in place without history; declined attempts deleted (FM-019); hold reasons not stored (FM-041). |
| 4 | Ledger immutability? | **PARTIAL** (app PASS, DB FAIL) | No code path edits postings; no triggers/permissions; unkeyed hash chain recomputable; metadata unprotected (FM-017). |
| 5 | Compensating reversals? | **PARTIAL** | Reversal transactions exist for rejected withdrawals/redemptions. None for purchases (no refund/chargeback), stuck payouts, or staff credits (FM-009, FM-011). |
| 6 | Concurrency safe? | **PARTIAL** | BEGIN IMMEDIATE + RLock + a process-wide asyncio lock give correct single-process behaviour; no CAS; multi-instance duplicates reproduced (FM-015); the lock is a DoS lever (FM-004). |
| 7 | Decimal-safe? | **PASS (with note)** | Money is integer minor units; multiplier math via `Decimal` (money.py). Slot engines accumulate floats then floor with +1e-6 epsilon (slots.py) - affects RTP precision by at most a cent per round, not ledger integrity. |
| 8 | Promo vs redeemable? | **PARTIAL** | Locked sign-up SC bucket and GC/SC split work as designed; but staff/reward SC are redeemable after 1x, winnings from locked bonus redeemable (by design), multi-accounting (FM-036), package SC>price (FM-042). |
| 9 | Cash vs non-cash separated? | **PARTIAL-PASS** | Separate accounts/currencies (USD, GC, SC); SC is cash-equivalent via 1 SC=$1 redemption. `post()` does not validate currency (FM-045); reports mix SC/USD (FM-029, FM-021). |
| 10 | Pending vs available? | **PASS** | pending_withdrawal and sc_pending accounts; funds moved before payout; trial balance holds. Stuck states unresolved (FM-009). |
| 11 | PSP reconciliation? | **FAIL (production)** | Circular, warning-only, duplicate-blind (FM-016); no bank reconciliation (FM-020). |
| 12 | No partial states? | **PARTIAL** | Bets/wins/rounds/outbox are one atomic DB transaction (strength). Payments span non-atomic steps (pending row, PSP call, 'paying') with defined but unrecoverable crash windows (FM-009, FM-019); compliance side effects outside (FM-046). |
| 13 | Authenticated, replay-safe webhooks? | **FAIL** | None exist (FM-011). |
| 14 | Admin adjustments authorized and auditable? | **PARTIAL** | Role-gated, reason required, hash-chained audit, threshold approval; SoD and bypass gaps (FM-005, FM-006), XSS session hijack (FM-003), `create_staff` without operator identity (FM-050). |
| 15 | Game outcomes cannot create unauthorized credits? | **FAIL** | Predictable outcomes (FM-001), >100% RTP game (FM-002), unfunded jackpot pool (FM-022), minting via settings (FM-005). The ledger still balances - the failure is economic, not accounting. |
| 16 | Redemption cannot be processed twice? | **PASS as deployed / FAIL if scaled** | Status machine + player-scoped idempotency + unique ledger keys (`redeem-pay:{rid}`) stop double ledger posting; but PSP payout is called before the ledger key is consulted, so multi-process approvals can pay twice (FM-015). |
| 17 | Complete audit trail? | **PARTIAL** | Strong for ledger and back-office actions; gaps listed in Q3/Q4/Q14; no player-action audit beyond events; audit log itself not externally anchored. |

## 4. What holds (verified strengths)
- Double-entry ledger with zero-sum enforcement, integer money, per-account sequence + hash chain, O(1) cached balances **with a monitor that alarms on cache/ledger drift**, negative player balances, trial balance, broken chains and stuck payments.
- Business operations (bet + win + round record + event) are one DB transaction with a transactional outbox (at-least-once, stable event id).
- No UPDATE/DELETE on postings anywhere in the code; legacy unauthenticated routes are refused in prod.
- Player/staff session separation (`stf_` tokens, hashed at rest, separate tables), role hierarchy enforced on all back-office routes, IDOR guards, country derived server-side, prod start-up fail-closed on mocks unless acknowledged.
- Sound maths on single-step games (dice, coin, wheel 0.96, crash, peg-drop tables) and Decimal-based scaling; exact-RTP approach demonstrably catches errors.
- Honest in-product disclosure (test banners; README table of what is mocked); two-person approvals exist for RTP and large credits; test suite is large (164 tests) and reproducible.

## 5. Challenges to the agents (summary; details in TECH_LEAD_DISAGREEMENTS.md)
Evaluator: stale frozen severities, unpreserved evidence, wrong "RNG design sound" statement, EV-001 CRITICAL, EV-006 over-rated, EV-014 under-rated. Tester: validation without rejection or calibration, nginx-only for TS-003, frozen INFO ratings never re-rated, no back-office XSS, overlooked README/doc contradictions (README claims 95-96.5% for fruit slots). Both: no look at package economics, password lifecycle, play velocity, or hash coverage of transaction metadata.

## 6. Assumptions and jurisdiction
US-SWEEPS assumed to mean US state-by-state sweepstakes/gambling/consumer law; JUR-A/B fictional. I make **no legal conclusions and do not declare the platform legally compliant or non-compliant**. For qualified counsel: sweepstakes structure (SC bundling, AMOE parity, 18+ floor, state list), disclosure of RTP / "provably fair" claims, restricted-player payouts (FM-037), RG tooling adequacy (FM-038), AML thresholds/SAR duties, gaming tax, PCI scope, privacy (FM-033), advertising claims.

## 7. Limitations of this review
- Time-boxed; I read all core modules fully but table_games.py, bespoke slot engines and the 3,479-line player UI only for the paths relevant to money/security.
- Exact RTP only for blitz/fruit engines (via the Tester); bespoke slot engines, blackjack variants, video poker, baccarat, roulette multi-bet, hold-and-spin and bingo modes are NOT cleared (MC +/-3-11%). Absence of a finding there is not assurance.
- Not tested: multi-process deployment, crash/kill -9, Caddy/ALB/Cloudflare, real PSP/KYC vendors, load/performance, backup/restore, Spark at scale, full browser DAST.
- My XSS reproduction used a headless Chrome CDP script against the unmodified back-office page; it proves the injection path, not a full account-takeover chain.
- Severities are judgements; where I overrode agents I gave reasons, but sets of reasonable engineers could rate FM-006, FM-015, FM-016, FM-017 one level either way.
- Everything is a point-in-time review of the copy under `src_original`; I changed nothing in it. Throwaway scripts: `techlead/tl_rng.py`, `tl_rtp.py`, `tl_probe.py`, `tl_xss.py`, `tl_xss_cdp.js`, `build_master.py`.

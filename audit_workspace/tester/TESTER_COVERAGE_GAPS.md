# TESTER — Coverage Gaps, Limitations and Safe Test Plans

## 1. What I covered (and how deeply)
| Area | Depth | Method |
|---|---|---|
| Wallet/ledger (double entry, idempotency, overdraft, rollback, hash chain, threads, 2-process race) | Deep | audit_tests/test_audit_fin.py, results/race_loops.py |
| Payments (deposit/withdraw/review, idempotency, limits, crash windows) | Deep (service + API); crash windows by fault injection | audit_tests |
| Sweeps (purchase, claims, redemption, AMOE, settings, locked-bonus) | Medium-deep | audit_tests, bonus_farm.py |
| RNG/provable fairness | Deep on construction & cross-account independence; replay verified | test_audit_game.py |
| Game maths (RTP) | Single-step games & all slot engines statistically; table games partly | results/rtp_*.txt |
| AuthN/AuthZ/IDOR/injection/session | Medium-deep | test_audit_sec.py |
| Availability (global lock) | One live probe | results/slowloris_probe.py |
| ETL/Spark | Existing e2e tests executed; logic read; no mutation testing of lake data | code reading |
| Front end | Static grep only (innerHTML/localStorage/CSP) | code reading |

## 2. Do the existing tests prove what they claim? (assessment)
- 177 tests pass (164 + 13 Spark). They are good regression tests for the happy path and several controls (roles, geo header, idempotency basics, atomicity, balanced ledger).
- Weak assertions / blind spots (evidence: file:line):
  - Slot/fruit RTP: `tests/test_video_slots.py:241` `0.7 < paid/(stake*n) < 1.3` over 8,000 spins; `:47` 0.85–1.08; `tests/test_more_games.py:18` 0.85–1.08, `:166` 0.80–1.15. Comment says "tight RTP is checked offline" — no offline artefact is in the repo. A 117% RTP game passes (TS-002).
  - No test that two accounts with the same client_seed/nonce get *different* outcomes (TS-001); `tests/test_games.py` only checks determinism/replay.
  - No test for concurrent/multi-process behaviour, no fault injection (crash between PSP and ledger), no recovery-path test (TS-010, TS-012).
  - Approval workflows are tested for permissions/same-person, not for state changes between request and approval (TS-008, TS-009).
  - `test_tampering_breaks_the_hash_chain` edits one posting without recomputing the chain — says nothing about an attacker who can rewrite hashes (TS-017).
  - Mocks hide production behaviour: `MockPSP` (always succeeds), mock KYC/sanctions, geo "at home" default, `Clock` simulated, fixed `server_seed="unit-test-seed"` (hides TS-001 because every account is deterministic).
  - Spark e2e (`tests/test_end_to_end.py`) validates the ETL on simulator traffic produced by the same code; it cannot detect lost events or cross-currency GGR errors (TS-023).
- Net: green status ≠ production readiness; ≈ half my findings are in code paths the suite exercises without asserting the relevant property.

## 3. Gaps in MY testing (not independently verified — treat as UNVERIFIED)
1. **RTP of table/multi-step games**: blackjack (all variants), video poker (paytable-optimal play), mob-hilo, multihand/pairs blackjack, baccarat third-card rules vs. standard, roulette multi-bet, plus jackpot/Hold&Spin/bingo variance. Only naive-strategy blackjack and mines MC done. Slot RTP estimates have ±3–11% CIs at 50k spins; a ≤5% RTP error on any slot would not be visible. A rigorous per-game exact RTP (enumeration) or ≥10^7-spin run is needed.
2. **RTP monitor (`HealthMonitor._games`)** behaviour on live data; not exercised through long API sessions.
3. **True multi-process concurrency** (OS processes behind multiple uvicorn workers) and WAL/`BEGIN IMMEDIATE` lock-timeout behaviour under load; I used two `Platform` objects in threads.
4. **Crash consistency**: real process kills between statements (kill -9 mid-deposit/outbox flush); fault injection only.
5. **Outbox/event bus**: duplicate delivery / relay failure paths, `flush_outbox` recovery after a crash, event ordering; ETL behaviour with late/duplicated/corrupt events; lost-event detection (TS-023 is code-reading only).
6. **ETL (Spark) correctness** beyond the shipped e2e: AML features, RG features, regulatory CSV export, silver payments dedupe/late data; schema drift; Iceberg/Glue mode (`CASINO_TABLE_FORMAT=iceberg`) never run.
7. **Front end**: no browser run (tools/browser_*.py need Playwright + a browser). Client-side manipulation was only reasoned about: all outcomes are computed server-side (`slots.slot_specs` sends paytables only); open-round state (`open_rounds.state`) is server-only. Not verified in a browser: UI double-click/duplicate submit, animation-race, token handling after logout.
8. **Load/performance**: `tools/stress_test.py` not run; API serialisation means throughput is bounded by one request at a time (observed ~ms latency single-user).
9. **Backups/restore, migrations**: `_migrate` ALTERs only add columns; I did not test upgrading from an old DB snapshot, rollback of a failed migration, or partial migration. No down-migrations exist (CODE-READING).
10. **Time/zone edge cases**: UTC day boundaries for limits/claims/AMOE, DST none (UTC), leap-day birthdays, clock skew; only basic DOB edge tests done.
11. **Legal/regulatory**: whether sweepstakes structure, AMOE, state list (dated 19 Dec 2026), SC bundling (TS-014), geolocation, KYC, tax (`gaming_tax_rate`), reporting formats, RG tools meet any jurisdiction's law — not assessable by testing (UNVERIFIED).
12. **Secrets/infra**: no real secrets present; data-at-rest encryption, TLS termination, backups of `server_seeds` (stored plaintext in SQLite, `games._load_seed` L258-271 — an attacker with DB read access can predict every future outcome until rotation), host hardening not assessed.
13. **Rate limiting of gameplay/financial endpoints** (none exist for `/api/play`, `/api/deposit` etc.) — not load-tested.
14. **Remaining slot-engine special modes** (jackpot Grand progression, hold-and-spin collectors, bingo blackout) for logic bugs beyond RTP.

## 4. Items that cannot be tested safely here, with safe test plans
| Item | Why not here | Safe plan |
|---|---|---|
| Real PSP integration, webhooks (dup/forged/out-of-order), refunds/chargebacks | none implemented; real money | Build PSP sandbox contract tests: replay each webhook 3×, reorder, forge signatures, delayed/missing settlement; assert ledger invariants & single credit |
| Real KYC/sanctions/geolocation vendors | mocks only | Vendor sandbox with seeded identities; property tests for name normalisation, dedupe by document/device; spoofed-GPS/VPN checks via vendor test hooks |
| DoS / load on a deployed host (TS-003) | would harm shared infra | Staging-only: slow-body, many-connection, large-body tests behind the production proxy; verify per-request timeouts and that one slow client cannot block others |
| Multi-worker/prod DB behaviour | SQLite single-writer | Repeat tests/race_loops.py against the production RDBMS with true multi-process app servers and isolation level set; run chaos (kill -9) between PSP call and ledger post |
| RTP certification | needs 10^8+ spins / enumeration | Offline Monte-Carlo or exact enumeration per game with CI < ±0.1%; run in CI with per-game thresholds; compare production observed RTP via monitor for **all** games |
| RNG statistical battery | needs large samples & lab | Dieharder/NIST STS/TestU01 over the raw HMAC stream; independent GLI-19/iTech-style lab; verify per-player entropy after TS-001 fix |
| Account takeover/credential stuffing | real accounts | Staging with synthetic accounts and breached-password list check |
| Penetration of external domains | out of scope/safety | n/a |
| Backup/restore & migration | needs prod-like snapshot | Restore snapshot into staging, run migration, verify ledger trial balance, hash chain and `account_balances` equality |
| Browser/UI client manipulation | needs browser tooling | Playwright with request interception: replay/modify `/api/play` and `/api/act` payloads (stake, round_id, params), double-submit, offline/retry; assert idempotency and server-side authority |

## 5. Independence/self-certification statement
This document and my findings are my own, unreviewed work. I did not read the Evaluator's material, I do not certify completeness, and I mark nothing as "independently verified". All REPRODUCED items can be re-run from the commands in TEST_EXECUTION_RESULTS.md.

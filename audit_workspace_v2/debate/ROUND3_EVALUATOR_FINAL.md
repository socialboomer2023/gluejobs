# ROUND 3 — EVALUATOR FINAL (Phase 5)
Read ROUND2_TESTER.md, tester/tests/{test_r2_rng.py, slow_server.py, seed_dc.py}. Did not read audit_workspace/ (earlier audit) or techlead/. My new experiments: `evaluator/sandbox/r3_rng.py` (own implementation of the TS2-017 preview), `dc_client.py`/`dc_seed.py`/`dc_slow.py` (disconnect re-run, Tester's server+seed scripts copied), exact-strip enumeration of olympus-gold. Labels: E executed by me, C code reading, U unverified. Single reviewer; nothing here is independently verified.

## (a) Responses per Round-2 item

### TS2-017 (RNG stream reuse) — AGREE CRITICAL. I independently reproduced it.
Code (C): `games.floats()` hashes `f"{client_seed}:{nonce}"` (`games.py:111-113`); `slots.stream()` hashes `f"{client_seed}:{nonce}:{block}"` (`slots.py:27-32`). `play_game` passes `entropy = f"{player_id}|{client_seed}"` to both. `client_seed` is any string ≤64 incl. ':' (`api.py:164`, `games.py:411`). So `floats("pid|k:1", nonce=0)` and `stream("pid|k", nonce=1, block=0)` are the same HMAC message `pid|k:1:0` → same digest. The first float of that digest is shown by a floats-game (rocket-crash reveals the crash point = f(u), ~0.5% relative precision) and is then the first float consumed by a stream-game (roulette number, mines positions, deck/shoe shuffle, reel stops).
Experiment (E, my own code, service level, sweeps accounts, SC): 120 fresh accounts; preview = rocket-crash GC at nonce 0 with client_seed `k:1`; then roulette SC 2.00 straight-up on the predicted number with client_seed `k` at nonce 1. 102 usable previews (18 ambiguous skipped): **102/102 hits** (chance 1/37); each account ended with **70.00 SC redeemable** from the 2.00 locked bonus (`sc_redeemable 7000, sc_locked 200`); control with benign seeds (`a`/`b`): 2/98 hits (expected 2.6). This matches the Tester's 116/116 and 12/12 API result; I did not re-run the gem-mines or the HTTP variant.
Severity judgement: CRITICAL agreed — unauthorised monetary creation from the house, no special access, deterministic, defeats "provably fair", reproducible via the public API.
Exploit bounds (my analysis, C + E):
- Per account the guaranteed block-0 preview exists only once (nonce 0 is the only floats round that hashes `…:0`); further previews cover block b at nonce b, i.e. a small number of fully previewable multi-block rounds per account. The win is limited by what the account can stake: fresh account = 2.00 locked SC → 72 SC (70 net); a purchased pack stakes more (e.g. 51 SC → ≈1,836 SC; `max_stake` 500 SC/round, `max_win` cap 200×max_stake). Cash-model accounts (non-prod only) stake from deposits.
- Brakes: signup limit 20/h/IP (`platform.py:39`; no identity de-dup, EV2-014/TS2-010), daily redemption limit $3,000 (+tier), manual redemption review default `manual_review: True`, AML cases. These slow but do not stop it; a reviewer sees a plausible 36× win. Playthrough is NOT a brake (locked play creates no requirement; a purchased pack's requirement is satisfied by the one winning bet).
- Detection: the monitor only runs per-game aggregate RTP z-tests (≥3,000 rounds; `monitor.py:251-264`) — a few hundred 36× wins across many accounts stay invisible; there is no per-player outcome-anomaly alert (new EV2-030).
- The existing 304/314 tests pass while this exists (no cross-stream independence test) — I withdraw my §16 strength claim "tests pass" as evidence of fairness, and my §3 sentence "I found no way for a client to alter outcomes" was wrong; I read the RNG helpers but did not compare the two message formats.
TS2-018 (unvalidated `client_seed`): AGREE it is an enabler, but I would NOT treat it as the root cause or a separate LOW finding. Banning ':' and '|' blocks this instance, yet the structural defect is two HMAC message grammars (`seed:nonce` vs `seed:nonce:block`) sharing one key without domain separation/length prefixes. Fold TS2-018 into TS2-017's remediation; a validator-only fix leaves the design fragile (anything else that can influence the entropy string, e.g. player_id formats, would reopen it). Dice (`roll`) shares the floats grammar.

### Disconnect test (TS2-001 hypothesis) — AGREE not reproduced (E).
Re-ran the Tester's slow-PSP server (payout sleeps 3 s) on a fresh throwaway data dir with my own client: 6 held withdrawals; approve sent on a raw socket and closed after 0.5 s; reject sent immediately. Every reject was answered **409 not_held after 2.51 s**; final state: 6 paid, 6 PSP payouts, 0 negative pending accounts. So on this Starlette/uvicorn stack the sync handler finishes under the lock; my hypothesis is closed for a single process (version-dependent, U for other versions). TS2-001 therefore stays: HIGH for production readiness (multi-instance/worker nothing guards, my 20/20 two-process reproduction), MEDIUM for the documented single-process default. I do not describe the single-process default as unsafe.

### TS2-002 revised wording — AGREE. Python's default 5 s timeout applies; the "no busy_timeout" claim is dropped; limit bypass (2× limit, 10/10 with two Platforms) and same-key IntegrityError→500 are the finding, MEDIUM, multi-instance only. (C: pending deposits not counted `payments.py:138-141`.)

### TS2-015 revised figures — AGREE. I enumerated the olympus-gold reel strips exactly (lengths 50/51/51/51/50): P(≥3 orbs)=0.0019035, **P(Grand/round)=5.7106e-5** — identical to the Tester. I did not independently re-derive the 10,166 break-even (depends on line-win MC); I accept it with its stated CI (9,344–10,987). LOW stands.

### Remaining differences
- **EV2-015**: agreed — MEDIUM as readiness item (money-moving console, password-only, `unsafe-inline`), LOW as defect (no exploit). Final headline in the table uses both.
- **EV2-003 / EV2-004**: agreed on content — absent/mocked controls; headline difference is only readiness (HIGH) vs code defect (MEDIUM). Table gives both; the Tech Lead picks the headline.
- **EV2-028**: REJECT/withdrawn. grep of index.html shows `RTPS` is only assigned (lines 1533, 2419-2420, 2668, 2691, 2780, 2969, 2999, 3471); no read site, no rendered percentage. My finding as written was wrong.
- **EV2-025**: accept INFO/unverified (ties between equal-rank statuses only; Spark not run).
- **EV2-026**: accept INFO (reporting definition; counsel).
- **EV2-024, EV2-027**: confirmed C by both.
- **Concessions that went too far?** None of my Round-1 concessions reverse: EV2-002 MEDIUM, EV2-004 MEDIUM/HIGH-blocker, EV2-021 LOW-MEDIUM (and TS2-017 shows an easier fairness break needing neither key nor DB), EV2-010 MEDIUM (mechanism E, production frequency U) all stand. One I now hold more firmly: EV2-014 is MEDIUM alone but forms a HIGH/CRITICAL cluster with TS2-017 (every free account = ~70 SC); I agree with the Tester's executive framing.

## (c) New findings from my last sweep
- **EV2-029 (LOW, C)** Player-facing fairness documentation and verification do not match the code: `/api/fairness` publishes one method string `HMAC_SHA256(server_seed,'<player_id>|client_seed':nonce)` (`games.py:330`), while stream-based games use a different, three-part message (`…:nonce:block`) — a player following the published method cannot verify those rounds, and the divergence is exactly what TS2-017 exploits. Also no automated test asserts that distinct (game, client_seed, nonce) tuples never share a digest.
- **EV2-030 (LOW-MEDIUM, C)** No per-player outcome-anomaly or win-rate monitoring: `monitor._games` aggregates per game only (≥3,000 rounds, z>4), ETL AML/RG features use per-player wagered/won sums and deposit patterns (`gold_aml_features.py:50`) but nothing flags statistically impossible win streaks; abuse such as TS2-017 or a future RNG leak would surface only at manual redemption review.
No other new items; areas re-swept (ETL jobs read, hold&spin/bingo Monte-Carlo, tools/simulator) produced nothing further. Not examined to line level: all of index.html's 3,479 lines, ETL runtime (Spark not run), legacy simulator traffic paths.

## (b) FINAL DISPOSITION TABLE (both sides; severities are "agreed" unless marked UNRESOLVED)
| ID | Finding | Final agreed severity | Status |
|---|---|---|---|
| EV2-001 (=TS2-003) | Signup not atomic → orphan players with bonus coins | MEDIUM | Agreed; E both |
| EV2-002 | Package economics (+EV on p4999/p9999 with blackjack/baccarat; legal consideration) | MEDIUM defect (HIGH only combined with EV2-003/TS2-017/EV2-014) | Agreed; E (sims both) |
| EV2-003 | No chargeback/refund/webhook handling | HIGH readiness blocker / MEDIUM code defect | Agreed on facts; headline = Tech Lead choice |
| EV2-004 | Self-declared age/state/geo; claims skip geo | HIGH readiness blocker / MEDIUM defect | Agreed on facts; headline = Tech Lead choice |
| EV2-005 (=TS2-008) | Unconfirmed purchase stranded in pending | MEDIUM | Agreed; E (Tester) |
| EV2-006 (=TS2-006) | AMOE approval outside SoD | MEDIUM | Agreed; E |
| EV2-007 (=TS2-007) | Redemption AML re-check missing for pending_review | MEDIUM | Agreed; E |
| EV2-008 (=TS2-005) | Audit log unkeyed/mutable/tail-deletable | MEDIUM | Agreed; E |
| EV2-009 | Cache/ledger verification bypasses (cache inflate, deleted postings) | LOW alone; MEDIUM as cluster with TS2-004 | Agreed; E |
| EV2-010 | Monitor chain-verify false CRITICAL alarms | MEDIUM | Agreed; E (11/60 vs 326/386); production frequency U |
| EV2-011 (=TS2-013) | Idempotent replay ignores body | LOW | Agreed; E |
| EV2-012 | Credit-only admin tooling; credits to suspended; auto-key | LOW-MEDIUM | Agreed; E |
| EV2-013 | Progressive pool off-ledger | LOW | Agreed; C |
| EV2-014 (=TS2-010) | No identity de-dup / locked-bonus farming | MEDIUM alone; part of HIGH/CRITICAL cluster with TS2-017 | Agreed; E |
| EV2-015 | Staff MFA/token storage/CSP | MEDIUM readiness / LOW defect | Agreed (label only) |
| EV2-016 | GET /api/me mints referral reward; streak outside txn | LOW | Agreed; E |
| EV2-017 | Batch of small logic gaps | LOW | Agreed; C |
| EV2-018 | Cash-model withdrawal controls thin | LOW-MEDIUM (cash model/non-prod only; reachable by env typo TS2-009) | Agreed; C |
| EV2-019 | Pending deposits not counted / declined rows deleted | LOW | Agreed; E |
| EV2-020 | (merged into EV2-013) | n/a | — |
| EV2-021 (=TS2-016) | Ledger key beside DB; seed derived from it | LOW-MEDIUM | Agreed; E (Tester predicted roll) |
| EV2-022 | Global lock/in-process limiters scale limit | LOW (original text); superseded for the concurrency consequence by TS2-001 | Agreed; my §7 "BEGIN IMMEDIATE protects" claim WITHDRAWN |
| EV2-023 | Trial balance mixes currencies / no account types | INFORMATIONAL | Agreed |
| EV2-024 | ETL DQ checks only cash negative | LOW | Agreed; C (Spark not run) |
| EV2-025 | silver_payments ordering ties | INFORMATIONAL (unverified) | Agreed |
| EV2-026 | Regulatory report counts SC | INFORMATIONAL (counsel) | Agreed |
| EV2-027 | Bespoke slot engines lack exact-RTP tests; loose bands | LOW | Agreed; C. (my 400k sim: bingo-reels 0.943±0.007 vs 95% advertised in code comment/blurb — no defect) |
| EV2-028 | UI advertises static RTP | REJECTED / WITHDRAWN (dead data) | Agreed |
| EV2-029 | Published fairness method ≠ stream grammar; no cross-stream independence test | LOW | New (Evaluator); Tester to confirm |
| EV2-030 | No per-player outcome-anomaly monitoring | LOW-MEDIUM | New (Evaluator); Tester to confirm |
| TS2-001 | Concurrent approve/reject → double pay, negative pending, trial balance 0 | HIGH readiness (multi-process/instance) / MEDIUM for documented single-process default | Agreed; E both (4/30 HTTP, 20/20 mine); disconnect hypothesis NOT reproduced (E both) |
| TS2-002 | Multi-instance deposit-limit bypass, same-key IntegrityError 500 | MEDIUM (multi-instance only); "no busy_timeout" wording dropped | Agreed; E (Tester), C (me) |
| TS2-003 | = EV2-001 | MEDIUM | Agreed |
| TS2-004 | hv=0 downgrade defeats keyed chain | MEDIUM (cluster with EV2-009) | Agreed; E both |
| TS2-005 | = EV2-008 (+tail deletion) | MEDIUM | Agreed |
| TS2-006 | = EV2-006 | MEDIUM | Agreed |
| TS2-007 | = EV2-007 | MEDIUM | Agreed |
| TS2-008 | = EV2-005 | MEDIUM | Agreed |
| TS2-009 | Fail-open CASINO_ENV ("production" typo disables safeguards) | UNRESOLVED - TECH LEAD DECISION REQUIRED (minor): Tester Phase A MEDIUM, Tester R2 notes "possibly too high" (needs operator typo); Evaluator LOW-MEDIUM — both agree on facts (E/C); `.lower()` without strip also lets "Prod " through | Facts agreed |
| TS2-010 | = EV2-014 | MEDIUM | Agreed |
| TS2-011 | Sanctions exact-match bypass (mock) | LOW | Agreed |
| TS2-012 | Unhandled exceptions → 500 (unknown payment id; client-log list body) | LOW | Agreed; C/E |
| TS2-013 | = EV2-011 | LOW | Agreed |
| TS2-014 | Self-excluded player can't finish open round | LOW | Agreed |
| TS2-015 | Progressive pool positive-EV above ≈10,166 (exact P(Grand)=5.7106e-5) | LOW | Agreed; figures revised, I verified the exact probability, not the break-even |
| TS2-016 | = EV2-021 | LOW-MEDIUM | Agreed |
| TS2-017 | Cross-game RNG stream reuse → predictable outcomes, money creation | CRITICAL | Agreed; E both (102/102 mine; 116/116, 53/53, 12/12 Tester) |
| TS2-018 | Unvalidated client_seed | Fold into TS2-017 (enabler; not the root cause). Tester lists as LOW separate | UNRESOLVED - TECH LEAD DECISION REQUIRED (presentation only: separate LOW vs folded into TS2-017) |
| TS2-019 | RTPS JS map is dead data | INFORMATIONAL | Agreed |
Items still marked UNRESOLVED: TS2-009 severity label; TS2-018 as separate finding vs folded; headline framing of EV2-003/EV2-004 (readiness vs defect); EV2-015 label (readiness/defect both recorded, effectively agreed); production frequency of EV2-010 (U both).

## Corrections to my own earlier deliverables
(1) §7 "BEGIN IMMEDIATE still protects the DB" — wrong (TS2-001). (2) §3 "no way for a client to alter outcomes" — wrong (TS2-017). (3) Executive summary "no way to create/destroy value through the API" — false once TS2-017 is considered; true neither for multi-instance (TS2-001). (4) EV2-028 withdrawn. (5) §16 test-suite strength overstated.

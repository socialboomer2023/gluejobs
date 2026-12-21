# ROUND 4 (FINAL) — TESTER
Read: ROUND3_EVALUATOR_FINAL.md. Did not read audit_workspace/ (earlier audit) or techlead/. New tests: tester/tests/test_r4.py. Single reviewer; labels E (executed) / C (code) / U.

## 1. Verification of the Evaluator's Round-3 claims
| Claim | Result | Evidence |
|---|---|---|
| TS2-017 reproduced 102/102, control 2/98 | **ACCEPT (plausible, consistent with mine).** I ran my own control: same procedure but round 1 uses client_seed "z": **6 hits / 101** usable previews (chance ≈ 2.7; a Poisson count of 6 is ≈ +2σ, still nothing like 102/102). Exploit runs: 116/116, 53/53, 12/12 (API), plus below. | test_r4.py |
| "purchased 51 SC pack could yield ≈1,836 SC" | **ACCEPT, slightly conservative.** Fresh account buys p4999, previews at nonce 0 (purchase is not a round, so nonce stays 0), stakes all 53.00 SC (51 bought + 2.00 locked): 8/8 hits, **1,906.00 SC redeemable** each (= 53×36 − 2 locked back); redemption request accepted (`pending_review`). p9999: stakes 107.00 SC, 6/6 hits, 3,850.00 SC redeemable; a full redeem is refused by the **$3,000/day** limit (`daily_limit`), 3,000.00 accepted → `pending_review`. So the daily redemption limit and manual review are real brakes per account/day, not per operator. ($49.99 → ≈$1,900 per fresh account; $99.99 → ≥$3,000.) | test_r4.py |
| per-account bound ("block-0 preview once per account") | **ACCEPT.** Algebra: preview message `entropy:n_p` must equal `entropy':K:0`, forcing n_p = 0; nonce 0 occurs once per (player, seed). Blocks b≥1 are previewable at nonce b (small number of multi-block rounds). Seed rotation resets nonces (admin action). | C + E |
| "Banning ':' and '|' is insufficient / TS2-018 is not the root cause" | **PARTLY AGREE.** Precisely: with ':' banned the *concrete* collision disappears (stream messages then contain two colons after the entropy, floats messages one, so they can never be equal while player_id is a UUID). So a validator does close this instance — but it is a fragile control; domain separation is the right fix. | C |
| EV2-029 (published method ≠ stream grammar, no independence test) | **CONFIRMED (C), severity: I say LOW-MEDIUM (Evaluator LOW).** `/api/fairness` publishes `HMAC_SHA256(server_seed,'<player_id>|<client_seed>':nonce)` (games.py l.330) — correct only for the `floats()` games (dice, coin, wheel, fruit-slots, crash). Slots, roulette, blackjack, baccarat, mines, hi-lo, peg-drop, scratch, shooters use `stream()` with a block suffix, so a player following the published procedure cannot verify most games; every game page carries "✔ Provably fair". grep of tests: no test compares message grammars/digests across games. | grep of tests/, games.py |
| EV2-030 (no per-player anomaly monitoring) | **CONFIRMED with nuance, LOW-MEDIUM agreed.** Monitor is per-game z-test (≥3,000 rounds) only; ETL AML features count **cash** rounds only (`gold_aml_features.py` excludes GC/SC) so sweeps players are not covered at all. Nuance: the back-office "Biggest wins" panel (`monitor._money` top-10 by payout) is a manual detective control — a 3,850 SC win would show, a 72 SC win would not. | code read |
| Disconnect re-run | **ACCEPT** (matches my result: 409 after 2.51 s). | Round 2 |
| Three self-corrections (§7, §3, exec summary, §16) | **ACCEPT**, all correct and complete. Note a fourth statement to correct: §8 "No way for a client to alter outcomes" is covered by (2). | — |

## 2. The five listed disputes — resolution
1. **TS2-009 severity — RESOLVED, I concede: LOW-MEDIUM.** Facts agreed (env ≠ exactly "prod" disables all start-up checks, docs, HSTS; `sweeps_only` default off; `.lower()` without strip lets "Prod " through). Needs an operator typo/odd value; my Phase-A MEDIUM overweighted likelihood. Final: LOW-MEDIUM (consequences severe, likelihood low).
2. **TS2-018 folded vs separate — RESOLVED: fold.** Agree it is an enabler of TS2-017 rather than an independent finding; remediation list of TS2-017 should name both domain separation (primary) and seed validation (secondary, closes the concrete instance as shown above).
3. **EV2-003/EV2-004 headline — UNRESOLVED - TECH LEAD DECISION REQUIRED (presentation only).** Evaluator: HIGH readiness blocker / MEDIUM defect, headline left to Tech Lead. Tester: same two ratings; my preference is that the report separates two sections — "launch blockers (mock-by-design / absent features)" containing EV2-003, EV2-004, EV2-018, EV2-015(readiness) — from "defects", and that the executive summary does not count the blockers among the defect severity totals. No factual disagreement.
4. **EV2-015 label — RESOLVED:** MEDIUM readiness / LOW defect, both sides.
5. **EV2-010 frequency — RESOLVED by measurement, with caveat.** Untampered ledger, read-only verification polled every ~50 ms for 15 s: ~2 plays/s → 2/293 runs false-broken (1%); ~10/s → 4/288 (1%); ~46/s → 59/264 (22%). The ledger was tiny, so the verification window was short; real ledgers lengthen it. The monitor checks every ≥5 min (~288/day), so even 1% per check is ~3 false CRITICAL alerts/day at a few plays/s (extrapolation, U for production). MEDIUM stands (agreed). Remaining uncertainty: production traffic/ledger size.

## 3. Disposition table — rows where my final position differs or needs recording
| Row | Evaluator final | Tester FINAL | Status |
|---|---|---|---|
| TS2-017 | CRITICAL | CRITICAL | AGREED; repro E both; pack yield ≈1,906 SC / $49.99 (E) |
| TS2-018 | fold into 017 | fold into 017 | AGREED (changed from my separate-LOW) |
| TS2-009 | UNRESOLVED (LOW-MEDIUM vs MEDIUM) | **LOW-MEDIUM** | AGREED (I concede) |
| EV2-029 | LOW | **LOW-MEDIUM** (published verification method wrong for most games; "provably fair" is the headline claim) | UNRESOLVED - TECH LEAD DECISION REQUIRED (minor: LOW vs LOW-MEDIUM; facts agreed) |
| EV2-030 | LOW-MEDIUM | LOW-MEDIUM (note: "Biggest wins" panel exists; ETL AML excludes GC/SC) | AGREED with nuance |
| EV2-003 | HIGH readiness / MEDIUM defect | HIGH readiness / MEDIUM defect | UNRESOLVED - TECH LEAD DECISION REQUIRED (headline framing only) |
| EV2-004 | same | same | UNRESOLVED - TECH LEAD DECISION REQUIRED (headline framing only) |
| EV2-010 | MEDIUM | MEDIUM | AGREED; frequency measured (1% per check at 2–10 plays/s, 22% at ~46/s, tiny ledger) |
| EV2-014 | MEDIUM alone / cluster with 017 | MEDIUM alone; **cluster with TS2-017 should be HIGH/CRITICAL in the executive view** ($1,900 per $49.99 account, 3,000/day cap) | AGREED |
| EV2-015 | MEDIUM readiness / LOW defect | same | AGREED |
| TS2-001 | HIGH readiness / MEDIUM single-process | same | AGREED |
| all other rows | as Evaluator's table | same severity and status | AGREED (no objection; I re-checked EV2-002, 005–013, 016–028 against my own tests/code reading and found no row that I consider wrongly rated, wrongly closed or still open) |

## 4. Anything closed that I think is still open?
- Only residual: the disconnect hypothesis is closed for one stack version; other cancellation paths (half-closed bodies after lock acquisition, server shutdown mid-request, uvicorn timeouts) were not tested — kept as U, not a finding.
- TS2-017 remediation must also cover future block≥1 previews (domain separation fixes all), and existing production rounds would need seed rotation to invalidate; the fix recommendation should include a regression test asserting digest uniqueness across (game, entropy, nonce, block).

## 5. Final list of true remaining disputes (for the Tech Lead)
1. EV2-003 and EV2-004 headline framing (readiness blocker vs code defect) — presentation only.
2. EV2-029 severity: LOW (Evaluator) vs LOW-MEDIUM (Tester) — minor.
No factual disagreements remain.

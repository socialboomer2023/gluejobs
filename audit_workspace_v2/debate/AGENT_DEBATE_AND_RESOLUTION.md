# AGENT DEBATE AND RESOLUTION — second-round audit (Evaluator v2 vs Tester v2)

Compiled by a neutral clerk. This is a record, not a judgement: nothing here re-rates, adjudicates or discards a finding. Positions, figures and dispositions are those the agents wrote; "Clerk note" lines only point at facts in the documents or at file/line references. Neither agent's work was independently verified by a third party (both say so). Not legal advice; legal questions are listed in the companion file for counsel.

Sources (all under `/home/user/gluejobs/audit_workspace_v2/`): `evaluator/AUDIT_REPORT_EVALUATOR.md` (EV2-001..023, frozen), `evaluator/EVALUATOR_EXECUTIVE_SUMMARY.md`, `tester/TESTER_INDEPENDENT_FINDINGS.md` (TS2-001..016 + INFO, frozen), `tester/TESTER_VALIDATION_REPORT.md`, `tester/TEST_EXECUTION_RESULTS.md`, `tester/TESTER_COVERAGE_GAPS.md`, `debate/ROUND1_EVALUATOR.md`, `ROUND2_TESTER.md` (adds TS2-017..019), `ROUND3_EVALUATOR_FINAL.md` (final disposition table; adds EV2-024..030), `ROUND4_TESTER_FINAL.md`. Source code re-read only to confirm cited file/lines (`src_fixed/casino-demo/casino/...`). The earlier audit (`audit_workspace/`) and `techlead/` were not read.

Label key used by the agents: **E** executed/reproduced, **C** code reading, **U** unverified. Paths below are relative to `src_fixed/casino-demo/` unless stated.

---
## 1. Timeline

| Phase | What happened (as recorded) |
|---|---|
| **Phase 1 — independent audits** | Evaluator and Tester each audited the same snapshot in private sandbox copies, without reading each other's work or the earlier audit. Evaluator: read most of `casino/*.py`, skimmed `slots.py` (hold&spin/bingo bodies), grep-level on `web/*.html`, recon ETL job; ran the existing suite (**304 passed**, `tests/test_ui_flow.py` not run) plus own script `v1.py`; produced EV2-001..023 (22 findings; EV2-020 id merged into EV2-013): CRITICAL 0 / HIGH 3 / MEDIUM 10 / LOW 9. Tester: ran all **314** tests (incl. `test_ui_flow` and the PySpark tests), wrote probe tests, a role×endpoint matrix, a Playwright XSS probe, statistical RTP checks, a two-instance HTTP race; produced TS2-001..016 + one informational note (TS2-I01): CRITICAL 0 / HIGH 1 / MEDIUM 9 / LOW 6 / INFO 1. |
| **Phase 1 — API rate-limit interruption and resume** | **Not described in any of the input documents.** The clerk's task brief says Phase 1 included an API rate-limit interruption followed by a resume; no agent file mentions it, so its effect on coverage cannot be stated from the record. Only circumstantial data: file modification times (these can change on any rewrite, so they are weak evidence) — workspace directories created 20 Dec 21:14–21:17; evaluator report 21 Dec 00:26, executive summary 00:27; tester findings 00:29, coverage-gaps 00:30. Clerk note: if the interruption truncated either agent's Phase-1 reading, the agents' own coverage statements (Evaluator §0/§17, `TESTER_COVERAGE_GAPS.md`) are the only record of what was and was not covered; neither mentions the interruption. |
| **Phase 4 — validation** | Tester (after Phase-A findings were frozen) read the Evaluator report and validated each EV2-001..023 with further tests (`test_val1/val2`): CONFIRMED 14 · DUPLICATE 6 · PARTIALLY CONFIRMED 2 · REJECTED 0 (EV2-002 and EV2-004 only partially; severity disagreements recorded on EV2-002, 004, 010, 012, 015, 018, 021, 022, 023). Tester listed 8 TS2 findings absent from the Evaluator report (TS2-001, 002, 004, 009, 011, 012, 014, 015). |
| **Round 1 — Evaluator** | Read the Tester files. Conceded: EV2-002 HIGH→MEDIUM, EV2-004 →MEDIUM (HIGH as launch blocker), EV2-021 →LOW-MEDIUM, EV2-010 →MEDIUM, EV2-012/018 →LOW-MEDIUM, EV2-023 →INFORMATIONAL; withdrew its §7 claim "BEGIN IMMEDIATE still protects the DB" as wrong; accepted TS2-001 as HIGH after reproducing it (20/20 pairs, two forked processes); accepted TS2-004/009/011/012/014; TS2-002 and TS2-015 "agree with caveat". Maintained EV2-015 MEDIUM. New: EV2-024..028 and an untested hypothesis (lock released on client disconnect). |
| **Round 2 — Tester** | Reported **TS2-017 CRITICAL** (cross-game RNG stream reuse), TS2-018 (unvalidated `client_seed`), TS2-019 (INFO; RTPS map is dead data). Revised own TS2-002 wording ("no busy_timeout" dropped) and TS2-015 figures (break-even 9,070 → 10,166). Tested and did not reproduce the Evaluator's disconnect hypothesis. Responded to EV2-024..028 (rejected EV2-028). Re-checked concessions for over-reach. |
| **Round 3 — Evaluator (final)** | Independently reproduced TS2-017 (102/102). Agreed CRITICAL; re-ran the disconnect test (not reproduced). Agreed TS2-002/015 revisions. Withdrew EV2-028. Added EV2-029, EV2-030. Issued the final disposition table (the base for the consolidated file) and listed corrections to its own deliverables. |
| **Round 4 — Tester (final)** | Verified Round-3 claims; conceded TS2-009 to LOW-MEDIUM; agreed to fold TS2-018 into TS2-017; confirmed EV2-029 (rating LOW-MEDIUM vs Evaluator LOW) and EV2-030; measured EV2-010 false-alarm frequency; recorded two remaining disputes (EV2-003/004 headline framing; EV2-029 severity). There was **no Round 5**: the Evaluator never responded to the Round-4 positions (see §4). |

## 2. Concessions by each side (as recorded)

**Evaluator conceded (Rounds 1 and 3):** EV2-002 HIGH→MEDIUM defect; EV2-004 HIGH→MEDIUM defect (HIGH launch blocker); EV2-021 MEDIUM→LOW-MEDIUM; EV2-010 LOW→MEDIUM; EV2-012 and EV2-018 MEDIUM→LOW-MEDIUM; EV2-023 LOW→INFORMATIONAL; EV2-028 withdrawn (dead data); §7 "BEGIN IMMEDIATE still protects the DB" **wrong**; §3/§8-area statement "I found no way for a client to alter outcomes" **wrong** (TS2-017); executive-summary sentence "no way to create/destroy value through the API was found" **false** (TS2-017, TS2-001 multi-instance); §16 use of "tests pass" as evidence of fairness overstated (314 tests pass while TS2-017 exists); TS2-018 as separate finding (proposed folding). Accepted TS2-001 (HIGH), TS2-004, TS2-009, TS2-011, TS2-012, TS2-014, TS2-017 (CRITICAL), TS2-002/015 as revised.

**Tester conceded (Rounds 2 and 4):** TS2-002 wording ("no busy_timeout"/`database is locked` was an artefact of a shared connection; retracted); TS2-015 break-even figure 9,070 retracted (now 10,166, CI 9,344–10,987); EV2-028 rejected, and TS2-019 records dead data; EV2-015 label (MEDIUM readiness / LOW defect); TS2-001 rating for the single-process default is MEDIUM (HIGH for production readiness) after its own disconnect test failed to reproduce; TS2-009 MEDIUM→LOW-MEDIUM; TS2-018 separate LOW → folded into TS2-017; EV2-002 MEDIUM and EV2-004/003 dual rating accepted. Own frozen Phase-A text still carries the superseded figures (see inconsistencies in the consolidated file).

**Held positions:** Evaluator kept EV2-015 MEDIUM (as readiness) and EV2-029 LOW. Tester kept EV2-029 LOW-MEDIUM, and proposed (without Evaluator reply) that launch blockers be reported separately from defects.

---
## 3. Findings where the agents differed, or that only one side reported

Format: **ID — title** | Evaluator position | Tester position | Evidence | Counterarguments | Additional testing | Final | Remaining uncertainty | Recommended disposition (as recorded). File refs are the agents' own, re-checked by the clerk where marked ✓.

### 3.1 Tester-only findings (Evaluator accepted after testing)

**TS2-017 — Cross-game RNG stream reuse lets a player pre-compute a later round (CRITICAL)**
- Evaluator: not found in Phase 1 (its §3 said no client outcome manipulation found; later called wrong). R3: AGREE CRITICAL, reproduced independently.
- Tester: CRITICAL, found in Round 2.
- Evidence: `casino/games.py:111-113` `floats()` hashes `f"{client_seed}:{nonce}"`; `casino/slots.py:27-33` `stream()` hashes `f"{client_seed}:{nonce}:{block}"` ✓ (clerk read both). `client_seed` is player-controlled (≤64 chars, ':' allowed; `api.py` `PlayIn`, `games.py` ~l.82/411). `floats(entropy="pid|k:1", nonce 0)` = `stream("pid|k", nonce 1, block 0)`. Tester E: roulette 116/116 predicted (net +406,000 on 11,600 staked), gem-mines 53/53, real HTTP API sweeps accounts 12/12 → 840.00 SC redeemable (70.00 SC each from the "locked" 2.00 bonus). Evaluator E (own code, service level): 102/102 usable previews (18 ambiguous skipped), 70.00 SC each; control 2/98. Tester R4 control 6/101; purchased packs: p4999 → 53.00 SC staked, 8/8, 1,906.00 SC redeemable each; p9999 → 107.00 SC, 6/6, 3,850.00 SC; $3,000/day redemption limit refused the full amount, 3,000.00 accepted → `pending_review`.
- Counterarguments / bounds recorded: preview exists once per account at nonce 0/block 0 (later blocks b≥1 previewable at nonce b — analysed, not executed); brakes = 20 signups/h/IP, $3,000/day redemption limit, manual review (`manual_review: True`), AML cases; playthrough is not a brake. Seed rotation (admin) resets nonces. Detection: monitor only runs per-game aggregate RTP z-tests (≥3,000 rounds; `monitor.py:28` `MIN_ROUNDS_FOR_RTP_CHECK` ✓) — see EV2-030.
- Additional testing: Evaluator `r3_rng.py`; Tester `test_r2_rng.py`, `test_r4.py`.
- Final: AGREED CRITICAL, E both. Remediation recorded: domain-separated/length-prefixed HMAC messages (primary), reject ':' and '|' in client seeds (secondary — Tester R4: closes the concrete instance while player_id is a UUID but is fragile), regression test asserting digest uniqueness across (game, entropy, nonce, block); existing production rounds would need seed rotation.
- Uncertainty: block≥1 previews not executed; frequency of real-world exploitation unknown. Recommended disposition: top-priority fix (both agents); executive view treats EV2-014 + TS2-017 as a HIGH/CRITICAL cluster (both agreed).

**TS2-018 — `client_seed` accepts any characters (`:`/`|`) (Tester LOW)**
- Tester: separate LOW (R2). Evaluator R3: enabler, not root cause; fold into TS2-017. Tester R4: fold. Final: AGREED — folded; consolidated as part of TS2-017. Uncertainty: none recorded. Disposition: fix inside TS2-017 remediation. (R3 table still printed this as UNRESOLVED presentation-only; R4 resolved it.)

**TS2-019 — `RTPS` JS map is dead data (INFORMATIONAL)** — see EV2-028 (§3.4).

**TS2-001 — Concurrent approve/reject (or approve/approve) on one withdrawal double-pays / creates money when >1 process or instance (Tester HIGH)**
- Evaluator: Phase 1 asserted the opposite (§2/§7: `BEGIN IMMEDIATE` protects). R1: accepted HIGH ("deployment-assumption defect").
- Tester: HIGH. R2: HIGH for production readiness, MEDIUM for documented single-process default.
- Evidence: `payments.py:222-250` read-check-write without compare-and-set (✓ `review_withdrawal` l.222; status check l.225); only protection is `api.py` global `asyncio.Lock` (✓ l.205-208). Tester E: two uvicorn processes, 30 held withdrawals → 4/30 pairs both returned 200; 4 negative `pending_withdrawal` accounts; PSP rows 20 vs 18 payments `paid`; trial balance 0. Thread/service-level 14/15 trials; two Platforms approve+approve → 2 PSP payouts. Evaluator E (`r1_race.py`): 20 pairs via two forked processes → 20/20 both succeeded, 20 negative pending accounts, 20 PSP payouts, 19 paid/1 rejected, trial balance 0.
- Counterarguments: single-process default is protected by the lock. Evaluator's hypothesis that client disconnect releases the lock while the sync handler continues: **tested by both, not reproduced** (approve socket closed at 0.5 s with a 3 s PSP sleep; reject answered 409 `not_held` after 2.51 s; 6 paid/6 payouts/0 negative; `slow_server.py`, `seed_dc.py`, `dc_*.py`).
- Final: AGREED — HIGH readiness / MEDIUM single-process default. Uncertainty: disconnect result is for one Starlette/anyio/uvicorn version; other cancellation paths (half-closed bodies, shutdown mid-request, timeouts) untested; sweeps `review_redemption` double-approve inferred from code only (Tester). Recommended (as recorded): atomic status transition (`UPDATE … WHERE status='held'` + rowcount in the ledger txn), PSP idempotency key per payment, startup guard/advisory lock for the single-writer assumption.

**TS2-002 — Multi-instance deposit-limit bypass; same-key IntegrityError → 500 (Tester MEDIUM)**
- Evaluator: AGREE-WITH-CAVEAT (R1: Python default sqlite timeout is 5 s; "no busy_timeout" imprecise); R3: agrees with the revised wording. Tester R2: **own wording wrong** — `PRAGMA busy_timeout` is 5000; the `database is locked` error came from a test sharing one connection across two threads. Retained: two Platforms (one thread each), two concurrent deposits of the full daily limit both complete 10/10 trials (2× limit); same-key concurrent → `sqlite3.IntegrityError` → 500 (`UNIQUE payments.idempotency_key`).
- Evidence: `payments.py:128-159` (pending not counted, `payments.py:138-141`), `test_probe3.py`, `test_r2_busy.py`. Final: AGREED MEDIUM, multi-instance only. Uncertainty: single-process path serialised. Disposition: counted as part of the single-writer assumption cluster (TS2-001), as recorded by agents' shared MEDIUM.
- Clerk note: the frozen Phase-A text of TS2-002 still contains the retracted "no busy_timeout" claim and the `OperationalError` evidence.

**TS2-004 — Ledger chain `hv=0` downgrade defeats keyed chain (Tester MEDIUM)**
- Evaluator: Phase 1 mentioned only that legacy hv=0 rows lack tail protection (EV2-009 part b). R1: AGREE, reproduced (E, `r1_b.py`: dropped trigger, rewrote amount to 999,999, recomputed unkeyed SHA-256, set `hv=0` → `verify_chain()==[]`); suggested folding with EV2-009 as one "ledger integrity verification is bypassable" cluster.
- Evidence: `wallet.py:88-92` (`chain_digest`, hv==0 unkeyed ✓), `wallet.py:~118-123` head MAC checked only when last row `hv==1` ✓; `test_probe1.py::test_ts2_chain_downgrade`. Counter: needs DB write with DDL (same threat model the keyed chain claims to resist); trial-balance/cache-drift checks would still flag unless the attacker also balances the counter-leg and cache (not attempted).
- Final: AGREED MEDIUM (cluster with EV2-009). Disposition recorded: verify cache vs postings in `verify_chain`, fail closed; forbid chain regression to v0.

**TS2-009 — Fail-open environment flag: any `CASINO_ENV` other than exactly "prod" disables production safeguards (Tester MEDIUM)**
- Evaluator: R1 AGREE; R3 table: LOW-MEDIUM (UNRESOLVED vs Tester MEDIUM). Tester R2: "possibly too high"; **R4: concedes LOW-MEDIUM** (consequences severe, likelihood low; needs operator typo).
- Evidence: `platform.py:43-56` `from_env` (default "prod", `.lower()` only, no strip → "Prod " passes through), `platform.py:58-61` `startup_problems` returns `[]` unless env=="prod" ✓; `sweeps_only` defaults off for non-prod ✓ (l.56); `api.py:201,352` docs/HSTS gating. `test_env_production_typo`. Final: AGREED LOW-MEDIUM (R4 concession; the Evaluator did not see R4, but R4 adopts the Evaluator's rating). Linked to EV2-018 (cash model reachable by typo). Clerk note: Tester's Phase-A line refs for this finding (`platform.py l.34-37`, `l.24-32`) do not match the snapshot (actual 43-61).

**TS2-011 — Sanctions screen exact-match; whitespace/diacritics bypass (LOW)** — Evaluator AGREE (C). Evidence `compliance.py:96-101` ✓, `test_sanctions_bypass` ("Ivan  Sanctioned" → verified). Mock list. Final AGREED LOW.

**TS2-012 — Unhandled exceptions → HTTP 500 (LOW)** — (a) unknown payment id on `POST /api/backoffice/withdrawals/{id}/review` (`payments._get` `dict(None)`, `payments.py:340-341` ✓, route `api.py:~671`); (b) unauthenticated `POST /api/client-log` with a JSON list body (`api.py:~346`). Evaluator AGREE (R1 C; R3 table "C/E"). Tester E (`test_api_500s`). Final AGREED LOW. Impact recorded: unauthenticated 500s count toward the >2% 5xx alert.

**TS2-014 — Self-excluded/newly blocked player cannot finish an open multi-step round; stake forfeited after TTL (LOW)** — Evaluator AGREE (C: `act()` calls `assert_can_play`, `games.py:572-575` ✓). Tester E (`test_selfexcluded_open_round`: balance 99,000 of 100,000). Consumer-fairness/RG design question. Final AGREED LOW. Clerk note: Tester's Phase-A cites `games.py l.243-247`, which does not match the snapshot (actual 572-575); Evaluator's reference is correct.

**TS2-015 — Public progressive pool makes olympus-gold's Grand positive-EV above a threshold (LOW)** — Evaluator AGREE-WITH-CAVEAT (R1: 24 Grand hits, wide CI); R3 verified the exact P(Grand)=5.7106e-5 (strip enumeration, lengths 50/51/51/51/50) but **not** the break-even. Tester R2 revised: RTP at seed pool 97.05% (earlier 97.56%), break-even 10,166 (95% CI 9,344–10,987), ~5% of rounds above break-even (3–8%), at pool 15,000 EV ≈ +2.8%; the Phase-A 9,070 retracted. Final AGREED LOW. Uncertainty: break-even depends on a 1.5M-round line-win MC, only one side derived it. Related EV2-013. Clerk note: frozen Phase-A text still shows 9,070 / 97.56%.

### 3.2 Evaluator-only findings from Phase 1

**EV2-002 — Package economics make purchased SC redeemable at a profit (Evaluator HIGH → MEDIUM)**
- Evaluator: HIGH in frozen report; R1 conceded to MEDIUM defect (HIGH only combined with EV2-003/TS2-017/EV2-014). Tester: PARTIALLY CONFIRMED; MEDIUM.
- Evidence: `sweeps.py:48-55` package table ✓ (p4999 51.00 SC, p9999 105.00 SC, p999 10.00 SC, p1999 20.00 SC, p199 0 SC); `playthrough_x=1`. Frozen arithmetic used roulette 0.973 and blackjack ~0.99. Tester E: baccarat banker RTP 0.9909±0.0019 (250k); blackjack crude no-split strategy 1.002±0.0045 (60k, inconclusive); one 51.00 SC bet satisfies the 1x playthrough then redeem → `pending_review`. Evaluator E (`r1_bj.py`, 300k): ≈99.8% of initial stake (−0.21±0.20 per 100) → p4999 ≈ +1.8% over price, p9999 ≈ +4.8%; p999/p1999 slightly below break-even.
- Counterarguments (Tester): margin only on the two largest packs; $5,000/day purchase limit; the real loss path is stolen card/chargeback (EV2-003) and multi-accounting; "consideration" is a legal question.
- Final: AGREED MEDIUM defect. Uncertainty: optimal blackjack with splits could exceed 99%; legal characterisation (counsel). Evidence label changed from "arithmetic only" to "C + simulated".
- Clerk note: frozen text says "Every paid package credits free SC" but `p199` carries 0 SC (✓ l.51).

**EV2-003 — No chargeback/refund/reversal/webhook handling (Evaluator HIGH)** — Tester: CONFIRMED (absence; 48 routes enumerated, no refund/chargeback/webhook route; grep no hits). Both: HIGH as production-readiness blocker, MEDIUM as code defect (platform is explicitly mock-PSP). Final: AGREED on facts; headline framing **UNRESOLVED – Tech Lead** (see §5). Tester R4 additionally proposes a separate "launch blockers" section.

**EV2-004 — Self-declared/mock age, identity, state and geo; claims skip geo (Evaluator HIGH)** — Tester: PARTIALLY CONFIRMED; MEDIUM (HIGH as launch blocker). Evaluator R1 conceded the dual rating. Evidence ✓: `sweeps.py:327,458` reward/AMOE claims call `assert_can_play` with the licence country; `compliance.py:96-101`; startup gate `platform.py:58-75`. Tester E (`test_ev004_geo_state`): claim TX → 201; DOB 1900 → 201; play from geo FR → 403; wheel claim from FR → 201; AMOE request from FR → 201; redeem from FR → 403; blocked state NY → 403. Counter (Tester): country geo is enforced on play/redeem when `CASINO_GEO_HEADER` set; start-up refuses prod without mock acknowledgements; "no ID/payout destination" true of the mock interface. Final: HIGH readiness / MEDIUM defect; framing **UNRESOLVED – Tech Lead**.

**EV2-009 — Cached balances trusted; chain verification skips cases (Evaluator LOW)** — Tester: CONFIRMED (E): cache +5,000,000 → `verify_chain()==[]`, balance 5,005,000, a 4,000,000 withdrawal accepted (held); deleting every posting of one account → `[]`. Both: LOW alone; MEDIUM as a cluster with TS2-004. Disposition: fix cache verification and fail-closed.

**EV2-010 — Monitor chain verification can raise false CRITICAL alerts (Evaluator LOW → MEDIUM)** — Evaluator frozen: LOW, not reproduced. Tester: reproduced, MEDIUM (326/386 false-broken runs in a tight loop). Evaluator R1 E: 11/60. Tester R4 frequency: ~2 plays/s → 2/293 (≈1%); ~10/s → 4/288 (≈1%); ~46/s → 59/264 (22%); tiny ledger; monitor checks ≥5 min (~288/day) → Tester extrapolation ≈3 false CRITICAL/day at a few plays/s (U). Mechanism (separate WAL snapshots for postings vs `chain_heads`, `wallet.py` verify). Final AGREED MEDIUM. Uncertainty: production traffic/ledger size.

**EV2-012 — Credit-only admin tooling; credits to suspended players; auto-uuid key (Evaluator MEDIUM → LOW-MEDIUM)** — Tester: CONFIRMED (E: credit to suspended player works; omitted key sent twice → balance 1000 from 2×500; only `/api/backoffice/credit`). Key at `platform.py:~170` ✓ (`f"adj:{uuid.uuid4()}"`). Counter: UI sends a key; above-threshold credits need a second admin. Final AGREED LOW-MEDIUM.

**EV2-013 — Progressive jackpot is off-ledger (LOW)** — CONFIRMED (C) by Tester; AGREED LOW. Related TS2-015.

**EV2-015 — Auth hardening gaps (no staff MFA, tokens in browser storage, CSP `unsafe-inline`) (Evaluator MEDIUM)** — Tester: CONFIRMED (E partial), LOW; R2: MEDIUM as readiness item, LOW as defect (no XSS found: Playwright probe over 8 back-office tabs + player page; Evaluator found none either). Evidence ✓ `api.py:267-270` CSP string. Final: AGREED, label only (MEDIUM readiness / LOW defect). Uncertainty: XSS probe limited to views opened; 75 `innerHTML` sites in `index.html` not all reviewed (Evaluator §8).

**EV2-016 — GET `/api/me` mints a referral reward; streak updated outside txn (LOW)** — Tester CONFIRMED (E): the *referee's* GET credits the referrer +25.00 SC (Evaluator wording is right but the trigger is the referee). AGREED LOW.

**EV2-017 — Batch of low-value logic gaps (LOW)** — Tester CONFIRMED (C). AGREED LOW. (a) fee difference not booked, (b) AML case closed outside money txn (`payments.py:239-241`), (c) `/api/open-round` unthrottled.

**EV2-018 — Cash-model withdrawal controls thin (Evaluator MEDIUM → LOW-MEDIUM)** — Tester CONFIRMED (C), LOW-MEDIUM; relevance raised by TS2-009 (typo reaches cash model). Tester R4 would list it among "launch blockers". AGREED LOW-MEDIUM.

**EV2-019 — Pending deposits not counted in limit; declined rows deleted (LOW)** — Tester CONFIRMED (E via TS2-002). AGREED LOW (single-process).

**EV2-022 — Global lock/in-process limiters limit scale (LOW/INFO)** — Tester: CONFIRMED facts, but "under-rated and omits the concurrency consequence"; wanted raise (see TS2-001). Evaluator R3 table: LOW (original text), superseded for the concurrency consequence by TS2-001; §7 claim withdrawn. Final AGREED LOW.

**EV2-023 — Trial balance mixes currencies; no account-type model (LOW → INFORMATIONAL)** — Tester: CONFIRMED, INFORMATIONAL (per-currency sums each 0). Evaluator R1 conceded. AGREED INFORMATIONAL.

**EV2-021 — Ledger key beside DB and doubles as seed root; no DR (Evaluator MEDIUM → LOW-MEDIUM; = TS2-016)** — Tester Phase A TS2-016 LOW (code-reading only); validation: CONFIRMED (E): from `ledger.key` + salt derived live seed (hash matched published) and predicted next dice roll exactly (69.01 = 69.01). Counter: needs read access to key + DB. Evaluator R1 conceded LOW-MEDIUM; Tester R2: TS2-017 is an easier path needing neither key nor DB. Final AGREED LOW-MEDIUM. Refs ✓ `platform.py:115` `_ledger_key`, `games.py:283-289` `_derive_seed`. Clerk note: Tester's Phase-A ref `platform.py l.91-104` does not match the snapshot (actual 115+).

### 3.3 Round-1/3 additions by the Evaluator

**EV2-024 — ETL DQ only asserts `cash_balance >= 0` (LOW)** — Tester CONFIRMED (C). Ref ✓ `etl/jobs/gold_player_balances.py:29` (Evaluator's R1 cites the file by name). Spark not run → runtime U. AGREED LOW.
**EV2-025 — `silver_payments` ordering by `event_ts desc, status_rank desc` (Evaluator LOW/INFO → final INFORMATIONAL)** — Tester: PARTIALLY AGREE (terminal statuses outrank others on ties; real ambiguity only between equal-rank statuses e.g. pending→failed) → UNVERIFIED (plausible, INFO). Not reproduced; Spark not run.
**EV2-026 — Regulatory report sums SC as money (INFORMATIONAL)** — Tester AGREE: reporting-definition question; code comment says GC excluded and SC counted deliberately. Counsel.
**EV2-027 — Bespoke slot engines lack exact-RTP tests; loose bands (LOW)** — Tester CONFIRMED (C). Evaluator E (400k): bingo-reels 0.943±0.007 vs 95%; hold&spin CIs too wide (vault-breaker 0.971±0.027, solar-scarab 0.932±0.012, bingo-boost 0.959±0.022, dragon-throne 0.985±0.011, abyss-treasure 0.962±0.036; 100k rounds). Clerk note: Evaluator's wording "the UI advertises specific RTPs" relies on the `RTPS` map that EV2-028 later withdrew as dead data (see below).
**EV2-028 — UI advertises static RTP even if staff change it (Evaluator LOW) — REJECTED/WITHDRAWN** — Tester R2: REJECT (RTPS assigned at `index.html` 1533, 2419-2420, 2668, 2691, 2780, 2969, 2999, 3471 but never read; only rendered label is "✔ Provably fair" at l.1537). Evaluator R3: "my finding as written was wrong". Clerk grep of `index.html` found assignments only, no read site; `api.py:366` returns `shooter_rtp: {}`. Companion TS2-019 INFORMATIONAL. Final AGREED rejected. Uncertainty: none recorded; if a future UI renders it the concern would apply.
**EV2-029 — Published fairness method ≠ `stream()` grammar; no cross-stream independence test (Evaluator LOW; Tester LOW-MEDIUM)** — Evidence ✓ `games.py:330` publishes `HMAC_SHA256(server_seed,'<player_id>|<client_seed>':nonce)`; correct only for `floats()` games (dice, coin, wheel, fruit-slots, crash); slots/roulette/blackjack/baccarat/mines/hi-lo/peg-drop/scratch/shooters use `stream()` with a block suffix. Tester R4: CONFIRMED (C); every game page carries "✔ Provably fair"; no test compares grammars/digests. Final: facts agreed; severity **UNRESOLVED – Tech Lead** (minor, LOW vs LOW-MEDIUM).
**EV2-030 — No per-player outcome-anomaly/win-rate monitoring (LOW-MEDIUM)** — Tester CONFIRMED with nuance: ETL AML features count cash rounds only (sweeps players not covered at all); back-office "Biggest wins" panel (`monitor._money` top-10) is a manual detective control (3,850 SC would show; 72 SC would not). AGREED LOW-MEDIUM.

### 3.4 Agreed-from-start duplicates (no severity difference; wording/evidence differences only)

| Evaluator | Tester | Both severity | Evidence difference |
|---|---|---|---|
| EV2-001 | TS2-003 | MEDIUM | Tester reproduced before reading Evaluator (3 attempts → 3 players, 0 users, 150,000 GC each). Evaluator E (`v1.py`, `abcdefgh9` → 422, 150,000.00 GC + 2.00 locked SC issued). Ref ✓ `api.py:374-393`. |
| EV2-005 | TS2-008 | MEDIUM | Evaluator C; Tester E (mock PSP made to raise; row stays `pending`, stuck lists empty). |
| EV2-006 | TS2-006 | MEDIUM | Evaluator E partial; Tester E full chain (same finance user approves AMOE and the player's redemption → `paid`). |
| EV2-007 | TS2-007 | MEDIUM | Evaluator C; Tester E. Refs ✓ `api.py:649-655` vs `667-675`. |
| EV2-008 | TS2-005 | MEDIUM | Evaluator E (edit + recompute); Tester E (tail deletion remains "intact"). |
| EV2-011 | TS2-013 | LOW | Evaluator C; Tester E (deposit key reused 1000 then 90000 → 1000). |
| EV2-014 | TS2-010 | MEDIUM | Tester E: five identical-identity registrations verified; 1,500-account sim: 39 winners vs 30 expected, 3,705 SC, mean 2.47 SC/account (arithmetic 1.90). Evaluator C + arithmetic. Both: cluster with TS2-017 is HIGH/CRITICAL in the executive view (each free account ≈70 SC; ≈1,906 SC per $49.99 pack account). |

---
## 4. Final agreement state and open record

- Final disposition table = Round 3 §(b) as amended by Round 4: all rows AGREED except the items in §5 below.
- No Round 5: the Evaluator never replied to Round 4. Positions that rest only on Tester statements: TS2-009 LOW-MEDIUM (Tester adopts Evaluator's value), EV2-029 LOW-MEDIUM (Tester only; Evaluator last said LOW), Tester's proposal to separate "launch blockers" from "defects" (EV2-003, 004, 018, 015-readiness).
- Items closed by measurement: EV2-010 frequency (but only on a tiny ledger); disconnect hypothesis (one stack version).

## 5. Remaining disputes / open questions (as recorded)
1. EV2-003 and EV2-004 headline framing: HIGH (readiness blocker) vs MEDIUM (code defect) — agreed facts, headline left to the Tech Lead (both agents).
2. EV2-029: LOW (Evaluator) vs LOW-MEDIUM (Tester) — minor.
3. Not disputes but open: EV2-015 recorded both ratings; EV2-010 production frequency (U); EV2-025 (U; Spark not run); TS2-001 other cancellation paths (U).

## 6. Clerk observations (no verdicts)
- Line references: Evaluator's cited lines matched the snapshot in every spot-check; several Tester Phase-A references to `platform.py` and `games.py` (`act` l.243-247) do not match the snapshot and appear offset. The Tester's sandbox directory is empty now, so the clerk could not diff against it.
- The Phase-1 rate-limit interruption/resume is unrecorded in the agent documents (see §1).

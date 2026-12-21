# TESTER VALIDATION REPORT — Evaluator findings EV2-001 … EV2-023 (Phase 4)
My own Phase-A findings (TS2-xxx) are frozen in TESTER_INDEPENDENT_FINDINGS.md. Evidence for every status below: tester/tests/test_val1.py, test_val2.py, test_probe*.py and the figures in TEST_EXECUTION_RESULTS.md ("Phase 4 additions"). Single reviewer; none of this is "independently verified" by a third party.

## Status counts (22 findings)
CONFIRMED 14 · DUPLICATE 6 (of my TS2 findings, all reproduced by me) · PARTIALLY CONFIRMED 2 · REJECTED 0 · UNVERIFIED 0 · NEEDS FURTHER INVESTIGATION 0.

## Per finding
**EV2-001 (MED) — DUPLICATE of TS2-003.** Reproduced independently before reading the Evaluator (3 attempts → 3 players, 0 users, 150,000 GC each; Evaluator's 15,000,000 minor = 150,000.00 GC matches). Severity MEDIUM: agree. Remediation (register+create user in one transaction, single validator) sufficient.

**EV2-002 (HIGH) — PARTIALLY CONFIRMED; my severity: MEDIUM.** Tested by simulation (test_val1): `play_baccarat` banker RTP 0.9909±0.0019 (250k rounds) vs. price/SC ratios: p4999 → 51 SC×0.99 ≈ 50.5 > $49.99 and p9999 → 105×0.99 ≈ $104 > $99.99 are arithmetically right; real service path confirmed that ONE all-in bet satisfies the 1x playthrough (`met: True` after a single 51.00 SC bet) and redemption then queues. What is NOT supported: (a) the magnitude — the edge is ≈ +1% to +4% of the price on the two largest packs only (p999/p1999 are at or below break-even at 99%), with enormous per-package variance (SD ≈ 0.95×SC amount), so it is a thin negative margin, not a HIGH-impact hole; (b) the Evaluator's blackjack "~99%" is not established — my crude no-split basic-strategy simulation gave 1.002±0.0045 per initial stake (inconclusive, policy imperfect); the roulette 97.3% figure matches (red 0.9715); (c) the actual large loss path is stolen-card/chargeback (EV2-003), not the RTP margin; (d) "consideration" is a legal question I cannot assess. Missing in the finding: no simulation, no daily-limit cap computation (deposit limit $5,000/day ⇒ ≤50×p9999 ≈ $100–200/day expected edge per account). Remediation (reprice / per-grant playthrough / risk rules) would suffice for the margin; the legal part needs counsel. Disagreement to raise: HIGH → MEDIUM; evidence label should be "C + simulated RTP", not arithmetic only. Uncertainty: real-player optimal play (blackjack with splits) could exceed 99%.

**EV2-003 (HIGH) — CONFIRMED (absence of feature).** 48 routes, none for refund/chargeback/webhook/reversal; no matching code. This is missing functionality in a platform that is explicitly mock-PSP; as a code "defect" MEDIUM, as a production-readiness blocker HIGH. I agree with HIGH only under the readiness framing — the report should say which. Remediation adequate. Uncertainty: none on facts.

**EV2-004 (HIGH) — PARTIALLY CONFIRMED; my severity: MEDIUM (HIGH as launch blocker).** Confirmed by test: state is free text (claiming TX accepted; only the literal blocked list is refused), DOB 1900 accepted, reward claims and AMOE requests skip the geo header (wheel claim and AMOE from geo=FR → 201), whereas play and redeem do enforce it (403). Not confirmed/overstated: country-level geo IS enforced on play/redeem when `CASINO_GEO_HEADER` is set, and prod start-up refuses to run without explicit mock acknowledgements, so the control gap is an acknowledged mock rather than a hidden defect; "redeem with no ID/no payout destination" is true of the mock PSP interface only. Disagreement: HIGH vs MEDIUM depends on whether mock-by-design items count as defects; EV2-003 and EV2-004 should be classified consistently (both "known absent/mocked"). Remediation (vendors, state-level geo per money action) is the correct direction but cannot be checked here.

**EV2-005 (MED) — DUPLICATE of TS2-008.** I reproduced with a raising mock PSP: row stays `pending`, stuck lists empty, retry returns pending. Evaluator labelled it C (cannot raise from mock); mine is E. Severity MEDIUM agreed.

**EV2-006 (MED) — DUPLICATE of TS2-006.** I executed the full chain: same finance user approves AMOE then approves the player's redemption → `paid` (two_person=True). Evaluator's evidence was E-partial. MEDIUM agreed.

**EV2-007 (MED) — DUPLICATE of TS2-007.** Executed: AML case opened after request, finance approves → 200 `paid`. Agree MEDIUM; Evaluator is right that the rule lives in api.py rather than the service.

**EV2-008 (MED) — DUPLICATE of TS2-005.** I additionally showed tail deletion stays "intact" via verify_audit (Evaluator edited/recomputed). Agree MEDIUM.

**EV2-009 (LOW) — CONFIRMED (E).** Cache inflated +5,000,000 → `verify_chain()` `[]`, balance reads 5,005,000, withdrawal for 4,000,000 accepted into `held`; deleting every posting of one account → `[]`. Severity LOW acceptable (needs DB write), but it should be read together with TS2-004 (hv downgrade), which the Evaluator did not find and which I rate MEDIUM: together the integrity checks have several bypasses. Remediation (verify cache in verify_chain, fail-closed) sufficient for cache; does not address the downgrade.

**EV2-010 (LOW) — CONFIRMED (E); my severity: MEDIUM.** Evaluator marked it unreproduced; I reproduced it: with one writer thread playing continuously, **326 of 386** monitor-style verifications on a read-only connection flagged an UNTAMPERED ledger as broken. Real traffic is slower than my tight loop, so frequency in production is UNVERIFIED, but the mechanism is shown, produces CRITICAL alerts (webhook/email) and a red dashboard, and trains operators to ignore the one alert that matters. Raise severity to MEDIUM.

**EV2-011 (LOW) — DUPLICATE of TS2-013.** Reproduced (deposit key reused with 1000 then 90000 → both return 1000; withdrawal 500 vs 700 → 500). Agree LOW.

**EV2-012 (MED) — CONFIRMED (E); my severity: LOW-MEDIUM.** Executed: credit to a suspended player accepted; omitted `idempotency_key` sent twice → two credits (balance 1000 from 2×500); only one back-office credit route, no debit/reversal. "Credit-only" is a real operational gap, but credits above the threshold already need a second admin and the UI sends a key, so impact is bounded. Remediation adequate.

**EV2-013 (LOW) — CONFIRMED (C).** Pool lives in `jackpots`, no ledger liability account. Agree LOW. Related to my TS2-015 (public pool is +EV above ≈9,070), which the Evaluator missed.

**EV2-014 (MED) — CONFIRMED (E); equals TS2-010 plus a stronger claim.** Identity de-dup absence reproduced earlier. The locked-bonus arithmetic is validated by simulation: 1,500 fresh accounts, one 2.00 locked-SC bet each at dice target 2 → 39 winners, 3,705 SC redeemable (2.47 SC/account vs 1.90 expected; +1.6σ), and every winner already satisfied playthrough (locked-only play creates no requirement), so only manual redemption review stands between a free account and cash. This makes the finding more serious than "bonus farming": the "locked, never redeemable" bonus is a ~$1.9/account EV cash channel. I rate MEDIUM (agree) — would be HIGH if manual review/KYC were absent. Rate limit 20 signups/h/IP is the only brake.

**EV2-015 (MED) — CONFIRMED (E partial); my severity: LOW.** CSP contains `'unsafe-inline'`; staff login is password-only; tokens in local/sessionStorage (grep). No XSS found by me (Playwright probe), so no demonstrated exploit chain. Hardening gap; MEDIUM only for no staff MFA in a production money back office.

**EV2-016 (LOW) — CONFIRMED (E).** A GET /api/me made by the *referee* credited the referrer +25.00 SC (200 → 2,700). Note the Evaluator's description ("GET /api/me can mint a referral reward") is right but the trigger user is the friend, not the beneficiary. Streak-update-outside-transaction confirmed by code (sweeps.py claim). LOW agreed.

**EV2-017 (LOW) — CONFIRMED (C).** (a) fee difference not booked (SC and USD are different currencies; no fee posting), (b) AML case close outside money txn (payments.py l.239-241), (c) `/api/open-round` unthrottled: all verified by reading. LOW agreed.

**EV2-018 (MED, cash model only) — CONFIRMED (C); my severity: LOW-MEDIUM.** Withdrawal path has no destination binding/limits and a lifetime wagering test (payments.py l.199-201). Reachable only with non-prod env or sweeps_only=0 — but my TS2-009 shows a one-word env typo (`production`) reaches it, which raises its practical relevance; the Evaluator did not link them.

**EV2-019 (LOW) — CONFIRMED (E via TS2-002).** Pending deposits are not counted (and the concurrent bypass 300,000 vs 100,000 limit is reproduced under two instances), declined rows are deleted. LOW agreed for the single-process path.

**EV2-020 — unused (merged into 013).**

**EV2-021 (MED) — CONFIRMED (E); my severity: LOW-MEDIUM.** Facts all hold: ledger.key beside casino.db, same key keys the chain MAC and the seed (HMAC(key,"serverseed|enc1:<salt>")), no backup/DR tooling (grep for backup/restore finds only the code comment). **I executed the prediction the Evaluator did not**: from key+salt I derived the live seed (matches the published hash) and predicted the next dice roll exactly (69.01 = 69.01). Skepticism: the exploit needs read access to the data dir (key + DB), the same access that already compromises ledger integrity; DB alone yields only a salt. So the incremental harm is a fairness leak by an insider/backup holder, not a remote player attack. Evaluator's MEDIUM is defensible only as "single key, single point of failure"; I would call it LOW-MEDIUM. Remediation (separate keys, KMS, escrow) sufficient; loss of key still unrecoverable without DR.

**EV2-022 (LOW/INFO) — CONFIRMED (facts); my severity: raise (see TS2-001).** The global asyncio lock is the *only* thing making status check→pay→post sequences safe. The Evaluator's §7 statement that with multi-process deployment "BEGIN IMMEDIATE still protects the DB" is wrong in effect: I reproduced money creation/double payout with two uvicorn processes (4 of 30 pairs) and 2 PSP payouts for one withdrawal on two instances. Executive-summary sentence "no way to create/destroy value through the API was found" holds only for the single-process default. This finding as written is under-rated and omits the concurrency consequence.

**EV2-023 (LOW) — CONFIRMED; my severity: INFORMATIONAL.** `trial_balance()` sums all currencies; per-currency sums are each 0 in my test (USD 0, GC 0, SC 0), so it is a reporting-design observation, not a defect.

## Evaluator misses (my TS2 findings absent from its report)
- **TS2-001 (HIGH)** concurrent approve/reject → money creation and double PSP payout under >1 instance (Evaluator explicitly asserted the opposite in §7/§2).
- TS2-002 (MED) multi-instance deposit-limit bypass, same-key IntegrityError 500, no busy_timeout (Evaluator noted only pending-not-counted in EV2-019).
- TS2-004 (MED) hv=0 downgrade defeats keyed chain (Evaluator mentions legacy hv=0 lacking tail protection but not the attacker-driven downgrade).
- TS2-009 (MED) `CASINO_ENV=production`/any non-"prod" value disables all prod safeguards.
- TS2-011 (LOW) sanctions whitespace bypass; TS2-012 (LOW) unhandled 500s; TS2-014 (LOW) self-excluded open round forfeiture; TS2-015 (LOW) progressive pool +EV.
- TS2-016 (key beside DB) is covered by EV2-021; TS2-003/005/006/007/008/010/013 are covered (duplicates above).

## Evaluator findings I did not find in Phase A
EV2-002 (economics), 003, 004 (as a rated control gap), 009 (cache part), 010 (false chain alerts), 012, 013, 015, 016 (GET mints reward), 017, 018, 019, 022, 023. All except 002/004 were confirmed by my Phase-4 tests; 002/004 partially.

## Other cross-checks
- Test counts: Evaluator 304 passed (test_ui_flow not run); I ran all 314 (incl. test_ui_flow and Spark) → 314 passed; consistent, no contradiction.
- Overall: the Evaluator's report is accurate on facts where I could test them (no outright false finding), but weighted toward compliance/design gaps and missed the concurrency/deployment-assumption defect and the monitor false-alarm severity.

## Remaining uncertainty
Real-world RTP of blackjack with optimal play/splits, frequency of EV2-010 under realistic traffic, legal characterisation in EV2-002/004, whether the product owner treats mock-by-design gaps as defects, and the client-disconnect behaviour of the global lock (could expose TS2-001 on a single instance — untested).

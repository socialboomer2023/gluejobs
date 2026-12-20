# Audit fixes applied (user-authorized: FM-001, FM-002, FM-003, FM-005)

Pristine audited source remains untouched in `audit_workspace/src_original/casino-demo`.

## FM-001: outcomes shared across accounts
- `casino/games.py`: RNG input is now `HMAC_SHA256(server_seed, "<player_id>|<client_seed>:<nonce>")` for single-step and multi-step games (new `_entropy_seed`). `fairness()["method"]` documents it. Stored `client_seed` is unchanged, so rounds stay verifiable.
- Not covered: colluding accounts can no longer share a stream, but the plaintext seed in the DB (FM-023), per-player nonces and the other findings are unchanged. Rotate the server seed after deploying. Rounds recorded before this change cannot be replayed with the new formula.
- `tests/test_security_ops.py:144`: the test that pre-computes a winning seed now uses `_entropy_seed` (formula change only).

## FM-002: Fruit Fiesta 100 RTP
- `casino/slots.py:689`: pay scale 0.983 -> 0.83. Exact enumeration: RTP 1.1499 -> 0.9636 (siblings 0.94-0.97; README claim 95-96.5% now true).
- Not done: `monitor.py` EXPECTED_RTP still covers only 6 games; the loose 0.7-1.3 band in `tests/test_video_slots.py` is unchanged. Exact-RTP check added in new test.

## Tests
- New: `tests/test_audit_fixes.py` (cross-account independence, verifiability, exact RTP of Fruit Fiesta 100).
- Full suite (excl. Spark e2e): all pass after the one test adaptation above. Spark e2e not re-run.
- The Tester's exploit tests that asserted the defect (identical streams, scout wins) now show the defect gone.


## FM-003: stored XSS in the back office
- Root cause: `esc()` writes `&#39;` for a quote, but inline `onclick="credit('${esc(name)}')"` is decoded by the browser BEFORE the JS runs, so a username like `x');...//` broke out of the string.
- `casino/web/backoffice.html`: new `ja()` helper (JSON string literal, then attribute-escaped); all 17 inline-handler arguments now use `${ja(x)}` instead of `'${esc(x)}'`.
- `casino/auth.py`: usernames restricted to `[a-z0-9._-]{3,32}` (defence in depth; applies to new accounts only; existing accounts in a live DB should be reviewed).
- `casino/web/index.html`: `ME.name` is now escaped in the player UI pill (self-XSS).
- Not done: no Content-Security-Policy (the back office relies on inline script/handlers); full move to `addEventListener` + CSP is still recommended.

## FM-005: two-person approval gaps
- `casino/platform.py`: `TWO_PERSON_SETTINGS = frozenset(sweeps.DEFAULTS)`: every sweepstakes setting (incl. wheel, tasks, streak, amoe, age_min) needs a second admin; new settings are covered automatically. Audit entries for setting changes now record old and new values.
- `casino/sweeps.py`: hard ceilings on any single free grant (`MAX_SC_GRANT` 100.00 SC, `MAX_GC_GRANT` 1,000,000.00 GC) in settings validation.
- Not done (other findings): sub-threshold finance credits (FM-006), role separation for payouts, issuance-rate alerts (FM-028).
- `two_person=False` still lets one admin change everything; keep it on in any real deployment.

## Tests (updated)
- `tests/test_audit_fixes.py`: 27 tests (RNG, RTP, XSS encoding executed in node, username validation, two-person coverage, caps, audit values).
- `tests/test_sweeps.py::test_http_signup_play_store_redeem` was outcome-dependent on the old shared seed; it now derives the expected balance from the round result.
- Full suite excl. Spark e2e: all pass after these adaptations. Spark e2e not re-run.

## FM-004: one half-open POST froze the whole platform
- `casino/api.py` `serialize` middleware now reads the full request body BEFORE taking the global lock (10 s timeout -> 408, >1,000,000 bytes -> 413, client disconnect handled) and exempts `/healthz` from the lock. Verified live against uvicorn with the Tester's probe: `/healthz` 0.0036 s while a half-open POST is pending (was an 8 s timeout).
- Also closes TS-028 (no body-size limit). Not covered: slow *headers* are handled by the server/proxy, not by this code; a reverse proxy with request timeouts is still recommended.
- The lock itself remains (SQLite single-writer); it is still the only thing masking EV-014 (double payout across processes), so do not run multiple workers.

## FM-007: AML hold control defeated
- `casino/payments.py`: approving or rejecting a withdrawal no longer closes all AML cases. Approving while any case is open raises `aml_case_open` unless `aml_override=True`; the API grants that only to admins (finance still cannot release an AML-held cash withdrawal). Rejecting closes only the automatic `low_wagering_before_withdrawal` case for that request (funds are returned; the ratio is re-checked on each request); all other cases stay open.
- `casino/sweeps.py`: releasing a held redemption no longer closes cases.
- `casino/compliance.py`: `escalated` cases still block (`open_cases` includes them); new `resolve_case` is the only way to close a case (`cleared_by_<staff>` / `reported_by_<staff>`), exposed as admin-only `POST /api/backoffice/aml-cases/{id}/resolve` with a mandatory note, audited. Monitor counts open+escalated.
- Back office: admins get [clear] / [mark reported] links on a player's open cases.
- Behaviour change to be aware of: after an override-approved payout the case stays open and holds that player's later withdrawals until an admin resolves it.

## FM-008: self-exclusion could be shortened
- `casino/compliance.py` `self_exclude`: extend-only (`until = max(new, current)`). No path lifts an exclusion; an expired one can be replaced. Any "revoke exclusion" feature should be a deliberate, staff-approved, cooling-off flow.

## Tests
- `tests/test_audit_fixes.py` now has 36 tests (adds half-open/oversize requests against a live uvicorn thread, extend-only exclusion, AML override/case semantics, API roles). `tests/test_sweeps.py` AML test updated for the new semantics.

## FM-006: finance segregation of duties
- `casino/platform.py`: unapproved staff credits are now capped cumulatively, not per call. In any rolling 24 h, one staff member's unapproved credits and one player's unapproved credits (any staff) may total at most `credit_approval_threshold` (1,000.00; GC on sweepstakes counted at 1/100); anything beyond that needs a second admin (the existing approval flow, which already blocks self-approval). Approved credits do not consume the cap. New `staff_credits` table (created automatically) records maker and approver.
- Segregation of duties: whoever credited a player (or approved a credit to them) cannot approve that player's cash withdrawal or redemption (`segregation_of_duties`). Rejecting is still allowed (it only returns funds). Applies when `two_person` is on.
- Not done: a per-staff hard daily ceiling even with approvals, reason taxonomy, issuance-rate alerts (FM-028), identity uniqueness / multi-account (FM-036).

## FM-009: stuck payouts and deposits
- Unexpected PSP failures no longer surface as a bare 500 with a silent stuck row: deposits stay `pending`, payouts stay `paying` (funds stay ring-fenced) and the caller gets `payment_unconfirmed` / `payout_unconfirmed`.
- New resolver (`PaymentService.resolve_stuck`, `SweepsService.resolve_stuck`, `Platform.bo_resolve_stuck`): asks the PSP what actually happened (`psp.lookup(merchant_ref, direction)`; a real adapter must implement it against the provider's status API) and books it with the SAME idempotency keys as the normal path: PSP paid -> booked as paid; PSP has no payout -> compensating reversal returns funds (status `failed`); deposit charged -> credited; not charged -> `failed`. More than one PSP record, or an amount/currency mismatch -> refused for manual handling. Never retries a payout blindly.
- API: `GET /api/backoffice/stuck-payments` (finance), `POST /api/backoffice/stuck-payments/resolve` (admin); with `two_person` on it needs a second admin's approval (approval kind `stuck_payment`) and is audited.
- Also: `fee_pct` is validated to 0-50 (TS-016: a 100% fee wedged a payout).
- Not done: sweeps *purchases* stuck in `pending` after a PSP charge are not covered by the resolver; no back-office UI for the stuck queue yet (API only); no automatic timeout/scheduler; the MockPSP lookup stands in for a real provider status API.

## Tests
- `tests/test_audit_fixes.py`: 50 tests (adds credit-splitting caps, segregation of duties, stuck withdrawal/deposit/redemption resolution in both PSP outcomes, idempotency, ambiguity refusal, maker-checker).

## Collateral updates (needed by the fixes above)
- `casino/api.py`: simulator-only legacy review route takes `?aml_override=true` (refused in prod); `simulator/simulate.py` uses it for the large-depositor release. Spark e2e: 13 passed.
- `tools/e2e_audit.py` (the 286-check audit script): fixture funding now uses `admin_credit` (FM-006 caps repeated `bo_credit`); AMOE setting change goes through second-admin approval (FM-005); AML release no longer closes the case, an explicit admin resolve does (FM-007); whale funding raised because outcomes are now player-specific (FM-001). Result: 288/288 checks pass (two checks added).
- Final status: pytest 214 passed (excl. Spark e2e) + Spark e2e 13 passed + e2e_audit 288/288.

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

# Audit fixes applied (user-authorized: FM-001 and FM-002 only)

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
- Remaining audit findings (FM-003..FM-058) are NOT fixed.

# TESTER COVERAGE GAPS (Phase A)

## What I covered (depth)
- Read in full: casino/{wallet,payments,compliance,platform,api,auth,staff,security,infra,monitor,coins,sweeps,games,money}.py, table_games.py (game logic), key parts of slots.py (TitanGold, base engine), web/backoffice.html escaping layer, etl/common.py, gold_ggr, recon, silver_wallet, tools/create_staff.py, run_trial.bat.
- Executed: existing 314 tests; role matrix; Playwright XSS probe; multi-thread, two-instance and two-process HTTP race tests; statistical RTP for single-round games; jackpot EV Monte-Carlo.

## Gaps (not tested or only skimmed) — treat as UNVERIFIED
1. casino/slots.py: hold-and-spin games (vault-breaker, solar-scarab), bingo-reels, abyss-treasure, dragon-throne, nine "blitz" slots — math not independently verified (I relied on the existing exact-RTP tests, which I judged but did not re-derive). Factor-scaled RTP setting (75–96%) only spot-read.
2. Table games: blackjack / multihand / pairs / video-poker / mines / hi-lo / baccarat / fish RTP not simulated; I code-read the rules (no defect noted) but a baccarat probe errored on my own params and was not rerun.
3. web/index.html (3,479 lines): only the XSS probe and grep of escaping helpers; no review of client-side result handling, race of double-click submits, or every innerHTML sink.
4. ETL: only common.py, GGR, recon, silver_wallet read; other silver/gold jobs (AML/RG features, regulatory report), bronze ingest, DQ severity logic not reviewed; ETL correctness under late/duplicate events not fuzzed. Spark pipeline via `/api/backoffice/run-pipeline` not executed (blocks all play by design).
5. Concurrency: middleware behaviour on client disconnect/cancellation (could let a handler thread outlive the lock) UNVERIFIED; sweeps `review_redemption` double-approve race inferred from code; shared-connection cross-thread statement interleaving (non-locked reads during another thread's transaction) not demonstrated.
6. Security: no brute-force/rate-limit timing tests, no password-hash timing, no header-spoofing tests for `trust_proxy`/`geo_header`, no CSRF/CORS probing, no fuzzing of pydantic inputs beyond a few cases; token/session expiry paths only code-read.
7. Database: migrations from older schemas (ALTER paths) not exercised; backup/restore and ledger.key loss not tested; FK behaviour for orphan players not examined.
8. Payments: refunds/chargebacks/reversals after `paid` do not exist as features (no code path) — absence noted, not tested; settlement-file ingestion with malformed CSV not tested.
9. Compliance: geo/KYC/age are mocks by design; real-vendor behaviour untestable here.
10. Everything above in "Findings" was reproduced by me only; none has been independently verified by a second party. Severity ratings are my judgement.

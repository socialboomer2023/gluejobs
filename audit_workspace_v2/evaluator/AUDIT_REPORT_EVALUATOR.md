# WINDFALL — Independent Production-Readiness Audit (EVALUATOR, v2)

Snapshot audited (read-only): `/home/user/gluejobs/audit_workspace_v2/src_fixed/casino-demo`. Sandbox copy: `evaluator/sandbox/app`. Throwaway script: `evaluator/sandbox/v1.py`.
Independence: I did not read the earlier audit, any Tester/Techlead/Debate material, or AUDIT_FIXES.md. Comments in code referencing "audit/FM-xxx" were treated as claims and re-tested.
Verification labels: **E** = VERIFIED-BY-EXECUTION, **C** = VERIFIED-BY-CODE-READING, **U** = UNVERIFIED. Nothing here is "independently verified" — this is a single-reviewer assessment (see Limitations).
Not legal advice. No statement here declares the platform legal or illegal.

## 0. Coverage actually achieved (honest)
Read in full: casino/{money,wallet,security,auth,infra,api,platform,compliance,payments,games,coins,sweeps,staff,monitor,table_games}.py, config/jurisdictions.json, requirements*.txt, Makefile.
Read partially / skimmed: casino/slots.py (engine, TitanGold jackpot, ClassicBlitz, validation; hold&spin and bingo bodies not line-audited), web/backoffice.html and web/index.html (grep-level review of storage, innerHTML, escaping, idempotency-key generation only; not a line-by-line read of 3,479 lines), etl/ (recon job read; other jobs only by size/grep), tools/ and simulator/ (grep only), tests/ (executed; not reviewed one by one), docs (README head only), .bat files (not reviewed).
Executed: `pytest tests` (excluding tests/test_ui_flow.py, not run) → **304 passed** in 312 s. Plus my own script `sandbox/v1.py` (results below).
No RTP simulation of slots was performed by me (RTP claims are **U**).

## 1. Repository assessment
Python/FastAPI single-process app, SQLite (WAL), double-entry ledger in `wallet.py`, sweepstakes coin layer (`coins.py`/`sweeps.py`), cash-model payments (`payments.py`), staff back-office, PySpark ETL fed by an outbox→JSONL event bus. Mock PSP, mock KYC, mock geolocation. Production start-up refuses to run unless the operator sets `CASINO_ALLOW_MOCK_PSP/KYC/NO_GEO` flags (`platform.py:58-75`) — i.e. the code itself states it is not production-integrated. Default env is `prod` with `sweeps_only=1` (`platform.py:48,56`), so the **sweepstakes model is the primary target; the cash model is reachable only with CASINO_ENV=dev/non-prod or sweeps_only=0**.
Positive: strict integer money types (`api.py:56`), integer minor units, ledger append-only triggers, keyed hash chain, outbox pattern, maker-checker, hashed tokens, PBKDF2 600k, rate limiters, body-size/timeouts, 304 passing tests.

## 2. Architecture assessment
- Single global asyncio lock serialises every request (`api.py:206-262`); correct for SQLite consistency, but throughput = one writer; the ETL admin endpoint (`api.py:727`) blocks all play. In-memory rate limiters and metrics are per-process (documented). Not horizontally scalable; no DR/backup/restore tooling or runbook found (EV2-021).
- One shared sqlite connection used across threadpool threads protected by `Wallet._lock` (RLock) + the global lock; many writes happen in autocommit outside `atomic()` (e.g. `payments._insert`, `_set_status`, `PlayerService` writes, `staff.audit`) — each statement is individually durable, so multi-step flows (deposit: pending row → PSP → ledger) rely on stuck-payment tooling, not transactions.
- Business logic is spread across `platform.py`, `api.py` and service classes (e.g. the "admin escalates on open AML" rule is enforced in `api.py:653,672`, not in the service — EV2-007).
- Ledger has no chart of accounts / normal-balance model; sign conventions differ by flow (EV2-023).

## 3. Gaming functionality assessment
- RNG: HMAC-SHA256(server_seed, "player|client_seed:nonce[:block]"); seed hash published; seed revealed on rotation; rotation refused while rounds are open (`games.py:308`). Outcomes are fixed at deal for multi-step games (deck/mines/hi-lo cards in server state; `_public` view only). I found no way for a client to alter outcomes or see hidden state (C). A failed bet (insufficient funds) rolls back the whole round incl. nonce (C: `atomic()` wraps `play_game`).
- Money math uses Decimal floor (`money.py`); some games still use float (`slots.py` `int(total+1e-6)`, `BlackjackPro int(stake*2.5)`) — bounded, floor-biased in house favour (C, LOW; not reported as a finding).
- Server seed is derived from the **ledger key** (`games.py:271-289`) — see EV2-021.
- Jackpot pool is an off-ledger counter (EV2-020).
- RTP claims (96–99%) are design claims; I did not independently simulate (U). Monitor has a z-test only for 6 fixed-math games plus a ">100%" safety net (`monitor.py:25,257`).

## 4. Sweepstakes compliance assessment (assumptions: US-based operator, US-state players, GC purchasable, SC "free", SC redeemable 1 SC = $1)
Technical observations (category 1 unless stated): state eligibility is self-declared at signup and never re-checked against location (EV2-004); country-level geo only; reward/AMOE claims skip request geolocation (`api.py:505-517`, `sweeps.py:327,458`); AMOE exists with equal grant (5.00 SC) and per-day cap (C), but AMOE grants are per account and need manual approval; official rules/ T&C text not in repo (category 3); SC bundled into paid packages at ≥1 SC per $ (EV2-002) — category 2/5 (counsel); tax reporting (1099/W-9) absent (cat. 3/4/5); no payout-destination/identity match for redemptions (EV2-004); BANNED_BY_LAW list is hard-coded "retrieved 19 Dec 2026" from a website tracker (`sweeps.py:26-28`) — cat. 4/5; no chargeback/refund/clawback (EV2-003); no player-facing self-exclusion for sweeps coin purchase limit beyond `daily_deposit_limit` (exists, `sweeps.py:290`) (C).

## 5. Cash gaming compliance assessment (assumption: licensed real-money jurisdiction; code uses fictional JUR-A/B)
Reachable only outside prod defaults. Present: KYC gate (mock), daily deposit limit with cooling-off for increases, self-exclusion extend-only, suspension, AML rules (large deposit, low wagering), wagering ratio before withdrawal, maker-checker, held withdrawals. Missing/weak: real KYC/age/sanctions (mock list of two names, `compliance.py:43`), payout destination/instrument matching, withdrawal limits/min, bonus/promo balances (cash model has none — cat. missing), reality checks / session time limits / loss limits (none found), chargeback/refund, regulator reporting is ETL-only (cat. 3), no licence-specific rule set (`jurisdictions.json` is fictional). See EV2-018.

## 6. Monetary workflow assessment (summary table)
| Flow | Entry point | Records | Atomic? | Retry-safe? | Notes |
|---|---|---|---|---|---|
| Cash deposit | POST /api/deposit → `payments.deposit` | payments(pending→completed), postings clearing→player | Intent row & PSP call are NOT in a txn; ledger+status ARE (`_complete_deposit`) | Idempotent by key (payment-level), ledger key `dep:{id}` | replay doesn't compare body (EV2-011); pending not counted in limit (EV2-019) |
| Coin purchase | POST /api/store/purchase → `sweeps.purchase` | sweeps_purchases, USD postings, GC/SC issuance | ledger part atomic | key replay returns row | non-ConfirmedPSP error leaves pending forever, no recovery (EV2-005); no refund/chargeback (EV2-003) |
| Wager/settle | /api/play, /api/act | bet+win postings, game_rounds, outbox | Yes, one txn | nonce prevents replay; no client round-id | OK (C, E via tests) |
| Sweeps bonus/reward | /api/rewards/claim, AMOE, signup | issuance postings, sweeps_claims | Yes (`_claim` atomic) | PK(player,kind,period) | streak counter update outside txn (EV2-016) |
| Redemption | /api/redeem → review → `_pay` | SC→pending, then pending→sc_redeemed + USD prize_payout | request atomic; payout: 'paying' committed before PSP | `redeem-pay:{rid}` key; status gate | AML override gap (EV2-007); fee not booked (LOW) |
| Cash withdrawal | /api/withdraw | cash→pending_withdrawal, then paid / reversal | yes | status gate | no destination (EV2-018) |
| Refund / chargeback / reversal of deposits | none | none | — | — | MISSING (EV2-003) |
| Failed payment | declined: payments row DELETED, `payment_attempts` row kept | | | | OK but row deletion noted (EV2-019) |
| Duplicate webhook | no webhook endpoints exist | | | | N/A — MISSING functionality; PSP is a mock |
| Admin adjustment | /api/backoffice/credit | admin_adjustment/staff_credit posting, audit, staff_credits | yes | caller key; **auto-uuid if omitted** (UI sends one) | credit-only, no reversal (EV2-012) |

## 7. Wallet & ledger audit (highest priority)
Strengths verified (C/E): every txn zero-sum (`wallet.py:post`), per-txn UUID, unique idempotency key with conflicting-replay detection (legs/type/currency/player compared), append-only triggers on postings/transactions, keyed per-account hash chain + MAC'd chain heads, outbox in same txn, no_overdraft enforced inside txn, FK enforced. Wallet ledger tampering by editing a posting is detected (E in existing tests; I did not re-run a posting-tamper test).
Weaknesses: (a) `account_balances` cache is trusted by `balance()`/no_overdraft; I raised a player's cached balance by 5,000,000 directly in the DB and `verify_chain()` returned `[]` (E, `v1.py`) — only the monitor's drift query catches it (EV2-009). (b) `verify_chains` skips head check when all rows of an account were removed, and unkeyed legacy hv=0 rows have no tail protection (C, EV2-009). (c) Trial balance sums all currencies together (USD cents + GC + SC units) — each txn is single-currency so it works, but no per-currency trial balance (EV2-023). (d) SC redeemable liability is not recognised in the USD books until redemption. (e) Idempotency `same` check ignores `ref_id`/jurisdiction (LOW).
Can balances diverge from ledger? Only via direct DB writes (cache) — detectable by monitor drift; via code paths, I found none. Concurrency: serialised by global lock + RLock + BEGIN IMMEDIATE; multi-process deployment would break the assumption that the in-process lock is the only writer protection (BEGIN IMMEDIATE still protects the DB) (C).

## 8. Security assessment
AuthN: PBKDF2-600k, constant-work login, hashed session tokens, per-pair + per-user + per-IP rate limits, logout-everywhere. AuthZ: staff roles enforced per route; player routes derive player from token (no IDOR found: all player endpoints use `me()`; backoffice routes are staff-gated). SQL: parameterised everywhere I read (the `redemption_queue` f-string only interpolates `?` placeholders). CSRF: bearer header, not cookies → not applicable. SSRF: only the optional alert webhook URL from env. Webhooks: none exist. Weaknesses: no MFA for staff (EV2-015), tokens in browser storage + CSP `'unsafe-inline'` (EV2-015), unkeyed audit chain (EV2-008), ledger/seed key coupling (EV2-021), signup logic gap (EV2-001), multi-account (EV2-014). No exploitable XSS demonstrated: user-supplied strings I traced (`name` via `escH`, username constrained by regex, staff pages use `esc`) are escaped; with 75 `innerHTML` sites in index.html I could not review all (U).

## 9. Database integrity assessment
SQLite with FKs on, UNIQUE keys on idempotency; schema evolves via ad-hoc `ALTER TABLE` at start-up (no migration framework/versioning) (LOW); `payments`, `sweeps_*`, `players` rows are mutable (status columns) with no history tables — state changes recorded only through outbox events/audit (LOW); no CHECK constraints on amounts/status (LOW); declined deposit rows are physically deleted (EV2-019); `audit_log` and `approvals` mutable (EV2-008).

## 10. Financial reconciliation assessment
ETL recon (`recon_psp_settlement.py`) compares settled `payments` (completed/paid) vs PSP settlement CSV with break types; good design. Gaps: PSP "file" is produced from the same SQLite DB by `MockPSP.export_settlement_files` (so recon proves nothing about a real PSP; U for real adapter); coin purchases appear only through `payment.deposit` events and unresolved 'pending' purchases are never listed (EV2-005); no recon of SC/GC supply vs issuance accounts beyond ledger sums; ETL run is manual from the back-office and blocks play (`api.py:727`); no scheduled job/alerting for recon breaks (C). I did not execute the ETL (Spark) in this audit (U for ETL correctness).

## 11. Legal & regulatory risk register (categories: 1 confirmed technical noncompliance with the platform's own stated rules/controls; 2 potential legal exposure; 3 missing evidence/documentation; 4 jurisdiction-dependent; 5 requires counsel). Assumptions: US sweepstakes operator selling GC with free SC; cash model hypothetically licensed.
| # | Item | Cat. | Basis |
|---|---|---|---|
| L1 | SC distributed with purchased packages at ≥1 SC/$ with 1x playthrough (EV2-002) — purchase may be viewed as consideration for redeemable value | 2,4,5 | `sweeps.py:48-55` |
| L2 | Eligibility by self-declared state; no geolocation to state level; no address KYC (EV2-004) | 1 (vs. its own blocked-state control), 2,4 | `api.py:312`, `sweeps.py:194-205` |
| L3 | Age/identity are mock; DOB self-declared; startup requires explicit ack flags | 1 (documented mock), 4 | `compliance.py:96`, `platform.py:58` |
| L4 | Official rules / AMOE instructions: address is a placeholder `SET THE MAILING ADDRESS…` (`sweeps.py:60`); no official rules document, void-where-prohibited text, odds/disclosures in repo | 3,5 | |
| L5 | Tax reporting (W-9/1099, withholding) and prize record-keeping absent | 3,4,5 | none in code |
| L6 | AML: rules exist (large deposit, low wagering, ETL features) but no SAR workflow beyond case status; sanctions = 2-name mock | 1,4,5 | `compliance.py:43,224` |
| L7 | Privacy: PII (name, DOB) stored plaintext; no retention/deletion/DSAR mechanism; client-log prints user agent strings | 3,4,5 | `compliance.py:15`, `api.py:347` |
| L8 | Responsible gaming: deposit limit, self-exclusion exist; no loss/time limits, reality checks, cool-off for sweeps coin play; self-exclusion not enforced on rewards claim? (it is, via `assert_can_play`) | 4 | |
| L9 | Chargeback/refund & consumer-protection process absent | 2,3 | EV2-003 |
| L10 | Blocked-state list is hard-coded from a third-party tracker; must be counsel-maintained | 4,5 | `sweeps.py:26` |

## 12. Missing-functionality register
Real PSP adapter & webhooks (signature, replay window, event dedup); chargeback/refund/dispute handling & clawback; admin debit/reversal of credits; real KYC/IDV/sanctions/PEP; geolocation (state-level) & device/IP risk; multi-account/duplicate-identity detection; staff MFA and IP allow-listing; payout destination binding; tax forms/reporting; official rules & disclosures; data-retention/DSAR; backup/DR/HA; per-currency & per-account-type financial statements; loss/time limits & reality checks; scheduled reconciliation & alerting; migration framework; load/soak tests (tests exist for stress tooling in `tools/`, not run by me).

## 13. Critical defect register
No CRITICAL defects were confirmed. Closest candidates are the HIGH items EV2-002, EV2-003, EV2-004.

## 14. Findings
(Line numbers refer to the snapshot.)

### EV2-001 — Signup is not atomic with credential creation; orphan accounts get minted coins
- Severity: MEDIUM · Module: API/Auth/Platform · Files: `casino/api.py:374-393`, `casino/auth.py:44-55`, `casino/platform.py:130-152`
- Description: `/api/signup` validates password length ≥8 (`api.py:381`) and username only for availability, then calls `P.register(...)` (which commits the player, coin accounts and the signup bonus), and only afterwards `AuthService.create_user`, which requires ≥10 characters and a username regex (`auth.py:44-49`). A 8–9-char password or a username failing the regex returns 422 **after** the player and bonus were committed.
- Evidence (E, `v1.py`): signup with password `abcdefgh9` → 422, but `players=1, users=0`, and 15,000,000 GC minor units issued (150,000.00 GC + 2.00 locked SC) to an account nobody can log in to; bad username `Bad Name!` → 422 and a second orphan player.
- Business impact: orphan players with live coin balances, signup-bonus accounting skew (`gc_outstanding`/`sc_locked_outstanding`), polluted AML/KYC/ETL population, repeatable at 20 signups/h/IP. Financial impact: bounded (locked SC not redeemable until won; unreachable). Legal: inflated "registered users" metrics.
- Reproduction: run `sandbox/v1.py`. Remediation (documentation only): do user creation + player registration in one `wallet.atomic()`; unify validation (single source); validate before side-effects.
- Verification: E · Confidence: High

### EV2-002 — Package economics make purchased SC redeemable at a profit/par; 1x playthrough is not a meaningful barrier
- Severity: HIGH · Module: Sweepstakes · Files: `casino/sweeps.py:48-55,276-322,502-544`, `casino/coins.py:91-93`, `casino/table_games.py` (RTP of roulette/blackjack)
- Description: Every paid package credits free SC; p9999 = $99.99 → 105.00 SC, p4999 = $49.99 → 51.00 SC, p999 = $9.99 → 10 SC. SC are redeemable 1:1 in USD after 1x playthrough (`playthrough_x=1`). With documented game RTPs (roulette 97.3%, blackjack ~99%), expected redeemable value of p9999 ≈ 105×0.973 ≈ $102.2 > $99.99 price; p4999 with blackjack ≈ 51×0.99 ≈ $50.5 > $49.99. Redemption limits ($3,000/day) and manual review are the only brakes. Combined with no chargeback handling (EV2-003) this is a card-testing/stolen-card cash-out channel and a negative-margin product; legally the SC are tied to the purchase price (Legal L1).
- Evidence (C + arithmetic; U for real-world RTP; I did not simulate): package table lines 48-55; `playthrough` logic `sweeps.py:255-263`; redemption `redeem()` only checks playthrough, redeemable balance, limits.
- Additional design weakness (C): playthrough is a cumulative counter (`sc_wagered` vs `sc_required`, `coins.py`), so wagering done before a grant satisfies later grants, and wagering of locked bonus counts.
- Business/financial impact: negative expected margin on larger packages; fraud monetisation. Legal: consideration/prize structure — counsel.
- Remediation: reprice packages so redeemable SC per $ <1 net of RTP or decouple SC from purchases; per-grant playthrough; velocity/risk rules before redemption; counsel review.
- Verification: C · Confidence: Medium-High (arithmetic exact; real RTPs unverified).

### EV2-003 — No chargeback, refund, reversal or clawback path; no webhook/async PSP handling
- Severity: HIGH · Module: Payments/Sweeps · Files: `casino/payments.py`, `casino/sweeps.py`, `casino/api.py` (no such routes); `grep -rn "webhook|chargeback|refund"` finds only the alert webhook in `monitor.py`
- Description: There is no way to reverse a completed deposit/purchase (ledger or coins), no negative-balance/debt state, no dispute record, and no inbound PSP event endpoint. If a card is charged back after coins were played/redeemed, value is permanently lost with no compensating-entry workflow; admin tooling can only credit (EV2-012).
- Evidence: code search (C). Questions 5, 11, 13 depend on this.
- Impact: direct monetary loss; scheme-monitoring exposure; compliance (consumer protection). Remediation: define chargeback/refund entries (debit coins, receivable account), signed webhook intake with replay protection and idempotency, dispute case type.
- Verification: C · Confidence: High

### EV2-004 — Eligibility, identity, age and location controls are self-declared/mock; blocked-state control is bypassable by lying
- Severity: HIGH (compliance control gap; mitigated by explicit prod start-up acknowledgements) · Files: `casino/compliance.py:96-101`, `casino/platform.py:130-152,58-75`, `casino/api.py:303-312`, `casino/sweeps.py:194-205`
- Description: age = self-declared DOB; KYC "verified" immediately unless age<min or name ∈ 2-name list; US state is a free-text field accepted at signup and never verified; `where()` returns a header country (or the licence country when unset) — no state-level geo; reward/AMOE claims call `assert_can_play` with the hard-coded licence country (`sweeps.py:327,458`). A player in a banned state can register as another state and redeem up to $3,000/day (+$2,000/tier) with no ID document, no name match, no payout destination.
- Evidence: code (C). Startup gate requires `CASINO_ALLOW_MOCK_KYC=1` and (`GEO_HEADER` or `ALLOW_NO_GEO=1`) so the code *knowingly* ships unfit-for-purpose controls.
- Impact: regulatory exposure (age, state bans, KYC/AML), fraud. Legal: cat. 1 (vs. platform's own claims) / 2 / 4 / 5.
- Remediation: integrate IDV, sanctions, geolocation vendors; bind state to verified address/geo at each money action; redemption KYC + payout-name match.
- Verification: C · Confidence: High

### EV2-005 — Unconfirmed coin purchase is stranded in `pending` with no recovery path
- Severity: MEDIUM · Files: `casino/sweeps.py:276-322`, `casino/payments.py:277-314`
- Description: `purchase()` inserts a 'pending' purchase row, calls `psp.charge`; only `ComplianceError` (decline) is handled (row deleted). Any other exception (timeout) or a crash between charge and the atomic block leaves the row 'pending'; `PaymentService.stuck()/resolve_stuck()` and `stuck_redemptions` only look at `payments` and redemptions — purchases are not covered, and no `payment_unconfirmed` is returned (unhandled 500). Customer may be charged without coins; the ETL recon only sees `payment.deposit` events emitted on success.
- Evidence: C (mock PSP cannot raise this; U on real behaviour). Impact: customer money taken without service; dispute/chargeback; no alert (`monitor` stuck query is payments-only, `monitor.py:168`).
- Remediation: handle unknown outcomes like deposits; add purchases to stuck/recon/monitor.
- Verification: C · Confidence: High

### EV2-006 — Segregation of duties gap: AMOE approval mints redeemable SC with no second person and is excluded from the funder check
- Severity: MEDIUM · Files: `casino/api.py:662-665`, `casino/platform.py:228-236,371-374`, `casino/sweeps.py:478-494`
- Description: any `finance` user can approve AMOE codes (5.00 SC each, redeemable) for any account. `_assert_not_funder` only consults `staff_credits`, which AMOE approvals never write, so the same finance user can later approve that player's redemption (`api.py:649-655`). Approvals aren't verified against any mail-in evidence.
- Evidence: E partial — finance staff approved an AMOE for a player account in `v1.py` (HTTP 200, 5.00 SC issued); redemption approval path C.
- Impact: insider fraud ($5 per account-day, scalable via many accounts). Remediation: log AMOE approvals into the funder check, dual control above a count/amount, evidence reference field.
- Verification: E (approval) / C (redemption link) · Confidence: High

### EV2-007 — Redemption approval does not re-check AML cases at decision time for `pending_review` items
- Severity: MEDIUM · Files: `casino/api.py:649-655` vs `667-675`; `casino/sweeps.py:552-573`
- Description: For cash withdrawals the API escalates to admin whenever an AML case is open at approval time. For redemptions, escalation happens only if `status=="held"`. An AML case opened after the redemption was requested (e.g. a `large_purchase` case, `sweeps.py:319`) leaves it `pending_review`, and a finance user can release it. The rule lives in the API layer, not the service.
- Evidence: C. Impact: AML control inconsistency. Remediation: enforce in `review_redemption` using `open_cases`.
- Verification: C · Confidence: High

### EV2-008 — Staff audit log is an unkeyed, mutable hash chain
- Severity: MEDIUM · Files: `casino/staff.py:45-53,134-151`
- Description: audit hashes are plain SHA-256 and the table has no append-only triggers (unlike the ledger). Anyone with DB write access can edit entries and recompute the chain; a truncated tail is undetectable; `approvals` rows are mutable too.
- Evidence (E, `v1.py`): after editing a row `verify_audit()`→False; after recomputing hashes from the edited row onward → True.
- Impact: admin-action trail (credits, RTP changes, approvals) not tamper-resistant against DB-level insiders (Q4, Q14, Q17). Remediation: HMAC with external key, signed head, triggers, off-box shipping of audit events.
- Verification: E · Confidence: High

### EV2-009 — Cached balances are trusted and chain verification does not cover them; some chain tampering cases pass
- Severity: LOW · Files: `casino/wallet.py:174-186,98-125`
- Description: `balance()`/`no_overdraft` read `account_balances`. In `v1.py` I raised a player's GC cache by 5,000,000 directly in the DB: `verify_chain()` returned `[]` (E); only the monitor's drift check (`monitor.py:215`) would alert, within ≤60 s, and nothing blocks play meanwhile. Also `verify_chains` skips the head check when an account has no remaining rows (`wallet.py:117-119`) and legacy hv=0 rows have no key/tail protection (C).
- Impact: requires DB write access; detection latency. Remediation: verify cache vs postings in `verify_chain`, fail-closed on drift for the affected account.
- Verification: E/C · Confidence: High

### EV2-010 — Chain verification in the monitor can raise false CRITICAL alerts under load
- Severity: LOW · Files: `casino/wallet.py:98-125`, `casino/monitor.py:135-155,236`
- Description: verification runs on a separate autocommit read connection; per-account it reads postings and then `chain_heads` in separate statements (separate WAL snapshots), so a posting committed between them makes `head.seq != last_seq` → account flagged "broken" (critical alert, 5-min cached value shown on dashboard). Not reproduced (U on frequency).
- Verification: C · Confidence: Medium

### EV2-011 — Idempotent replay does not validate the request body (payments, purchases, redemptions)
- Severity: LOW · Files: `casino/payments.py:129-131,179-181,344-346`, `casino/sweeps.py:277-280,504-506`
- Description: a repeated key returns the earlier record (HTTP 201) even if amount/package differs, and may return a `pending` record as success. The ledger layer detects conflicts, but these layers return before reaching it. Client could believe a different amount succeeded.
- Verification: C · Confidence: High

### EV2-012 — Admin tooling is credit-only; no reversal/debit and credits ignore player state
- Severity: MEDIUM · Files: `casino/platform.py:157-201,238-255`
- Description: `admin_credit` can only add value; a mistaken or fraudulent credit cannot be reversed by compensating entry (Q5). Credits are also allowed for suspended, self-excluded, KYC-rejected or blocked-state players (no `assert_can_play`). If `idempotency_key` is omitted the server generates a random key (`platform.py:170`) so an API client retry double-credits (the UI sends `crypto.randomUUID()`, `backoffice.html:169`; per-click not per-intent). 
- Verification: C · Confidence: High

### EV2-013 — Progressive jackpot is an off-ledger memo counter
- Severity: LOW · Files: `casino/games.py:625-655`, `casino/slots.py:247-263`
- Description: pool lives in `jackpots`; contributions are not moved to a jackpot liability account, wins are paid from `house:game_revenue`. Pool shown to players ("Grand") may not be backed by recorded funds (cash/GC/SC pools separate by suffix). Regulatory expectations for progressive liability accounting are jurisdiction dependent.
- Verification: C · Confidence: High

### EV2-014 — Multi-account / free-coin farming is not controlled
- Severity: MEDIUM · Files: `casino/sweeps.py:44-72,207-228`, `casino/api.py:374-393`, `casino/auth.py`
- Description: no uniqueness on identity (name/DOB are free text), no email/phone/device checks; limiter is 20 signups/h/IP (`platform.py:39`) and `trust_proxy` default off so behind a proxy all users may share one IP bucket (or, if on with wrong hop count, spoofable). Each account gets a signup bonus (150,000 GC + 2.00 locked SC), daily wheel/streak, tasks, and a mail-in AMOE. Locked SC: stake uses locked first, and on a win only the staked locked amount returns to the locked bucket — everything above is redeemable (`coins.py:124-144`). A high-variance bet (e.g. dice target 2: p=2%, pays ≈48.5x, `games.py:123,141`) therefore converts a "never redeemable" 2.00 SC into ≈1.9 SC expected redeemable (arithmetic; not simulated) per fresh account.
- Impact: bonus abuse economics; self-declared birthdays (`sweeps.py:360,411`) also unlock birthday grants. Verification: C + arithmetic · Confidence: Medium
- Remediation: identity de-duplication, device/IP risk scoring, bonus wagering/withdrawal rules per grant.

### EV2-015 — Authentication hardening gaps (staff and player sessions)
- Severity: MEDIUM · Files: `casino/staff.py:101-113`, `casino/web/backoffice.html:50-81`, `casino/web/index.html:1267,1350`, `casino/api.py:269-272`
- Description: staff login has password only (no MFA, no IP binding, 8 h token); player/staff bearer tokens kept in `localStorage`/`sessionStorage`; CSP allows `script-src 'unsafe-inline'`, so any XSS = token theft = (for staff) credit/RTP/approval power. No XSS was demonstrated (see §8). 
- Verification: C · Confidence: High (for the gaps), no exploit shown.

### EV2-016 — State-changing operations hidden in GET and outside transactions
- Severity: LOW · Files: `casino/api.py:435-442`, `casino/sweeps.py:438-452,395-403`
- Description: `GET /api/me` can mint a referral reward (`check_referral`→`_claim`); streak counter updated after the claim commits (a crash between leaves claim recorded, streak stale). Not exploitable beyond the intended reward (PK dedupe). Verification: C.

### EV2-017 — Low-value logic gaps (batch)
- Severity: LOW. (a) `redemption fee_pct` difference is never booked to the ledger (`sweeps.py:581,595-598`; default 0). (b) `reject` path in `payments.review_withdrawal` closes AML cases outside the money txn (`payments.py:239-241`). (c) `/api/open-round` GET is unthrottled. (d) trial-balance etc. see EV2-023. Verification: C.

### EV2-018 — Cash-model withdrawal controls are thin
- Severity: MEDIUM (only if the cash model is enabled) · Files: `casino/payments.py:178-220`, `casino/platform.py:321-330`
- Description: no payout destination/instrument binding, no min/max/daily withdrawal limit, no re-verification, PSP payout receives only amount/currency/ref (`MockPSP.payout`). Wagering test is cumulative (`funded`/`wagered` totals over life, `payments.py:199-201`), so early churn pre-satisfies later deposits. Hold reasons and admin override are good.
- Verification: C · Confidence: High

### EV2-019 — Deposit-limit and record-keeping edge cases
- Severity: LOW · Files: `casino/payments.py:138-141,151,354-357`
- Description: daily limit counts only `completed` deposits, so pending/stuck deposits later resolved can exceed it; declined deposit/purchase rows are deleted (`DELETE FROM payments`) leaving only `payment_attempts` — acceptable but breaks one-row-per-attempt traceability. Verification: C.

### EV2-020 — (merged into EV2-013; id reserved)

### EV2-021 — Single key derives ledger MAC key and the live server seed; key sits beside the DB by default; no DR
- Severity: MEDIUM · Files: `casino/platform.py:115-128`, `casino/games.py:264-289`, `casino/wallet.py:150`
- Description: `ledger.key` is created in `<data_dir>` next to `casino.db` (same backup scope; comment says keep it outside backups). The same key is the HMAC key for ledger chains **and** the root for the active server seed (`HMAC(key, "serverseed|enc1:<salt>")`, salt in DB). Anyone with read access to key+DB can compute the unrevealed server seed and predict every future outcome (nonce and player ids are in the DB) — defeating fairness, not just ledger integrity. Losing the key makes seeds and chains unrecoverable. No backup/restore/DR procedure or tooling exists in the repo (Makefile/bat only).
- Verification: C · Confidence: High (derivation confirmed in code; I did not execute a prediction).
- Remediation: separate keys, KMS/HSM, commit-reveal with seed generated per period and escrowed.

### EV2-022 — Operational: global lock, inline ETL and in-process limiters limit production scale
- Severity: LOW (INFORMATIONAL for a demo) · Files: `casino/api.py:206-262,727-746`, `casino/security.py`
- Description: all requests serialised; the pipeline endpoint holds the lock for up to a minute; limiters reset on restart; `Metrics` in memory. 

### EV2-023 — Ledger has no account-type model; trial balance mixes currencies
- Severity: LOW · Files: `casino/wallet.py:216-218`, `casino/coins.py:52-55`, `casino/sweeps.py:305-307,596-598`
- Description: signs are inconsistent across flows (player credit positive, `house:sales` positive, `house:prize_payouts` negative); `trial_balance()` sums USD, GC and SC postings together; there is no per-currency or per-class (asset/liability/revenue) statement; SC redeemable liability not booked in USD. Financial statements and external audit need a mapping layer. Verification: C.

## 15. The 17 financial-audit questions
1. **Unique transaction id**: Yes — `transactions.txn_id` UUID + unique idempotency key (`wallet.py:30-40,235`). C/E (tests).
2. **Every operation idempotent**: Ledger yes; API layers partially — replay does not validate body (EV2-011); `admin_credit` without key is not (EV2-012); signup not atomic (EV2-001). **Partial.**
3. **Wallet mutations traceable**: Yes for postings (txn_type, ref_id, player); cache updated only in `post`. Direct DB edits of the cache are not traceable (EV2-009).
4. **Ledger cannot be silently modified/deleted**: Postings/transactions protected by triggers + keyed chain + MAC'd heads; DDL-capable attacker can drop triggers, chain detects most cases (EV2-009 caveats). Other financial tables (payments, redemptions, purchases, audit_log, approvals) are mutable (EV2-008). **Partial.**
5. **Reversals via compensating entries**: Withdrawal reversal, redemption reversal exist (`payments.py:243`, `sweeps.py:567`). No reversal for deposits/purchases/credits (EV2-003, EV2-012). **Partial.**
6. **Concurrent transactions**: serialised in-process by global lock + `BEGIN IMMEDIATE` + RLock; no overdraft path found (C; tests pass). Holds for a single-process deployment.
7. **Decimal-safe**: integer minor units throughout; Decimal floor for multipliers (`money.py`); residual float in slot/blackjack payouts floored (LOW, bounded).
8. **Promo separated from redeemable**: Sweeps: yes (`sc_locked` vs `sc`, GC separate) — but see economics EV2-002/014. Cash model: no promo balance exists (admin credits go to cash with wagering ratio).
9. **Cash separated from non-cash**: GC/SC/cash use separate accounts and currencies; yes.
10. **Pending not treated as available**: `pending_withdrawal` and `sc_pending` accounts; redeemable SC excludes pending (`coins.py:60-64`). Yes.
11. **PSP reconcilable**: Designed (ETL recon) but demonstrated only against a mock PSP generated from the same DB; stranded purchases invisible (EV2-005). **Not demonstrated against a real PSP (U).**
12. **Failed transactions leave no partial state**: Game/ledger flows atomic; deposits/purchases/redemption-pay are multi-step with 'pending/paying' states and stuck-resolution (deposit/withdrawal/redemption yes; purchase no — EV2-005); signup no (EV2-001).
13. **Webhooks authenticated and replay-safe**: No webhooks exist (MISSING).
14. **Admin adjustments authorized and auditable**: Role + threshold + two-person + audit rows; audit chain unkeyed (EV2-008); AMOE approval outside SoD (EV2-006); no reversal (EV2-012). **Partial.**
15. **Game outcomes cannot be manipulated**: Server-side HMAC RNG, hidden state server-only, params validated; seed predictable by key holder (EV2-021). No client-side manipulation found (C). RTP admin setting limited to 75–96% with maker-checker.
16. **Redemption processed >once**: Status machine (`pending_review/held → approved → paying → paid`), keys `redeem-pay:{rid}`, single global lock; reprocessing blocked (C; existing tests).
17. **Complete audit trail**: events/outbox, ledger, audit_log exist; gaps: mutable non-ledger tables, unkeyed audit chain, no chargeback records, no IP/user-agent on staff actions, deleted declined rows.

## 16. Strengths verified to hold
Suite of 304 tests passes (E). Ledger zero-sum and idempotency conflict detection (C). Strict integer money validation at API boundary (C). Hashed session tokens, constant-work login (C). Maker-checker for credits above threshold, RTP, stuck payments, sweeps settings (C; E for AMOE/credit path partially). Segregation rule blocking funder from releasing payouts (C). Fail-closed prod defaults (C). Game state hidden server-side (C). Payout in `paying` state committed before PSP call (C).

## 17. Limitations and uncertainties
Single reviewer, no second verification; some modules only skimmed (slots hold&spin/bingo, most of the 3,479-line `index.html`, ETL jobs other than recon, tools/simulator/.bat/docs); `tests/test_ui_flow.py` not run; Spark ETL not executed; no RTP simulation; no load/concurrency test against multi-process; mock PSP/KYC means all PSP-related conclusions are about the interface, not a real provider; legal items are issue-spotting only and rest on stated assumptions; severities are my judgement. Findings marked C may contain misreadings; none should be treated as independently verified.

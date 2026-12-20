# WINDFALL Casino/Sweepstakes Platform — Independent Evaluator Audit Report

**Role:** EVALUATOR (independent; no coordination with Tester; not self-certifying)
**Source audited (read-only):** `/home/user/gluejobs/audit_workspace/src_original/casino-demo`
**Sandbox used for experiments:** `/home/user/gluejobs/audit_workspace/evaluator/sandbox` (throwaway scripts live in the session scratchpad, not in the repo)
**Audit date:** 2026-12-20
**Verification labels used:** `VERIFIED-BY-EXECUTION` (I ran code and observed the result), `VERIFIED-BY-CODE-READING` (read the code path; not executed), `UNVERIFIED` (could not confirm).
**Nothing in this report is an independent certification. All findings are the Evaluator's own, un-reviewed by any other agent.**

---

## 0. Jurisdiction assumptions and legal framing

* Sweepstakes model: assumed US, state-by-state (the config entry `US-SWEEPS`, `config/jurisdictions.json`). Cash model: only the *fictional* `JUR-A` / `JUR-B` (config `_comment`: "Fictional demo jurisdictions") exist; there is **no real licence rule set**.
* I do **not** give legal opinions or declare anything legal/illegal. Legal items are tagged: **(1)** confirmed technical non-compliance with a stated/implied control, **(2)** potential legal exposure, **(3)** missing evidence, **(4)** jurisdiction-dependent, **(5)** matter for counsel.

---

## 1. Repository assessment

| Item | Observation |
|---|---|
| Size | ~13.5k lines: `casino/*.py` (api 667, sweeps 603, games 596, slots 742, table_games 573, wallet 262, payments 269, staff 181, coins 147, compliance 197, monitor 300, platform 296), `casino/web/index.html` (3,479), `backoffice.html` (273), 11 PySpark ETL jobs, 10 test files, tools/simulator, config, `.bat`/Makefile |
| Stack | Python 3.11+/FastAPI/uvicorn, SQLite (WAL) single file, JSONL "event bus", PySpark/parquet ETL, single-file HTML/JS front end. No lockfile (`requirements.txt` is `>=` only). No CI config, no Dockerfile/IaC. |
| Self-description | Honest: README/GUIDE state it is a *closed trial/demo*; PSP, KYC, geolocation, payouts are mocks; "lawyer must confirm" on rules. The code gates `CASINO_ENV=prod` behind explicit acknowledgement env flags (`platform.py:49-66`). |
| Tests | Executed: 164 passed (all non-Spark tests, 107 s); 13/13 `tests/test_end_to_end.py` passed with PySpark 4 installed in a scratch venv; `tools/e2e_audit.py` 286/286 passed. **Tests passing does not mean controls are correct** — see EV-035 (every defect below coexists with a fully green suite). |
| Overall | Well-structured prototype with a genuinely good ledger core (double-entry, idempotency keys, atomic transactions, outbox, hash chain) and a competent happy-path test suite. It is **not** a production money platform: no real payment/KYC/geo integration, several control gaps in payouts, AML, admin dual-control and responsible gaming, weak operational/DR posture. |

## 2. Architecture assessment

* **Request model:** single process; a global `asyncio.Lock` in middleware (`api.py:177-203`) serialises *every* request (including PBKDF2 logins and the Spark pipeline) because SQLite is single-writer. Correctness of several flows (payout state checks, limit checks) **depends on this lock** (EV-014). Throughput is bounded; one slow request stalls everyone.
* **Data:** one SQLite file holds ledger, players, auth, staff, audit, game rounds, RNG seed. No separation of duties at DB level (the app account can UPDATE/DELETE every table; EV-015).
* **Events:** transactional outbox for wallet/payment/game events (good, `wallet.py:94-130`), but RG/AML/KYC events are published directly, outside the DB transaction (EV-021).
* **Analytics/ETL:** local JSONL → bronze/silver/gold parquet. Cross-checks are derived from the same event stream, not from the operational DB (EV-029).
* **Production path:** `MockPSP` is instantiated unconditionally (`platform.py:83`); there is no adapter interface, no webhook receiver, no real-vendor wiring (EV-001, EV-007).

## 3. Gaming assessment (RNG, fairness, settlement)

* **RNG:** HMAC-SHA256(server_seed, `client_seed:nonce[:block]`), uniform floats (`games.py:110-118`, `slots.py` `stream`). Commit-reveal via `sha256(seed)` published; seed revealed on rotation. Design is sound for provably-fair; **not lab-certified** (self-disclosed; GLI-11/19 mentioned).
* **Statistical check (VERIFIED-BY-EXECUTION, 200k rounds each, stake 100):** dice t50 0.9669, coin 0.9684, wheel 0.9616, fruit-slots 0.9529, crash×2 0.9716, roulette red 0.9726, scratch 0.9582; peg-drop exact 0.9705/0.9706/0.9728. High-variance bets (dice t2, crash×100, roulette straight) were within sampling error but **cannot be validated at 200k samples** (s.e. ≈1–1.5 pp). Slots/blitz RTP **UNVERIFIED** by me (relied on repo tests `test_video_slots.py`).
* **Settlement:** bet+win+round-record+outbox event are one DB transaction (`games.py:370-431`), good. Multi-step games decide hidden state at deal and store it server-side; client cannot influence outcomes (VERIFIED-BY-CODE-READING). Money in game math is integer minor units with exact `Decimal` flooring (`money.py`).
* **Defects:** rounding at small stakes (EV-017), unexpiring open rounds (EV-018), plaintext seed (EV-019), no max-win/liability control and un-ledgered jackpot pool (EV-020), runtime-adjustable undisclosed RTP with "Provably fair" marketing (EV-012).
* **Client-side money manipulation:** none found — the browser never sends amounts that the server trusts without validation, stakes/targets re-validated server-side; amounts are integers (but unbounded ints cause 500s, EV-034).

## 4. Sweepstakes (GC/SC) assessment — separate

**Design as implemented:** GC (play-only, bought) and SC (redeemable at $1, never sold directly but bundled "free" with GC packages, sign-up bonus, rewards, referrals, AMOE, staff credit). 1× SC play-through before redemption (`coins.py`, `sweeps.py:480-522`); locked sign-up SC (playable, not itself redeemable); manual-review redemptions with daily/weekly limits; two-person approval for some settings.

**Strengths:** SC/GC/locked/pending are separate ledger accounts with balanced issuance/burn against `house:*_issuance`/`sc_redeemed` accounts (e2e audit asserts GC and SC "nothing created or lost"); purchase, coin issue and idempotency in one atomic block (`sweeps.py:284-303`); redemption request moves SC to a `pending` account before payout; limits counted on created_at in the same table.

**Findings specific to sweepstakes:** EV-002 (two-person bypass), EV-003 (SoD), EV-008 (self-declared state), EV-009 (no payout destination), EV-010 (purchase→redeem loop), EV-011 (AML), EV-013 (structure for counsel), EV-030 (bonus abuse), EV-031 (funds access for restricted players), EV-036 (AMOE evidence), EV-038 (no bank/liability reconciliation).

**Status:** *Closed-trial/demo only. Not suitable for real-money prize payouts.*

## 5. Cash gaming assessment — separate

**Design as implemented:** only available when `CASINO_SWEEPS_ONLY=0` (default in dev; forced off in prod) and only for fictional `JUR-A/B`. Deposit (mock PSP) → cash account → bet/win → withdrawal with KYC check, geo check, AML hold (open case / low wagering ratio 1.0×) → manual review → mock payout.

**Strengths:** deposit limit with 24/72 h cooling-off on increases, self-exclusion, suspension, AML rules, wagering requirement covering deposits and staff credits, pending-withdrawal account, per-player idempotency keys, ETL AML/RG batch features.

**Weaknesses:** no real PSP/KYC/geo (EV-001); stuck-`paying` payouts (EV-005); no refund/chargeback/webhook (EV-007); AML case handling (EV-011); self-exclusion shortening (EV-004); no player-fund segregation/bank reconciliation (EV-038); no real licence rules; single daily deposit limit only (EV-032).

**Status:** *Prototype only; no real licensing parameters exist; not evaluable against any regulator's rule set.* Any real-money cash launch would need an entirely new rules file and certified components.

---

## 6. Monetary workflow lifecycle traces

| Lifecycle | Entry → service → records → ledger | Atomic? Retry-safe? Notes |
|---|---|---|
| **Cash deposit** | `POST /api/deposit` (`api.py:354`) → `PaymentService.deposit` (`payments.py:99-137`): `payments(pending)` insert → `MockPSP.charge` (writes `psp_ledger` outside any txn) → `wallet.atomic{ post(dep:<id>) ; UPDATE payments completed ; emit }` | Ledger+status atomic ✔. Pending row / PSP charge outside the txn; crash between leaves `pending` + PSP-charged, no automated recovery (EV-022). Decline deletes the row (audit loss). Idempotency per `player:key`, payload not compared (EV-023). Hardcoded `tok_visa` on UI path. |
| **Coin purchase (sweeps)** | `POST /api/store/purchase` → `SweepsService.purchase` (`sweeps.py:259-303`): `sweeps_purchases(pending)` → `psp.charge` → atomic{ USD sale post; GC issue; SC issue; status; 2 events } → large-purchase AML case *after* commit | Same pattern as deposit. `card_token` is client-supplied (`PurchaseIn`) — with the mock PSP any `tok_[a-z_]{3,24}` that isn't `tok_decline`/`tok_insufficient` succeeds. |
| **Auth/capture** | **Does not exist.** `charge` is one-shot sync; no authorisation hold, capture, void, 3-DS, webhook. | EV-007 |
| **Wallet credit / wager / settlement / prize credit** | `GameService.play_game` (`games.py:363-431`): one `atomic()`: `_take` (bet post, no-overdraft) → nonce bump → `_pay` (win post) → jackpot commit → round row → events. Multi-step: bet at start, settle in `act()`. | Atomic ✔, all-or-nothing ✔. `/api/play` has **no client idempotency key** (retry = second bet). Jackpot pool outside ledger (EV-020). |
| **Bonus** | Sign-up/rewards/AMOE/staff credit via `CoinBook.issue` (`coins.py:81-93`) balanced against `house:*_issuance`. Locked SC separated. | Cash model: staff credit lands in the same `cash` account as deposits (no promo/withdrawable split; only a wagering rule). |
| **Redemption request** | `POST /api/redeem` → `sweeps.redeem` (`sweeps.py:480-522`): checks → atomic{ SC→`sc_pending` post; row; event } | ✔ atomic. Hold only if an AML case is open. |
| **Redemption approval/payout** | Finance/admin → `review_redemption` (`sweeps.py:530-550`) → `UPDATE status='approved'` (not in txn) → `_pay` (`:552-574`): `status='paying'` (autocommit) → `psp.payout` (no destination) → atomic{ burn pending SC; USD prize_payout post; status=paid; events } | Dead-end if PSP call raises or process dies after `paying` (EV-005). No destination (EV-009). Concurrent approvals not CAS-protected (EV-014). |
| **Cash withdrawal** | `request_withdrawal` (`payments.py:140-180`) atomic{cash→pending_withdrawal; payments row} → auto `_payout` unless held; `review_withdrawal` (`:182-200`) | Same payout pattern and defects. |
| **Refund / chargeback / reversal (PSP-side)** | **Not implemented.** Only internal reversals: withdrawal rejection (`wdr-rev`) and redemption rejection (`redeem-rev`) return funds to the player. No purchase refund, no clawback of coins, no chargeback handling. | EV-007 |
| **Failed payment** | Decline raises `psp_declined` and *deletes* the payments/purchases row (`payments.py:122`, `sweeps.py:282`) | Evidence of failed attempts is lost; AML/fraud velocity can't see them (EV-022). |
| **Duplicate webhook** | No webhooks exist. Duplicate *client* requests are handled via per-player idempotency keys; duplicate *events* by `event_id` dedupe in ETL (`bronze_topic`). | n/a |
| **Manual admin adjustment** | `bo_credit` (`platform.py:179-192`) → `admin_credit` (`:127-169`): amount ≤ 1,000,000.00, reason ≥3 chars, key; above `credit_approval_threshold` → two-person approval (`bo_decide`) | Threshold is per-credit with no cumulative/velocity cap (EV-003). Staff **debit/clawback is not implemented** (no negative adjustment). |

---

## 7. Wallet and ledger audit

**Good (VERIFIED-BY-CODE-READING + EXECUTION via existing tests):** integer minor units everywhere (no floats in ledger); every txn's legs must sum to zero and no zero legs (`wallet.py:182-186`); unique `idempotency_key` replay returns the original txn; `UNIQUE(account_id, seq)` + per-account SHA-256 hash chain (`wallet.py:44-52`, `verify_chain`); balances cached in `account_balances` updated in the same txn, recomputable; monitor checks trial balance, cache drift, negative player balances and chain every 5 min (`monitor.py:212-248`); `BEGIN IMMEDIATE` atomic units with rollback; outbox for at-least-once events; no-overdraft guard on player accounts for bets/withdrawals/redemptions.

**Gaps:** immutability is application-level only and the unkeyed chain is recomputable by anyone with DB write access (EV-015, demonstrated); no currency validation between accounts and txn (EV-016, demonstrated); house accounts may go negative with no bankroll/jackpot liability control (EV-020); no negative-adjustment/reversal tooling for wrong credits; reversal of settled game rounds not supported (no void/cancel round); no per-currency trial balance (only a global SUM across GC+SC+USD+cash).

## 8. Security audit summary

| Area | Result |
|---|---|
| AuthN | Player PBKDF2-SHA256 200k iterations (`auth.py:29`, below current OWASP 600k; staff uses 600k); tokens `secrets.token_urlsafe(32)`, only SHA-256 stored ✔; 12 h player / 8 h staff sessions; **no MFA, no password reset/change, no email/phone** (EV-025). |
| AuthZ | Staff routes enforce role ranks consistently (VERIFIED-BY-EXECUTION: none/player tokens → 401, viewer/support blocked from credit/audit/rotate). Player routes derive `player_id` from the token — **no IDOR found** in play/act/open-round/redeem/history. Legacy unauthenticated routes only if `legacy_api=True`, refused in prod. |
| Injection | All SQL parameterised; the only f-string SQL (`sweeps.redemption_queue`) interpolates a fixed placeholder count. No SQLi found. |
| XSS | Back office escapes consistently (`esc()`); player UI mostly escapes but `ME.name` is injected via `innerHTML` (`index.html:1423`) — stored self-XSS accepted (VERIFIED-BY-EXECUTION: name `<img src=x onerror=…>` accepted) (EV-033); tokens in `localStorage` make any XSS an account takeover; no CSP header. |
| CSRF | Bearer header auth, no cookies → not applicable ✔. |
| SSRF | Only outbound call is the alert webhook from an env var (`monitor.py:84`); no user-controlled URLs ✔. |
| Rate limiting | In-memory, per process; limiter key trusts the *leftmost* `X-Forwarded-For` when `CASINO_TRUST_PROXY=1` (`api.py:180-185`) (EV-024). |
| Secrets | No hard-coded secrets found; staff passwords typed at prompt ✔; alert webhook/SMTP secrets via env; RNG seed plaintext in DB (EV-019). |
| Webhooks | None exist (EV-007). |
| Transport | No TLS in app (relies on proxy); HSTS only when `env=prod`; `X-Frame-Options: DENY`, `nosniff`, `no-store` on `/api` ✔. |
| Races | Controlled by the global lock; service-level race reproduced (EV-014). |

## 9. Database integrity

SQLite with `foreign_keys=ON` and WAL. Strong: FKs on postings→accounts/transactions, unique idempotency keys, unique `(account_id, seq)`. Weak: no CHECK constraints (e.g. non-negative amounts in `payments`), no triggers blocking UPDATE/DELETE of `postings`/`transactions`/`audit_log`, no status-transition constraints, schema evolution by ad-hoc `ALTER TABLE` in constructors (`compliance.py:63-65`, `games.py:247-255`), no migration tool, no backup/PITR. Player-service writes are autocommit and not part of money transactions (EV-021).

## 10. Reconciliation

* Internal: trial balance, cache drift, hash chain monitored live ✔.
* PSP: `etl/jobs/recon_psp_settlement.py` full-outer-joins settlement CSV to `silver.payments` on `merchant_ref=payment_id`. **VERIFIED-BY-EXECUTION:** a duplicated PSP payout under the same `merchant_ref` produced **zero breaks**; direction and currency are not compared; the DQ rule is `severity="warning"` so the pipeline continues; run only on manual admin click (`/api/backoffice/run-pipeline`, which also freezes all play) (EV-006).
* Bank/cash/safeguarding reconciliation, clearing-account settlement and SC liability vs USD accounting are absent (EV-038).

---

## 11. Seventeen financial-audit questions (answers with evidence)

| # | Question | Answer |
|---|---|---|
| 1 | Unique transaction IDs? | **Yes.** `transactions.txn_id` is a uuid4 PK; `idempotency_key` UNIQUE (`wallet.py` schema; `post`). |
| 2 | Idempotency? | **Partial.** Ledger posts: yes (replay returns original). API: per-player keys on deposit/withdraw/purchase/redeem; **no key on `/api/play`**; replay returns original without comparing payload (VERIFIED-BY-EXECUTION: same key, different amount → original returned silently) (EV-023). |
| 3 | Wallet mutations traceable? | **Mostly.** Every balance change is a posting with txn_type/ref_id/player_id. Direct DB writes aren't prevented (EV-015). Settings changes log only the key, not old/new values (`platform.py:257`). |
| 4 | Ledger immutability? | **Not enforced.** App-level only; no triggers/permissions; chain unkeyed — VERIFIED-BY-EXECUTION that UPDATE succeeds and an attacker can recompute chain + cache so `verify_chain()==[]` and trial balance 0 while a player is +5,000.00 (EV-015). |
| 5 | Compensating reversals? | **Internal only** (withdrawal/redemption rejection). No reversal for wins/bets/credits/purchases, no chargeback clawback (EV-007). |
| 6 | Concurrency safe? | **Only because of one global lock + single process.** VERIFIED-BY-EXECUTION: 2 threads approving one held withdrawal produced 2 PSP payouts in 15/30 trials (ledger posted once via idempotency, PSP twice) (EV-014). |
| 7 | Decimal-safe? | **Yes for ledger** (ints); game multipliers use exact `Decimal` floor in `money.scale`; some float arithmetic in slots/HiLo/`units` with 6-dp rounding. House-favourable flooring causes sub-spec RTP at small stakes (EV-017). |
| 8 | Promo vs redeemable separation? | **Sweeps:** yes (`sc` vs `sc_locked`, playthrough counters). **Cash:** no — staff credit mixes into `cash`; controlled only by wagering ratio. Play-through counts all-time wagers, not per-credit (EV-010/EV-030). |
| 9 | Cash vs non-cash separation? | Separate accounts per coin/kind ✔, **but `post()` does not verify account currency vs txn currency** — VERIFIED-BY-EXECUTION that a GC leg and a cash leg balance and are accepted (EV-016). |
| 10 | Pending vs available? | **Yes** (`pending_withdrawal`, `sc_pending`), but pending can be stranded forever (EV-005). |
| 11 | PSP reconciliation? | Exists in ETL (manual, warning-only, misses duplicates/direction/currency) (EV-006). |
| 12 | No partial state on failure? | **Ledger+status atomic ✔; PSP call is outside the transaction** and pending/`paying` states are committed before PSP calls → recoverable only manually (VERIFIED-BY-EXECUTION X7: PSP exception leaves `paying`, funds in pending, no code path to resume) (EV-005, EV-022). |
| 13 | Authenticated replay-safe webhooks? | **N/A — no webhooks.** (EV-007) |
| 14 | Admin adjustments authorised/auditable? | Role + reason + audit-log hash chain ✔; two-person above threshold ✔ **but** unguarded settings (wheel/tasks/streak/amoe) mint SC with no approval, and credits can be split below threshold (VERIFIED-BY-EXECUTION) (EV-002, EV-003). |
| 15 | Game outcomes can't create unauthorised credits? | Outcomes are server-computed and payouts balanced against `house:game_revenue`; no client influence found. House may go negative; no max-win cap (EV-020). Settings-driven prizes bypass (EV-002). |
| 16 | Redemption can't be processed twice? | Ledger side: yes (`redeem-pay:<id>` idempotency; status checks). **PSP side: no** — concurrent approvals double-call `psp.payout`, and duplicate PSP payouts aren't detected by recon (EV-006, EV-014). |
| 17 | Complete audit trail? | Hash-chained staff audit log ✔ (no values for settings; no view of reads); ledger trail ✔; failed payments deleted ✗; AML case closes lack reviewer identity in the cash path (`payments.py:187` outcome string only); events for RG/AML non-transactional (EV-021/022). |

---

## 12. Legal / regulatory risk register (not legal opinions)

| ID | Category | Item | Ref |
|---|---|---|---|
| L-1 | (1) confirmed technical gap | "Provably fair" displayed while the operator can alter RTP 75–96 % at runtime; return not disclosed; no lab certification (self-disclosed) | EV-012 |
| L-2 | (1) | Self-exclusion can be shortened by the player; no minimum/irrevocable exclusion | EV-004 |
| L-3 | (1) | Blocked-state enforcement is self-declared (disclosed); no state-level geolocation | EV-008 |
| L-4 | (1) | UI says prizes go to a "verified payout account"; no such concept exists | EV-009 |
| L-5 | (2) potential exposure | SC bundled 1:1-ish with package price ($4.99→5 SC … $99.99→105 SC); AMOE 1 request/day vs unlimited purchases; AMOE requires logged-in online code request and has no receipt evidence | EV-013, EV-036 |
| L-6 | (2) | Purchase→1× play→cash-out loop without payout-destination/identity linkage (laundering/chargeback fraud vector) | EV-010 |
| L-7 | (3) missing evidence | No lab certificates, no RNG test reports, no rules/T&Cs (placeholders), no KYC vendor contract, no sanctions screening evidence, no DR/BCP evidence | — |
| L-8 | (4) jurisdiction-dependent | Age floor is a single `age_min=18` (some states use 19/21); blocked-state list sourced from a web tracker "retrieved 19 Dec 2026" (UNVERIFIED by me); coin-purchase/redemption limits; RG tool requirements (limits beyond deposit, reality checks) | EV-013, EV-032 |
| L-9 | (4)/(5) | Tax reporting for prizes (no TIN/SSN/W-9 collection, no 1099/W-2G data), revenue recognition of free SC, money-transmission/stored-value characterisation of SC/GC | EV-013, EV-038 |
| L-10 | (5) counsel | Data protection: name/DOB plaintext at rest, viewer role reads PII, no retention/erasure, no consent records | EV-026 |
| L-11 | (5) | Whether redemption-blocked states/self-excluded players must still be able to withdraw balances | EV-031 |

## 13. Missing-functionality register

Real PSP adapter & webhook receiver; auth/capture/void; refunds, chargebacks/disputes + coin clawback; payout destination/KYC-bound payout account; real KYC/IDV/sanctions/PEP/adverse-media vendors; state-level geolocation + device/VPN checks; duplicate-identity and device detection; staff debit/negative adjustment and round void tooling; per-currency trial balance & bank/cash/clearing reconciliation; SC liability accounting; SAR/STR case workflow with reviewer identity and case-specific release; max-win/bankroll limits; open-round expiry/auto-settle; MFA & password reset/change; RBAC for PII (field-level); data retention/erasure; migrations framework; backup/restore/DR; CI/CD, lockfile, SBOM; secrets manager; central logging/tracing; WORM/external anchoring of audit/ledger hashes; RG tools (loss/time limits, reality check, cool-off, permanent exclusion, operator interventions); tax reporting; coin expiry (self-noted); game-math certification artefacts.

## 14. Critical defect register

| ID | Title | Status |
|---|---|---|
| EV-001 | Production integrations (PSP/KYC/sanctions/geo/RNG cert) do not exist; only mocks, disclosed | Open (disclosed readiness blocker) |

No code-level CRITICAL (unauthorised money creation without privileged access) was found by this Evaluator. The nearest are privileged-insider paths EV-002/EV-003 and the payout/recon gaps EV-005/EV-006 — all HIGH.

---

## 15. FINDINGS (schema)

> Severity legend per brief. "Fin." = financial impact, "Sec." = security impact, "Legal" per §0 categories. Confidence = Evaluator's own confidence, not an independent check.

### EV-001 — Production integrations do not exist (mock PSP, KYC, sanctions, geolocation, RNG certification)
* **Severity:** CRITICAL (production-readiness blocker; *disclosed*, not hidden)
* **Module:** platform wiring / payments / compliance
* **Files:** `casino/platform.py:83` (`MockPSP(...)` unconditional), `:49-66` (startup acknowledgements); `casino/payments.py:43-64` (MockPSP); `casino/compliance.py:42-43, 93-98` (2-name sanctions list, age from typed DOB); `casino/api.py:227-236` (no geo header → every player "at home").
* **Description:** There is no adapter seam beyond "replace the class". `_kyc_check` returns *verified* for anyone ≥ min_age whose name is not one of two hard-coded names; `where()` returns the licence country unless a proxy header is configured; `MockPSP.charge` succeeds for any token except two magic strings; `payout` takes no destination.
* **Evidence:** VERIFIED-BY-EXECUTION: same name+DOB registered twice (201/201); stored player rows have no ID evidence; `tok_visa` string alone succeeds (see `PurchaseIn.card_token`, `api.py:95`). `run_trial.bat` sets `CASINO_ENV=prod` + all three `ALLOW_MOCK_*` flags.
* **Business impact:** Cannot take or pay real money, verify age/identity, or enforce location.
* **Financial impact:** Free coins/cash on a real-money configuration; payouts to nowhere. **Security:** n/a (no auth bypass). **Legal:** (1) technical non-compliance with any licence KYC/age/AML/geo requirement; (4)(5).
* **Reproduction:** register with any DOB; deposit with `tok_visa`; redeem — all succeed.
* **Remediation:** Define PSP/KYC/geo interfaces, implement vendor adapters, fail closed (refuse to start in prod unless adapters configured, not merely "acknowledged").
* **Verification:** VERIFIED-BY-EXECUTION. **Confidence:** High.

### EV-002 — Two-person approval bypass: sweeps settings that mint SC are not in `TWO_PERSON_SETTINGS`
* **Severity:** HIGH
* **Module:** back office / sweeps settings
* **Files:** `casino/platform.py:249` (set), `:251-258` (`bo_set_sweeps_setting`), `casino/sweeps.py:116-171` (`_validate` only checks ≥0 ints), `:366-413` (`claim`), `casino/api.py:525-528`.
* **Description:** The guarded set is `{blocked_states, redemption, packages, playthrough_x, referral, signup_bonus, vip}`. `wheel`, `tasks`, `streak`, `amoe`, `age_min` apply instantly with a single admin. `_validate` allows arbitrary `sc` amounts. `coins.issue` has no cap; the `MAX_ADMIN_CREDIT` and approval threshold apply only to `admin_credit`, not to rewards/AMOE.
* **Evidence (VERIFIED-BY-EXECUTION):** with `two_person=True`, one admin set `tasks=[{… "target":0,"sc":100000000}]`, `wheel=[{"sc":50000000,"w":1}]`, `amoe={"sc":100000000,"per_day":50}` → HTTP 200 each, while `packages` returned `pending_approval`. A new player then claimed `task:free` (+1,000,000.00 SC) and the daily wheel (+500,000.00 SC) in one session; balances showed `sc_redeemable=1,500,000.00`; trial balance stayed 0 (so the monitor would not alert). Audit log recorded only `sweeps_setting_changed {key}` — no values (`platform.py:257`).
* **Business/Financial impact:** A single privileged insider (or stolen admin session) can create unlimited redeemable liability, bounded only by the 1× play-through, the $3,000+/day redemption limits and finance review — but an `admin` also passes the `finance` role gate, so one person can complete the whole chain.
* **Security:** insider/privilege-compromise; defeats a stated control. **Legal:** (1) divergence from the stated dual-control; (4)(5) licence conditions.
* **Remediation:** Put every value-bearing setting under two-person control (or invert: whitelist unguarded keys); cap per-prize/per-claim amounts in code; log old/new values; alert on prize-table changes and on SC issuance rate.
* **Verification:** VERIFIED-BY-EXECUTION. **Confidence:** High.

### EV-003 — Segregation-of-duties gap and no cumulative cap on staff credits; same user can mint SC and approve its payout
* **Severity:** HIGH
* **Files:** `casino/platform.py:179-192` (threshold per call), `:187` (GC threshold ×100), `casino/api.py:515-518, 535-541`.
* **Description:** `finance` role can credit SC ≤ `credit_approval_threshold` (1,000.00) per call, unlimited calls, no velocity/cumulative cap. Staff SC are redeemable after 1× play. `finance` can also approve redemptions (`bo_redemption_review`) with no rule that the approver ≠ the person who credited the player.
* **Evidence (VERIFIED-BY-EXECUTION):** five 1,000.00-SC credits accepted with no second approver (`pending approvals: 0`); the same finance user then approved the resulting redemption → status `paid`.
* **Impact:** Insider fraud / collusion with a player account; each credit is within the "no approval" band. **Legal:** (1)/(4) internal-control expectations.
* **Remediation:** Daily/rolling cap per operator and per player; require approver ≠ credit author for redemptions of staff-credited SC; alert on repeated sub-threshold credits.
* **Verification:** VERIFIED-BY-EXECUTION. **Confidence:** High.

### EV-004 — Self-exclusion can be shortened or cancelled by the excluded player
* **Severity:** HIGH
* **File:** `casino/compliance.py:158-165` (`self_exclude`), `casino/api.py:435-437` (`ExclusionIn days gt=0`).
* **Description:** `self_exclude` unconditionally sets `self_excluded_until = now + days`. The endpoint needs only a valid session token (not blocked by exclusion). No `max(existing, new)`, no cooling-off, no "locked until".
* **Evidence (VERIFIED-BY-EXECUTION):** `self_exclude(pid, 3650)` → until 2035; immediately `self_exclude(pid, 1)` → until next day.
* **Impact:** Defeats the core responsible-gaming control; a player in a self-exclusion period can resume within a day. **Legal:** (1) technical non-compliance with the self-exclusion's purpose; (4) jurisdiction-specific minimum/irrevocability rules.
* **Remediation:** Never reduce an active exclusion; require staff + cooling-off to lift; record exclusion events immutably; also block other account actions during exclusion as required.
* **Verification:** VERIFIED-BY-EXECUTION. **Confidence:** High.

### EV-005 — Payout state machine has no failure/recovery path; funds can be stranded in `pending`
* **Severity:** HIGH
* **Files:** `casino/payments.py:202-217` (`_payout`), `casino/sweeps.py:552-574` (`_pay`), `:539-541`.
* **Description:** Status is set to `paying` (autocommit, not in the ledger txn) *before* `psp.payout`. If the call raises or the process dies, nothing moves the row to a failed state, retries, or reverses. `review_withdrawal` requires `held`; `_payout` requires `approved`; `review_redemption` requires `pending_review/held`. The monitor only emits a "stuck payments" warning (`monitor.py:167-189`).
* **Evidence (VERIFIED-BY-EXECUTION, cash path):** PSP exception → row `paying`, `pending_withdrawal=1000`, cash reduced; subsequent `review_withdrawal` and `_payout` both raise `not_held`. The redemption path has the same structure (VERIFIED-BY-CODE-READING).
* **Impact:** Player funds trapped; manual DB edits required (which break the audit story); reverse risk if a crash occurs *after* the PSP paid (customer paid but ledger still pending). **Legal:** (2) consumer-funds handling.
* **Remediation:** Explicit states `paying → paid | failed | unknown`; query PSP by `merchant_ref` for resolution; admin "resolve stuck payout" action creating a compensating ledger txn; payout idempotency at PSP (send `merchant_ref` as idempotency key).
* **Verification:** VERIFIED-BY-EXECUTION (cash) / CODE-READING (sweeps). **Confidence:** High.

### EV-006 — PSP reconciliation misses duplicate payouts, ignores direction/currency, is warning-only and manual
* **Severity:** HIGH
* **Files:** `etl/jobs/recon_psp_settlement.py:17-33`, `casino/api.py:593-612`.
* **Description:** Join key is `payment_id=merchant_ref`; PSP rows are deduped on `psp_reference` only, so two PSP rows with the same `merchant_ref` both match the one ledger row. Direction, currency and status aren't compared. `DQ.check(... severity="warning")` does not stop the pipeline or alert. The job runs only when an admin clicks "Run pipeline", which blocks all play.
* **Evidence (VERIFIED-BY-EXECUTION):** after a paid withdrawal, I added a second PSP payout with the same merchant_ref (`psp_ledger` count 2), exported settlement, ran the full pipeline: `recon breaks: 0`, `recon_psp_matches` held 2 matched rows.
* **Impact:** A double payout (EV-014) or PSP error is invisible to the control meant to catch it. **Legal:** (1)/(4) reconciliation/safeguarding expectations.
* **Remediation:** Group PSP by merchant_ref and compare sums/counts; compare direction/currency; make breaks critical; schedule daily; alerting.
* **Verification:** VERIFIED-BY-EXECUTION. **Confidence:** High.

### EV-007 — No refund, chargeback/dispute, authorisation/capture or webhook handling exists
* **Severity:** HIGH (missing financial control)
* **Evidence:** `grep` for webhook/chargeback/refund in `casino/` finds nothing but the alert webhook; `PaymentService`/`SweepsService` only expose charge/payout. Purchased coins are not clawable.
* **Impact:** Card chargebacks cannot be booked; coins already spent/redeemed leave a loss (see EV-010); no async PSP confirmations (pending/3-DS/late failures) are possible; no authenticated, replay-safe webhook design. **Fin.:** unbounded fraud loss. **Legal:** (4).
* **Remediation:** Add PSP event ingestion with signature verification, idempotent event store, state machine with refunded/charged_back states, coin clawback/negative balance policy, dispute evidence storage.
* **Verification:** VERIFIED-BY-CODE-READING. **Confidence:** High.

### EV-008 — State/location is self-declared; geolocation is a country header at best
* **Severity:** HIGH (compliance-control gap; disclosed)
* **Files:** `casino/api.py:227-236`, `casino/sweeps.py:182-188, 177-180`, `casino/platform.py:101-122`; README (self-disclosed).
* **Description:** The player picks any non-blocked state at signup; `_gate` blocks only if the *stored* state is blocked. `where()` returns `allowed_countries[0]` when no header is configured and only a country from a proxy header otherwise — never a state, never VPN/proxy detection.
* **Evidence:** VERIFIED-BY-EXECUTION: signup with `state="CA"` → 403, `state="TX"` → 201 (no verification possible). VERIFIED-BY-CODE-READING for the rest.
* **Impact:** Players in restricted states can register by choosing another state and play/redeem. **Legal:** (1) technical non-compliance with any location-enforcement requirement; (4)(5).
* **Remediation:** Geolocation vendor with per-session state check on play/purchase/redeem; address/ID-document state reconciliation at KYC.
* **Verification:** VERIFIED-BY-EXECUTION/CODE-READING. **Confidence:** High.

### EV-009 — Redemption payout has no destination or ownership verification; UI asserts a "verified payout account"
* **Severity:** HIGH
* **Files:** `casino/payments.py:55-56` (`payout(amount, currency, merchant_ref)`), `casino/sweeps.py:561`, `casino/web/index.html:3442`.
* **Description:** No payout-account concept, name-match, ownership check or "refund-to-source" rule exists in code; the UI tells players funds are "paid to your verified payout account". No tax-ID/W-9 capture.
* **Evidence:** VERIFIED-BY-EXECUTION: the PSP ledger row for a paid redemption carries only amount/currency/merchant_ref; AML case count 0.
* **Impact:** Account-takeover cash-out, third-party payouts, laundering; misleading consumer statement. **Legal:** (1) UI claim unsupported by code; (2)(5) AML/consumer protection; tax reporting (4)(5).
* **Remediation:** Bind payouts to a verified instrument; require KYC-name match; delay on new instruments; add tax data capture; correct UI text until implemented.
* **Verification:** VERIFIED-BY-EXECUTION/CODE-READING. **Confidence:** High.

### EV-010 — Purchase → 1× play → cash-out loop with no AML/velocity/chargeback holding control
* **Severity:** HIGH
* **Files:** `casino/sweeps.py:259-303` (purchase gives SC proportional to price), `:480-522` (redeem), `casino/coins.py:76-93`; `config/jurisdictions.json` (`aml_large_deposit_threshold: 200000` = $2,000).
* **Description:** A $49.99 package carries 51 SC; the player needs only to wager 51 SC once, then redeem at 1 SC=$1 with no minimum (`min_sc: 0`), no cooling period after purchase, no minimum-activity requirement, and AML cases only trigger on a single purchase ≥ $2,000. Play-through is lifetime wagers ≥ lifetime SC issued, so wagering done earlier counts toward later credits.
* **Evidence (VERIFIED-BY-EXECUTION):** signup → purchase `p4999` (49.99, 700,000 GC, 51 SC) → 11 coin-flip rounds → play-through met → redeemed 56.20 SC → finance approved → paid; elapsed seconds; `aml_cases` empty.
* **Impact:** Efficient card-to-cash conversion (stolen card/chargeback fraud, structuring below $2,000, laundering). **Legal:** (2)(5).
* **Remediation:** Hold redemptions for card-funded SC until chargeback window or enhanced KYC; per-credit playthrough with multiple ≥1×; velocity rules (purchase→redeem time); lower AML thresholds / cumulative rules in real time (ETL AML runs only in batch); minimum redemption/KYC levels by amount.
* **Verification:** VERIFIED-BY-EXECUTION. **Confidence:** High.

### EV-011 — AML case handling: one approval clears all cases; "escalated" cases stop blocking; no reviewer identity/case linkage
* **Severity:** HIGH
* **Files:** `casino/payments.py:186-187, 156`; `casino/sweeps.py:536-538, 509`; `casino/compliance.py:193-197`.
* **Description:** `review_withdrawal` closes **every** open case of the player with `cleared` (approve) or `escalated` (reject). Holds consult only `status='open'`, so an `escalated` case no longer holds later withdrawals. Cash path doesn't record who closed the case. `review_redemption` (held) closes all open cases `cleared_by_<staff>`. No case notes, no SAR/STR filing step, no link between a hold and a specific case.
* **Evidence (VERIFIED-BY-EXECUTION):** two unrelated manual cases (`sanctions_hit_manual`, `structuring_manual`) both became `cleared` on approval of one withdrawal; a rejected withdrawal turned its case into `escalated` and `open_cases()` returned 0.
* **Impact:** AML hold bypass and loss of investigation state. **Legal:** (1)/(4)(5) AML programme expectations.
* **Remediation:** Case-to-hold linkage; only close the case that caused the hold; escalated ≠ closed (still blocking); reviewer + notes + timestamps; dual approval for high-risk releases.
* **Verification:** VERIFIED-BY-EXECUTION. **Confidence:** High.

### EV-012 — Runtime-adjustable, undisclosed RTP under a "Provably fair" claim; no certification
* **Severity:** HIGH (serious game-integrity / consumer-protection exposure)
* **Files:** `casino/games.py:126-128, 228-229, 306-338` (`set_rtp`, 75–96 %), `casino/api.py:290` (`"shooter_rtp": {}`), README "Return figures are not shown to players: game screens show 'Provably fair'", GUIDE §4.
* **Description:** Admins (two-person) can lower any blitz slot, the scratch card and the shooters to 75 % at any time; players see only "Provably fair". Provable fairness proves outcome derivation from the committed seed, not the paytable/RTP; RTP is not exposed, and changes take effect on the next round. No game-math certification/lock-down and no regulatory approval flow for parameter changes.
* **Evidence:** VERIFIED-BY-CODE-READING; history is recorded in `game_settings_history` (good).
* **Impact:** Players can't know the return they're getting; a lawful operator typically must disclose/certify. **Legal:** (1)(2)(4)(5).
* **Remediation:** Publish RTP per game; freeze certified parameters; change control with regulator/lab approval; alert on RTP changes; show RTP in game info.
* **Verification:** CODE-READING. **Confidence:** High on facts; legal significance for counsel.

### EV-013 — Sweepstakes structure items that need counsel review (potential legal exposure; no opinion)
* **Severity:** HIGH (potential exposure)
* **Files:** `casino/sweeps.py:43-71` (packages/AMOE/VIP/age), `:23-27` (state list), `casino/web/index.html:3457` (rules text), GUIDE.
* **Observations (facts only):** (a) bundled SC scale with price (0 → 105 SC for $0 → $99.99); (b) AMOE: one request/day, requires an online code request while logged in, manual staff credit with no receipt evidence stored; (c) one `age_min=18` nationwide; (d) blocked-state list is hand-curated from a web tracker (retrieved "19 Dec 2026"; **UNVERIFIED** by me) and excludes states I have not been asked to assess; (e) no coin expiry/tax reporting; (f) rules text is a placeholder ("not legal advice").
* **Impact/Legal:** (2)(4)(5) — counsel must decide.
* **Remediation:** counsel review before launch; configurable per-state age/restrictions.
* **Verification:** CODE-READING. **Confidence:** High on facts.

### EV-014 — Payout/approval state checks are not compare-and-set; correctness relies on the global asyncio lock and a single process
* **Severity:** MEDIUM
* **Files:** `casino/payments.py:182-217`, `casino/sweeps.py:530-574`, `casino/api.py:177-203`.
* **Description:** `status` is read, then written later; no `UPDATE … WHERE status='held'` with rowcount check, and the PSP call sits between. README forbids multiple workers but nothing enforces it.
* **Evidence (VERIFIED-BY-EXECUTION):** two threads calling `review_withdrawal(approve=True)` simultaneously on one held withdrawal produced two `psp_ledger` payouts in 15 of 30 trials; the ledger posted once (idempotent key) so the second PSP payout is unbooked loss (and undetected, EV-006).
* **Impact:** Double payout if run with >1 worker/process, or if any non-API caller uses the services; loss. **Remediation:** conditional status transitions in the DB; PSP idempotency key; DB-level locks; move to PostgreSQL with row locks.
* **Verification:** VERIFIED-BY-EXECUTION. **Confidence:** High (impact limited by deployment).

### EV-015 — Ledger immutability and audit hash chains are not tamper-proof
* **Severity:** MEDIUM
* **Files:** `casino/wallet.py:44-52, 239-255`, `casino/staff.py:134-151`.
* **Description:** No DB triggers/privileges preventing UPDATE/DELETE of `postings`, `transactions`, `audit_log`; chains are unkeyed SHA-256, so anyone with DB write access can rewrite history and recompute.
* **Evidence (VERIFIED-BY-EXECUTION):** UPDATE succeeded; `verify_chain()` flagged the account; after recomputing chain hashes and `account_balances`, `verify_chain()==[]`, `trial_balance==0`, player balance +5,000.00 higher.
* **Impact:** Insider/DBA fraud undetectable by built-in checks. **Remediation:** append-only triggers, restricted DB role, HMAC with a key held outside the DB, periodic external anchoring of head hashes (WORM/S3 object lock), restricted production DB access.
* **Verification:** VERIFIED-BY-EXECUTION. **Confidence:** High.

### EV-016 — `Wallet.post` does not validate account currency against transaction currency; trial balance sums across currencies
* **Severity:** MEDIUM
* **Files:** `casino/wallet.py:170-225` (`post`), `:256-258`, `casino/monitor.py:213`.
* **Evidence (VERIFIED-BY-EXECUTION):** a txn with currency "USD" and legs `x:gc −100` (GC account) / `player:…:cash +100` was accepted, trial balance 0.
* **Impact:** A future code defect could mint cash from coins undetected (the monitor sums all currencies together). **Remediation:** enforce `accounts.currency == txn.currency` per leg; per-currency trial balance and alerts.
* **Verification:** VERIFIED-BY-EXECUTION. **Confidence:** High.

### EV-017 — House-favourable rounding makes RTP fall below stated levels at small stakes; no minimum stake; a "win" can pay 0
* **Severity:** MEDIUM
* **Files:** `casino/games.py:122-123, 143-149`, `casino/api.py:131-136` (`stake gt=0`).
* **Evidence (VERIFIED-BY-EXECUTION, exact computation):** coin-flip RTP by stake units: 1→50 %, 2→75 %, 3→83.3 %, 5→90 %, 10→95 %, 50+→97 %. Dice target 98 at stake 1 pays **0** on a win; at stake 100 RTP = 96.04 % (not 97 %). `roll()` modulo bias (2³² mod 10000 = 7296) is negligible.
* **Impact:** Players with 0.01-unit bets get materially lower returns than documented; result UI says "win" with zero payout. **Legal:** (2)(4) disclosed-RTP accuracy. **Remediation:** minimum stake that preserves rounding tolerance; remainder carry/"fractional" accounting; display; tests per stake.
* **Verification:** VERIFIED-BY-EXECUTION. **Confidence:** High.

### EV-018 — Multi-step rounds never expire; an open round blocks seed rotation indefinitely and holds the stake
* **Severity:** MEDIUM
* **Files:** `casino/games.py:55-64` (`open_rounds` has no TTL), `:273-286` (`rotate_seed` refuses), `:492-511`.
* **Evidence (VERIFIED-BY-EXECUTION):** a gem-mines round left open → `rotate-seed` returns 409 `round_in_progress`. No expiry column/job.
* **Impact:** Any player can block the reveal/verification of the seed forever; abandoned stakes are never settled/forfeited by policy; (also `act()` calls `assert_can_play`, so a player who self-excludes mid-round can't finish). **Remediation:** TTL + auto-settle/forfeit rule, per-round seed commitment so rotation doesn't depend on open rounds.
* **Verification:** VERIFIED-BY-EXECUTION. **Confidence:** High.

### EV-019 — RNG seed stored in plaintext in the operational DB; single seed for all players
* **Severity:** MEDIUM
* **Files:** `casino/games.py:66-71, 258-271`.
* **Impact:** Anyone who reads the DB/backup (staff, backup operator, injection with file read) can compute every future outcome for any player (client seed and nonce are visible). **Sec.:** insider/backup exposure. **Remediation:** seed in HSM/KMS; server-side secret separate from DB; shorter seed epochs; certified RNG.
* **Verification:** CODE-READING. **Confidence:** High.

### EV-020 — No max-win / bankroll controls; progressive jackpot pool is not a ledger liability; house can go negative
* **Severity:** MEDIUM
* **Files:** `casino/games.py:566-596` (`_JackpotCtx` writes `jackpots.pool` outside ledger), `casino/slots.py:248-263`, `casino/table_games.py:343-388`.
* **Evidence (VERIFIED-BY-EXECUTION, computation):** gem-mines with 12 mines and all 13 gems = ×5,044,291 at probability 1 in 5,200,300; at max stake 500.00 that is 2.52 billion payout units. No cap, no exposure check; `house:game_revenue` is allowed negative (`no_overdraft` only protects player accounts).
* **Impact:** Unbounded liability, GGR overstated vs jackpot obligation, no segregation of pool funds. **Remediation:** per-round/per-day max payout, exposure limits, jackpot liability accounts funded in-ledger, alert on house negative beyond limit.
* **Verification:** execution (arithmetic) + code reading. **Confidence:** High.

### EV-021 — Compliance side-effects are outside the money transaction and events are partly non-transactional
* **Severity:** MEDIUM
* **Files:** `casino/payments.py:134-136` (large-deposit AML case created *after* commit), `casino/sweeps.py:300-301`, `casino/compliance.py:75-90, 142-146, 161-164, 183-186` (autocommit writes + direct `bus.publish`), `casino/platform.py:118-121` (register: player row, accounts, enrollment separate).
* **Impact:** A crash/exception between commit and case/event creation drops an AML case or RG event; partial registrations. **Remediation:** put case creation in the same transaction and outbox-publish all events.
* **Verification:** CODE-READING. **Confidence:** Medium-High.

### EV-022 — Failed payment attempts are deleted; successful-PSP/failed-ledger leaves unresolved `pending` rows
* **Severity:** MEDIUM
* **Files:** `casino/payments.py:119-123`, `casino/sweeps.py:279-283`.
* **Impact:** Declines vanish (fraud/AML velocity and card-testing detection impossible; ETL sees none); a crash after PSP success leaves `pending` with money taken and no automated resolution (monitor warns only). **Remediation:** retain failed attempts with status; resolver job against PSP.
* **Verification:** CODE-READING. **Confidence:** High.

### EV-023 — Idempotency weaknesses
* **Severity:** MEDIUM
* **Evidence:** VERIFIED-BY-EXECUTION: same key with a different amount returns the original silently (`payments._by_key`); `/api/play` has no idempotency key (client retry after timeout = second bet, `api.py:368-372`); admin credit keys are global (`wallet.post` replay returns the earlier txn even for another player/amount, `platform.py:158-169`); `coins.debit` updates `coin_state` even when the post is a replay (`coins.py:118-122`; not reachable today).
* **Remediation:** store/compare request hash; require key on plays; scope staff keys; make replay detection explicit.
* **Verification:** execution + code. **Confidence:** High.

### EV-024 — Rate limiting is in-memory/per-process, can be evaded via X-Forwarded-For, and is itself a lockout/DoS vector
* **Severity:** MEDIUM
* **Files:** `casino/security.py:18-71`, `casino/api.py:180-185, 319-331, 298-317`, `casino/platform.py:95-99`.
* **Description:** Limits reset on restart; `trust_proxy` uses the *first* XFF element (attacker-controlled if the proxy appends, e.g. nginx `$proxy_add_x_forwarded_for`; behaviour depends on deployment — **UNVERIFIED**); 5 failures lock a *username* for 15 min (an attacker can lock any known user out); no limits on authenticated endpoints; PBKDF2 logins run under the global lock so floods degrade all play.
* **Remediation:** shared store (Redis/WAF), trusted-proxy hop counting, per-endpoint limits, CAPTCHA/backoff instead of hard lockout.
* **Verification:** CODE-READING. **Confidence:** Medium.

### EV-025 — Authentication/session weaknesses
* **Severity:** MEDIUM
* **Description:** No MFA for players or staff; no password change/reset/email/phone, no breach-list check, 8-char min for players (`api.py:305`, `auth.py`), PBKDF2 200k (player) below OWASP 600k; non-existent-user login skips the hash (`auth.py:55-56` vs staff's dummy hash) → timing user-enumeration; player token in `localStorage` (`index.html:1350`); no session rotation or concurrent-session control; staff tokens in `sessionStorage` ✔.
* **Remediation:** MFA, managed IdP, password policy, uniform timing, httpOnly cookies + CSRF, session revocation.
* **Verification:** CODE-READING. **Confidence:** High.

### EV-026 — Over-broad PII access and plaintext PII at rest
* **Severity:** MEDIUM
* **Files:** `casino/platform.py:276-296` (`player_profile` returns name/DOB), `casino/api.py:504-507` (`viewer`), `casino/compliance.py` schema.
* **Impact:** The lowest staff role (`viewer`) can read full name, DOB and ledger of every player (VERIFIED-BY-EXECUTION role matrix: viewer 200 on player search); DB unencrypted; no retention/erasure. **Legal:** (5) data-protection counsel. **Remediation:** field-level RBAC/masking, access logging, encryption at rest, retention policy.
* **Verification:** execution + code. **Confidence:** High.

### EV-027 — Insecure defaults and destructive tooling
* **Severity:** MEDIUM
* **Files:** `casino/platform.py:27` (`env="dev"` default), `casino/api.py:174, 276`, `run.bat` (no env), `Makefile` (`make demo` → `rm -rf $(DATA)` where `DATA ?= demo-data` = the live data dir; `make api` uses `--reload`), `reset.bat` (no confirmation).
* **Impact:** Running by the documented `run.bat`/`make api` yields dev mode: docs exposed, cash model on, startup safety checks off, geo unchecked. One mistyped command wipes the trial's ledger. **Remediation:** secure-by-default (`prod` unless explicitly dev), confirmations/backup-before-delete, separate demo data dir.
* **Verification:** CODE-READING. **Confidence:** High.

### EV-028 — Deployment, DR, migrations and supply chain
* **Severity:** MEDIUM
* **Description:** SQLite single file/single writer (no HA/PITR/backup automation — GUIDE: "copy while the server is stopped"); ad-hoc `ALTER TABLE` migrations; `requirements.txt` unpinned (`pyspark>=4.0`, `fastapi>=0.115`…) with no lockfile/SBOM/CI; in-process monitor thread (60 s) as the only alerting path, optional webhook; no structured logs/tracing (`print`); no TLS in app; no secrets manager.
* **Remediation:** managed DB with backups/PITR, migrations tool, pinned dependencies, CI (tests, SAST, dependency scan), DR runbook with RTO/RPO evidence.
* **Verification:** CODE-READING. **Confidence:** High.

### EV-029 — ETL integrity: circular cross-checks, event files are unauthenticated, SC mixed with USD in regulatory totals
* **Severity:** MEDIUM
* **Files:** `etl/jobs/gold_ggr.py:34-39`, `gold_regulatory_report.py:30-34`, `gold_player_balances.py`, `etl/common.py` (`DQ`), `etl/jobs/bronze_ingest.py`.
* **Description:** "GGR equals ledger game_revenue" compares two event-derived tables (not the operational DB); balances are derived from events and never compared with `account_balances` in the production pipeline (only tests do); JSONL landing files are plain, unsigned and rewritable; the regulatory report adds `SC` to `USD` as if the same currency (GC filtered only in the regulatory table, not in `ggr_daily`, whose `gaming_tax` is also computed for GC rows); critical DQ aborts but recon is "warning"; README says sweeps are not reconciled while sweeps purchases/redemptions do emit recon events (inconsistent documentation).
* **Impact:** Regulatory/finance outputs can be wrong or manipulated without detection. **Remediation:** reconcile gold to the DB, sign/immutably store events, per-currency reporting, make DQ severity policy explicit.
* **Verification:** CODE-READING (e2e tests passed with Spark 4 in my sandbox). **Confidence:** Medium-High.

### EV-030 — Bonus abuse / multi-accounting controls absent
* **Severity:** MEDIUM
* **Files:** `casino/platform.py:101-122`, `casino/sweeps.py:190-211`, `casino/coins.py:124-144`.
* **Description:** Same name+DOB registers repeatedly (VERIFIED-BY-EXECUTION 201/201); signup limiter is per-IP in-memory (20/h); sign-up grants 150,000 GC + 2 locked SC; locked SC are restored on wins up to the staked amount and everything above becomes redeemable *without* play-through (`sc_required` untouched) — analytically ≈ +1.9 SC expected extractable per fake account (UNVERIFIED numerically, derived from `credit()` logic); referral and `play10/play100` tasks count any round incl. minimum-stake GC rounds.
* **Remediation:** identity de-duplication via real KYC, device/IP clustering, bonus eligibility rules, task round minimum stake.
* **Verification:** CODE-READING + partial execution. **Confidence:** Medium.

### EV-031 — Self-excluded, suspended or newly blocked players cannot redeem their own funds
* **Severity:** MEDIUM (jurisdiction-dependent)
* **Files:** `casino/sweeps.py:480-490` (`assert_can_play` in `redeem`), `casino/compliance.py:112-121`. Cash `request_withdrawal` does not block on self-exclusion (inconsistent) but blocks via suspension hold.
* **Impact:** If counsel/regulator requires withdrawal of balances during exclusion/after a state is added to the block list, current code strands SC. **Legal:** (4)(5). **Remediation:** separate "can play" from "can withdraw" gates.
* **Verification:** CODE-READING. **Confidence:** High on behaviour.

### EV-032 — Responsible-gaming tooling is thin
* **Severity:** MEDIUM (jurisdiction-dependent)
* **Description:** Only a player-set daily deposit/purchase limit (default $5,000 for sweeps) and exclusion (EV-004). No weekly/monthly, loss or session limits, reality checks, time-outs shorter/longer than days, permanent exclusion, operator-triggered interventions; RG scoring exists only as a manual-batch ETL table with no workflow (`etl/jobs/gold_rg_features.py`).
* **Verification:** CODE-READING. **Confidence:** High.

### EV-033 — Player UI renders the player-supplied name unescaped; no CSP
* **Severity:** LOW
* **Files:** `casino/web/index.html:1423`; `casino/api.py:187-210` (no `Content-Security-Policy`).
* **Evidence (VERIFIED-BY-EXECUTION):** signup name `<img src=x onerror=alert(1)>` accepted and returned. Currently self-XSS only (name is shown to its owner); becomes account takeover if another path displays names (token in `localStorage`).
* **Remediation:** escape/encode, add CSP, httpOnly cookies. **Verification:** execution (server) + code. **Confidence:** High.

### EV-034 — Unhandled input cases produce HTTP 500
* **Severity:** LOW
* **Evidence (VERIFIED-BY-EXECUTION):** `claim` kind `"level:abc"` → 500 (`sweeps.py:397` `int()`); `deposit-limit` with 2⁷⁰ → 500 (SQLite integer overflow; `LimitIn` has no `le`); the monitor treats 5xx as an error spike (self-DoS of alerts). **Remediation:** bounds on every int, global exception handler. **Confidence:** High.

### EV-035 — Test-suite quality gaps
* **Severity:** LOW
* **Evidence:** 164 + 13 + 286 checks pass while EV-002/003/004/005/006/011/014/015/016/017 exist. No tests for concurrency (only `tools/stress_test.py` against a live server), failure injection (PSP exceptions), segregation of duties, exclusion shortening, settings abuse, duplicate PSP rows, XFF handling, multi-process; RTP tests use fixed seeds/sample sizes; README says "100 tests" (actual 164+). **Remediation:** property-based/failure-injection tests; mutation testing on controls.
* **Confidence:** High.

### EV-036 — AMOE (free-entry) process lacks evidence and independent control
* **Severity:** MEDIUM
* **Files:** `casino/sweeps.py:433-477`, `casino/api.py:543-551`.
* **Description:** Request creates a code instantly; staff `finance` approves with a free-text note ("Card received: credit"); no scan/photo/mail-log record, no second person, no bulk reconciliation of codes vs mail; approver can't be required to differ from the player-facing support; placeholder mailing address default. The AMOE is typically the legal backbone of the model (counsel).
* **Legal:** (3) missing evidence; (2)(5). **Remediation:** receipt evidence fields, sampling by second reviewer, SLA metrics, immutable logs.
* **Verification:** CODE-READING. **Confidence:** High on facts.

### EV-037 — Positive observations (INFORMATIONAL)
* **Severity:** INFORMATIONAL
* Atomic ledger+round+event transactions; idempotent ledger keys; hashed session tokens; PBKDF2 staff (600k); constant-time compares; consistent RBAC and escaped back office; parameterised SQL; two-person approvals framework; hash-chained audit log; monitor with ledger drift/trial/chain/RTP z-test alerts; startup refusal in `prod` without acknowledgement; honest documentation; outbox pattern; strong happy-path test and e2e coverage.

### EV-038 — No bank/cash/clearing reconciliation; SC liability not recognised in accounting; no player-fund safeguarding
* **Severity:** MEDIUM
* **Files:** `casino/sweeps.py:284-293, 561-568`, `casino/wallet.py` (house accounts), `casino/sweeps.py:598` (`sc_liability` computed for the dashboard only).
* **Description:** `house:psp_clearing` only accumulates (never settled to a bank account); sales are booked as revenue at purchase while SC (redeemable at $1) are never booked as a liability in the USD ledger; cash-model player balances have no segregated-funds concept.
* **Legal:** (4)(5) safeguarding/revenue recognition. **Remediation:** settlement/bank ledger, SC liability accounting, funds-segregation reporting.
* **Verification:** CODE-READING. **Confidence:** Medium-High.

---

## 16. Summary table

| Severity | Count | IDs |
|---|---|---|
| CRITICAL | 1 | EV-001 |
| HIGH | 12 | EV-002 … EV-013 |
| MEDIUM | 21 | EV-014 … EV-032, EV-036, EV-038 |
| LOW | 3 | EV-033, EV-034, EV-035 |
| INFORMATIONAL | 1 | EV-037 |
| **Total** | **38** | |

## 17. Limitations and uncertainties (Evaluator's own)

1. **Not independently verified.** No other agent has reviewed these findings; I may have false positives (most likely candidates: EV-024 XFF behaviour depends on the real proxy, EV-030 bonus-extraction figure, EV-029 doc-vs-code inconsistency) and false negatives.
2. I did **not** read every one of the ~70 slot configurations line-by-line (slots.py 742 lines: read header, jackpot, spec code; the blitz/hold-spin/bingo math paths were *not* independently verified). Slot RTP, free-spin caps and the hold-and-spin/bingo payout caps are **UNVERIFIED** by me beyond the repo's own tests (which I ran green).
3. `index.html` (3,479 lines) was reviewed by pattern search (innerHTML/localStorage/escape), not line-by-line; front-end logic bugs could remain. No browser/UI execution (Playwright tools in `tools/` were not run).
4. PySpark ETL was executed only through existing e2e tests and my own recon experiment, on small data; scale/performance not tested. Iceberg/Glue paths (`CASINO_TABLE_FORMAT=iceberg`) untested.
5. No network/payment calls were made; real PSP/KYC behaviour is out of scope. Concurrency tests were service-level threads on one SQLite file, not a multi-process deployment test.
6. RTP sampling at 200k rounds has ±1–1.5 pp noise on high-variance bets; it can only detect gross deviations.
7. Legal items are observations, not opinions; the state list, age thresholds and sweepstakes law must be evaluated by counsel. I did not verify the cited external tracker.
8. Dependencies installed (`fastapi 0.168.3`, `pytest`, `httpx`, `pyspark`) were the latest at audit time, not the versions the authors used; a Starlette deprecation warning about `httpx` appeared (no impact on findings).
9. Line numbers are from the pristine copy; findings that cite behaviour were reproduced in the sandbox copy, which was not modified.
10. I did not review `.git` history/previous commits for secrets beyond a grep of the working tree.

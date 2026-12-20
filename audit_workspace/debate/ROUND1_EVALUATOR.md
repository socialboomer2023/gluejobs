# ROUND 1 — Evaluator response to Tester (Phase 5)

Read: `tester/TESTER_VALIDATION_REPORT.md`, `TESTER_INDEPENDENT_FINDINGS.md` (headlines + cited items). New experiments run by me this round (scratch scripts, sandbox code unchanged): `r1.py` (TS-001/TS-002), `r2.py` (EV-014 via real uvicorn + client disconnect), `r3.py` (TS-016), plus a live half-open-socket test (TS-003). Evidence decides; my opinions are not a certification.

## Part 1 — Disputed points

| ID | Tester position | My position now | Verdict |
|---|---|---|---|
| EV-001 | CRIT→HIGH | **HIGH** (release blocker) | CONCEDE severity |
| EV-002 wording | not "instantly redeemable" | HIGH stays; wording corrected | CONCEDE wording |
| EV-010 | MEDIUM now / HIGH with real PSP | **HIGH for production readiness, wording softened** | MAINTAIN (partial concession) |
| EV-012 | MEDIUM | **MEDIUM** (legal part → counsel bucket) | CONCEDE |
| EV-013 | counsel, no code severity | **Unrated – counsel** | CONCEDE |
| EV-014 | LOW (documented), MEDIUM if scaled | **LOW as deployed; MEDIUM if >1 worker/process**; exec-summary "real double-pay exposure" withdrawn | CONCEDE |
| EV-016 | LOW | **LOW** | CONCEDE |
| EV-019 / "design sound" | design unsound (TS-001) | **Withdraw "sound"; EV-019 stays MEDIUM as distinct DB-read angle** | CONCEDE |
| EV-020 unit | $2.52B not 2.52B units | **Tester correct** | CONCEDE |
| EV-035 | MEDIUM | **MEDIUM** | CONCEDE |
| EV-021 | LOW–MEDIUM | **LOW** | CONCEDE |
| EV-028 | LOW–MEDIUM (demo) | **MEDIUM** (this is a production-readiness audit) | MAINTAIN |
| EV-037 | monitor RTP claim overstated | **Tester correct** | CONCEDE |

### EV-001 — concede to HIGH
Facts unchanged (`platform.py:83` unconditional `MockPSP`; `compliance.py:93-98`; `run_trial.bat` sets `CASINO_ENV=prod` + all three ALLOW_MOCK flags; my repro: same name+DOB twice, any `tok_*` charges). My CRITICAL rested on "systemic", but it is a *disclosed absence*, not a defect in implemented logic, and the CRITICAL bucket should be reserved for implemented, exploitable flaws. TS-001 and TS-002 (below) are exactly that, and I missed both. Added aggravator accepted: UI badge "⚡ Instant KYC check" (`index.html:852`) while KYC is a mock. Revised: **EV-001 HIGH (release blocker, disclosed)**. After this change the Evaluator list has 0 CRITICAL; the CRITICALs are TS-001/TS-002.

### EV-002 wording — concede wording, maintain HIGH
My execution output actually showed `playthrough {'required':150000000,'played':0,'met':False}`, but my prose said "redeemable SC … instantly". Correct statement: one admin can **instantly mint 1.5M SC of liability** (claimable same session, no approval, no cap, no value in audit log), carrying the standard 1× play-through; cash-out is then bounded by wagering ~1.5M SC (cost a few % at 97–98% RTP games), daily/weekly redemption limits and finance review — and `admin` passes the finance gate. HIGH remains because the two-person control is demonstrably defeated and the liability is created in a single step.

### EV-010 — maintain HIGH (as production severity), concede framing
Verified again (x7 run: p4999 → 11 rounds → paid, 0 AML cases). Tester is right that `manual_review` defaults to true (`sweeps.py:56`) and that the mock PSP charges nothing, so *today* there is no real card exposure. Where I hold: (a) this audit asks for production readiness, and the defect set (no payout destination EV-009, play-through counted as lifetime wagers, no post-purchase redemption hold, AML only at a single ≥$2,000 purchase, no chargeback process EV-007) is independent of the PSP being real; (b) `manual_review` is a setting a single admin can flip via the two-person `redemption` key but nothing in the review queue surfaces purchase→redeem velocity to the reviewer; (c) manual review is a compensating control I should have credited. Wording changed from "no hold control" to "no automated hold/velocity control; relies on manual review". Position: **HIGH pre-production; MEDIUM in the current no-money trial** — Tech Lead can pick.

### EV-012 — concede MEDIUM
Mitigations the Tester lists are real: two-person by default (`platform.py:201`), `game_settings_history`, next-round only, scope limited. Provable fairness proves derivation, not return; whether non-disclosure is a problem is jurisdictional. I move the *legal* element to EV-013's counsel bucket and rate the code-level fact **MEDIUM**. Not conceded: `CASINO_TWO_PERSON=0` disables the control entirely, and the "Provably fair" banner next to hidden RTP is still a consumer-claim risk. Also accept the Tester's sharper point: the real RTP-integrity problem is TS-002, which I did not find because I marked all slot RTP UNVERIFIED instead of sampling.

### EV-013 — concede
A numeric severity on a legal-structure question is not something code testing can support. Re-labelled **UNRATED — matter for counsel** (categories 2/4/5). Facts (SC≈price, AMOE evidence, age floor, state list) stand.

### EV-014 — concede; extra experiment done
Question: any real deployment path in which the double payout is reachable?
* Tester: live HTTP 0/20. I **independently reproduced** that and also tried the one single-process path I could think of: a **client disconnect mid-request** (the sync endpoint runs in a worker thread that cannot be cancelled; if the middleware `finally` released the asyncio lock early, request B could overlap). Experiment (`r2.py`, real uvicorn, PSP payout slowed to 0.8 s, client A drops after 0.2 s, client B retries 0.1 s later): **0/8 duplicates**, B always got 409 `not_held`. So the lock holds through disconnects in this stack.
* Reachable paths therefore require: `uvicorn --workers N` (README forbids but nothing enforces), any second process touching the same DB with the services (the Tester's two-Platform test gave 30/30), or future removal of the lock (e.g. to fix TS-003, which makes EV-014 a latent hazard of that fix). `tools/create_staff.py` opens a second `Platform` but does not pay anything.
* Conclusion: **LOW as documented/deployed; MEDIUM if scaled out**. My executive-summary item 5 ("real double-pay exposure") is **withdrawn**. I keep the remedy (conditional `UPDATE … WHERE status=…` + PSP idempotency key) because it is a precondition for ever scaling or fixing TS-003.

### EV-016 — concede LOW
Latent: no live code path builds mixed-currency legs. Demonstrated acceptance stands as a hardening defect.

### EV-019 and "RNG design is sound" — concede fully
My statement in §3 ("sound for provably-fair") was wrong: I checked the commit-reveal and per-player nonce but never asked whether two *accounts* can share an outcome stream. **I reproduced TS-001** (below). EV-019 itself (plaintext seed in DB, DB-read predicts all outcomes) stays MEDIUM as a separate exposure; its impact is understated without TS-001. Retraction logged: "design sound" is withdrawn.

### EV-020 — concede unit error
50,000 minor units × 5,044,291 = 2.52×10¹¹ minor units = **$2.52 billion** (my "2.52 billion payout units" mixed whole-currency and minor units). Severity MEDIUM unchanged (per-round probability 1.9×10⁻⁷).

### EV-035 — concede MEDIUM
I confirmed the suite is green while my defects exist, but missed that the suite itself blesses a >100% game: `tests/test_video_slots.py:241` asserts `0.7 < paid/(stake*n) < 1.3`. A test band that accepts 117% explains why TS-002 passed. MEDIUM.

### EV-021 — concede LOW. EV-028 — maintain MEDIUM. EV-037 — concede
EV-021: crash-window AML-case loss is narrow; LOW. EV-028: unpinned deps, no CI/IaC, SQLite-only DR, no migrations are fine for a demo but this audit's question is production readiness; I keep MEDIUM (Tester also says "MEDIUM for production"). EV-037: my positives list said the monitor has "RTP z-test alerts"; `monitor.py:25` `EXPECTED_RTP` covers six classic games plus shooters only, so slots (TS-002) are unmonitored. Positive list corrected.

## Part 2 — Tester findings I had not reported

Reproduction results this round:
* **TS-001 REPRODUCED.** `r1.py`: scout account plays coin-flip on free GC with client_seed `s{i}` at nonce i; victim account (nonce advanced in lockstep via free GC rounds) uses the same seeds and bets SC only when the scout's round was a win. Outcome identical in **40/40** rounds; victim won every SC bet; victim SC rose from 2.00 (locked bonus) to 27.38 with zero risk. Root cause confirmed in code: `play_game` seeds = `(server_seed, client_seed, nonce)`, nonce per player from 0 (`games.py:295-298`), client_seed player-chosen (`PlayIn`), player_id not in the HMAC. Same mechanism exposes multi-step decks/mine layouts. Needs only free sign-up GC (150,000 GC) → **AGREE CRITICAL**.
* **TS-002 REPRODUCED.** `SLOT_GAMES["fruit-fiesta-100"].play` 60,000 spins × 2 seeds at stake 100: RTP **1.1467 and 1.167** (docs ~96%; `slots.py:689` calibration 0.983). Combined with Tester's runs ≈1.12–1.16. **AGREE CRITICAL** (house-negative game; unmonitored; test band 0.7–1.3). Caveat: statistical estimate (±~0.03 per run); direction not in doubt.

| TS | Position | Evidence / comment |
|---|---|---|
| TS-001 | **AGREE (CRITICAL)** | Reproduced above. My miss; strongest finding of the audit. |
| TS-002 | **AGREE (CRITICAL)** | Reproduced above. I marked slot RTP UNVERIFIED rather than sampling. |
| TS-003 | **AGREE (HIGH)** | Reproduced on live uvicorn: baseline 0.025 s; with one half-open `POST /api/login` (Content-Length 1000, 5 bytes sent) `/healthz` timed out; recovered 0.003 s after close. Lock held across `call_next` (`api.py:192-198`). Challenge to "arguably CRITICAL": README mandates a TLS/proxy front end; Caddy/nginx buffer or time out request bodies by default, which likely mitigates (UNVERIFIED for any specific proxy). Keep HIGH, not CRITICAL. Also: fixing it by dropping the lock activates EV-014/TS-012. |
| TS-008 | **AGREE-WITH-SEVERITY-CHANGE → MEDIUM** | Code reading: `review_withdrawal`→`_payout` and `review_redemption`→`_pay` never re-check suspension/exclusion/KYC (`payments.py:182-217`, `sweeps.py:530-574`). A human approves and the profile page shows suspension, hence MEDIUM, not HIGH. Not separately executed by me. |
| TS-009 (role part) | **AGREE (MEDIUM, part of EV-011)** | `api.py:553-556` cash-withdrawal review needs only `finance`; sweeps held-release needs `admin` (`api.py:539-540`). Inconsistent control. |
| TS-012 | **AGREE (MEDIUM, conditional)** | Same root cause as EV-014; I did not run limit races but `payments.deposit` checks `_deposited_on` outside `atomic` (read) and an IntegrityError on key race (`payments.py:100-118`) is visible in code. Mitigated by single process. |
| TS-016 | **AGREE (LOW–MEDIUM)** | Reproduced (`r3.py`): `redemption.fee_pct=100` accepted → approval returns 500, redemption left `paying`, PSP row written (1). Needs a bad setting (two-person guarded by default) so config-error class, not exploit. |
| TS-019 | **AGREE (MEDIUM–LOW)** | Covered by my EV-024 (username lockout). |
| TS-028 | **AGREE (LOW)** | No size limit in app code; relies on proxy. Code reading only. |
| TS-029 | **AGREE (LOW as mock; HIGH if mock reaches prod)** | `compliance.py:43,96` exact lowercase two-name match; trivially bypassed by spacing/order. Subsumed by EV-001 but worth listing. |
| TS-031 | **AGREE (LOW)** | `sweeps.py:311-314` `except Exception` → `already_claimed`; masks real errors. |
| TS-032 | **AGREE-WITH-SEVERITY-CHANGE → INFO** | Ratio 1.0 on gross bets is a design choice (and the same wagering logic I flagged inside EV-010); no defect per se; regulatory adequacy is for counsel. Not a false positive, just not a defect. |
| TS-004/005/006/007/010/011/013/014/015/017/018/020-027/030/033-035 | AGREE | Map to EV-001/027/002/003/005/004/030/013/018/015/023/025/…; severities within one step. TS-030 (viewer PII) I rated MEDIUM, Tester LOW — minor. TS-035 (jackpot accounting) = EV-020. |
| TS-036 (bool as amount) | **NOT EXAMINED** | I did not test pydantic bool→int coercion on `AmountIn`; trivial impact either way (`bo_credit` explicitly rejects bool). |

Challenges to Tester findings: none are false. Overstatements: TS-003 "arguably CRITICAL" (proxy mitigation); TS-008 HIGH (human approver); TS-032 as a "finding". The Tester's headline Evaluator-validation count (REJECTED 0) is consistent with my reproduction of my own claims; the one claim of mine that I now consider weak is EV-014 impact, conceded above.

## Net effect of this round on my report (proposed edits, not yet applied to the report file)
* EV-001 → HIGH; EV-012 → MEDIUM; EV-013 → unrated/counsel; EV-014 → LOW (MEDIUM if scaled); EV-016 → LOW; EV-021 → LOW; EV-035 → MEDIUM; EV-019 §3 "sound" retracted; EV-020 wording fixed; EV-002 wording fixed; EV-037 list corrected.
* New items adopted from Tester: TS-001 (CRITICAL), TS-002 (CRITICAL), TS-003 (HIGH), TS-008 (MEDIUM), TS-016 (LOW–MEDIUM), TS-029/028/031 (LOW).

## Remaining uncertainty
RTP of Fruit Fiesta is statistical (needs enumeration for an exact figure); TS-003 real-world exposure depends on the proxy; EV-010/EV-012/EV-013/EV-031/EV-036 legal significance is counsel's; multi-process behaviour only tested at service level; TS-036 unexamined.

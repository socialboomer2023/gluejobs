# FINAL MASTER FINDINGS - Round 2 (Tech Lead)

Authority: Tech Lead (second-round audit of the remediated WINDFALL platform). Final ids FM2-001..FM2-037. Scope: `audit_workspace_v2/src_fixed/casino-demo` (identical to the working repo `casino-demo`, verified with diff). Remediation is **documented only**; no application code was changed. Paths are relative to the casino-demo root.

**Method.** I re-read the money, ledger, RNG, compliance, API, staff and monitor code, re-ran the existing suite (266 passed excluding the slot exact-RTP file, which passed separately: 48 passed; Spark/Java tests included), and reproduced the key defects myself (scripts in `techlead/sandbox/tl_*.py`). Verification labels: EXECUTED (Tech Lead), EXECUTED (agents), CODE-READING.

**Severity scale.** CRITICAL / HIGH / MEDIUM / LOW / INFORMATIONAL. The agents used an interim 'LOW-MEDIUM'; I resolved every such item to LOW or MEDIUM with a stated rule: MEDIUM if the trigger is likely or deterministic AND it bypasses or removes a financial/legal/detective control on the production (sweepstakes) path; otherwise LOW. **READINESS GATES** (absent or mock-by-design integrations) are reported with their gate severity but are not counted as code defects.

**Priority** (1-10) follows the brief: 1 critical security exposure, 2 financial loss/monetary manipulation, 3 ledger/accounting integrity, 4 legal/regulatory, 5 game integrity, 6 user account/data protection, 7 operational reliability, 8 performance/scalability, 9 architecture, 10 cosmetic.

**Round-1 relation key.** (a) incomplete fix of a round-1 item, (b) regression/hazard introduced by a remediation, (c) new / never-seen issue.


**Counts (defects, gates excluded from severity totals):** CRITICAL 1, HIGH 1, MEDIUM 16, LOW 13, INFORMATIONAL 4; READINESS GATES 2 (FM2-003, FM2-004). Total 37 final findings covering all 49 source ids (EV2-001..030 incl. reserved EV2-020; TS2-001..019) plus 10 Tech Lead ids TL2-001..TL2-010 (merged into the findings they extend; mapping in TECH_LEAD_FINAL_REVIEW.md).


## Index

| Final id | Severity | Prio | Title | Source ids | Round-1 relation |
|---|---|---|---|---|---|
| FM2-001 | CRITICAL | 2 | RNG message grammars are ambiguous: floats() and stream() hash overlapping strings, so a player can pre-compute a later round (money creation) | TS2-017, TS2-018 (folded), EV2-029 (related, kept separate as FM2-018); TL2-001 (boost-stream alias) | (c) |
| FM2-002 | HIGH | 2 | Payout / approval state transitions are read-check-write with no compare-and-set: two processes (or instances) pay the same withdrawal or redemption twice; the sweeps path leaves no trace in the ledger | TS2-001 (+ EV2-022 concurrency consequence); TL2-006 (sweeps double-pay leaves no ledger trace) | (a) |
| FM2-003 | HIGH (READINESS GATE; MEDIUM as code defect) | 2 | No chargeback / refund / reversal / clawback and no PSP webhook handling (mock-by-design / absent integration) | EV2-003 | (a) |
| FM2-004 | HIGH (READINESS GATE; MEDIUM as code defect) | 4 | Age, identity, US state and location are self-declared or mocked; reward and AMOE claims bypass request geolocation | EV2-004 | (a) |
| FM2-005 | MEDIUM | 3 | Ledger tamper-evidence can be downgraded: hv=0 rows are accepted without the key, cached balances and emptied accounts are not verified | TS2-004, EV2-009 | (a) |
| FM2-006 | MEDIUM | 3 | ledger.key lifecycle: stored beside the DB, silently regenerated if missing, doubles as the server-seed root, no backup/DR path | EV2-021, TS2-016; TL2-002 (silent regeneration) | (b) |
| FM2-007 | MEDIUM | 7 | Monitor chain verification raises false CRITICAL 'hash chain broken' alerts under write load | EV2-010 | (b) |
| FM2-008 | MEDIUM | 1 | Two-person approval shows the approver only a one-line summary: the proposed value of a sweepstakes setting is never displayed | TL2-004 | (a) |
| FM2-009 | MEDIUM | 7 | An unconfirmed coin purchase stays 'pending' forever (customer may be charged with no coins); stuck purchases and stuck redemptions are invisible to monitoring | EV2-005, TS2-008; TL2-005 (monitor extension) | (a) |
| FM2-010 | MEDIUM | 2 | Stuck-payment resolver treats 'PSP has no record' as 'not paid' and returns the funds, with no age/in-flight guard and no PSP-side cancel | TL2-003 | (b) |
| FM2-011 | MEDIUM | 2 | AMOE approval mints redeemable SC outside the segregation-of-duties rules: the same finance user can approve the free-entry request and then the player's redemption | EV2-006, TS2-006 | (a) |
| FM2-012 | MEDIUM | 4 | A redemption in pending_review is not re-checked against AML cases opened after the request; finance can release it | EV2-007, TS2-007 | (a) |
| FM2-013 | MEDIUM | 3 | Staff audit log is an unkeyed SHA-256 chain with no append-only protection; tail deletion is undetectable; approvals are mutable; the approver of a cash withdrawal is not stored on the payment | EV2-008, TS2-005 | (c) |
| FM2-014 | MEDIUM | 2 | No identity de-duplication: unlimited free accounts farm signup/AMOE/reward coins; locked bonus is convertible to redeemable SC through winnings | EV2-014, TS2-010 | (a) |
| FM2-015 | MEDIUM | 2 | Package economics: p4999 / p9999 carry 51 / 105 SC, redeemable at about $1 each after a single 1x bet | EV2-002 | (a) |
| FM2-016 | MEDIUM | 2 | Check-then-act limits outside the DB transaction: daily deposit, purchase and redemption limits and the AMOE per-day cap can be doubled across processes; same-key concurrent request returns 500 | TS2-002, EV2-019 (pending-not-counted half; the 'declined rows deleted' half is stale: FM-019 added payment_attempts), TL2-007 (sweeps limits) | (a) |
| FM2-017 | MEDIUM | 1 | Any CASINO_ENV value other than exactly 'prod' silently disables start-up checks, docs/HSTS gating and the sweepstakes-only switch | TS2-009 | (a) |
| FM2-018 | MEDIUM | 5 | Published fairness method does not describe most games; every game is labelled 'provably fair' and no verifier or cross-stream test exists | EV2-029 | (b) |
| FM2-019 | MEDIUM | 5 | No per-player outcome/win-rate anomaly monitoring; ETL AML features cover cash only, so sweepstakes (SC) players are not monitored | EV2-030 | (a) |
| FM2-020 | MEDIUM (pre-production control; LOW as code defect) | 1 | Back-office staff: password-only login (no MFA), tokens in browser storage, CSP allows 'unsafe-inline' script | EV2-015 | (a) |
| FM2-021 | LOW | 7 | Signup creates the player, accounts and bonus coins BEFORE the credentials are validated: weak/invalid input leaves an orphan player holding 150,000 GC + 2.00 SC | EV2-001, TS2-003; TL2-009 (root cause = regression) | (b) |
| FM2-022 | LOW | 3 | Idempotent replay at the service level returns the first record without comparing the request; /api/play has no idempotency key; staff-chosen keys share the global ledger key space | EV2-011, TS2-013; TL2-010 (/api/play) | (a) |
| FM2-023 | LOW | 3 | Admin credit tooling: credit-only (no debit/reversal), credits to suspended players, omitted idempotency key generates a random key (double credit on retry) | EV2-012 | (a) |
| FM2-024 | LOW | 3 | Progressive jackpot pool is an off-ledger counter (and pool is reduced by uncapped win); public pool makes the Grand positive-EV above ~10,166 SC | EV2-013 (EV2-020 merged), TS2-015 | (a) |
| FM2-025 | LOW | 7 | GET /api/me can mint a referral reward (side effect on a read); streak update outside the claim transaction | EV2-016 | (c) |
| FM2-026 | LOW | 7 | Small gaps: redemption fee difference not booked, AML case closed outside the money transaction, /api/open-round unthrottled | EV2-017 | (c) |
| FM2-027 | LOW | 4 | Cash-model withdrawal controls are thin (no destination binding, no limits, lifetime wagering test, auto-pay when no hold) | EV2-018 | (c) |
| FM2-028 | LOW | 8 | Scale and deployment traps: global lock, inline ETL, in-process limiters (memory keys never expire; behind a proxy without trust_proxy every client shares one address) | EV2-022; TL2-008 | (c) |
| FM2-029 | LOW | 3 | ETL data-quality gate checks only cash_balance >= 0; negative pending or SC balances pass | EV2-024 | (c) |
| FM2-030 | LOW | 5 | Bespoke slot engines (hold & spin, bingo, abyss, dragon-throne) have no exact-RTP tests; loose bands remain | EV2-027 | (a) |
| FM2-031 | LOW | 4 | Sanctions screen is an exact lowercase match against a 2-name mock list (whitespace/diacritic bypass) | TS2-011 | (c) |
| FM2-032 | LOW | 7 | Unhandled exceptions return HTTP 500: unknown payment id on withdrawal review; /api/client-log with a JSON list body (unauthenticated) | TS2-012 | (a) |
| FM2-033 | LOW | 6 | A self-excluded or newly blocked player cannot finish an open multi-step round; the stake is forfeited after the TTL | TS2-014 | (b) |
| FM2-034 | INFORMATIONAL | 9 | Trial balance sums all currencies; no account-type model | EV2-023 | (c) |
| FM2-035 | INFORMATIONAL | 9 | silver_payments ordering by event_ts desc, status_rank may reorder equal-rank statuses | EV2-025 | (c) |
| FM2-036 | INFORMATIONAL (COUNSEL) | 4 | Regulatory report counts SC as money per jurisdiction | EV2-026 | (a) |
| FM2-037 | INFORMATIONAL / REJECTED | 10 | RTPS JS map is dead data (TS2-019, informational); EV2-028 'UI advertises static RTP' REJECTED/WITHDRAWN | EV2-028 (rejected), TS2-019 | n/a |


## FM2-001 - RNG message grammars are ambiguous: floats() and stream() hash overlapping strings, so a player can pre-compute a later round (money creation)

- **Final severity:** CRITICAL
- **Priority category:** 2
- **Module:** games / slots / table_games / api
- **Code references:** casino/games.py:111-113 (floats), :116-118 (roll), :333-335 (_entropy_seed), :425-427; casino/slots.py:27-33 (stream), :375 (':boost' derivation); casino/api.py:164 (PlayIn.client_seed, max_length 64, any characters)
- **Source ids (merged):** TS2-017, TS2-018 (folded), EV2-029 (related, kept separate as FM2-018); TL2-001 (boost-stream alias)
- **Round-1 relation:** (c) never-seen in round 1 although the grammar pre-exists in the ORIGINAL code; FM-001's fix did not examine it -> FM-001 is PARTIALLY FIXED
- **Description:** floats() = HMAC(server_seed, '<pid>|<client_seed>:<nonce>'); stream() = HMAC(server_seed, '<pid>|<client_seed>:<nonce>:<block>'). The strings collide when the player puts ':' in client_seed: floats(entropy='pid|k:N', nonce=b) is byte-identical to stream('pid|k', nonce=N, block=b). The first round of every account (nonce 0) is a 'floats' game (rocket-crash, coin, wheel, fruit slots) whose visible result discloses block 0 of ANY later stream-game round the player chooses (roulette, baccarat, mines, hi-lo, peg-drop, scratch, shooters, blackjack deal...). The player then bets the maximum on the known outcome. Tech Lead extension: slots.py:375 derives a second stream from entropy+':boost', which is aliasable the same way (floats(pid|k:boost:N, nonce 0) == stream(pid|k:boost, N, 0)), so the fix must cover every ad-hoc derivation, not just stream/floats. Not once-only in theory: a floats round at nonce b previews block b of any future stream round, so multi-block games leak more than block 0 (not executed). The player-bound input added for FM-001 did not change the grammar and does not help: the attacker's own pid is in both strings.
- **Evidence:** TL executed: (1) pure-hash collision floats==stream block 0 -> True; boost alias -> True (sandbox/tl_rng.py). (2) Service level, 48/48 usable previews won (control run by agents 2/98). (3) Through the real HTTP API (TestClient, /api/signup -> /api/play rocket-crash GC 'k:1' -> /api/play roulette SC 'k'): 5/5 usable previews won, each account turned the 2.00 SC locked bonus into 70.00 SC redeemable and POST /api/redeem returned 201 pending_review for 7,000 minor units (sandbox/tl_api.py). Agents: Tester 116/116 roulette, 53/53 mines, 12/12 HTTP (840.00 SC), purchased packs p4999 1,906 SC / p9999 3,850 SC per account; Evaluator independent 102/102. Pre-existence: original src has identical message grammars (src_original games.py:111, slots.py:30). The 314-test suite passes: no test compares message grammars across games.
- **Evaluator position:** Missed in Phase 1 (claimed no client outcome manipulation); reproduced independently in Round 3 and agreed CRITICAL.
- **Tester position:** Found in Round 2, CRITICAL; TS2-018 (LOW) folded into it.
- **Tech Lead decision:** ACCEPT CRITICAL; ACCEPT fold of TS2-018; UPGRADE scope (boost-stream alias, other ad-hoc derivations). Brakes do not lower the rating: manual redemption review, $3,000/day/account, 20 signups/h/IP (in-memory, per process, bypassable with addresses), a single preview per account per seed. All are throughput limits on a deterministic, free, API-only money-creation path; each new account is a new preview, and the cost of an account is zero. Severity is for production use with real prizes; in the current mock-PSP trial it is a game-integrity/provable-fairness failure.
- **Impact (business / financial / security / legal):** Financial: each free account nets about 70 SC (=$70 at 1 SC=$1) from a 2 SC bonus; a purchased p4999/p9999 pack yields 1,906/3,850 SC. Scales with accounts (identity de-dup absent, FM2-014). Game integrity: 'provably fair' is falsified. Legal: misleading fairness claims, prize-fraud exposure (counsel). Detection: only per-game aggregate RTP z-tests (>=3,000 rounds); a single 36x win on a 2.00 SC stake is invisible except in the 'biggest wins' panel.
- **Remediation (documented only):** (documented only) Make the HMAC message injective and domain-separated: e.g. HMAC(server_seed, canonical_encoding(version, purpose/game, len-prefixed player_id, len-prefixed client_seed, nonce, block)); one RNG function for every game; route the ':boost' derivation through the same function with a distinct purpose field. Restrict client_seed to [A-Za-z0-9_-]{0,32} (secondary, closes today's instance while pids are UUIDs, fragile alone). Update fairness()['method'] and publish a verifier. Add a regression test that asserts digest uniqueness across (game, entropy, nonce, block) and a fuzz test using client seeds containing ':' '|' and digits. Rotate the server seed after deploying; rounds created under the old grammar cannot be re-verified. Review redemptions/accounts opened since launch for first-round wins on high-multiplier bets (forensics).
- **Testing required:** Regression + property tests above; replay of tl_rng.py/tl_api.py must fail; statistical control; block>=1 previews on multi-block games (blackjack, mines) to be executed; independent RNG review/certification.
- **Verification status:** EXECUTED by Tech Lead (service + HTTP) and by both agents

## FM2-002 - Payout / approval state transitions are read-check-write with no compare-and-set: two processes (or instances) pay the same withdrawal or redemption twice; the sweeps path leaves no trace in the ledger

- **Final severity:** HIGH
- **Priority category:** 2
- **Module:** payments / sweeps / api
- **Code references:** casino/payments.py:222-264 (review_withdrawal, _payout), :267-280 (_finish_payout); casino/sweeps.py:552-573 (review_redemption), :575-600 (_pay), :606-630; casino/api.py:205-262 (asyncio.Lock is the only guard); README.md:293 (documentation only)
- **Source ids (merged):** TS2-001 (+ EV2-022 concurrency consequence); TL2-006 (sweeps double-pay leaves no ledger trace)
- **Round-1 relation:** (a) incomplete fix of FM-015 (knowingly left undone, 'documented, not coded'); FM-004's fix explicitly leaves the lock as the only protection
- **Description:** review_*() reads the status, then writes 'approved', then calls the PSP, then writes 'paying'/'paid' as separate autocommit statements; the status UPDATEs have no WHERE status=... guard and the PSP call (MockPSP.payout) has no idempotency key. The only protection is the process-wide asyncio.Lock in api.py. Nothing enforces one process (no start-up lock, no check), the platform's own target architecture (infra.py header) is multi-instance Aurora, and rolling deploys overlap processes. Cash path: approve+reject or approve+approve pays the PSP and also returns the funds / drives pending_withdrawal negative. Sweeps path (the production default model): approve+approve books the ledger once (idempotent redeem-pay key) but pays the PSP twice, so ledger, trial balance, hash chain and negative-balance alert are all clean; only the PSP reconciliation (manual, batch) can find it.
- **Evidence:** TL executed with two forked OS processes sharing one SQLite file: cash withdrawals, 30 pairs (15 approve+reject, 15 approve+approve): both calls succeeded 30/30; 45 PSP payouts for 30 withdrawals; 15 negative pending_withdrawal accounts; 4 rejected-yet-paid; trial balance 0, chain intact (sandbox/tl_race.py). Sweeps redemptions, 20 pairs approve+approve: both succeeded 20/20; 40 PSP payouts for 20 redemptions, 20 ledger redemption_paid txns, trial balance 0, chain intact (sandbox/tl_race2.py). Agents: Tester 4/30 pairs via two uvicorn processes, 14/15 thread trials; Evaluator 20/20; disconnect-releases-lock hypothesis not reproduced by either (single stack version).
- **Evaluator position:** Phase 1 asserted BEGIN IMMEDIATE protects the DB (wrong, withdrawn); Round 1 accepted HIGH after reproducing 20/20.
- **Tester position:** HIGH for production readiness, MEDIUM for the documented single-process default; sweeps double-approve inferred from code only.
- **Tech Lead decision:** ACCEPT HIGH. The MEDIUM single-process view is a statement about today's deployment, not about the control: the control is absent, and failure is silent money creation. Overrule the 'MEDIUM default' headline: rate HIGH, because the fix is cheap, the trigger (second worker/instance/overlap) is operationally ordinary, and the sweeps path hides it from every ledger-side detector. Sweeps double-approve is now EXECUTED (20/20), not inference.
- **Impact (business / financial / security / legal):** Financial loss (duplicate PSP payouts, funds returned after payout). Ledger shows no inconsistency on the sweeps path, so the accounting view is wrong until PSP settlement recon runs (manual). Reputational/regulatory.
- **Remediation (documented only):** (documented only) Atomic transition inside the ledger transaction: UPDATE ... SET status='paying' WHERE id=? AND status='approved' (check rowcount) before any PSP call; same for held->approved/rejected; make the PSP payout call carry a deterministic idempotency key (payment_id) and treat a duplicate as the same payout; refuse to start a second writer (exclusive file/advisory lock, or a lease row) until a multi-writer database replaces SQLite; add a startup/runtime self-check; run PSP recon automatically (scheduled) and alert on duplicate_at_psp.
- **Testing required:** Two-process race harness (tl_race.py/tl_race2.py) must show 0 duplicate PSP payouts; property test on every status transition; kill -9 between steps; double-click/replay via API with two workers.
- **Verification status:** EXECUTED by Tech Lead (cash and sweeps) and both agents

## FM2-003 - No chargeback / refund / reversal / clawback and no PSP webhook handling (mock-by-design / absent integration)

- **Final severity:** HIGH (READINESS GATE; MEDIUM as code defect)
- **Priority category:** 2
- **Module:** payments / sweeps / api
- **Code references:** casino/payments.py (no refund path), casino/sweeps.py (purchase has no reversal), casino/api.py (no webhook/refund routes; 48 routes enumerated by Tester)
- **Source ids (merged):** EV2-003
- **Round-1 relation:** (a) = FM-011 (NOT FIXED, integration needed)
- **Description:** No route or service method reverses a completed deposit or purchase; no webhook receiver, signature check or replay protection exists. MockPSP is synchronous. Coins already issued (and possibly redeemed) cannot be clawed back.
- **Evidence:** Tester test_val2.py::test_ev003_no_refund_paths (route enumeration, grep); TL re-read api.py routes: confirmed absent.
- **Evaluator position:** HIGH.
- **Tester position:** CONFIRMED (absence); HIGH as launch blocker / MEDIUM as defect; proposed separate 'launch blockers' section.
- **Tech Lead decision:** ACCEPT facts. DECISION on the presentation question: absent or mock-by-design integrations are READINESS GATES, reported separately from code defects and not counted in defect totals (same convention as round 1: FM-010/011/012). Gate severity HIGH; as a code defect in a mock-PSP trial it is MEDIUM. EV2-003 and EV2-004 are gates; EV2-018 is not (LOW defect, cash model off by default); EV2-015 is a pre-production control (FM2-020).
- **Impact (business / financial / security / legal):** Card-fraud and chargeback losses are uncapped once real PSP is attached; interacts with FM2-001/FM2-014/FM2-015 (stolen card -> coins -> redemption). Card-scheme and consumer-protection exposure (counsel).
- **Remediation (documented only):** (documented only) Define the PSP integration contract first: authenticated, signed, idempotent, replay-protected webhooks (event id store); states for authorised/captured/refunded/chargeback; ledger compensating entries (negative SC/GC balances, clawback holds); redemption hold when a chargeback window is open.
- **Testing required:** PSP sandbox end-to-end: duplicate/replayed/out-of-order webhooks, chargeback after redemption, refund of a partly-played package.
- **Verification status:** CODE-READING + route enumeration (agents)

## FM2-004 - Age, identity, US state and location are self-declared or mocked; reward and AMOE claims bypass request geolocation

- **Final severity:** HIGH (READINESS GATE; MEDIUM as code defect)
- **Priority category:** 4
- **Module:** compliance / sweeps / api / platform
- **Code references:** casino/compliance.py:96-101 (_kyc_check), :110-112 (check_geo); casino/sweeps.py:194-205, :325-330 (_claim uses the licence country, not the request's), :455-460 (amoe_request); casino/api.py:303-312 (where(): without CASINO_GEO_HEADER every player is 'at home'); casino/platform.py:58-75 (start-up acknowledgements)
- **Source ids (merged):** EV2-004
- **Round-1 relation:** (a) = FM-010/FM-012 (NOT FIXED, integration needed)
- **Description:** KYC verifies any adult name/DOB, state is typed by the user, geolocation is a header or nothing. Wheel/streak/task claims and AMOE requests call assert_can_play with the licence country, so they ignore the request location even when a geo header is configured. The start-up gate forces the operator to acknowledge mocks (good) but only when CASINO_ENV is exactly 'prod' (FM2-017).
- **Evidence:** Tester test_val2.py::test_ev004_geo_state: claim with state TX accepted, DOB 1900 accepted, play from FR 403, wheel claim from FR 201, AMOE from FR 201, redeem from FR 403, NY blocked 403. TL code reading of where()/_claim confirms.
- **Evaluator position:** HIGH.
- **Tester position:** PARTIALLY CONFIRMED: MEDIUM defect, HIGH launch blocker.
- **Tech Lead decision:** ACCEPT facts; GATE (HIGH) + code defect MEDIUM for the claim/AMOE geo bypass specifically (minor: those paths mint free coins to a player in a blocked place). Legal duties (state law, ID, geolocation vendor) are for counsel; jurisdiction assumption: US sweepstakes operator.
- **Impact (business / financial / security / legal):** Regulatory exposure; under-age/blocked-state play; free-entry and rewards usable from restricted locations.
- **Remediation (documented only):** (documented only) Real KYC/ID vendor and geolocation (device + IP) bound to every money- or coin-issuing action including claims/AMOE; state derived from verified address; periodic re-check; blocked-state list maintained by counsel.
- **Testing required:** Vendor sandbox; VPN/header-spoof tests; claim/AMOE from blocked locations.
- **Verification status:** CODE-READING + agent execution

## FM2-005 - Ledger tamper-evidence can be downgraded: hv=0 rows are accepted without the key, cached balances and emptied accounts are not verified

- **Final severity:** MEDIUM
- **Priority category:** 3
- **Module:** wallet / monitor
- **Code references:** casino/wallet.py:88-92 (hv==0 branch), :99-124 (verify_chains: head MAC only when the last row is hv=1; accounts with no postings skipped), :174-186 (cached balance trusted)
- **Source ids (merged):** TS2-004, EV2-009
- **Round-1 relation:** (a) incomplete fix of FM-017
- **Description:** verify_chains() accepts any row marked hv=0 using the old unkeyed SHA-256, so an attacker who can write the DB (and drop the triggers) can rewrite history, recompute the unkeyed chain and set hv=0; the keyed chain and signed heads then never run for that account. account_balances (the balance the withdrawal check uses) is not compared with the postings by verify_chain (the monitor does compare, every 60 s). All postings of an account can be deleted without a finding.
- **Evidence:** TL executed: dropped the triggers, multiplied the first posting by 100, recomputed hv=0 chain -> verify_chain() == [] (sandbox/tl_ledger.py); cache +5,000,000 -> verify_chain() == [], a 40,000.00 withdrawal request accepted (held); monitor's balance_cache alert does fire within its 60 s cycle. Agents reproduced the same.
- **Evaluator position:** TS2-004 AGREE (reproduced); EV2-009 LOW (MEDIUM as cluster).
- **Tester position:** TS2-004 MEDIUM; EV2-009 LOW, cluster MEDIUM.
- **Tech Lead decision:** ACCEPT as ONE MEDIUM finding (merge). Threat model is DB write + DDL, which is exactly what the keyed chain was added to resist, so the fix is incomplete rather than cosmetic. Mitigations that exist (trial balance, monitor cache-drift alert) catch a one-sided edit but not a balanced rewrite plus cache edit; the monitor is not a control against a motivated insider.
- **Impact (business / financial / security / legal):** A DB-level insider can alter balances/history undetected by the chain; ledger-integrity assurance is overstated in the docs.
- **Remediation (documented only):** (documented only) Reject hv=0 rows on any database initialised with a key (store a 'min_hv' policy in a signed row/config and refuse regression); include the cache in verification (balance == SUM(postings) per account, fail closed); verify accounts that have a chain head but no postings; export signed heads off-box periodically.
- **Testing required:** Downgrade/rewrite, cache inflation, deleted-account and tail-truncation tests; verify under concurrent writes (see FM2-007).
- **Verification status:** EXECUTED by Tech Lead and both agents

## FM2-006 - ledger.key lifecycle: stored beside the DB, silently regenerated if missing, doubles as the server-seed root, no backup/DR path

- **Final severity:** MEDIUM
- **Priority category:** 3
- **Module:** platform / games / wallet
- **Code references:** casino/platform.py:115-128 (_ledger_key creates a new random key whenever the file is missing); casino/games.py:264-289 (seed = HMAC(ledger key, salt)); casino/wallet.py:150
- **Source ids (merged):** EV2-021, TS2-016; TL2-002 (silent regeneration)
- **Round-1 relation:** (b) regression/weakness created by the FM-017 and FM-023 fixes (one key now roots chain MACs AND the live server seed, and its absence is silent)
- **Description:** If ledger.key is absent (restore of a DB backup without the key, a lost volume, a mis-set CASINO_LEDGER_KEY) the platform starts normally, writes a NEW key and continues, appending hv=1 rows under the new key. Every historic hv=1 chain then fails verification (alerts, but the service keeps running), and every 'enc1:' server seed derives to a DIFFERENT value, so the committed seed hash silently changes: past commitments can no longer be verified and the 'provably fair' proof is broken. Co-location (key in the data dir, 0600) means a host read yields key+DB, from which future outcomes are computable.
- **Evidence:** TL executed (sandbox/tl_ledger.py): deleted ledger.key, restarted -> startup OK, 3 accounts reported broken, active seed hash changed, stored seed_hash row != active hash, new rows written hv=1. Tester: with key+DB the next dice roll was predicted exactly (69.01 = 69.01).
- **Evaluator position:** MEDIUM -> LOW-MEDIUM (key beside DB; no DR).
- **Tester position:** LOW (TS2-016) -> LOW-MEDIUM.
- **Tech Lead decision:** UPGRADE to MEDIUM: neither agent saw the silent-regeneration behaviour, which converts a backup mistake into silent loss of the fairness commitments and a split chain. Key co-location alone would stay LOW-MEDIUM; I resolve the combination to MEDIUM.
- **Impact (business / financial / security / legal):** Integrity of fairness proofs and ledger verification depends on an unmanaged file; DR error is silent; host-level read = RNG prediction.
- **Remediation (documented only):** (documented only) Refuse to start when the DB contains hv=1 rows or enc1 seeds and the key is missing or its fingerprint (stored in a signed row) mismatches; separate keys for ledger MAC and seed derivation, from a KMS/secret manager; documented backup/rotation; key fingerprint in health output.
- **Testing required:** Restore-without-key drill must refuse start; key-rotation drill; seed-commitment continuity test.
- **Verification status:** EXECUTED by Tech Lead (+ Tester prediction)

## FM2-007 - Monitor chain verification raises false CRITICAL 'hash chain broken' alerts under write load

- **Final severity:** MEDIUM
- **Priority category:** 7
- **Module:** wallet / monitor
- **Code references:** casino/wallet.py:99-124 (postings and chain_heads read in separate statements), casino/monitor.py:135-155, :236
- **Source ids (merged):** EV2-010
- **Round-1 relation:** (b) REGRESSION introduced by FM-017 (the new chain_heads read is a second snapshot)
- **Description:** verify_chains() reads an account's postings and then its chain head in separate autocommit statements on a WAL reader; a commit in between makes head.seq > last posting seq, which is reported as a truncated/forged chain. The monitor runs this every 5 minutes (and on health refresh), alerts and notifies.
- **Evidence:** TL executed: read-only connection, verify in a loop while one thread plays ~41 rounds/s on an untampered ledger -> 574 false 'broken' of 3,548 runs (16%) (sandbox/tl_fa.py). Agents: 326/386 tight loop, 11/60, and rates 1%/1%/22% at 2/10/46 plays/s on a tiny ledger.
- **Evaluator position:** LOW -> MEDIUM.
- **Tester position:** MEDIUM.
- **Tech Lead decision:** ACCEPT MEDIUM. Production frequency unknown (U), but the mechanism is deterministic and the damage is double: false CRITICAL alerts train operators to ignore the one alert that matters for FM2-005, and /api/backoffice/summary shows 'broken_chains' to staff.
- **Impact (business / financial / security / legal):** Alert fatigue; masking of true tamper alarms; unnecessary incident response.
- **Remediation (documented only):** (documented only) Verify inside one read transaction (BEGIN; ... COMMIT) or compare against a heads snapshot read first; re-check before alerting; alert only after two consecutive failures.
- **Testing required:** Concurrent-write soak with zero false positives; tamper detection still positive.
- **Verification status:** EXECUTED by Tech Lead and both agents

## FM2-008 - Two-person approval shows the approver only a one-line summary: the proposed value of a sweepstakes setting is never displayed

- **Final severity:** MEDIUM
- **Priority category:** 1
- **Module:** platform / web (backoffice.html)
- **Code references:** casino/platform.py:353-359 (summary = "change sweepstakes setting '<key>'"), casino/staff.py:158-166, casino/web/backoffice.html:176-184 (renders a.summary only; no 'payload' anywhere in the file)
- **Source ids (merged):** TL2-004
- **Round-1 relation:** (a) incomplete fix of FM-005 (new finding found by the Tech Lead)
- **Description:** FM-005 put every sweepstakes setting (packages, signup bonus, AMOE, wheel, redemption limits, manual_review, playthrough_x) behind a second admin, but the approver's screen shows only 'change sweepstakes setting packages' - not the old/new value. The approver cannot tell a typo fix from a package with price 1 and 1,000,000 SC (packages have no ceiling; MAX_SC_GRANT covers free grants only). Credits and RTP summaries do include the amount. Pending approvals never expire and are not bound to the payload by a hash (the approvals table is mutable).
- **Evidence:** TL code reading of platform.py/backoffice.html (grep: no 'payload' in backoffice.html). The payload is available from GET /api/backoffice/approvals but the UI does not render it.
- **Evaluator position:** Not found.
- **Tester position:** Not found.
- **Tech Lead decision:** NEW (Tech Lead). MEDIUM: it turns a designed maker-checker control into a rubber stamp for the settings that can mint value; mitigated by the need for two distinct admin accounts (collusion or inattention).
- **Impact (business / financial / security / legal):** Insider/phished-admin coin minting passes review unseen; weak audit value of approvals.
- **Remediation (documented only):** (documented only) Render old->new diff in the approval card and include it in the summary and audit entry; hash the payload at request time and verify at approval; expire pending approvals (e.g. 24 h); ceiling on package sc/price ratio and on any single package.
- **Testing required:** UI test that a package change displays the new values; approve-after-tamper test; expiry test.
- **Verification status:** CODE-READING

## FM2-009 - An unconfirmed coin purchase stays 'pending' forever (customer may be charged with no coins); stuck purchases and stuck redemptions are invisible to monitoring

- **Final severity:** MEDIUM
- **Priority category:** 7
- **Module:** sweeps / payments / monitor
- **Code references:** casino/sweeps.py:276-322 (purchase: any non-ComplianceError after the PSP call leaves status 'pending'), casino/platform.py:258-270 and api.py (resolver kinds are 'payment' and 'redemption' only), casino/monitor.py:168-170 (stuck count reads the payments table only)
- **Source ids (merged):** EV2-005, TS2-008; TL2-005 (monitor extension)
- **Round-1 relation:** (a) incomplete fix of FM-009/FM-019 (purchases explicitly 'not covered')
- **Description:** A PSP timeout/exception during purchase, or a DB failure after a successful charge, leaves a pending sweeps_purchases row, no coins, no resolver, no alert. The monitor's 'stuck_payments' alert and the held-withdrawals alert count only the cash 'payments' table: sweeps redemptions stuck in 'paying' or waiting in 'pending_review/held' never raise an alert (the stuck-payments API lists redemptions, but nobody is told to look).
- **Evidence:** Tester test_probe2.py::test_purchase_stuck (raising mock PSP). TL code reading of monitor.py:168-170 and the resolver kind check.
- **Evaluator position:** MEDIUM.
- **Tester position:** MEDIUM.
- **Tech Lead decision:** ACCEPT MEDIUM and EXTEND the scope to redemptions in the monitor (neither agent noted it). Sweepstakes is the production model, so the cash-only monitor is a gap in the control that FM-009 added.
- **Impact (business / financial / security / legal):** Customer charged without product; unresolved liabilities; payouts stuck unnoticed.
- **Remediation (documented only):** (documented only) Add purchases to resolve_stuck (PSP lookup by merchant ref, same idempotency keys); monitor and alert on pending purchases, 'paying' redemptions and queue age for all three tables; scheduled resolver proposals.
- **Testing required:** Raising-PSP tests for purchase/redemption; monitor alert tests.
- **Verification status:** EXECUTED by Tester; code-read by Tech Lead

## FM2-010 - Stuck-payment resolver treats 'PSP has no record' as 'not paid' and returns the funds, with no age/in-flight guard and no PSP-side cancel

- **Final severity:** MEDIUM
- **Priority category:** 2
- **Module:** payments / sweeps
- **Code references:** casino/payments.py:282-318 (resolve_stuck), casino/sweeps.py:611-630; MockPSP.lookup payments.py:~85
- **Source ids (merged):** TL2-003
- **Round-1 relation:** (b) hazard introduced by the FM-009 resolver design (new, found by the Tech Lead)
- **Description:** resolve_stuck() may be called on a 'paying' row seconds old (the 10-minute threshold applies to the listing, not to the resolver). If the PSP lookup shows nothing yet (slow or eventually-consistent PSP), the resolver books a compensating reversal (funds back to the player, status 'failed'); the original payout then completes at the PSP. Result: player has the money and the payout. Nothing voids the PSP-side instruction and the original call has no idempotency key. Needs a second admin (two_person) but that second admin sees only the PSP's answer, which is the thing that may be stale. ETL recon would flag missing_in_ledger after the fact.
- **Evidence:** TL executed with the mock emulating a late payout (sandbox/tl_stuck.py): payout times out -> row 'paying' -> resolve immediately -> 'failed', balance returned; PSP later records the payout: 1 PSP payout, status failed, funds also with the player. Real-PSP semantics are U (the mock cannot express 'pending').
- **Evaluator position:** Not found.
- **Tester position:** Not found.
- **Tech Lead decision:** NEW (Tech Lead). MEDIUM, readiness-driven: severity depends on real PSP status semantics; the code encodes an unsafe assumption now.
- **Impact (business / financial / security / legal):** Duplicate payout / unrecoverable loss when a PSP is slow; undermines the FM-009 remediation.
- **Remediation (documented only):** (documented only) Minimum age (PSP timeout + settlement window) before any reversal; PSP states pending/processing/failed must map to 'wait', not 'reverse'; cancel/void the PSP instruction (or require a terminal 'failed' answer) before reversing; PSP idempotency key on every payout call.
- **Testing required:** PSP sandbox: delayed success after timeout; resolver at t=0 must refuse.
- **Verification status:** EXECUTED (mock-emulated) by Tech Lead

## FM2-011 - AMOE approval mints redeemable SC outside the segregation-of-duties rules: the same finance user can approve the free-entry request and then the player's redemption

- **Final severity:** MEDIUM
- **Priority category:** 2
- **Module:** platform / api / sweeps
- **Code references:** casino/api.py:649-665 (support lists, finance approves), casino/platform.py:228-236 (_assert_not_funder reads staff_credits only), :371-374 (bo_review_amoe logs nothing to staff_credits), casino/sweeps.py:478-494
- **Source ids (merged):** EV2-006, TS2-006
- **Round-1 relation:** (a) incomplete fix of FM-006 / FM-039
- **Description:** Only credits are recorded in staff_credits; an AMOE approval creates 5.00 SC (setting) by the same maker, is not recorded, and so does not block that user from later releasing the player's redemption. There is no evidence capture (mail-in card, postmark) tied to the approval (FM-039).
- **Evidence:** TL executed (sandbox/tl_comp.py): finance 'fin1' approved AMOE, player met 1x play-through, fin1 approved the same player's redemption -> paid. Tester executed the full chain.
- **Evaluator position:** MEDIUM.
- **Tester position:** MEDIUM.
- **Tech Lead decision:** ACCEPT MEDIUM. Intended business rule unknown (U) but FM-006's own stated rule was 'whoever funded cannot release'. Value per AMOE is small (5 SC/day/account) so it is a control gap rather than a large loss path.
- **Impact (business / financial / security / legal):** Insider collusion (one person) can create value and release it.
- **Remediation (documented only):** (documented only) Record AMOE approvals in the same maker/approver table; include AMOE approvals in _assert_not_funder; require a second person for AMOE approval above a threshold; capture evidence reference.
- **Testing required:** Maker-checker tests across credit/AMOE/redemption.
- **Verification status:** EXECUTED by Tech Lead and Tester

## FM2-012 - A redemption in pending_review is not re-checked against AML cases opened after the request; finance can release it

- **Final severity:** MEDIUM
- **Priority category:** 4
- **Module:** api / sweeps
- **Code references:** casino/api.py:649-655 (admin required only if status=='held'), :667-675 (cash path escalates to admin when any case is open), casino/sweeps.py:552-573 (no case check), redemption_queue shows no AML count
- **Source ids (merged):** EV2-007, TS2-007
- **Round-1 relation:** (a) incomplete fix of FM-007 (cash path fixed, sweeps path not)
- **Description:** redeem() decides held vs pending_review once, at request time. A case opened later (large_purchase, manual flag) does not hold the redemption, the finance reviewer is not shown it, and approval does not require admin.
- **Evidence:** TL executed (tl_comp.py): redemption pending_review, AML case opened, finance approved -> paid. Tester executed.
- **Evaluator position:** MEDIUM.
- **Tester position:** MEDIUM.
- **Tech Lead decision:** ACCEPT MEDIUM; asymmetric with the cash path (FM-007) which the owner believes closed.
- **Impact (business / financial / security / legal):** AML hold bypass on the production prize path.
- **Remediation (documented only):** (documented only) Re-evaluate open cases and suspension at approval time inside the service (not only in the API wrapper); show AML count/hold reason in the redemption queue; same admin escalation as cash.
- **Testing required:** Open case after request -> approve by finance must be refused.
- **Verification status:** EXECUTED by Tech Lead and Tester

## FM2-013 - Staff audit log is an unkeyed SHA-256 chain with no append-only protection; tail deletion is undetectable; approvals are mutable; the approver of a cash withdrawal is not stored on the payment

- **Final severity:** MEDIUM
- **Priority category:** 3
- **Module:** staff / payments
- **Code references:** casino/staff.py:45-53, :134-151 (audit, verify_audit), :158-181 (approvals), casino/payments.py (payments has no decided_by)
- **Source ids (merged):** EV2-008, TS2-005
- **Round-1 relation:** (c) never covered in round 1 (FM-017 addressed the wallet chain only)
- **Description:** Anyone able to write the DB can edit a row and recompute the chain, or delete the last N rows; verify_audit() returns true. audit_log and approvals have no triggers. Cash-withdrawal approvals are recorded only in the audit log (redemptions have decided_by). Admin actions are audited after the action, outside the money transaction in several paths (a crash leaves an unaudited payout).
- **Evidence:** Evaluator edit+recompute -> True; Tester tail truncation -> intact. TL code reading.
- **Evaluator position:** MEDIUM.
- **Tester position:** MEDIUM (adds tail deletion).
- **Tech Lead decision:** ACCEPT MEDIUM. The staff trail is the evidence for every maker-checker control, so it deserves the same protection as the ledger.
- **Impact (business / financial / security / legal):** Weak non-repudiation for admin actions; investigation/regulatory evidence can be disputed.
- **Remediation (documented only):** (documented only) Triggers + keyed chain + signed head (as wallet); write audit entries inside the same transaction as the action; store approver/decider on payments; off-box signed anchor.
- **Testing required:** Edit/delete/truncate detection; crash-between-action-and-audit test.
- **Verification status:** EXECUTED by both agents; code-read by Tech Lead

## FM2-014 - No identity de-duplication: unlimited free accounts farm signup/AMOE/reward coins; locked bonus is convertible to redeemable SC through winnings

- **Final severity:** MEDIUM
- **Priority category:** 2
- **Module:** sweeps / api / auth / compliance
- **Code references:** casino/sweeps.py:44-72 (signup bonus 2.00 SC locked), :207-228 (enroll), casino/coins.py:124-144 (winnings above the locked stake become redeemable), casino/api.py:374-393
- **Source ids (merged):** EV2-014, TS2-010
- **Round-1 relation:** (a) = FM-036 (NOT FIXED, needs identity integration)
- **Description:** KYC is name/DOB; five registrations with one identity were all 'verified'. Per account the structural expected value of the free bonus is about $1.9 (1,500-account simulation: 39 winners, 3,705 SC, 2.47 SC/account); combined with FM2-001 it is $70 per account deterministically.
- **Evidence:** Tester test_probe2/test_val1 (1,500 accounts). TL arithmetic: 70/37 = 1.89.
- **Evaluator position:** MEDIUM (cluster HIGH/CRITICAL with TS2-017).
- **Tester position:** MEDIUM.
- **Tech Lead decision:** ACCEPT MEDIUM standing alone; the HIGH/CRITICAL cluster is already carried by FM2-001, so I do not double-count it.
- **Impact (business / financial / security / legal):** Promo abuse, bonus liability, force multiplier for FM2-001/FM2-015.
- **Remediation (documented only):** (documented only) Document-based ID verification with uniqueness, device/payment-instrument linkage, velocity rules on signup/redeem, hold first redemption until X days / manual identity match.
- **Testing required:** Fraud simulation with real ID vendor sandbox.
- **Verification status:** EXECUTED (Tester); arithmetic (Tech Lead)

## FM2-015 - Package economics: p4999 / p9999 carry 51 / 105 SC, redeemable at about $1 each after a single 1x bet

- **Final severity:** MEDIUM
- **Priority category:** 2
- **Module:** sweeps / coins / table_games
- **Code references:** casino/sweeps.py:48-55 (packages), :255-263 (playthrough), :502-544 (redeem), casino/coins.py:91-93
- **Source ids (merged):** EV2-002
- **Round-1 relation:** (a) = FM-042 (NOT FIXED by decision; counsel)
- **Description:** One bet of the full package SC satisfies the 1x play-through; with near-100% RTP games (baccarat banker ~98.95%, blackjack ~99.8% in agents' simulations) the expected redeemable value (50.5 SC / 104.8 SC) slightly exceeds the price (49.99 / 99.99) before PSP fees. Per-pack margin is negative by ~1-5%; p999/p1999 are about break-even. Whether free SC with GC purchase constitutes consideration is a legal question.
- **Evidence:** Tester baccarat 250k rounds 0.9909 +-0.0019; Evaluator blackjack 300k ~99.8%; TL arithmetic: banker EV = 0.4586*1.95+0.0952 = 0.9895 -> 51 SC => 50.46 SC.
- **Evaluator position:** HIGH -> MEDIUM.
- **Tester position:** PARTIALLY CONFIRMED; MEDIUM.
- **Tech Lead decision:** ACCEPT MEDIUM (business/pricing + counsel flag). Agents' blackjack-with-splits is U; the conclusion does not depend on it.
- **Impact (business / financial / security / legal):** Structural negative margin on the large packs; legal characterisation risk (counsel).
- **Remediation (documented only):** (documented only) Pricing decision (SC per $ <= 1 after expected RTP and fees, or playthrough on SC multiple >1x of purchase price, restrict high-RTP games for play-through); counsel review of the bundling structure.
- **Testing required:** Margin model per package with real fee schedule.
- **Verification status:** C + simulation (agents); arithmetic (Tech Lead)

## FM2-016 - Check-then-act limits outside the DB transaction: daily deposit, purchase and redemption limits and the AMOE per-day cap can be doubled across processes; same-key concurrent request returns 500

- **Final severity:** MEDIUM
- **Priority category:** 2
- **Module:** payments / sweeps / infra
- **Code references:** casino/payments.py:128-159 (limit read, then insert, then PSP charge; pending not counted), casino/sweeps.py:276-296 (purchase limit), :502-544 (redeem: overview() before atomic), :455-470 (AMOE count then insert); casino/infra.py (connect)
- **Source ids (merged):** TS2-002, EV2-019 (pending-not-counted half; the 'declined rows deleted' half is stale: FM-019 added payment_attempts), TL2-007 (sweeps limits)
- **Round-1 relation:** (a) incomplete fix of FM-015 (limit races; not fixed by decision)
- **Description:** Each limit is evaluated before and outside the transaction that records the spend. With two processes both pass. Same idempotency key from two instances raises sqlite3.IntegrityError (UNIQUE) -> 500.
- **Evidence:** TL executed (two processes, deposits of the full daily limit): 20/20 players deposited 2x the limit (sandbox/tl_dep.py). Tester 10/10. Same-key IntegrityError: Tester executed; my same-key trial was refused by the limit first, so not independently reproduced (U). Sweeps limits: code reading only.
- **Evaluator position:** AGREE-WITH-CAVEAT (wording on busy_timeout was Tester's, retracted).
- **Tester position:** MEDIUM multi-instance only.
- **Tech Lead decision:** ACCEPT MEDIUM; MODIFY EV2-019: declined-attempt history is retained (payment_attempts), so only 'pending not counted' stands. Extend to sweeps limits (code-evidenced).
- **Impact (business / financial / security / legal):** Responsible-gaming limit and redemption-limit bypass in multi-instance deployment.
- **Remediation (documented only):** (documented only) Reserve the amount inside the same BEGIN IMMEDIATE transaction (insert pending row first, count pending+completed in that transaction); catch IntegrityError -> replay; single-writer guard (FM2-002).
- **Testing required:** Two-process harness for each limit.
- **Verification status:** EXECUTED (deposit) by Tech Lead and Tester; sweeps by code-reading

## FM2-017 - Any CASINO_ENV value other than exactly 'prod' silently disables start-up checks, docs/HSTS gating and the sweepstakes-only switch

- **Final severity:** MEDIUM
- **Priority category:** 1
- **Module:** platform / api
- **Code references:** casino/platform.py:43-61 (from_env, startup_problems returns [] unless env == 'prod'; sweeps_only defaults on only for 'prod'), casino/api.py:189, :201, :352
- **Source ids (merged):** TS2-009
- **Round-1 relation:** (a) incomplete fix of FM-034 ('fail closed' implemented as exact-string match on 'prod')
- **Description:** 'production', 'Prod ' (no strip), 'live' etc. are treated as development: mock/geo/staff start-up refusals are skipped, /docs and /openapi.json are served, HSTS is not sent, and cash-model jurisdictions can be used at signup.
- **Evidence:** Tester test_probe2.py::test_env_production_typo; TL code reading; my uvicorn run with CASINO_ENV=dev exposed /openapi.json 200.
- **Evaluator position:** AGREE LOW-MEDIUM.
- **Tester position:** MEDIUM -> LOW-MEDIUM (R4).
- **Tech Lead decision:** MODIFY to MEDIUM (resolving the agreed LOW-MEDIUM): the failure is silent, the trigger is a common operator typo, and it removes the controls that FM-034 added. Allow-list of environments with a hard exit on unknown values.
- **Impact (business / financial / security / legal):** Unintended exposure of API schema, absence of HSTS, cash model reachable; start-up safety net lost.
- **Remediation (documented only):** (documented only) Accept only {'prod','dev','test'} (strip+lower), exit on anything else; make 'dev' require an explicit flag; unit test.
- **Testing required:** Env-matrix test.
- **Verification status:** EXECUTED (Tester); code-read (Tech Lead)

## FM2-018 - Published fairness method does not describe most games; every game is labelled 'provably fair' and no verifier or cross-stream test exists

- **Final severity:** MEDIUM
- **Priority category:** 5
- **Module:** games / slots / web
- **Code references:** casino/games.py:324-330 (fairness()['method']), casino/slots.py:27-33, index.html (✔ Provably fair at ~1537)
- **Source ids (merged):** EV2-029
- **Round-1 relation:** (b) introduced by the FM-001 change (the published method string was edited for floats() games only); FM-024 NOT FIXED
- **Description:** The published formula is correct for the floats() games only (dice, coin, wheel, fruit-slots, crash). Slots, roulette, blackjack, baccarat, mines, hi-lo, peg-drop, scratch and shooters hash an extra ':block' component and consume several blocks; a player following the published method cannot reproduce them. No test compares the published method with the code.
- **Evidence:** Both agents (grep + code reading); TL confirmed the two grammars at games.py:111-113 and slots.py:27-33, and that FM2-001 is a direct consequence.
- **Evaluator position:** LOW.
- **Tester position:** LOW-MEDIUM.
- **Tech Lead decision:** UPGRADE to MEDIUM (above both agents). Facts agreed; I rate on what the claim is for: the fairness proof is the platform's principal trust assurance, it is false for ~90% of games, and the same ambiguity was demonstrably exploitable. Will fall to LOW once FM2-001 is remediated and a verifier is published. Whether the statement is a consumer-protection issue is for counsel.
- **Impact (business / financial / security / legal):** Players/regulators cannot verify outcomes; misleading assurance; lab certification would fail documentation checks.
- **Remediation (documented only):** (documented only) Single published algorithm, versioned; publish a reference verifier (JS/Python) that is tested against every game in CI; remove the 'provably fair' claim until then.
- **Testing required:** CI test: verifier reproduces N rounds per game from stored seeds.
- **Verification status:** CODE-READING (agents + Tech Lead)

## FM2-019 - No per-player outcome/win-rate anomaly monitoring; ETL AML features cover cash only, so sweepstakes (SC) players are not monitored

- **Final severity:** MEDIUM
- **Priority category:** 5
- **Module:** monitor / etl
- **Code references:** casino/monitor.py:28, :240-264 (aggregate per game only; biggest-wins top 10), etl/jobs/gold_aml_features.py:50
- **Source ids (merged):** EV2-030
- **Round-1 relation:** (a) incomplete fix of FM-028 / FM-030 (monitoring)
- **Description:** Detection exists only as per-game aggregate RTP z-tests (>=3,000 rounds) and a manual 'biggest wins' panel. After FM-030 the AML wagering ratio excludes GC/SC stakes, so for the production (sweepstakes) model there is no wagering/velocity feature at all. A single account winning 36x on its first SC bet, or a ring of accounts doing the same, produces no alert.
- **Evidence:** Both agents (code reading); TL confirmed in monitor.py/etl.
- **Evaluator position:** LOW-MEDIUM.
- **Tester position:** LOW-MEDIUM.
- **Tech Lead decision:** MODIFY to MEDIUM: for the sweepstakes model this is the only detective control behind FM2-001/FM2-014; I apply my rule (missing detective control on the production path).
- **Impact (business / financial / security / legal):** Abuse (RNG exploit, bonus farms, collusion) not detected until aggregate RTP moves.
- **Remediation (documented only):** (documented only) Per-player and per-cohort features: win multiple distribution, first-round outcome, redeemable SC gained per bonus SC, sign-up cohort conversion, rapid sign-up->redeem; alert and auto-hold on redemption.
- **Testing required:** Replay FM2-001 exploit; the detector must flag it.
- **Verification status:** CODE-READING

## FM2-020 - Back-office staff: password-only login (no MFA), tokens in browser storage, CSP allows 'unsafe-inline' script

- **Final severity:** MEDIUM (pre-production control; LOW as code defect)
- **Priority category:** 1
- **Module:** staff / web / api
- **Code references:** casino/staff.py:101-113, casino/web/backoffice.html:50-81 (sessionStorage), casino/web/index.html:1267,1350 (player token), casino/api.py:267-272
- **Source ids (merged):** EV2-015
- **Round-1 relation:** (a) = FM-032/FM-047 (MFA and CSP remainder)
- **Description:** Staff can move money (credits, approvals, payout release) with a password and an 8-hour bearer token. No MFA/IP allow-list. CSP is present but allows inline script, so it does not mitigate an XSS if one exists. No XSS was found by either agent; TL reviewed backoffice.html: every dynamic value goes through esc()/ja(); tbl() escapes cells.
- **Evidence:** Tester test_val2.py::test_ev015_csp_mfa + Playwright probe (no execution); TL review of 16 innerHTML sites in backoffice.html. index.html: 75 innerHTML sites not fully reviewed by anyone (U).
- **Evaluator position:** MEDIUM.
- **Tester position:** LOW as defect / MEDIUM as readiness.
- **Tech Lead decision:** ACCEPT the dual label; DECISION: report as MEDIUM pre-production control (it is a baseline requirement for a system whose staff can release money), excluded from the defect count as LOW.
- **Impact (business / financial / security / legal):** Staff account takeover -> funds movement; no second factor.
- **Remediation (documented only):** (documented only) MFA (TOTP/WebAuthn), IP allow-list/VPN for the back office, short sessions, move inline scripts to files and drop 'unsafe-inline'.
- **Testing required:** Auth tests; CSP report-only soak; full review of index.html sinks.
- **Verification status:** C + agent execution (partial)

## FM2-021 - Signup creates the player, accounts and bonus coins BEFORE the credentials are validated: weak/invalid input leaves an orphan player holding 150,000 GC + 2.00 SC

- **Final severity:** LOW
- **Priority category:** 7
- **Module:** api / auth / platform
- **Code references:** casino/api.py:374-393 (pre-check len(password)<8 at :381; P.register at :388; P.auth.create_user at :392), casino/auth.py:21-24, :44-60 (MIN_PASSWORD=10, USERNAME_RE)
- **Source ids (merged):** EV2-001, TS2-003; TL2-009 (root cause = regression)
- **Round-1 relation:** (b) REGRESSION: the FM-032 (password min 10) and FM-003 (username regex) fixes were not mirrored in the signup route's pre-check; FM-046 made Platform.register atomic but the route is still two-step
- **Description:** A 9-character password or a username with a space/'@' passes the route check, creates the player and issues the signup bonus (committed), then create_user raises weak_credentials (422). Every honest typo creates an unowned player. The orphan has no login so the coins are unreachable.
- **Evidence:** TL executed through HTTP (sandbox/tl_api.py): password of 9 chars -> 422, 'bad name!' -> 422, valid -> 201: 3 players, 1 user, 6 signup_bonus transactions (2 orphans). Agents: 3/3 orphans.
- **Evaluator position:** MEDIUM.
- **Tester position:** MEDIUM.
- **Tech Lead decision:** DOWNGRADE to LOW: no value can be extracted (no credentials, response does not return the player id, coins locked/GC), the damage is data/ledger pollution (issuance with no owner, player counts, KYC/AML population, regulatory reports). It stays a priority fix because it is a regression of two remediations and is hit by ordinary users.
- **Impact (business / financial / security / legal):** Polluted player base and issuance statistics; reconciliation noise; misleading 'players registered' reports.
- **Remediation (documented only):** (documented only) Validate username/password first (single shared validator), then create player+credentials+bonus in ONE transaction; clean up existing orphans (no users row).
- **Testing required:** Signup fuzz: no players row without users row.
- **Verification status:** EXECUTED by Tech Lead and both agents

## FM2-022 - Idempotent replay at the service level returns the first record without comparing the request; /api/play has no idempotency key; staff-chosen keys share the global ledger key space

- **Final severity:** LOW
- **Priority category:** 3
- **Module:** payments / sweeps / games / platform
- **Code references:** casino/payments.py:129-131, :179-181, :344-346; casino/sweeps.py:277-280, :504-506; casino/api.py PlayIn (no key); casino/platform.py:157-175
- **Source ids (merged):** EV2-011, TS2-013; TL2-010 (/api/play)
- **Round-1 relation:** (a) incomplete fix of FM-018 (ledger binding done; API/service level not)
- **Description:** Deposit/withdraw/purchase/redeem replay by (player,key) returns the stored row even if amount/package differ (deposit key reused with 90,000 returned the 1,000 deposit). Rounds have server-generated ids, so a network retry of /api/play is a second bet. A staff-supplied credit key equal to a system key (e.g. claim:<pid>:wheel:<day>:gc) makes the player's own claim fail with 409.
- **Evidence:** Tester test_probe4 (1000/1000, 500/500); TL code reading.
- **Evaluator position:** LOW.
- **Tester position:** LOW.
- **Tech Lead decision:** ACCEPT LOW; no monetary creation (replay never mints), consumer-harm and confusion risk only.
- **Impact (business / financial / security / legal):** Client believes a different amount succeeded; duplicate bets on retries; staff DoS on a player's claim.
- **Remediation (documented only):** (documented only) Store a request hash with the key and return 409 on mismatch; accept an optional client round id on /api/play; prefix staff keys ('staff:').
- **Testing required:** Mismatch and retry tests.
- **Verification status:** EXECUTED (Tester); code-read (Tech Lead)

## FM2-023 - Admin credit tooling: credit-only (no debit/reversal), credits to suspended players, omitted idempotency key generates a random key (double credit on retry)

- **Final severity:** LOW
- **Priority category:** 3
- **Module:** platform / api
- **Code references:** casino/platform.py:157-201 (key f'adj:{uuid4()}' at :~170), :238-255
- **Source ids (merged):** EV2-012
- **Round-1 relation:** (a) incomplete fix of FM-006
- **Description:** No staff debit/reversal path (only compensating via other flows); credit to a suspended player accepted; omitted key allows a retried request to credit twice (the UI always sends a key).
- **Evidence:** Tester test_val2.py::test_ev012_admin_credit (E); TL code reading.
- **Evaluator position:** LOW-MEDIUM.
- **Tester position:** LOW-MEDIUM.
- **Tech Lead decision:** DOWNGRADE to LOW: caps, maker-checker and SoD now bound the exposure; fix is small.
- **Impact (business / financial / security / legal):** Operational error risk.
- **Remediation (documented only):** (documented only) Require the key; refuse credits to suspended/excluded players unless approved; add an approved reversal flow.
- **Testing required:** Retry and suspended-player tests.
- **Verification status:** EXECUTED (Tester)

## FM2-024 - Progressive jackpot pool is an off-ledger counter (and pool is reduced by uncapped win); public pool makes the Grand positive-EV above ~10,166 SC

- **Final severity:** LOW
- **Priority category:** 3
- **Module:** games / slots
- **Code references:** casino/games.py:625-655 (_JackpotCtx), casino/slots.py:247-263 (TitanGold), /api/jackpots
- **Source ids (merged):** EV2-013 (EV2-020 merged), TS2-015
- **Round-1 relation:** (a) FM-022 remainder
- **Description:** The pool lives in the jackpots table, not as a ledger liability; contribution (1% of stake) is not reserved. Because the pool is public and the Grand pays in full at stakes >= 10.00, an advantage player can wait for a high pool: Tester estimates break-even ~10,166 (CI 9,344-10,987), exact P(Grand)=5.7106e-5 (Evaluator confirmed), EV about +2.8% at pool 15,000.
- **Evidence:** Tester test_jackpot_ev.py / test_r2_jackpot.py (1.5M-round MC); Evaluator verified only P(Grand). Not re-run by Tech Lead.
- **Evaluator position:** LOW.
- **Tester position:** LOW.
- **Tech Lead decision:** ACCEPT LOW; break-even figure UNVERIFIED by a second party (REQUEST ADDITIONAL TESTING if progressive play is kept).
- **Impact (business / financial / security / legal):** Accounting visibility of liability; advantage play.
- **Remediation (documented only):** (documented only) Ledger the pool as a liability account; cap contribution/payout interplay; hide or randomise displayed pool, or seed so EV stays negative.
- **Testing required:** Exact EV computation of the Grand at pool levels.
- **Verification status:** C + agent simulation

## FM2-025 - GET /api/me can mint a referral reward (side effect on a read); streak update outside the claim transaction

- **Final severity:** LOW
- **Priority category:** 7
- **Module:** api / sweeps
- **Code references:** casino/api.py:435-442, casino/sweeps.py:395-403, :438-452
- **Source ids (merged):** EV2-016
- **Round-1 relation:** (c)
- **Description:** The referee's GET /api/me triggers check_referral() which credits the referrer 25 SC once the referee qualifies; idempotent by claim PK. Streak counters are updated after the claim commit.
- **Evidence:** Tester test_ev016 (referrer 200 -> 2,700 SC); TL code reading.
- **Evaluator position:** LOW.
- **Tester position:** LOW.
- **Tech Lead decision:** ACCEPT LOW.
- **Impact (business / financial / security / legal):** Unexpected issuance timing; partial update on crash.
- **Remediation (documented only):** (documented only) Move referral evaluation to a write path; update streak in the same transaction.
- **Testing required:** -
- **Verification status:** EXECUTED (Tester)

## FM2-026 - Small gaps: redemption fee difference not booked, AML case closed outside the money transaction, /api/open-round unthrottled

- **Final severity:** LOW
- **Priority category:** 7
- **Module:** sweeps / payments / api
- **Code references:** casino/sweeps.py:581, :595-598; casino/payments.py:239-241; casino/api.py (open-round)
- **Source ids (merged):** EV2-017
- **Round-1 relation:** (c)
- **Description:** With fee_pct>0 the SC burned exceeds the USD paid and the difference is not posted as fee revenue; the rejection path closes the AML case in a separate statement; open-round has no per-player throttle.
- **Evidence:** Code reading (both agents, Tech Lead).
- **Evaluator position:** LOW.
- **Tester position:** LOW.
- **Tech Lead decision:** ACCEPT LOW.
- **Impact (business / financial / security / legal):** Accounting presentation; minor.
- **Remediation (documented only):** (documented only) Post a fee leg; close the case inside atomic(); throttle.
- **Testing required:** -
- **Verification status:** CODE-READING

## FM2-027 - Cash-model withdrawal controls are thin (no destination binding, no limits, lifetime wagering test, auto-pay when no hold)

- **Final severity:** LOW
- **Priority category:** 4
- **Module:** payments / platform
- **Code references:** casino/payments.py:178-220, casino/platform.py:321-330
- **Source ids (merged):** EV2-018
- **Round-1 relation:** (c)
- **Description:** A request with no hold is paid immediately regardless of amount; ratio uses lifetime wagering; no destination checks. The cash model is off in the production default (sweeps_only) but FM2-017 can re-enable it.
- **Evidence:** Code reading.
- **Evaluator position:** LOW-MEDIUM.
- **Tester position:** LOW-MEDIUM.
- **Tech Lead decision:** DOWNGRADE to LOW (cash model is non-production, fictional JUR-A/JUR-B; tied to FM2-017). Becomes a gate if a cash licence is pursued.
- **Impact (business / financial / security / legal):** Fraud on cash path if enabled.
- **Remediation (documented only):** (documented only) Limits, velocity, destination whitelisting, per-withdrawal review above a threshold.
- **Testing required:** -
- **Verification status:** CODE-READING

## FM2-028 - Scale and deployment traps: global lock, inline ETL, in-process limiters (memory keys never expire; behind a proxy without trust_proxy every client shares one address)

- **Final severity:** LOW
- **Priority category:** 8
- **Module:** api / security
- **Code references:** casino/api.py:206-262, :727-746 (run-pipeline under the lock), casino/security.py:19-52 (_trim only on access; prune drops only empty deques), casino/platform.py (trust_proxy default False, no start-up check)
- **Source ids (merged):** EV2-022; TL2-008
- **Round-1 relation:** (c) + FM-031 remainder
- **Description:** One lock serialises everything; /api/backoffice/run-pipeline blocks all players (documented). Limiter keys are trimmed only when touched, so keys from one-off attackers accumulate until restart. If deployed behind a load balancer without CASINO_TRUST_PROXY=1 all clients appear as the proxy's address: the 20 signups/hour and 30 failed-logins/15 min limits become platform-wide (self-DoS, trivial lock-out of login).
- **Evidence:** Code reading (Tech Lead extension); both agents for the lock.
- **Evaluator position:** LOW.
- **Tester position:** LOW/INFO.
- **Tech Lead decision:** ACCEPT LOW; the concurrency consequence now lives in FM2-002.
- **Impact (business / financial / security / legal):** Availability.
- **Remediation (documented only):** (documented only) Shared limiter store; startup check/warn when X-Forwarded-For present but trust_proxy off; run ETL out of process.
- **Testing required:** Limiter soak; proxy deployment test.
- **Verification status:** CODE-READING

## FM2-029 - ETL data-quality gate checks only cash_balance >= 0; negative pending or SC balances pass

- **Final severity:** LOW
- **Priority category:** 3
- **Module:** etl
- **Code references:** etl/jobs/gold_player_balances.py:29
- **Source ids (merged):** EV2-024
- **Round-1 relation:** (c)
- **Description:** DQ.check only asserts no negative cash_balance although the pivot now has six balance kinds.
- **Evidence:** Code reading; Spark tests passed in TL run (266 passed).
- **Evaluator position:** LOW.
- **Tester position:** LOW.
- **Tech Lead decision:** ACCEPT LOW. (It is the only batch detector that would surface FM2-002's negative pending balances.)
- **Impact (business / financial / security / legal):** Missed anomalies.
- **Remediation (documented only):** (documented only) Assert all balance kinds >= 0 and customer_liability reconciliation to ledger.
- **Testing required:** Spark DQ tests.
- **Verification status:** CODE-READING

## FM2-030 - Bespoke slot engines (hold & spin, bingo, abyss, dragon-throne) have no exact-RTP tests; loose bands remain

- **Final severity:** LOW
- **Priority category:** 5
- **Module:** tests / slots
- **Code references:** tests/test_slot_rtp_exact.py:5, tests/test_video_slots.py:21-22
- **Source ids (merged):** EV2-027
- **Round-1 relation:** (a) FM-027 remainder
- **Description:** The exact test covers 47 classic/blitz/fruit slots (TL ran: 48 passed); bespoke engines are only Monte-Carlo-sampled with wide CIs.
- **Evidence:** TL executed test_slot_rtp_exact.py: 48 passed. Evaluator MC runs (no defect shown).
- **Evaluator position:** LOW.
- **Tester position:** LOW.
- **Tech Lead decision:** ACCEPT LOW; REQUEST ADDITIONAL TESTING (exact enumeration or >=10M-round simulation for hold&spin/bingo).
- **Impact (business / financial / security / legal):** A FM-002-type RTP error could recur unseen.
- **Remediation (documented only):** (documented only) Exact enumeration/large simulation with tight bands in CI; certification lab.
- **Testing required:** As remediation.
- **Verification status:** EXECUTED (existing suite) + agent MC

## FM2-031 - Sanctions screen is an exact lowercase match against a 2-name mock list (whitespace/diacritic bypass)

- **Final severity:** LOW
- **Priority category:** 4
- **Module:** compliance
- **Code references:** casino/compliance.py:95-101
- **Source ids (merged):** TS2-011
- **Round-1 relation:** (c)
- **Description:** 'Ivan  Sanctioned' (double space) passes.
- **Evidence:** Tester test_sanctions_bypass.
- **Evaluator position:** AGREE LOW.
- **Tester position:** LOW.
- **Tech Lead decision:** ACCEPT LOW; mock by design (gate FM2-004); noted only so the mock is not mistaken for a control.
- **Impact (business / financial / security / legal):** n/a until a real list is used.
- **Remediation (documented only):** (documented only) Vendor screening with normalisation/fuzzy matching and ongoing re-screening.
- **Testing required:** Vendor sandbox.
- **Verification status:** EXECUTED (Tester)

## FM2-032 - Unhandled exceptions return HTTP 500: unknown payment id on withdrawal review; /api/client-log with a JSON list body (unauthenticated)

- **Final severity:** LOW
- **Priority category:** 7
- **Module:** api / payments
- **Code references:** casino/api.py:346-347, :668-675; casino/payments.py:340-341
- **Source ids (merged):** TS2-012
- **Round-1 relation:** (a) FM-048 remainder
- **Description:** payments._get() does dict(None); client_log calls .get on a list. Unauthenticated 500s count toward the >2% 5xx alert.
- **Evidence:** TL executed: POST /api/client-log '[1,2]' -> 500 with AttributeError in the server log. Tester executed both.
- **Evaluator position:** AGREE LOW.
- **Tester position:** LOW.
- **Tech Lead decision:** ACCEPT LOW.
- **Impact (business / financial / security / legal):** Noise, alert pollution, trivially triggerable 5xx.
- **Remediation (documented only):** (documented only) Validate body shape; map missing ids to 404.
- **Testing required:** Negative-input tests.
- **Verification status:** EXECUTED by Tech Lead and Tester

## FM2-033 - A self-excluded or newly blocked player cannot finish an open multi-step round; the stake is forfeited after the TTL

- **Final severity:** LOW
- **Priority category:** 6
- **Module:** games
- **Code references:** casino/games.py:572-575 (act -> assert_can_play), :293-306 (expire_open_rounds)
- **Source ids (merged):** TS2-014
- **Round-1 relation:** (b) interaction of FM-026 (24 h forfeiture) with existing self-exclusion gating
- **Description:** By design the exclusion blocks every action; the open stake can only be forfeited. Whether to settle or refund is a responsible-gaming policy decision.
- **Evidence:** Tester test_probe4 (99,000 of 100,000).
- **Evaluator position:** AGREE LOW (C).
- **Tester position:** LOW.
- **Tech Lead decision:** ACCEPT LOW; POLICY question for counsel/product.
- **Impact (business / financial / security / legal):** Consumer-fairness complaint risk.
- **Remediation (documented only):** (documented only) Define policy: settle automatically at exclusion (loss) or refund; document in rules.
- **Testing required:** Policy test.
- **Verification status:** EXECUTED (Tester)

## FM2-034 - Trial balance sums all currencies; no account-type model

- **Final severity:** INFORMATIONAL
- **Priority category:** 9
- **Module:** wallet / coins
- **Code references:** casino/wallet.py:216-218
- **Source ids (merged):** EV2-023
- **Round-1 relation:** (c)
- **Description:** trial_balance() is one sum over all postings; per-currency sums are each zero (Tester), and post() now refuses currency mismatches (FM-045).
- **Evidence:** Tester test_ev017_ev023.
- **Evaluator position:** LOW -> INFORMATIONAL.
- **Tester position:** INFORMATIONAL.
- **Tech Lead decision:** ACCEPT INFORMATIONAL; also note the wallet module docstring still says balances are 'never stored' while account_balances is a cache.
- **Impact (business / financial / security / legal):** Presentation.
- **Remediation (documented only):** (documented only) Per-currency trial balance; account-type chart of accounts.
- **Testing required:** -
- **Verification status:** CODE + Tester execution

## FM2-035 - silver_payments ordering by event_ts desc, status_rank may reorder equal-rank statuses

- **Final severity:** INFORMATIONAL
- **Priority category:** 9
- **Module:** etl
- **Code references:** etl/jobs/silver_payments.py
- **Source ids (merged):** EV2-025
- **Round-1 relation:** (c)
- **Description:** Plausible only between equal-rank statuses (pending -> failed).
- **Evidence:** Code reading; Spark path not exercised for this case.
- **Evaluator position:** INFORMATIONAL.
- **Tester position:** UNVERIFIED (plausible).
- **Tech Lead decision:** ACCEPT INFORMATIONAL / REQUEST ADDITIONAL TESTING (late/duplicate event fuzz).
- **Impact (business / financial / security / legal):** Reporting only.
- **Remediation (documented only):** (documented only) Deterministic tie-break (event sequence).
- **Testing required:** Spark fuzz test.
- **Verification status:** UNVERIFIED

## FM2-036 - Regulatory report counts SC as money per jurisdiction

- **Final severity:** INFORMATIONAL (COUNSEL)
- **Priority category:** 4
- **Module:** etl
- **Code references:** etl/jobs/gold_regulatory_report.py
- **Source ids (merged):** EV2-026
- **Round-1 relation:** (a) FM-029 remainder
- **Description:** Reporting definition question (is SC GGR?).
- **Evidence:** Code reading.
- **Evaluator position:** INFORMATIONAL.
- **Tester position:** INFORMATIONAL.
- **Tech Lead decision:** ACCEPT; refer to counsel/finance.
- **Impact (business / financial / security / legal):** Mis-reporting risk if the definition is wrong.
- **Remediation (documented only):** (documented only) Counsel-approved report definitions.
- **Testing required:** -
- **Verification status:** CODE-READING

## FM2-037 - RTPS JS map is dead data (TS2-019, informational); EV2-028 'UI advertises static RTP' REJECTED/WITHDRAWN

- **Final severity:** INFORMATIONAL / REJECTED
- **Priority category:** 10
- **Module:** web
- **Code references:** casino/web/index.html:1533, 2419-2420, 2668, 2691, 2780, 2969, 2999, 3471 (assignments only)
- **Source ids (merged):** EV2-028 (rejected), TS2-019
- **Round-1 relation:** n/a
- **Description:** RTPS is assigned but never read; the only rendered label is the 'Provably fair' badge.
- **Evidence:** Both agents grep; TL grep for reads: none.
- **Evaluator position:** Withdrawn (R3).
- **Tester position:** REJECT; INFORMATIONAL note.
- **Tech Lead decision:** REJECT EV2-028 as a finding; keep TS2-019 as INFORMATIONAL. EV2-027's text that relies on RTPS should be read as superseded.
- **Impact (business / financial / security / legal):** None.
- **Remediation (documented only):** (documented only) Delete the dead map.
- **Testing required:** -
- **Verification status:** CODE-READING (grep)

---
## Source-id coverage check

Missing from mapping: none.

EV2-020 = reserved id merged into EV2-013 (FM2-024). EV2-028 = REJECTED (FM2-037). TS2-018 = folded into TS2-017 (FM2-001). Duplicate pairs merged: EV2-001=TS2-003, EV2-005=TS2-008, EV2-006=TS2-006, EV2-007=TS2-007, EV2-008=TS2-005, EV2-011=TS2-013, EV2-014=TS2-010, EV2-021=TS2-016.

# FINAL MASTER FINDINGS (Tech Lead)

Authority: Tech Lead. Final IDs FM-001..FM-058. Supersedes the agents' frozen severities. Code refs relative to `src_original/casino-demo/`. 'Documented only' remediation: nothing was changed in the source. Severity is defined **for the question asked: real-money/real-prize production use**; where an agent gave a dual rating, one rating is recorded here (rule in TECH_LEAD_DISAGREEMENTS.md).

Severity counts: CRITICAL 2, HIGH 12, MEDIUM 29, LOW 10, INFORMATIONAL 4, UNRATED - COUNSEL 1  (total 58 findings covering all 83 agent IDs (EV-001..041, TS-001..042) + 4 Tech Lead IDs TL-001..TL-004).

Priority categories: 1 = critical security exposure; 2 = financial loss / monetary manipulation; 3 = ledger / accounting integrity; 4 = legal / regulatory exposure; 5 = game integrity; 6 = user account & data protection; 7 = operational reliability; 8 = performance / scalability; 9 = architecture / maintainability; 10 = cosmetic.

'GATE' = readiness precondition (scope absent by design, not a fixable defect).

## Index

| Final ID | Sev | Title | Source IDs | Cat |
|---|---|---|---|---|
| FM-001 | CRITICAL | Identical outcomes across accounts: nonce is per-player, server seed global, client_seed defaults to 'demo' (UI never sends one) | TS-001 + TS-037 | 2 |
| FM-002 | CRITICAL | Fruit Fiesta 100 pays ~115% RTP at default settings; unmonitored; test band accepts 70-130% | TS-002 | 2 |
| FM-003 | HIGH | Stored XSS: player-chosen username executes JavaScript in the staff back office (privilege escalation player -> staff) | TL-001 | 1 |
| FM-004 | HIGH | One unauthenticated half-open POST freezes the whole platform (global asyncio lock held while the request body is read) | TS-003 | 1 |
| FM-005 | HIGH | Two-person approval bypassed: a single admin can mint Sweeps Coins through unguarded sweeps settings | EV-002 + TS-006 | 2 |
| FM-006 | HIGH | Finance segregation-of-duties gap: sub-threshold credits unlimited in number; the same user can mint credit and approve the payout | EV-003 + TS-007 | 2 |
| FM-007 | HIGH | AML hold control defeated: one approval clears ALL open cases; a rejection 'escalates' (closes) cases so they stop blocking; finance (not admin) can release AML-held cash | EV-011 + TS-009 | 4 |
| FM-008 | HIGH | Self-exclusion can be shortened or cancelled immediately by the excluded player | EV-004 + TS-011 | 4 |
| FM-009 | HIGH | Payouts can get stuck in 'paying' / pending with no recovery path (PSP failure or crash between steps) | EV-005 + TS-010 | 3 |
| FM-010 | HIGH (GATE) | Production integrations absent: PSP, KYC, sanctions, geolocation are mocks; no RNG certification (READINESS GATE) | EV-001 + TS-004 + TS-029 | 1 |
| FM-011 | HIGH (GATE) | No refund / chargeback / auth-capture / webhook handling (READINESS GATE) | EV-007 + TS-034 | 2 |
| FM-012 | HIGH (GATE) | Player location and US state are self-declared; geo = country header only (READINESS GATE) | EV-008 + TS-022 | 4 |
| FM-013 | HIGH | Redemption payout has no destination/ownership binding; UI claims a 'verified payout account' | EV-009 | 2 |
| FM-014 | HIGH | Purchase -> 1x play -> cash-out loop with no automated AML/velocity/chargeback hold | EV-010 | 2 |
| FM-015 | MEDIUM | Non-CAS payout approval: double PSP payout possible beyond a single process; deposit/redemption limit races | EV-014 + TS-012 | 3 |
| FM-016 | MEDIUM | PSP reconciliation is circular, warning-only and misses duplicate payouts | EV-006 | 3 |
| FM-017 | MEDIUM | Ledger tamper-evidence is weaker than claimed: unkeyed recomputable hash chain, no DB-level immutability, transaction metadata outside the hash, tail truncation undetected | EV-015 + TS-017 | 3 |
| FM-018 | MEDIUM | Idempotency weaknesses: payload not bound to key; no key on /api/play; global keys on staff credits | EV-023 + TS-018 | 3 |
| FM-019 | MEDIUM | Failed payment attempts are deleted; PSP-success/ledger-failure leaves 'pending' with no audit trail | EV-022 | 3 |
| FM-020 | MEDIUM | No bank/clearing reconciliation; SC liability not recognised in the accounting model; no player-fund safeguarding model | EV-038 | 3 |
| FM-021 | MEDIUM | gold.player_balances pivots only cash/pending_withdrawal - SC/GC liabilities invisible to reporting | TS-039 | 3 |
| FM-022 | MEDIUM | No max-win/bankroll controls; progressive jackpot pool not ledgered; house account can go negative | EV-020 + TS-035 | 2 |
| FM-023 | MEDIUM | RNG server seed stored in plaintext in the database; single global seed predicts all outcomes to anyone who can read the DB | EV-019 | 5 |
| FM-024 | MEDIUM | Operator-adjustable, undisclosed RTP combined with a 'Provably fair' banner; no certification | EV-012 | 5 |
| FM-025 | MEDIUM | Small-stake rounding: effective RTP below stated; a 'win' can pay 0; no minimum stake | EV-017 + TS-024 | 5 |
| FM-026 | MEDIUM | Open multi-step rounds never expire; they block seed rotation and hold player funds | EV-018 + TS-015 | 5 |
| FM-027 | MEDIUM | Test suite coexists with critical defects: accepts 117% RTP, no concurrency / cross-account RNG tests | EV-035 + TS-033 | 9 |
| FM-028 | MEDIUM | Monitoring blind spots: RTP monitor covers 6 of ~73 games; no house-negative, issuance-velocity or round<->ledger alerts | TS-021 | 7 |
| FM-029 | MEDIUM | ETL: circular cross-checks, unauthenticated event files, SC mixed with USD in regulatory totals | EV-029 + TS-023 | 3 |
| FM-030 | MEDIUM | AML ETL feature wager_to_deposit_ratio sums stakes across all currencies including GC | TS-038 | 4 |
| FM-031 | MEDIUM | In-memory rate limits; leftmost X-Forwarded-For trusted; username-keyed lockout enables targeted DoS; shared limiter state behind a proxy | EV-024 + TS-019 | 1 |
| FM-032 | MEDIUM | Authentication weaknesses: no MFA, 8-char password minimum, PBKDF2-200k, long sessions, username enumeration (signup, timing) | EV-025 + TS-020 + TS-026 | 1 |
| FM-033 | MEDIUM | Viewer role can read PII (name, DOB, full ledger); PII stored in plaintext | EV-026 + TS-030 | 6 |
| FM-034 | MEDIUM | Insecure defaults and destructive tooling: CASINO_ENV defaults to dev; make demo/reset.bat wipe the default data folder | EV-027 + TS-005 | 7 |
| FM-035 | MEDIUM | Deployment/DR/migrations/supply chain: SQLite single writer, unpinned dependencies, no CI, no lockfile, ad-hoc ALTER migrations | EV-028 | 9 |
| FM-036 | MEDIUM | Bonus farming / multi-accounting: no identity uniqueness, mock KYC | EV-030 + TS-013 | 2 |
| FM-037 | MEDIUM | Self-excluded / suspended / region-blocked players cannot redeem their own Sweeps Coins (cash path allows withdrawal) | EV-031 | 4 |
| FM-038 | MEDIUM | Thin responsible-gaming tooling (limits, reality checks, loss limits, cool-offs) | EV-032 | 4 |
| FM-039 | MEDIUM | AMOE (free-entry) lacks evidence and independent control | EV-036 | 4 |
| FM-040 | MEDIUM | Approving a held withdrawal/redemption does not re-check suspension | TS-008 | 4 |
| FM-041 | MEDIUM | Withdrawal hold reason not persisted; reviewer queue omits suspension/AML status | TS-040 | 4 |
| FM-042 | MEDIUM | Package economics: SC per dollar >1 on large packages (p4999: 51 SC/$49.99; p9999: 105 SC/$99.99) gives a structurally negative house margin at normal RTP | TL-004 | 2 |
| FM-043 | MEDIUM | No player password change, reset, recovery, or session revocation | TL-002 | 6 |
| FM-044 | UNRATED - COUNSEL | Sweepstakes structure items: SC ~ price, AMOE, age floor, state list, rules text (COUNSEL) | EV-013 + TS-014 | 4 |
| FM-045 | LOW | Wallet.post has no currency validation; trial balance sums currencies | EV-016 | 3 |
| FM-046 | LOW | Compliance side effects and events published outside the money transaction; register() publishes before enrollment | EV-021 + TS-041 | 3 |
| FM-047 | LOW | Player name rendered unescaped (self-XSS); no CSP; session token in localStorage | EV-033 + TS-027 | 6 |
| FM-048 | LOW | Unhandled 500s on malformed inputs (level:abc; 2^70 deposit-limit) | EV-034 + TS-025 | 7 |
| FM-049 | LOW | PCI-scope claim (SAQ-A) vs mock checkout collecting PAN/expiry/CVC in the operator's DOM | EV-039 | 4 |
| FM-050 | LOW | create_staff --reset re-activates disabled staff, audits as 'system', no second person; reports success for non-existent usernames | EV-040 + TS-042 | 7 |
| FM-051 | LOW | redemption.fee_pct unvalidated: 100 wedges payout after PSP row; >100 negative payout | TS-016 | 7 |
| FM-052 | LOW | No request-body size limit (5 MB accepted) | TS-028 | 7 |
| FM-053 | LOW | _claim swallows every exception as 'already claimed' | TS-031 | 9 |
| FM-054 | INFORMATIONAL | Withdrawal wagering requirement is 1x on gross bets (design choice) | TS-032 | 4 |
| FM-055 | INFORMATIONAL | Boolean accepted as amount (coerced to 1); bo_credit bool guard unreachable | TS-036 | 9 |
| FM-056 | INFORMATIONAL | Verified strengths and positive observations (EV-037, corrected: monitor RTP covers 6 games) | EV-037 | 9 |
| FM-057 | INFORMATIONAL | Front-end money logic reviewed: no client-side manipulation path found | EV-041 | 9 |
| FM-058 | LOW | No velocity/throttle on gameplay and financial endpoints (amplifier for bot exploitation) | TL-003 | 7 |

---

## FM-001 - Identical outcomes across accounts: nonce is per-player, server seed global, client_seed defaults to 'demo' (UI never sends one)
- **Final severity:** CRITICAL
- **Priority category:** 2 (financial loss / monetary manipulation)
- **Module:** games / RNG / API / UI
- **Code references:** casino/games.py:110 floats(), :295-298 _next_nonce (per player), :381 nonce, :385 seeds=(server_seed, client_seed, nonce); casino/api.py:67,:135 client_seed default demo; casino/slots.py:27 stream(); casino/web/index.html:1308-1314 (0 x client_seed)
- **Source finding IDs (merged):** TS-001 + TS-037 (no EV counterpart; EV-019/EV-012 'design sound' statement withdrawn)
- **Description:** Every round's randomness is HMAC(global_server_seed, f'{client_seed}:{nonce}') with nonce = count of THAT player's rounds on the active seed. Two accounts using the same client_seed (default 'demo'; the shipped UI never sends one) therefore receive exactly the same outcome sequence. A 'scout' account can spend minimum stakes to reveal the outcome at nonce n, and a second account then stakes the maximum exactly where the scout saw a win (and the minimum where it lost). Multi-step games (blackjack/poker/mines) deal the same shoe/mine layout to equal (seed, nonce).
- **Evidence:** TECH LEAD RE-PRODUCTION (techlead/tl_rng.py, sandbox copy, GC play, dice target 50): scout 40 rounds @ min stake, main account staked 50,000 on scout-wins and 100 on scout-losses: win sequences identical (True); main net +1,267,700 minor units over 40 rounds (27 wins) vs scout net +1,238. Ledger stayed balanced (trial_balance 0, no broken chains) - i.e. the exploit is invisible to every existing integrity control. Agents' own tests: tester game::test_outcome_is_not_shared_across_accounts, game::test_scout_accounts_find_guaranteed_win, r2::test_ts037_*.
- **Evaluator position:** Not in E's original report; E reproduced in R1 (40/40) and R3 (identical 25-round sequences); CRITICAL.
- **Tester position:** CRITICAL (TS-001, TS-037 one root cause)
- **Tech Lead decision:** ACCEPT CRITICAL; merge TS-001+TS-037. Upgrade note to Evaluator: the 'design is sound' statements in EV-012/EV-019 were wrong because the per-player nonce was never cross-checked against the global seed. Hygiene fix (UI sends random client_seed) does NOT close the issue - an attacker simply chooses the same seed on every account.
- **Impact (business / financial / security / legal):** Financial: direct, repeatable, risk-free extraction of the house edge and more on any game where SC/cash is staked; bounded in practice only by max stake (500.00), redemption limits and account-creation friction (none: mock KYC). Security/Integrity: undermines the 'provably fair' claim. Legal: games of chance whose outcome is predictable by the player are unlawful/unfair in essentially every regime - counsel to confirm.
- **Remediation (documented only):** (documented only) Derive per-round entropy from material the player cannot replicate: e.g. HMAC(server_seed, player_id|round_id|client_seed|nonce) with server-generated round_id, or a single global monotonic nonce; keep client_seed player-chosen for verifiability; add statistical cross-account independence test; rotate seed after remediation.
- **Testing required:** Regression test: two accounts, same client_seed, N rounds -> outcome vectors must not correlate (chi-square / equality rate ~ chance). Replay-verification of published formula after fix. Re-run scout/main simulation as acceptance test.
- **Verification status:** VERIFIED (Tech Lead executed, 3-way: E, T, TL)

## FM-002 - Fruit Fiesta 100 pays ~115% RTP at default settings; unmonitored; test band accepts 70-130%
- **Final severity:** CRITICAL
- **Priority category:** 2 (financial loss / monetary manipulation)
- **Module:** slots / monitor / tests
- **Code references:** casino/slots.py:689 (_fruit('fruit-fiesta-100', ..., 0.983, scatter_w=3, fs=(8,10,12))); casino/monitor.py:25 (EXPECTED_RTP 6 games); tests/test_video_slots.py:241 (band 0.7-1.3); README.md:336 ('about 95-96.5% ... over 1,000,000 simulated rounds')
- **Source finding IDs (merged):** TS-002
- **Description:** The pay scale 0.983 was calibrated for a different strip/scatter configuration; exact enumeration gives RTP 1.1499 (base 0.5269 + free spins 0.5911). The game is licensed in all three jurisdictions, playable with GC and SC at default operator RTP setting (factor 1.0), is not covered by the monitor, and README states 95-96.5% (false).
- **Evidence:** Tester exact enumeration tester/results/exact_rtp.py/.txt (method reviewed by TL: independent reels, window scatter DP, retrigger cap - sound for engines without wild multipliers/expanding wilds). TECH LEAD independent Monte Carlo (techlead/tl_rtp.py, 60,000 spins at stake 1000.00): RTP 1.170 (consistent with exact 1.150 within heavy-tail noise; top win 136.9x); sibling fruit games 0.95-0.99 (sunny-orchard-20 0.986, harvest-moon-30 0.952, inferno-orchard-40 0.951). Of 47 exact-enumerated games exactly one is >100%.
- **Evaluator position:** CRITICAL (E reproduced MC 1.1467/1.167, reviewed exact script; did not re-derive free-spin value 1.0539)
- **Tester position:** CRITICAL
- **Tech Lead decision:** ACCEPT CRITICAL. Scope caveat kept: exact enumeration covers only blitz/fruit engine games (47 rows; the debate text says 44 - the file has 47); bespoke engines, table games and hold-and-spin are MC-only (+/-3-11%) and remain UNVERIFIED, not cleared. Exposure is bounded by the redemption caps ($3,000/day base) but not by account count (FM-036).
- **Impact (business / financial / security / legal):** Financial: negative house edge (~-15% of turnover) on a catalogue game, for cash-equivalent SC; trivial to find with a bot (no play throttling, FM-058). Compliance: published RTP false. Operational: monitor/test pipeline cannot see it.
- **Remediation (documented only):** (documented only) Re-calibrate the scale constant by exact enumeration; add exact-RTP gate (all engine games) to CI with tolerance <=0.1pp; extend monitor EXPECTED_RTP to every fixed-maths game (computed, not hand-typed); correct README; immediate operator mitigation available in product (set RTP <=96% -> factor 0.78 drops it below 100%) but not a fix.
- **Testing required:** Exact enumeration of all engines in CI; 1M-spin MC with confidence intervals for non-enumerable engines; certified RTP report by an accredited lab.
- **Verification status:** VERIFIED (exact: T; MC: E + TL)

## FM-003 - Stored XSS: player-chosen username executes JavaScript in the staff back office (privilege escalation player -> staff)
- **Final severity:** HIGH
- **Priority category:** 1 (critical security exposure)
- **Module:** back office UI / signup
- **Code references:** casino/web/backoffice.html:153 onclick="credit('${esc(p.username || p.player_id)}')" with esc() at :45 (HTML-escapes quotes -> decoded by the HTML parser before JS runs); casino/api.py SignupIn.username (only max_length=40; no charset); staff token in sessionStorage (backoffice.html:49)
- **Source finding IDs (merged):** TL-001 (new; missed by both agents - EV-033/TS-027 only covered player self-XSS on the player UI)
- **Description:** `esc()` encodes ' as &#39;, but the value is inserted inside a JS string in an HTML event-handler attribute. The browser decodes the entity first, so a username such as `');window.pwn=1//` breaks out of the string. Usernames accept any characters up to 40 chars. When a staff member with the finance role (button shown only for can('finance')) opens the player's profile and clicks 'Credit player', attacker JavaScript runs in the back-office origin with the staff session (sessionStorage token + same-origin API). No CSP is set.
- **Evidence:** TECH LEAD END-TO-END REPRODUCTION (headless Chrome via CDP against the unmodified code run from techlead/sandbox): signup with username `');window.pwn=1//` -> 201; staff opened profile; rendered attribute: `credit('');window.pwn=1//')`; before click window.pwn undefined; after clicking Credit player window.pwn===1. Scripts: techlead/tl_xss.py, techlead/tl_xss_cdp.js. Other onclick interpolations use server-generated UUIDs and are not attacker-controlled.
- **Evaluator position:** Not found.
- **Tester position:** Not found.
- **Tech Lead decision:** NEW HIGH (Tech Lead). Not CRITICAL because it needs one staff click on a specific button; becomes CRITICAL in combination with a finance/admin victim (token theft -> credits below threshold, redemption approvals, AML releases - see FM-005/006/007). Corrects both agents: 'XSS = LOW self-XSS' (FM-047) was an incomplete threat model.
- **Impact (business / financial / security / legal):** Security: privilege escalation from anonymous player to back-office session; Financial: staff-level money movements as the victim; Legal/Audit: actions attributed to the victim.
- **Remediation (documented only):** (documented only) Never build handlers by string interpolation: use data-* attributes + addEventListener (or textContent/DOM APIs); restrict usernames to [a-z0-9._-]; add a strict CSP (no inline handlers); move staff token to HttpOnly cookie with CSRF protection; re-audit every innerHTML template.
- **Testing required:** Automated DOM test with hostile usernames/names/reasons; CSP report-only rollout; DAST/XSS scan of both HTML files.
- **Verification status:** VERIFIED (Tech Lead executed)

## FM-004 - One unauthenticated half-open POST freezes the whole platform (global asyncio lock held while the request body is read)
- **Final severity:** HIGH
- **Priority category:** 1 (critical security exposure)
- **Module:** API middleware
- **Code references:** casino/api.py:187-210 (serialize middleware acquires lock before call_next; body parsed inside); /api/client-log (unauthenticated, rate check precedes the body read)
- **Source finding IDs (merged):** TS-003
- **Description:** Middleware acquires a process-wide asyncio.Lock for EVERY request (including /healthz and static pages) and holds it through body streaming. A client that sends headers + partial body blocks all players, back office and health checks until it disconnects (uvicorn has no body-read timeout).
- **Evidence:** E reproduced live + nginx; T reproduced (slowloris_probe.py, nginx 1.24 default buffering shields it). TECH LEAD re-run on direct uvicorn: POST /api/client-log with Content-Length 100000 and 1 byte sent -> GET /healthz TIMED OUT (5 s); recovered immediately on socket close.
- **Evaluator position:** MED (HIGH if exposed directly / non-buffering LB)
- **Tester position:** MED (same) (orig. HIGH)
- **Tech Lead decision:** UPGRADE to HIGH. Rationale: the project's own README recommends Caddy/Cloudflare, and Caddy's reverse_proxy does not buffer request bodies by default (nginx-style buffering shield only demonstrated for nginx; Caddy/ALB/Cloudflare NOT tested - REQUEST ADDITIONAL TESTING). Single unauthenticated connection, zero cost, total outage of a payments platform. Severity falls to MEDIUM only with a body-buffering proxy proven in the target deployment.
- **Impact (business / financial / security / legal):** Availability of all money operations; DoS by any anonymous party; also blocks monitor/health consumers (middleware).
- **Remediation (documented only):** (documented only) Do not hold the global lock across body I/O: parse body before acquiring the lock or lock only around the DB unit of work (and replace by proper per-resource transactions - note FM-015: removing the lock without CAS makes double-payout reachable); enforce server-side header/body read timeouts and size limits; exclude /healthz from the lock.
- **Testing required:** Slow-body/slow-header tests behind each supported proxy (nginx, Caddy, ALB, Cloudflare); load test with held connections.
- **Verification status:** VERIFIED direct (E, T, TL); proxied: nginx only

## FM-005 - Two-person approval bypassed: a single admin can mint Sweeps Coins through unguarded sweeps settings
- **Final severity:** HIGH
- **Priority category:** 2 (financial loss / monetary manipulation)
- **Module:** back office / sweeps
- **Code references:** casino/platform.py:249 TWO_PERSON_SETTINGS = {blocked_states, redemption, packages, playthrough_x, referral, signup_bonus, vip}; :251-258 bo_set_sweeps_setting; casino/sweeps.py:116-171 (_validate: no upper bounds), :366-413 (claim: wheel/streak/tasks), amoe
- **Source finding IDs (merged):** EV-002 + TS-006
- **Description:** Settings `wheel`, `streak`, `tasks` and `amoe` (and the unbounded values of every setting even after approval) can be changed by one admin without a second person, and the validators only require non-negative integers. A daily wheel claim then credits arbitrary SC; the SC carries only the 1x play-through.
- **Evidence:** TECH LEAD re-execution (techlead/tl_probe.py): one admin sets wheel=[{gc:0,sc:10^9,w:1}] -> applied with no approval; a fresh player claims 1,000,000,000 SC (balance 1,000,000,200; ledger balanced). streak/amoe changes also applied without approval; playthrough_x correctly returned pending_approval. T: val::test_ev002_*, fin::test_two_person_keys_cover_all_money_settings.
- **Evaluator position:** HIGH
- **Tester position:** HIGH
- **Tech Lead decision:** ACCEPT HIGH. Wording agreed with both: the minted liability sits behind the 1x play-through and daily redemption caps (so not instantly cashable) - but see FM-002/FM-001 which make clearing the play-through profitable rather than costly.
- **Impact (business / financial / security / legal):** Insider or compromised-admin money creation; two-person control is advertised as covering money settings; audit trail records the setting change but not the value.
- **Remediation (documented only):** (documented only) Default-deny: every sweeps setting that can move value requires approval; hard caps on per-claim SC/GC; log old/new values in audit; alert on any issuance rate anomaly (FM-028).
- **Testing required:** Test enumerating every DEFAULTS key vs TWO_PERSON_SETTINGS; negative tests with extreme values.
- **Verification status:** VERIFIED (E, T, TL)

## FM-006 - Finance segregation-of-duties gap: sub-threshold credits unlimited in number; the same user can mint credit and approve the payout
- **Final severity:** HIGH
- **Priority category:** 2 (financial loss / monetary manipulation)
- **Module:** back office / platform
- **Code references:** casino/platform.py:179-192 (bo_credit threshold, MAX_ADMIN_CREDIT), :195-215; casino/api.py:515-518 (credit = finance), :535-541 (withdrawal review = finance)
- **Source finding IDs (merged):** EV-003 + TS-007
- **Description:** Credits at or below 1,000.00 (SC: same; GC: x100) need no second person and are unlimited in count (no per-staff/per-player/day cap). The finance role that credits can also approve withdrawals/redemptions. Staff credits carry the 1x wagering rule, which is the only brake.
- **Evidence:** T: val::test_ev003_*, fin::test_staff_credit_splitting_below_threshold_is_bounded (bounded only by wagering). Code reviewed by TL.
- **Evaluator position:** HIGH
- **Tester position:** HIGH
- **Tech Lead decision:** ACCEPT HIGH (production). Single insider (or XSS-hijacked finance session, FM-003) can feed an accomplice account at scale and approve its cash-out.
- **Impact (business / financial / security / legal):** Insider fraud/laundering; weak maker-checker; regulator expectation of SoD.
- **Remediation (documented only):** (documented only) Maker-checker on every value-creating action (by cumulative amount per window, not per call); separate roles for crediting and payout approval; per-staff daily credit caps; reason taxonomy; alerts.
- **Testing required:** Test matrix of role x action; split-credit simulations.
- **Verification status:** VERIFIED (E, T)

## FM-007 - AML hold control defeated: one approval clears ALL open cases; a rejection 'escalates' (closes) cases so they stop blocking; finance (not admin) can release AML-held cash
- **Final severity:** HIGH
- **Priority category:** 4 (legal / regulatory exposure)
- **Module:** payments / sweeps / compliance
- **Code references:** casino/payments.py:186-187 (review_withdrawal closes every open case: 'cleared' or 'escalated'), :156 (hold only while status=='open'); casino/compliance.py:193-197 close_case; casino/sweeps.py:509,:536-538; casino/api.py:539-540,:553-556
- **Source finding IDs (merged):** EV-011 + TS-009 (TS-040 aggravates)
- **Description:** review_withdrawal() iterates open_cases() and closes all with 'cleared' (approve) or 'escalated' (reject). open_cases() returns status='open' only, so an 'escalated' case no longer holds future withdrawals. Cash-path release needs only `finance`; sweeps release of a held redemption was moved to `admin` but still clears all cases.
- **Evidence:** Code verified by TL (payments.py:184-189). T: val::test_ev011_*, fin::test_withdrawal_release_clears_unrelated_aml_cases, fin::test_finance_role_can_release_aml_held_cash_withdrawal_*.
- **Evaluator position:** HIGH
- **Tester position:** EV-011 HIGH; TS-009 MED standalone (HIGH as part of EV-011)
- **Tech Lead decision:** ACCEPT HIGH (merge). An AML process in which rejecting a withdrawal removes the flag is a control failure, not a detail.
- **Impact (business / financial / security / legal):** AML/CTF exposure (failure to maintain holds/case lifecycle), regulator findings; legal sufficiency -> counsel.
- **Remediation (documented only):** (documented only) Case-level decisions with named case, reason, decider and role (admin/compliance only); distinct statuses (open/escalated/cleared) where 'escalated' still blocks; one approval = one case; persisted hold reason (FM-041).
- **Testing required:** Test: two cases, approve for one; reject with escalation then new withdrawal must stay held; role tests.
- **Verification status:** VERIFIED (E, T; code TL)

## FM-008 - Self-exclusion can be shortened or cancelled immediately by the excluded player
- **Final severity:** HIGH
- **Priority category:** 4 (legal / regulatory exposure)
- **Module:** compliance / API
- **Code references:** casino/compliance.py:158-165 self_exclude (unconditional overwrite); casino/api.py:435-437 (ExclusionIn days gt=0)
- **Source finding IDs (merged):** EV-004 + TS-011
- **Description:** POST /api/self-exclusion with any days value replaces the existing end date. Excluding 3650 days then 1 day moves the end date to tomorrow.
- **Evidence:** TECH LEAD run (tl_probe.py): until 2036-12-17 -> 2026-12-21 for the same player in two calls. T: fin::test_self_exclusion_cannot_be_shortened, fin::test_self_exclusion_api_shorten.
- **Evaluator position:** HIGH
- **Tester position:** HIGH
- **Tech Lead decision:** ACCEPT HIGH for production. (Mitigation noted: for the redemption path EV-031 means the exclusion also locks funds - see FM-037.)
- **Impact (business / financial / security / legal):** Responsible-gaming control is voidable at the moment of weakness; regulatory exposure in any regime with exclusion duties - counsel.
- **Remediation (documented only):** (documented only) Exclusions may only be extended; minimum period; cooling-off before reversal handled by operator/support with ID check; audit event.
- **Testing required:** Test: shorter/equal/longer requests; expiry behaviour.
- **Verification status:** VERIFIED (E, T, TL)

## FM-009 - Payouts can get stuck in 'paying' / pending with no recovery path (PSP failure or crash between steps)
- **Final severity:** HIGH
- **Priority category:** 3 (ledger / accounting integrity)
- **Module:** payments / sweeps
- **Code references:** casino/payments.py:117-132,:202-217 (_payout sets 'paying' before PSP; ledger posting after), :119-123 (deposit: pending row, ComplianceError only); casino/sweeps.py:539-541,:552-574; monitor.py 'stuck_payments' alert
- **Source finding IDs (merged):** EV-005 + TS-010 (+ EV-022 second half)
- **Description:** Status 'paying' is committed before the PSP call (correctly, to prevent re-pay) but there is no resolver: any non-ComplianceError exception or crash leaves the row in 'paying'/'pending', pending_withdrawal funds locked, the idempotency key returns the stale row, and no admin action re-queries the PSP or completes/reverses it.
- **Evidence:** Fault injection by E and T (val::test_ev005_sweeps_redemption_stuck_paying, fin::test_deposit_wallet_failure_after_psp_charge_is_recoverable, fin::test_withdrawal_psp_failure_leaves_funds_recoverable). TL code reading agrees. Strengths verified: ledger stays balanced; no double pay on retry; monitor raises 'stuck payments' warning after 10 min.
- **Evaluator position:** HIGH
- **Tester position:** HIGH
- **Tech Lead decision:** ACCEPT HIGH for production (money in limbo needs a defined state machine). Partial credit: monitor alert and conservative state design mean no money is lost or duplicated; the gap is resolution/reversal tooling and PSP status polling.
- **Impact (business / financial / security / legal):** Customer funds locked indefinitely; manual DB surgery; reconciliation noise; complaints.
- **Remediation (documented only):** (documented only) Explicit payment state machine with timeouts; PSP status query + webhook driven settlement; admin 'resolve stuck payment' action with maker-checker and compensating ledger entries; idempotent retry using PSP idempotency key.
- **Testing required:** Chaos tests at each step boundary against a PSP sandbox; kill -9 mid-payout.
- **Verification status:** VERIFIED by fault injection

## FM-010 - Production integrations absent: PSP, KYC, sanctions, geolocation are mocks; no RNG certification (READINESS GATE)
- **Final severity:** HIGH - READINESS GATE
- **Priority category:** 1 (critical security exposure)
- **Module:** platform wiring / payments / compliance
- **Code references:** casino/platform.py:83,:49-66 (startup_problems lets CASINO_ALLOW_MOCK_* start 'prod'); casino/payments.py:43-64 MockPSP; casino/compliance.py:42-43,:93-98 (KYC verified at registration by name/age rules; SANCTIONS_LIST 2 names); casino/api.py:95,:227-236,:359; run_trial.bat; index.html:852
- **Source finding IDs (merged):** EV-001 + TS-004 + TS-029 (mock sanctions bypass)
- **Description:** The platform is a self-described demo: KYC is auto-verified from self-declared data, sanctions screening is a 2-name list trivially bypassed (case/whitespace/variants), card 'tokens' are accepted for any tok_ value and nothing is charged, payouts go nowhere. 'prod' mode can be entered with explicit 'I accept mocks' flags (documented).
- **Evidence:** T: val::test_ev001_*, sec::test_prod_with_mock_acknowledgements_*, sec::test_sanctions_screen_bypass_variants. TL read all wiring; the UI banner discloses 'payments and identity checks are simulated'.
- **Evaluator position:** HIGH (orig. CRIT) - no objection to separate list
- **Tester position:** HIGH; wants separate 'readiness precondition' list
- **Tech Lead decision:** Resolve EV-001 dispute U1: severity HIGH (agreed) but PRESENTED AS A GATE, as the Tester proposed - the severity scale measures defects, and a documented mock is scope, not a defect; however production readiness is impossible while it stands. Therefore it is listed in the Executive Summary as non-negotiable gating item G-1 and does not count as a 'fixable defect' in remediation sequencing. TS-029 merged (LOW as mock; HIGH if a mock reaches prod = this item).
- **Impact (business / financial / security / legal):** Real-money use without KYC/sanctions/geo/PSP is unlawful and unsafe by construction; no PCI/AML posture.
- **Remediation (documented only):** (documented only) Vendor adapters behind existing interfaces (PSP with webhooks, KYC/ID verification + PEP/sanctions with ongoing screening, geolocation with VPN/proxy detection); disable 'allow_mock_*' in prod (hard fail); RNG lab certification.
- **Testing required:** Vendor sandbox integration tests; negative tests per adapter; certification evidence archive.
- **Verification status:** VERIFIED (E, T, TL)

## FM-011 - No refund / chargeback / auth-capture / webhook handling (READINESS GATE)
- **Final severity:** HIGH - READINESS GATE
- **Priority category:** 2 (financial loss / monetary manipulation)
- **Module:** payments / sweeps
- **Code references:** absence in casino/payments.py, casino/sweeps.py (grep for webhook/refund/chargeback returns nothing in casino/)
- **Source finding IDs (merged):** EV-007 + TS-034 (+ TS-004 part)
- **Description:** Card purchases credit coins immediately and finally; no way to reverse a purchase, no signed webhook receiver, no dispute workflow, no clawback of coins/prizes after chargeback.
- **Evidence:** Absence verified by grep by E, T and TL.
- **Evaluator position:** HIGH (prod) / MED (demo)
- **Tester position:** HIGH (prod) (TS-034 frozen INFO)
- **Tech Lead decision:** ACCEPT HIGH (production rating; TS-034 frozen INFO is superseded). Gate G-2.
- **Impact (business / financial / security / legal):** Chargeback losses on SC already redeemed (EV-010 loop); no authenticated, replay-safe payment confirmation (financial-audit Q13 = FAIL).
- **Remediation (documented only):** (documented only) Signed webhook endpoint (HMAC/mTLS, timestamp, event-id dedupe), refund/dispute/clawback ledger flows (reversal transactions), hold on redemption for recent card purchases.
- **Testing required:** PSP sandbox: replayed, out-of-order, forged webhooks; chargeback simulation.
- **Verification status:** VERIFIED (absence)

## FM-012 - Player location and US state are self-declared; geo = country header only (READINESS GATE)
- **Final severity:** HIGH - READINESS GATE
- **Priority category:** 4 (legal / regulatory exposure)
- **Module:** sweeps / API / platform
- **Code references:** casino/api.py:227-236 where(); casino/sweeps.py:177-188 check_state/_gate; casino/platform.py:101-122
- **Source finding IDs (merged):** EV-008 + TS-022
- **Description:** State is a free-text signup field checked against a blocklist; location per request is either the jurisdiction's own country (demo) or a proxy-set country header; no state-level or device geolocation, no re-check on state change.
- **Evidence:** T: val::test_ev008_*, sec::test_blocked_state_is_self_declared_only, sec::test_geo_header_mode_requires_header_and_blocks_foreign.
- **Evaluator position:** HIGH
- **Tester position:** HIGH (conceded R4; orig. MED)
- **Tech Lead decision:** ACCEPT HIGH; legal sufficiency of any location control is for counsel (US state sweepstakes restrictions assumed; jurisdictions fictional JUR-A/B in the config). Gate G-3.
- **Impact (business / financial / security / legal):** Offering play in prohibited states; regulatory/legal exposure.
- **Remediation (documented only):** (documented only) Geolocation vendor with state-level accuracy, per-session re-verification, block list sourced from counsel, state change workflow.
- **Testing required:** Vendor test matrix incl. VPN/proxy.
- **Verification status:** VERIFIED (E, T)

## FM-013 - Redemption payout has no destination/ownership binding; UI claims a 'verified payout account'
- **Final severity:** HIGH
- **Priority category:** 2 (financial loss / monetary manipulation)
- **Module:** payments / sweeps / UI
- **Code references:** casino/payments.py:55-56 (psp.payout(amount, currency, merchant_ref) - no payee); casino/sweeps.py:561; index.html:3442
- **Source finding IDs (merged):** EV-009
- **Description:** Prize and cash payouts are issued with only a merchant reference; no stored, verified payout instrument, name-matching, or change-of-account cooling-off. The UI text asserts a verified payout account.
- **Evidence:** E inspected PSP ledger rows; T code check; TL code reading.
- **Evaluator position:** HIGH
- **Tester position:** (no TS; payee gap noted in TS-004)
- **Tech Lead decision:** ACCEPT HIGH (production). Overlaps gate G-1/G-2 but is a distinct design omission (payee ownership/KYC binding, account-takeover control).
- **Impact (business / financial / security / legal):** Payout fraud/ATO, money-laundering via third-party accounts; misleading UI statement.
- **Remediation (documented only):** (documented only) Verified payout instrument per player, same-name rule, delay + notification on instrument change, step-up authentication on redeem.
- **Testing required:** Negative tests: payout to unverified/changed instrument.
- **Verification status:** VERIFIED (E; T code check; TL)

## FM-014 - Purchase -> 1x play -> cash-out loop with no automated AML/velocity/chargeback hold
- **Final severity:** HIGH
- **Priority category:** 2 (financial loss / monetary manipulation)
- **Module:** sweeps / coins / AML
- **Code references:** casino/sweeps.py:259-303 (purchase), :480-522 (redeem), :56 (playthrough_x=1); casino/coins.py:76-93; config/jurisdictions.json aml thresholds
- **Source finding IDs (merged):** EV-010 (related TS-014, TS-032)
- **Description:** Money in by card, minimal play at 97-99% RTP games (blackjack ~99%), SC redeemed to USD at 1:1 within hours. Only controls: manual_review redemption (default on), daily/weekly caps, large-purchase case at $2,000. No velocity rules, no card-fingerprint/chargeback hold, no purchase-to-redemption cooling period.
- **Evidence:** T: val::test_ev010_purchase_play_redeem_loop. TL arithmetic: see FM-042 for margins.
- **Evaluator position:** HIGH headline (prod) / MED current no-money trial
- **Tester position:** HIGH headline (conceded R4) / MED trial
- **Tech Lead decision:** ACCEPT HIGH. Resolution of the dual rating: ONE rating is recorded - HIGH, defined for the question asked (real money). The 'MEDIUM in the current no-money trial' remains as context in the Executive Summary, not as a second severity. Same rule applied to EV-007, EV-014, TS-003.
- **Impact (business / financial / security / legal):** Laundering channel (structuring through a sweepstakes wrapper), chargeback losses; regulatory expectations on transaction monitoring.
- **Remediation (documented only):** (documented only) Velocity/structuring rules on purchases, redemptions and play-to-purchase ratio; hold on redemption funded by recent card purchases; enhanced due diligence tiers; SAR workflow.
- **Testing required:** Scenario tests (structuring, mule accounts); rule tuning with synthetic data.
- **Verification status:** VERIFIED (E, T)

## FM-015 - Non-CAS payout approval: double PSP payout possible beyond a single process; deposit/redemption limit races
- **Final severity:** MEDIUM
- **Priority category:** 3 (ledger / accounting integrity)
- **Module:** payments / sweeps / API
- **Code references:** casino/payments.py:100-118,:182-217; casino/sweeps.py:495-507,:530-574; casino/api.py:177-203 (asyncio lock is the only serialization)
- **Source finding IDs (merged):** EV-014 + TS-012
- **Description:** review/approve does read-check-then-write on status without compare-and-set; protection is the process-wide lock (single worker). Two Platform instances on one DB produced 10-15/30 duplicate payouts at service level; HTTP-level 0/20 and 0/8 behind the lock.
- **Evidence:** T: val::test_ev014_*, fin::test_two_workers_*; results ev014_live.txt, race_loops.txt (E ran the HTTP half).
- **Evaluator position:** LOW as deployed / MED if scaled
- **Tester position:** LOW as deployed / MED if scaled (TS-012 MED cond.)
- **Tech Lead decision:** MODIFY to a single rating MEDIUM. The agents' dual rating is replaced because the code itself documents Aurora/multi-instance as the target, the lock is also the root of FM-004, and the failure mode is a duplicate money payout. Becomes HIGH the day the lock is relaxed without CAS.
- **Impact (business / financial / security / legal):** Duplicate cash-out; support/ops reliance on a single-process assumption.
- **Remediation (documented only):** (documented only) Conditional UPDATE ... WHERE status='approved' with rowcount check; PSP idempotency keys; row-level locking; remove dependence on the global lock.
- **Testing required:** Concurrent approve/reject and double-click tests across processes (not just threads).
- **Verification status:** VERIFIED (service-level); multi-process UNVERIFIED

## FM-016 - PSP reconciliation is circular, warning-only and misses duplicate payouts
- **Final severity:** MEDIUM
- **Priority category:** 3 (ledger / accounting integrity)
- **Module:** ETL recon / API
- **Code references:** etl/jobs/recon_psp_settlement.py:17-33 (dropDuplicates on psp_reference; severity='warning'); casino/api.py:593-612; casino/payments.py:67-85 (settlement CSV generated from the platform's own MockPSP ledger)
- **Source finding IDs (merged):** EV-006
- **Description:** Recon joins on merchant_ref; two PSP payouts with distinct psp_reference but same merchant_ref are not flagged as a duplicate; DQ rule is warning-level and manual. The 'PSP settlement file' is exported from the same SQLite DB, so the control cannot catch anything independent today.
- **Evidence:** E + T Spark reproduction (ev006_recon.py/.txt).
- **Evaluator position:** HIGH
- **Tester position:** (no TS)
- **Tech Lead decision:** DOWNGRADE to MEDIUM. The defect is real and the control logic is wrong, but it is a detective control for an event that today cannot occur independently (no real PSP; FM-015 precondition) and the ETL is batch-only. It must be fixed before go-live (included in remediation 'before production'), but HIGH overstates present risk relative to FM-009/FM-011.
- **Impact (business / financial / security / legal):** Undetected duplicate/missing PSP movements; financial close process.
- **Remediation (documented only):** (documented only) Match on psp_reference AND merchant_ref cardinality; fail the pipeline on breaks; ingest real PSP files; daily sign-off workflow.
- **Testing required:** Recon with duplicated/missing/amount-mismatch fixtures from a real settlement format.
- **Verification status:** VERIFIED (E, T)

## FM-017 - Ledger tamper-evidence is weaker than claimed: unkeyed recomputable hash chain, no DB-level immutability, transaction metadata outside the hash, tail truncation undetected
- **Final severity:** MEDIUM
- **Priority category:** 3 (ledger / accounting integrity)
- **Module:** wallet / staff / monitor
- **Code references:** casino/wallet.py:44-52 (postings table; no triggers), :158-170 (hash = sha256(prev|txn_id|account|amount|seq)), :239-255 verify_chain; casino/staff.py:134-151 (audit hash chain, unkeyed); casino/monitor.py:221-245
- **Source finding IDs (merged):** EV-015 + TS-017 (TL additions inline)
- **Description:** No application code UPDATEs/DELETEs postings (TL grep: none), but nothing in the DB prevents it; anyone with write access can edit a row and recompute the chain undetected (T test). TL addition: txn_type, ref_id, player_id, currency are NOT in the hash, so relabelling a transaction (e.g. admin_adjustment -> deposit) changes wagering-requirement results without breaking the chain; dropping the newest postings of an account (and its cached balance) leaves a valid chain. The audit_log chain has the same property. Round<->ledger reconciliation is absent.
- **Evidence:** T: fin::test_ledger_recomputed_chain_after_edit_is_detected, fin::test_postings_are_immutable_at_db_level; TL code review. Monitor does detect balance-cache drift and trial-balance != 0 (strength).
- **Evaluator position:** MED
- **Tester position:** MED
- **Tech Lead decision:** ACCEPT MEDIUM. Not HIGH: requires DB write access; strengths real (double-entry, balanced posts, atomic outbox, cache-drift alarm). Include metadata in the hash and anchor it externally.
- **Impact (business / financial / security / legal):** Forensic/regulatory evidentiary weight of the ledger; insider tampering.
- **Remediation (documented only):** (documented only) Append-only storage (DB triggers/permissions, WORM export), HMAC with a key held outside the DB, include all transaction fields, periodic external anchoring of chain head, round<->ledger reconciliation job.
- **Testing required:** Tamper tests (edit, delete, truncate, relabel) all must be detected.
- **Verification status:** VERIFIED (T; TL code)

## FM-018 - Idempotency weaknesses: payload not bound to key; no key on /api/play; global keys on staff credits
- **Final severity:** MEDIUM
- **Priority category:** 3 (ledger / accounting integrity)
- **Module:** payments / wallet / API
- **Code references:** casino/wallet.py:135-142 (replay returns original without comparing legs); casino/payments.py _by_key; casino/platform.py:140,:158-169; casino/api.py:368-372; casino/coins.py:118-122
- **Source finding IDs (merged):** EV-023 + TS-018
- **Description:** Replay with the same key but different amount/legs silently returns the first result (no 422 mismatch). /api/play has no client idempotency key (retry = new bet). Staff credit keys are global and optional.
- **Evidence:** T: val::test_ev023_play_no_idempotency_key, fin::test_idempotent_replay_with_different_legs_is_detected. TL code check.
- **Evaluator position:** MED
- **Tester position:** MED
- **Tech Lead decision:** ACCEPT MEDIUM. Strength: ledger transaction keys are UNIQUE and server-derived keys for game rounds are per-round UUIDs, so replays cannot double-post.
- **Impact (business / financial / security / legal):** Silent loss of a corrective credit, mistaken retries, ambiguous support cases.
- **Remediation (documented only):** (documented only) Store request fingerprint with key and reject mismatches (409/422); scope staff keys per operator; require keys on state-changing endpoints.
- **Testing required:** Replay/mismatch tests per endpoint.
- **Verification status:** VERIFIED

## FM-019 - Failed payment attempts are deleted; PSP-success/ledger-failure leaves 'pending' with no audit trail
- **Final severity:** MEDIUM
- **Priority category:** 3 (ledger / accounting integrity)
- **Module:** payments / sweeps
- **Code references:** casino/payments.py:119-123; casino/sweeps.py:279-283 (DELETE on decline)
- **Source finding IDs (merged):** EV-022 (crash half merged into FM-009)
- **Description:** Declined deposits/purchases are DELETED from payments/sweeps_purchases, so fraud analytics, velocity rules and audits lose the attempt (only an outbox event remains); a mid-flight failure leaves a pending row.
- **Evidence:** T: val::test_ev022_declined_attempts_deleted.
- **Evaluator position:** MED
- **Tester position:** (TS-010 for crash half)
- **Tech Lead decision:** ACCEPT MEDIUM (declines should be a recorded terminal state).
- **Impact (business / financial / security / legal):** Card-testing/fraud detection blind; incomplete audit trail (Q3/Q17).
- **Remediation (documented only):** (documented only) Persist attempts with status declined/failed and reason; never DELETE payment rows.
- **Testing required:** Decline then query tests.
- **Verification status:** VERIFIED

## FM-020 - No bank/clearing reconciliation; SC liability not recognised in the accounting model; no player-fund safeguarding model
- **Final severity:** MEDIUM
- **Priority category:** 3 (ledger / accounting integrity)
- **Module:** sweeps / wallet / accounting
- **Code references:** casino/sweeps.py:284-293,:561-568,:598; casino/wallet.py; casino/coins.py (house:sc_issuance goes negative by design)
- **Source finding IDs (merged):** EV-038
- **Description:** SC are issued from house:sc_issuance (negative) and redeemed to house:sc_redeemed; no balance-sheet view of outstanding redeemable SC as a liability vs cash held; no segregation/safeguarding concept.
- **Evidence:** Code reading (E, TL).
- **Evaluator position:** MED
- **Tester position:** (overlaps TS-039)
- **Tech Lead decision:** ACCEPT MEDIUM (counsel/accounting input for treatment).
- **Impact (business / financial / security / legal):** Cannot demonstrate solvency; regulatory/audit questions.
- **Remediation (documented only):** (documented only) Liability view (redeemable SC, pending redemptions), treasury reconciliation, safeguarding policy.
- **Testing required:** Finance sign-off on liability model.
- **Verification status:** CODE-READING

## FM-021 - gold.player_balances pivots only cash/pending_withdrawal - SC/GC liabilities invisible to reporting
- **Final severity:** MEDIUM
- **Priority category:** 3 (ledger / accounting integrity)
- **Module:** ETL
- **Code references:** etl/jobs/gold_player_balances.py:16
- **Source finding IDs (merged):** TS-039
- **Description:** Customer liability report ignores coin accounts (the only accounts used in sweeps mode).
- **Evidence:** T Spark probe etl_probe.py/.txt; E agreed.
- **Evaluator position:** MED
- **Tester position:** MED
- **Tech Lead decision:** ACCEPT MEDIUM.
- **Impact (business / financial / security / legal):** Misstated liabilities in regulatory/finance reporting.
- **Remediation (documented only):** (documented only) Include all player account kinds and currencies; reconcile to ledger by account.
- **Testing required:** ETL fixture with SC/GC.
- **Verification status:** VERIFIED (Spark)

## FM-022 - No max-win/bankroll controls; progressive jackpot pool not ledgered; house account can go negative
- **Final severity:** MEDIUM
- **Priority category:** 2 (financial loss / monetary manipulation)
- **Module:** games / slots / tables
- **Code references:** casino/games.py:566-596 (_JackpotCtx), casino/slots.py:248-263 (Grand = pool*min(1, stake/10), seed 5,000.00 from nothing), casino/table_games.py:343-388
- **Source finding IDs (merged):** EV-020 + TS-035
- **Description:** Pools are bookkeeping numbers in a side table, funded by 1% of stake that is booked to revenue; payout comes from house revenue with no cap or reserve. Max theoretical wins computed up to ~2.5B units (E unit error corrected in debate).
- **Evidence:** T: val::test_ev020_no_max_win_gem_mines; E computation.
- **Evaluator position:** MED
- **Tester position:** MED (TS-035 frozen INFO)
- **Tech Lead decision:** ACCEPT MEDIUM (TS-035 frozen INFO superseded).
- **Impact (business / financial / security / legal):** Unfunded liabilities; tail risk on SC jackpots (5,000 SC seed = $5,000 redeemable).
- **Remediation (documented only):** (documented only) Ledger the pool as a liability account; per-round and per-player max win; reserve rules.
- **Testing required:** Max-win and pool-conservation tests.
- **Verification status:** VERIFIED (computation)

## FM-023 - RNG server seed stored in plaintext in the database; single global seed predicts all outcomes to anyone who can read the DB
- **Final severity:** MEDIUM
- **Priority category:** 5 (game integrity)
- **Module:** games
- **Code references:** casino/games.py:66-71, 258-271 (server_seeds.seed plaintext; one active seed)
- **Source finding IDs (merged):** EV-019
- **Description:** Anyone with DB read access (backup, DBA, SQL injection, replica) can predict every future round until rotation.
- **Evidence:** T: val::test_ev019_seed_plaintext_predicts_outcome.
- **Evaluator position:** MED
- **Tester position:** MED
- **Tech Lead decision:** ACCEPT MEDIUM; distinct from FM-001 (that one needs no secret).
- **Impact (business / financial / security / legal):** Insider/backup exposure -> outcome prediction.
- **Remediation (documented only):** (documented only) Seed in HSM/KMS or per-session derived keys; commit-reveal per epoch; restricted DB roles.
- **Testing required:** Secrets/permissions review.
- **Verification status:** VERIFIED

## FM-024 - Operator-adjustable, undisclosed RTP combined with a 'Provably fair' banner; no certification
- **Final severity:** MEDIUM
- **Priority category:** 5 (game integrity)
- **Module:** games / API / UI
- **Code references:** casino/games.py:126-128,:228-229,:306-338; casino/api.py:290 (shooter_rtp hidden); index.html:1537
- **Source finding IDs (merged):** EV-012
- **Description:** Staff may set RTP 75-96% per game at runtime (two-person approved, audited) while players are told games are provably fair; the applied factor is only shown in the post-round outcome JSON. (Provable-fairness itself is undermined by FM-001.)
- **Evidence:** T: val::test_ev012_rtp_adjustable_hidden.
- **Evaluator position:** MED (orig. HIGH)
- **Tester position:** MED
- **Tech Lead decision:** ACCEPT MEDIUM; legal element (disclosure of RTP, 'fair' marketing) flagged for counsel.
- **Impact (business / financial / security / legal):** Consumer-protection/advertising and gaming-regulator exposure.
- **Remediation (documented only):** (documented only) Publish RTP per game and settings history; remove or restrict live RTP edits to certified values.
- **Testing required:** Disclosure review.
- **Verification status:** CODE-READING + EXEC-T

## FM-025 - Small-stake rounding: effective RTP below stated; a 'win' can pay 0; no minimum stake
- **Final severity:** MEDIUM
- **Priority category:** 5 (game integrity)
- **Module:** games / UI
- **Code references:** casino/games.py:122-123,:143-149 (floor); casino/api.py:131-136; index.html:926
- **Source finding IDs (merged):** EV-017 + TS-024
- **Description:** Flooring on tiny stakes shifts RTP down (and win flag true with payout 0 in some cases).
- **Evidence:** T: val::test_ev017_*, game::test_dice_floor_loss_for_small_stakes.
- **Evaluator position:** MED
- **Tester position:** MED (conceded R4; orig. LOW)
- **Tech Lead decision:** ACCEPT MEDIUM (stated RTP is a published claim).
- **Impact (business / financial / security / legal):** Misstated returns; complaints.
- **Remediation (documented only):** (documented only) Minimum stake or exact fractional settlement; win flag = payout>stake.
- **Testing required:** Boundary tests.
- **Verification status:** VERIFIED

## FM-026 - Open multi-step rounds never expire; they block seed rotation and hold player funds
- **Final severity:** MEDIUM
- **Priority category:** 5 (game integrity)
- **Module:** games
- **Code references:** casino/games.py:55-64,:273-286,:492-511
- **Source finding IDs (merged):** EV-018 + TS-015
- **Description:** An abandoned blackjack/mines round stays open forever; rotate_seed refuses while any round is open (so one idle round can prevent seed reveal), and the stake stays held.
- **Evidence:** T: val::test_ev018_*, game::test_abandoned_open_round_cannot_block_seed_rotation, game::test_open_round_funds_have_expiry_or_staff_void.
- **Evaluator position:** MED
- **Tester position:** MED
- **Tech Lead decision:** ACCEPT MEDIUM (a player can veto fairness disclosure; combined with FM-001 seed-rotation remedy is blocked).
- **Impact (business / financial / security / legal):** Fairness verification blocked; funds stuck.
- **Remediation (documented only):** (documented only) Round timeout with auto-settlement rule; staff void with maker-checker.
- **Testing required:** Timeout tests.
- **Verification status:** VERIFIED

## FM-027 - Test suite coexists with critical defects: accepts 117% RTP, no concurrency / cross-account RNG tests
- **Final severity:** MEDIUM
- **Priority category:** 9 (architecture / maintainability)
- **Module:** tests
- **Code references:** tests/test_video_slots.py:241,:47; tests/test_more_games.py:18,:166
- **Source finding IDs (merged):** EV-035 + TS-033
- **Description:** The 164 passing tests (TL re-ran: 164 passed) include band checks of 0.7-1.3, so FM-001/002/004/005/009 shipped under a green suite.
- **Evidence:** pytest_nospark.txt; TL run: 164 passed in ~109 s.
- **Evaluator position:** MED (orig. LOW)
- **Tester position:** MED (TS-033 frozen INFO)
- **Tech Lead decision:** ACCEPT MEDIUM.
- **Impact (business / financial / security / legal):** False assurance; regression risk.
- **Remediation (documented only):** (documented only) Exact-RTP gates, property-based ledger invariants, concurrency and cross-account tests, security tests in CI.
- **Testing required:** Mutation testing of the above.
- **Verification status:** VERIFIED

## FM-028 - Monitoring blind spots: RTP monitor covers 6 of ~73 games; no house-negative, issuance-velocity or round<->ledger alerts
- **Final severity:** MEDIUM
- **Priority category:** 7 (operational reliability)
- **Module:** monitor
- **Code references:** casino/monitor.py:25 (EXPECTED_RTP: dice, coin, wheel, fruit-slots, crash, roulette) + shooters, :221-245,:258
- **Source finding IDs (merged):** TS-021 (related EV-037 correction, TS-002)
- **Description:** The monitor would not have flagged FM-002; also no alert on negative house revenue, abnormal SC issuance or payout velocity, nor a reconciliation of game_rounds to ledger bet/win.
- **Evidence:** Code reading (TL confirmed 6-entry dict; shooters use stored RTP).
- **Evaluator position:** LOW-MED (R3 table)
- **Tester position:** MED (R4)
- **Tech Lead decision:** UNRESOLVED -> MEDIUM (side with Tester). The concrete counter-example (FM-002 undetected, plus FM-005 mint) is evidence of impact, not just theory.
- **Impact (business / financial / security / legal):** Late detection of any money-affecting defect.
- **Remediation (documented only):** (documented only) Generate expected RTP from game definitions, add anomaly alerts on issuance, house P&L, per-player win rates, ledger<->round recon.
- **Testing required:** Alert drills with seeded anomalies.
- **Verification status:** CODE-READING

## FM-029 - ETL: circular cross-checks, unauthenticated event files, SC mixed with USD in regulatory totals
- **Final severity:** MEDIUM
- **Priority category:** 3 (ledger / accounting integrity)
- **Module:** ETL
- **Code references:** etl/jobs/gold_ggr.py:34-39; gold_regulatory_report.py:30-34; gold_player_balances.py; etl/common.py; bronze_ingest.py; casino/compliance.py:83-89
- **Source finding IDs (merged):** EV-029 + TS-023
- **Description:** GGR is cross-checked against the same event stream that created it; landing files have no signature/lineage; regulatory totals add SC and USD (and exclude only GC).
- **Evidence:** pytest_e2e.txt (ETL e2e only), code reading.
- **Evaluator position:** MED
- **Tester position:** MED
- **Tech Lead decision:** ACCEPT MEDIUM (reporting integrity; regulatory formats are placeholders).
- **Impact (business / financial / security / legal):** Wrong regulator/tax reports; unreliable lineage.
- **Remediation (documented only):** (documented only) Source-of-truth reconciliation to the ledger DB, signed/immutable landing zone, per-currency reporting.
- **Testing required:** Regulatory report golden-file tests.
- **Verification status:** CODE-READING

## FM-030 - AML ETL feature wager_to_deposit_ratio sums stakes across all currencies including GC
- **Final severity:** MEDIUM
- **Priority category:** 4 (legal / regulatory exposure)
- **Module:** ETL
- **Code references:** etl/jobs/gold_aml_features.py:47
- **Source finding IDs (merged):** TS-038
- **Description:** In sweeps mode stakes are mostly GC (millions) vs USD deposits, so the ratio is meaningless: the only automated AML feature produces noise (alert flood or, if thresholds are raised, silence).
- **Evidence:** T Spark probe etl_probe.py/.txt.
- **Evaluator position:** LOW-MED
- **Tester position:** LOW-MED
- **Tech Lead decision:** UPGRADE to MEDIUM (AML monitoring non-functional for the primary sweeps model).
- **Impact (business / financial / security / legal):** AML monitoring ineffective.
- **Remediation (documented only):** (documented only) Per-currency, per-coin features; SC-based velocity; typology rules.
- **Testing required:** Feature unit tests with mixed currencies.
- **Verification status:** VERIFIED (Spark)

## FM-031 - In-memory rate limits; leftmost X-Forwarded-For trusted; username-keyed lockout enables targeted DoS; shared limiter state behind a proxy
- **Final severity:** MEDIUM
- **Priority category:** 1 (critical security exposure)
- **Module:** security / API
- **Code references:** casino/security.py:18-71; casino/api.py:180-185 (client_ip uses split(',')[0]), :298-331,:440-450; casino/platform.py:95-99
- **Source finding IDs (merged):** EV-024 + TS-019 (TL refinement)
- **Description:** Counters reset on restart and are per-process; with trust_proxy=1 the FIRST XFF element (client-supplied when a proxy appends) is used so limits are spoofable; with trust_proxy=0 behind a proxy every client shares one address key (30 failures/15 min lock everyone, 20 signups/hour global). An attacker can lock a victim's username (5 failures/15 min) and staff usernames.
- **Evidence:** T: val::test_ev024_xff_spoof_evades_signup_ip_limit, sec::test_login_lockout_dos_victim_cannot_login, sec::test_staff_lockout_dos. TL code reading.
- **Evaluator position:** MED
- **Tester position:** MED; TS-019 MED-LOW
- **Tech Lead decision:** ACCEPT MEDIUM; TS-019 merged (rate MEDIUM not LOW because staff lockout is covered). Real proxy header handling UNVERIFIED.
- **Impact (business / financial / security / legal):** Brute-force/credential stuffing, account lockout DoS, bonus farming (FM-036).
- **Remediation (documented only):** (documented only) Use rightmost-trusted-hop XFF parsing, shared store (Redis), progressive delays + CAPTCHA rather than hard username lockout, device/IP reputation.
- **Testing required:** Proxy integration tests.
- **Verification status:** VERIFIED (E, T) / proxy UNVERIFIED

## FM-032 - Authentication weaknesses: no MFA, 8-char password minimum, PBKDF2-200k, long sessions, username enumeration (signup, timing)
- **Final severity:** MEDIUM
- **Priority category:** 1 (critical security exposure)
- **Module:** auth / API
- **Code references:** casino/auth.py:29,:48-56; casino/api.py:303-305; casino/staff.py:297 (staff 600k, 12 chars); index.html:1267,:1350
- **Source finding IDs (merged):** EV-025 + TS-020 + TS-026
- **Description:** Player accounts have weak credential policy, 12 h tokens, no MFA/step-up on money actions; signup reveals existing usernames; login timing differs for unknown users. Staff accounts have no MFA either.
- **Evidence:** T: sec::test_username_enumeration_via_signup, sec::test_login_timing_does_not_reveal_username, sec::test_password_hash_params, sec::test_password_policy.
- **Evaluator position:** MED
- **Tester position:** TS-020 MED; TS-026 LOW (within EV-025)
- **Tech Lead decision:** ACCEPT MEDIUM (staff MFA absence is the highest-impact part).
- **Impact (business / financial / security / legal):** Account takeover leading to redemption fraud.
- **Remediation (documented only):** (documented only) MFA for staff and for withdrawal/redemption; Argon2id/scrypt; breached-password check; shorter sessions.
- **Testing required:** AuthN test plan; password policy tests.
- **Verification status:** VERIFIED

## FM-033 - Viewer role can read PII (name, DOB, full ledger); PII stored in plaintext
- **Final severity:** MEDIUM
- **Priority category:** 6 (user account & data protection)
- **Module:** platform / API / compliance
- **Code references:** casino/platform.py:276-296 player_profile; casino/api.py:504-507 (viewer)
- **Source finding IDs (merged):** EV-026 + TS-030
- **Description:** Lowest staff role sees DOB, names, ledger, rounds; no field-level protection, no access logging.
- **Evidence:** T: val::test_ev026_viewer_reads_pii (reproduced).
- **Evaluator position:** MED
- **Tester position:** MED (conceded R4; orig. LOW)
- **Tech Lead decision:** ACCEPT MEDIUM (reproduced; TS-030 'code reading only' note in the clerk list is outdated).
- **Impact (business / financial / security / legal):** Data-protection exposure (privacy law applicability = counsel).
- **Remediation (documented only):** (documented only) Least-privilege views, masking, access logging, encryption at rest.
- **Testing required:** RBAC matrix tests.
- **Verification status:** VERIFIED

## FM-034 - Insecure defaults and destructive tooling: CASINO_ENV defaults to dev; make demo/reset.bat wipe the default data folder
- **Final severity:** MEDIUM
- **Priority category:** 7 (operational reliability)
- **Module:** platform / tooling
- **Code references:** casino/platform.py:27,:42,:49-66; casino/api.py:174,:276; Makefile (demo: rm -rf $(DATA)); reset.bat; run.bat
- **Source finding IDs (merged):** EV-027 + TS-005
- **Description:** Dev default disables all start-up safety checks, enables /docs and openapi; mock providers are default; destructive targets use the same default data directory as the runtime.
- **Evidence:** T: val::test_ev027_make_demo_wipes_default_data_dir, sec::test_default_config_is_fail_closed.
- **Evaluator position:** MED
- **Tester position:** MED (TS-005 orig. HIGH)
- **Tech Lead decision:** ACCEPT MEDIUM.
- **Impact (business / financial / security / legal):** Accidental data loss or insecure deployment.
- **Remediation (documented only):** (documented only) Fail closed (prod default), separate demo data dir, confirmations, remove destructive targets from production images.
- **Testing required:** Config tests.
- **Verification status:** VERIFIED

## FM-035 - Deployment/DR/migrations/supply chain: SQLite single writer, unpinned dependencies, no CI, no lockfile, ad-hoc ALTER migrations
- **Final severity:** MEDIUM
- **Priority category:** 9 (architecture / maintainability)
- **Module:** infra
- **Code references:** requirements.txt; README/GUIDE; casino/games.py _migrate; compliance.py ALTER
- **Source finding IDs (merged):** EV-028
- **Description:** No pinned versions/hashes, no backup/restore procedure, no migration framework, no SBOM/vulnerability scanning, SQLite as primary store.
- **Evidence:** T: val::test_ev028_unpinned_deps.
- **Evaluator position:** MED
- **Tester position:** MED
- **Tech Lead decision:** ACCEPT MEDIUM.
- **Impact (business / financial / security / legal):** Operational/DR risk; reproducibility.
- **Remediation (documented only):** (documented only) Managed RDBMS, versioned migrations, pinned lockfile, CI with SAST/SCA, tested backup/restore.
- **Testing required:** DR drill.
- **Verification status:** CODE-READING + EXEC-T

## FM-036 - Bonus farming / multi-accounting: no identity uniqueness, mock KYC
- **Final severity:** MEDIUM
- **Priority category:** 2 (financial loss / monetary manipulation)
- **Module:** platform / sweeps / coins
- **Code references:** casino/platform.py:101-122; casino/sweeps.py:190-211; casino/coins.py:124-144
- **Source finding IDs (merged):** EV-030 + TS-013
- **Description:** Unlimited accounts per person; each yields about $1.35 net expected from the locked signup bonus (T measurement bonus_farm.py); staff cannot detect duplicates.
- **Evidence:** T: fin::test_locked_bonus_winnings_redeemable_without_any_purchase…, sec::test_signup_rate_limit_and_multi_account_same_identity; results bonus_farm.txt.
- **Evaluator position:** MED
- **Tester position:** MED
- **Tech Lead decision:** ACCEPT MEDIUM, with a TL warning: the same weakness multiplies FM-001/FM-002 (scout accounts and parallel redemption caps), so its practical importance is higher than the $1.35 suggests - priority ordering reflects that.
- **Impact (business / financial / security / legal):** Promo abuse; amplifies exploits.
- **Remediation (documented only):** (documented only) Real KYC identity uniqueness, device fingerprinting, referral/bonus abuse rules.
- **Testing required:** Duplicate identity tests with vendor.
- **Verification status:** VERIFIED

## FM-037 - Self-excluded / suspended / region-blocked players cannot redeem their own Sweeps Coins (cash path allows withdrawal)
- **Final severity:** MEDIUM
- **Priority category:** 4 (legal / regulatory exposure)
- **Module:** sweeps / compliance
- **Code references:** casino/sweeps.py:480-490 (redeem -> assert_can_play); casino/compliance.py:112-121
- **Source finding IDs (merged):** EV-031
- **Description:** redeem() and purchase() both call assert_can_play (self-exclusion, suspension, state gate, geo) whereas cash withdrawal only checks KYC/geo. Funds can be stranded with no refund/closure workflow.
- **Evidence:** T: val::test_ev031_selfexcluded_cannot_redeem_cash_can_withdraw.
- **Evaluator position:** MED
- **Tester position:** LOW-MED
- **Tech Lead decision:** UNRESOLVED -> MEDIUM (Evaluator). A self-excluded player can currently cancel the exclusion (FM-008) so the strand is escapable for them, but suspended/blocked-state players have NO route and operators have no 'close and refund' tool. Whether restricted players must be paid out is a legal policy question - counsel.
- **Impact (business / financial / security / legal):** Consumer-protection/complaints; funds held without process.
- **Remediation (documented only):** (documented only) Define restricted-player payout policy; account-closure refund workflow with maker-checker.
- **Testing required:** Policy decision then tests.
- **Verification status:** VERIFIED (E, T) + COUNSEL

## FM-038 - Thin responsible-gaming tooling (limits, reality checks, loss limits, cool-offs)
- **Final severity:** MEDIUM
- **Priority category:** 4 (legal / regulatory exposure)
- **Module:** compliance / ETL
- **Code references:** etl/jobs/gold_rg_features.py; casino/compliance.py
- **Source finding IDs (merged):** EV-032
- **Description:** Only deposit limits and self-exclusion; no loss/time limits, reality checks, cool-off, or play-pattern intervention beyond batch features.
- **Evidence:** Code reading.
- **Evaluator position:** MED
- **Tester position:** (no TS)
- **Tech Lead decision:** ACCEPT MEDIUM; adequacy is a regulatory question for counsel.
- **Impact (business / financial / security / legal):** RG obligations; reputational risk.
- **Remediation (documented only):** (documented only) Loss/time/session limits, reality checks, cool-off, intervention workflows.
- **Testing required:** RG scenario tests.
- **Verification status:** CODE-READING

## FM-039 - AMOE (free-entry) lacks evidence and independent control
- **Final severity:** MEDIUM
- **Priority category:** 4 (legal / regulatory exposure)
- **Module:** sweeps / API
- **Code references:** casino/sweeps.py:433-477; casino/api.py:543-551
- **Source finding IDs (merged):** EV-036
- **Description:** Mail-in requests are approved by finance staff with a free-text note; no mail log, image/ID of the entry, or second-person review; AMOE parity with purchase path is a legal condition of the sweepstakes model.
- **Evidence:** Code reading (E, TL).
- **Evaluator position:** MED (counsel significance)
- **Tester position:** (no TS)
- **Tech Lead decision:** ACCEPT MEDIUM; legal significance -> counsel.
- **Impact (business / financial / security / legal):** Sweepstakes legal structure exposure.
- **Remediation (documented only):** (documented only) Evidence retention, maker-checker, SLA/parity monitoring.
- **Testing required:** Process audit.
- **Verification status:** CODE-READING + COUNSEL

## FM-040 - Approving a held withdrawal/redemption does not re-check suspension
- **Final severity:** MEDIUM
- **Priority category:** 4 (legal / regulatory exposure)
- **Module:** payments / sweeps
- **Code references:** casino/payments.py:182-217; casino/sweeps.py:530-574
- **Source finding IDs (merged):** TS-008
- **Description:** A player suspended after the hold was placed can still be paid on approval.
- **Evidence:** T: fin::test_withdrawal_approval_rechecks_suspension, fin::test_sweeps_redemption_approval_rechecks_suspension; E code reading; TL code reading.
- **Evaluator position:** MED (E agrees)
- **Tester position:** MED (orig. HIGH)
- **Tech Lead decision:** ACCEPT MEDIUM.
- **Impact (business / financial / security / legal):** Paying suspended/sanctioned players.
- **Remediation (documented only):** (documented only) Re-run eligibility gates (KYC, suspension, sanctions, geo) on approval.
- **Testing required:** Test above.
- **Verification status:** VERIFIED (T)

## FM-041 - Withdrawal hold reason not persisted; reviewer queue omits suspension/AML status
- **Final severity:** MEDIUM
- **Priority category:** 4 (legal / regulatory exposure)
- **Module:** payments / back office
- **Code references:** casino/payments.py:153-165,:220-228; casino/web/backoffice.html:170-176,:192-193
- **Source finding IDs (merged):** TS-040
- **Description:** payments table has no hold_reason column (sweeps has); reviewers see amount and age only, so FM-007/FM-040 decisions are made blind.
- **Evidence:** E checked schema/UI.
- **Evaluator position:** MED
- **Tester position:** MED
- **Tech Lead decision:** ACCEPT MEDIUM.
- **Impact (business / financial / security / legal):** Weak AML/RG decision audit.
- **Remediation (documented only):** (documented only) Persist reason; display case, KYC, suspension, history in the queue.
- **Testing required:** UI/data tests.
- **Verification status:** CODE-READING + schema

## FM-042 - Package economics: SC per dollar >1 on large packages (p4999: 51 SC/$49.99; p9999: 105 SC/$99.99) gives a structurally negative house margin at normal RTP
- **Final severity:** MEDIUM
- **Priority category:** 2 (financial loss / monetary manipulation)
- **Module:** sweeps / pricing
- **Code references:** casino/sweeps.py:43-71 DEFAULTS['packages'], redemption 1 SC = $1
- **Source finding IDs (merged):** TL-004 (new; T's TS-014 test records the ratio but classifies it as a legal item only)
- **Description:** Redeemable value exceeds price on p4999 (1.020) and p9999 (1.050). With a 1x play-through, expected redeemable proceeds are about SC x RTP: p9999 breaks even for the HOUSE only if RTP < 95.2%; at 96% (many slots) or 99% (blackjack) the player expects a profit before the GC 'free' value, fees or chargebacks. p4999 break-even RTP is 98.0%.
- **Evidence:** TL arithmetic from DEFAULTS; no execution needed (deterministic). Combined with FM-002 the expected margin is far worse.
- **Evaluator position:** UNRATED (EV-013 counsel)
- **Tester position:** UNRATED (TS-014 counsel)
- **Tech Lead decision:** NEW MEDIUM (financial design), independent of the counsel question about SC bundling.
- **Impact (business / financial / security / legal):** Negative gross margin on top packages; arbitrage by high-RTP play; amplifies FM-014.
- **Remediation (documented only):** (documented only) Price/SC below break-even for target RTP set, cap SC per package, cap redemption versus purchase value.
- **Testing required:** Margin simulation per package x game portfolio.
- **Verification status:** VERIFIED (arithmetic)

## FM-043 - No player password change, reset, recovery, or session revocation
- **Final severity:** MEDIUM
- **Priority category:** 6 (user account & data protection)
- **Module:** auth / API
- **Code references:** casino/api.py route list (no change/reset/recovery/logout-all endpoints); casino/auth.py
- **Source finding IDs (merged):** TL-002 (new)
- **Description:** Players cannot change a compromised password, no recovery path (no email/phone), sessions are not revoked on credential change, suspension does not terminate sessions; staff reset is CLI-only.
- **Evidence:** TL route review; confirmed absence.
- **Evaluator position:** Not found.
- **Tester position:** Not found.
- **Tech Lead decision:** NEW MEDIUM.
- **Impact (business / financial / security / legal):** Account takeover cannot be remediated by the player; support dependency.
- **Remediation (documented only):** (documented only) Verified-contact recovery, password change with session revocation, device/session list, step-up auth.
- **Testing required:** Account lifecycle tests.
- **Verification status:** VERIFIED (absence)

## FM-044 - Sweepstakes structure items: SC ~ price, AMOE, age floor, state list, rules text (COUNSEL)
- **Final severity:** UNRATED - COUNSEL
- **Priority category:** 4 (legal / regulatory exposure)
- **Module:** sweeps / UI
- **Code references:** casino/sweeps.py:43-71,:23-27,:47-54; index.html:3457
- **Source finding IDs (merged):** EV-013 + TS-014
- **Description:** Whether bundling free SC with a purchase, the AMOE design, 18+ age floor, the state list and rules satisfy sweepstakes/gaming law is a legal question.
- **Evidence:** T: fin::test_purchase_package_sc_per_dollar_ratio…
- **Evaluator position:** UNRATED-COUNSEL (orig. HIGH)
- **Tester position:** UNRATED-COUNSEL (orig. MED)
- **Tech Lead decision:** ACCEPT: no technical severity. Jurisdiction assumption: US state-by-state sweepstakes/gambling/consumer law (the config uses fictional JUR-A/B and 'US-SWEEPS'). The ratio's financial side is FM-042.
- **Impact (business / financial / security / legal):** Potentially existential; cannot be assessed by engineering.
- **Remediation (documented only):** (documented only) Obtain written advice from qualified gaming counsel per state before launch.
- **Testing required:** Counsel sign-off.
- **Verification status:** COUNSEL

## FM-045 - Wallet.post has no currency validation; trial balance sums currencies
- **Final severity:** LOW
- **Priority category:** 3 (ledger / accounting integrity)
- **Module:** wallet
- **Code references:** casino/wallet.py:170-225,:256-258; casino/monitor.py:213
- **Source finding IDs (merged):** EV-016
- **Description:** Legs of different currencies can be posted in one transaction (accounts have currency but post() does not check it); trial_balance sums all.
- **Evidence:** T: val::test_ev016_currency_not_validated, fin::test_currency_mismatch_between_legs_is_rejected. The clerk's cross-ref to TS-018 is a mis-reference.
- **Evaluator position:** LOW (orig. MED)
- **Tester position:** LOW
- **Tech Lead decision:** ACCEPT LOW (all current callers build legs correctly; latent).
- **Impact (business / financial / security / legal):** Latent ledger corruption by future code.
- **Remediation (documented only):** (documented only) Validate leg currency == account currency; per-currency trial balance.
- **Testing required:** Invariant tests.
- **Verification status:** VERIFIED

## FM-046 - Compliance side effects and events published outside the money transaction; register() publishes before enrollment
- **Final severity:** LOW
- **Priority category:** 3 (ledger / accounting integrity)
- **Module:** payments / compliance / platform
- **Code references:** casino/payments.py:134-136; casino/sweeps.py:300-301; casino/compliance.py:75-90,:142-146,:161-164,:183-186; casino/platform.py:118-121
- **Source finding IDs (merged):** EV-021 + TS-041
- **Description:** AML case opening, self-exclusion events etc. use bus.publish directly; failure after commit loses the case/event; registration events precede enrollment.
- **Evidence:** Code reading.
- **Evaluator position:** LOW (orig. MED)
- **Tester position:** LOW (T validation LOW-MED)
- **Tech Lead decision:** ACCEPT LOW; ledger itself uses a transactional outbox (strength).
- **Impact (business / financial / security / legal):** Lost compliance signals in failure windows.
- **Remediation (documented only):** (documented only) Route all compliance events through the outbox in the same transaction.
- **Testing required:** Fault-injection tests.
- **Verification status:** CODE-READING

## FM-047 - Player name rendered unescaped (self-XSS); no CSP; session token in localStorage
- **Final severity:** LOW
- **Priority category:** 6 (user account & data protection)
- **Module:** UI / API
- **Code references:** casino/web/index.html:1423,:1267,:1350; casino/api.py:187-210
- **Source finding IDs (merged):** EV-033 + TS-027
- **Description:** userPill uses innerHTML with the player's own name; no CSP; token in localStorage.
- **Evidence:** T: sec::test_stored_xss_in_player_name…, sec::test_security_headers_csp_present.
- **Evaluator position:** LOW
- **Tester position:** LOW
- **Tech Lead decision:** MODIFY wording: LOW only for the player-side self-XSS; the staff-side variant is FM-003 (HIGH). No CSP is a contributing factor to both.
- **Impact (business / financial / security / legal):** Token theft on self-XSS only.
- **Remediation (documented only):** (documented only) Escape/DOM APIs, CSP, cookie-based session.
- **Testing required:** DAST.
- **Verification status:** VERIFIED

## FM-048 - Unhandled 500s on malformed inputs (level:abc; 2^70 deposit-limit)
- **Final severity:** LOW
- **Priority category:** 7 (operational reliability)
- **Module:** sweeps / API
- **Code references:** casino/sweeps.py:397; api.py LimitIn (no le)
- **Source finding IDs (merged):** EV-034 + TS-025
- **Description:** Non-integer claim kind or oversized integer yields 500 instead of 4xx.
- **Evidence:** T: sec::test_claim_malformed_kind_no_500, game::test_money_fields_overflow_give_4xx_not_5xx, game::test_play_endpoint_fuzz_has_no_500.
- **Evaluator position:** LOW
- **Tester position:** LOW
- **Tech Lead decision:** ACCEPT LOW (no state corruption observed).
- **Impact (business / financial / security / legal):** Noise; minor DoS.
- **Remediation (documented only):** (documented only) Bounds on all numeric inputs; global exception handler.
- **Testing required:** Fuzz tests.
- **Verification status:** VERIFIED

## FM-049 - PCI-scope claim (SAQ-A) vs mock checkout collecting PAN/expiry/CVC in the operator's DOM
- **Final severity:** LOW
- **Priority category:** 4 (legal / regulatory exposure)
- **Module:** payments docs / UI
- **Code references:** casino/payments.py:3-5; index.html:3340-3375
- **Source finding IDs (merged):** EV-039
- **Description:** Docstring says card data never reaches the platform (SAQ-A), while the shipped (test) checkout renders card fields in the operator's page; the code comments say it will be replaced by hosted fields.
- **Evidence:** Code reading (R3/R4, TL).
- **Evaluator position:** LOW-MED
- **Tester position:** LOW
- **Tech Lead decision:** UNRESOLVED -> LOW (Tester). It is a mock-stage artefact whose resolution is already required by gate G-1/G-2; severity LOW now; must be closed with a hosted-fields integration, and the FM-003/FM-047 XSS items make DOM-hosted PAN fields unacceptable in production.
- **Impact (business / financial / security / legal):** PCI scope misstatement.
- **Remediation (documented only):** (documented only) PSP-hosted fields/iframes; correct documentation.
- **Testing required:** Scope validation with QSA.
- **Verification status:** CODE-READING

## FM-050 - create_staff --reset re-activates disabled staff, audits as 'system', no second person; reports success for non-existent usernames
- **Final severity:** LOW
- **Priority category:** 7 (operational reliability)
- **Module:** tooling
- **Code references:** tools/create_staff.py:62-64
- **Source finding IDs (merged):** EV-040 + TS-042
- **Description:** Password reset sets active=1, deletes sessions, writes audit as 'system' with no operator identity and no rowcount check (TS-042). Requires server access.
- **Evidence:** Code reading (E R4; T). TS-042 was not answered by the Evaluator in the debate - TL reviewed it directly: confirmed.
- **Evaluator position:** LOW
- **Tester position:** LOW (TS-042: no E response)
- **Tech Lead decision:** ACCEPT LOW; merge. Treat the unanswered Evaluator item as ACCEPTED on code evidence.
- **Impact (business / financial / security / legal):** Insider/ops control gap; false audit entry.
- **Remediation (documented only):** (documented only) Record OS operator, require second person for reactivation, check rowcount.
- **Testing required:** CLI tests.
- **Verification status:** CODE-READING (TL confirmed)

## FM-051 - redemption.fee_pct unvalidated: 100 wedges payout after PSP row; >100 negative payout
- **Final severity:** LOW
- **Priority category:** 7 (operational reliability)
- **Module:** sweeps
- **Code references:** casino/sweeps.py:143-157,:558-575
- **Source finding IDs (merged):** TS-016
- **Description:** fee_pct 100 gives usd=0 -> zero-amount ledger leg after the PSP call -> LedgerError, redemption stuck in 'paying'. Setting is in the two-person list.
- **Evidence:** E reproduced; T fin::test_redemption_100pct_fee_does_not_wedge_payout. TL code reading agrees.
- **Evaluator position:** LOW-MED
- **Tester position:** LOW-MED (orig. MED)
- **Tech Lead decision:** DOWNGRADE to LOW: requires an approved admin misconfiguration; wedged state is recoverable (same class as FM-009).
- **Impact (business / financial / security / legal):** Ops incident.
- **Remediation (documented only):** (documented only) Range-validate 0<=fee<100; reject zero payout before PSP call.
- **Testing required:** Validator tests.
- **Verification status:** VERIFIED

## FM-052 - No request-body size limit (5 MB accepted)
- **Final severity:** LOW
- **Priority category:** 7 (operational reliability)
- **Module:** API
- **Code references:** /api/client-log and all JSON routes
- **Source finding IDs (merged):** TS-028
- **Description:** Large bodies accepted; memory/log pressure; combines with FM-004.
- **Evidence:** T: sec::test_oversized_body_rejected.
- **Evaluator position:** LOW
- **Tester position:** LOW
- **Tech Lead decision:** ACCEPT LOW.
- **Impact (business / financial / security / legal):** Resource exhaustion.
- **Remediation (documented only):** (documented only) Proxy and ASGI body limits.
- **Testing required:** Limit tests.
- **Verification status:** VERIFIED

## FM-053 - _claim swallows every exception as 'already claimed'
- **Final severity:** LOW
- **Priority category:** 9 (architecture / maintainability)
- **Module:** sweeps
- **Code references:** casino/sweeps.py:311-314,:383
- **Source finding IDs (merged):** TS-031
- **Description:** A DB error during claim insert is reported as a user error, masking faults.
- **Evidence:** Code reading.
- **Evaluator position:** LOW
- **Tester position:** LOW
- **Tech Lead decision:** ACCEPT LOW.
- **Impact (business / financial / security / legal):** Misleading errors; masked faults.
- **Remediation (documented only):** (documented only) Catch IntegrityError only.
- **Testing required:** Fault test.
- **Verification status:** CODE-READING

## FM-054 - Withdrawal wagering requirement is 1x on gross bets (design choice)
- **Final severity:** INFORMATIONAL
- **Priority category:** 4 (legal / regulatory exposure)
- **Module:** payments
- **Code references:** casino/payments.py:159-165
- **Source finding IDs (merged):** TS-032
- **Description:** Turnover counts total bets, not net; adequacy is regulatory/business policy.
- **Evidence:** Code reading.
- **Evaluator position:** INFO (proposed)
- **Tester position:** INFO (orig. LOW)
- **Tech Lead decision:** ACCEPT INFO; adequacy -> counsel/AML policy.
- **Impact (business / financial / security / legal):** AML policy adequacy.
- **Remediation (documented only):** (documented only) Policy decision.
- **Testing required:** n/a
- **Verification status:** CODE-READING + COUNSEL

## FM-055 - Boolean accepted as amount (coerced to 1); bo_credit bool guard unreachable
- **Final severity:** INFORMATIONAL
- **Priority category:** 9 (architecture / maintainability)
- **Module:** API / pydantic
- **Code references:** AmountIn / PlayIn / bo_credit
- **Source finding IDs (merged):** TS-036
- **Description:** JSON true passes int validation as 1.
- **Evidence:** T: game::test_bool_and_float_amounts_rejected; E verified R3 (field wording differs: stake vs amount - both models coerce).
- **Evaluator position:** INFO
- **Tester position:** INFO
- **Tech Lead decision:** ACCEPT INFO.
- **Impact (business / financial / security / legal):** None material.
- **Remediation (documented only):** (documented only) Use StrictInt.
- **Testing required:** Schema tests.
- **Verification status:** VERIFIED

## FM-056 - Verified strengths and positive observations (EV-037, corrected: monitor RTP covers 6 games)
- **Final severity:** INFORMATIONAL
- **Priority category:** 9 (architecture / maintainability)
- **Module:** all
- **Code references:** see FINAL review section 'What holds'
- **Source finding IDs (merged):** EV-037
- **Description:** Double-entry ledger with atomic business transaction + outbox, balance cache with drift alarm, player-scoped idempotency, IDOR protection, server-derived country, staff/player token separation, tamper-evident audit, fail-closed prod startup checks, no UPDATE/DELETE on postings.
- **Evidence:** TL re-ran 164 tests; TL ledger invariants (trial balance 0, chain intact) after exploit runs.
- **Evaluator position:** INFO
- **Tester position:** (positives list)
- **Tech Lead decision:** ACCEPT with correction already made in debate.
- **Impact (business / financial / security / legal):** -
- **Remediation (documented only):** -
- **Testing required:** -
- **Verification status:** n/a

## FM-057 - Front-end money logic reviewed: no client-side manipulation path found
- **Final severity:** INFORMATIONAL
- **Priority category:** 9 (architecture / maintainability)
- **Module:** UI
- **Code references:** index.html checkout/redeem/play wrappers
- **Source finding IDs (merged):** EV-041
- **Description:** Client sends only package id, token, stake, params, client_seed (none supplied by UI); server derives country/player.
- **Evidence:** T: game::test_play_endpoint_fuzz_has_no_500, sec::test_idor_*, sec::test_client_supplied_geo_and_player_id_ignored.
- **Evaluator position:** INFO
- **Tester position:** INFO
- **Tech Lead decision:** ACCEPT INFO; note the UI sends NO client_seed (that is FM-001, not a UI-safety positive).
- **Impact (business / financial / security / legal):** -
- **Remediation (documented only):** -
- **Testing required:** -
- **Verification status:** VERIFIED

## FM-058 - No velocity/throttle on gameplay and financial endpoints (amplifier for bot exploitation)
- **Final severity:** LOW
- **Priority category:** 7 (operational reliability)
- **Module:** API
- **Code references:** casino/api.py: /api/play, /api/redeem, /api/store/purchase carry no limiter
- **Source finding IDs (merged):** TL-003 (new; listed as 'untested' in T coverage gaps)
- **Description:** Only the global lock limits request rate; a bot can spin as fast as the server allows.
- **Evidence:** Code review (routes carry limiters only for login/signup/client-log).
- **Evaluator position:** Not found.
- **Tester position:** Not found (gap listed).
- **Tech Lead decision:** NEW LOW (amplifier of FM-001/002/036).
- **Impact (business / financial / security / legal):** Faster exploitation; RG (speed of play) expectations.
- **Remediation (documented only):** (documented only) Per-player/IP throttles; RG speed-of-play limits.
- **Testing required:** Load tests.
- **Verification status:** VERIFIED (absence)

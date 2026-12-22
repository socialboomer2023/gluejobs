# Consolidated findings for the Tech Lead (cycle 3)

Compiled by a neutral clerk. Ratings, evidence and positions are the agents' own; the clerk only grouped, counted and checked references. Paths are relative to `/home/user/gluejobs/audit_workspace_v3/`, code paths to `src/casino-demo/`. The debate behind each entry is in `AGENT_DEBATE_AND_RESOLUTION.md`.

## 1. At a glance

- **106 ids, 78 distinct findings. No CRITICAL, 14 HIGH, 37 MEDIUM, 24 LOW, 3 INFORMATIONAL.** Without the launch condition EV3-016: 77 findings, 13 HIGH.
- **No finding was rejected or withdrawn,** and no severity is still disputed.
- **One decision is needed from you:** when the combined chain should be rated CRITICAL (section 4).
- **The Tester's validation was not blind.** It saw an Evaluator command line in a process listing after writing its own findings. The coordinator froze its findings file by sha256 only after the hand-back. 48 of 50 Evaluator findings were confirmed, 2 partly, none rejected.
- **The agents disagree with their own logs in a few places.** The one that matters most: the repriced-package run is $49,100 in the round 4 text and $48,600 in its log (section 10).

## 2. Severity counts

Computed by the clerk's script from the round 3 table with the round 4 changes applied.

| Set | CRITICAL | HIGH | MEDIUM | LOW | INFORMATIONAL | Total |
|---|---|---|---|---|---|---|
| EV3, frozen report | 0 | 16 | 21 | 11 | 2 | 50 |
| TS3, frozen report | 0 | 9 | 22 | 11 | 1 | 43 |
| EV3, final (both sides) | 0 | 14 | 28 | 15 | 2 | 59 |
| TS3, final (both sides) | 0 | 9 | 24 | 13 | 1 | 47 |
| **Distinct findings, final** | **0** | **14** | **37** | **24** | **3** | **78** |
| Distinct, without EV3-016 | 0 | 13 | 37 | 24 | 3 | 77 |

- Of the 78: 26 groups hold ids from both sides, 33 only EV3 ids, 19 only TS3 ids.
- **How a group is counted:** by its first id (the EV3 id where there is one).
- **78 is a convention.** TS3-007 covers two EV3 findings (EV3-013 and EV3-031). It is placed once, under F13; EV3-031 stays separate as F31. Merging the two would give 77 groups.
- TS3-038 is counted as LOW, although both sides rate its part (a) MEDIUM.
- The chain in section 4 is not counted.

## 3. The findings

**How to read the table**
- Severity: H, M, L, I. "H → M" is original to final. The Evaluator column gives its rating of the EV3 id, or its first rating of a TS3-only finding; the Tester column the reverse. Where a group mixes ratings, each id is shown.
- **C** = CONFIRMED by the Tester. For TS3-only findings the validation column shows the Evaluator's check, because the Tester is the author.
- "Executed", "read" and "calculated" are the agents' words. E = Evaluator's files: `evaluator/evidence/`, and `debate/evaluator_r1/` or `evaluator_r3/` for `r1_*`, `r3*` and `ui.log`. T = Tester's files: `tester/tests/` and `tester/logs/`, and `debate/tester_r2/` or `tester_r4/` for `r2_*`, `r4*`, `bj_solve`, `crash_sweep`, `rotation_model`, `ui5`.
- "REF-1" to "REF-4" point to wrong references explained in section 10.2. "R1" to "R4" are debate rounds.

| # | Ids | Title | Module | File and lines | Evaluator | Tester | Tester validation | Evidence type and pointer | Preconditions | State |
|---|---|---|---|---|---|---|---|---|---|---|
| F01 | EV3-001, TS3-001 | $99.99 package pays more than it costs | Sweepstakes store / redemption | casino/sweeps.py:48-56 (packages, play-through); casino/sweeps.py:265-283 (overview); casino/sweeps.py:572-612 (_redeem_request); casino/table_games.py:67-90 (play_roulette) | H | H | C | executed, calculated. E e03b_ev.log, e03_sweeps.log E6b/E6c; r1_bj.log, r1_bjmc.log. T test_t4 top_package, v_ev.log, test_v2_ev_caps.py; bj_solve.log | Default prices and limits; staff approve payout; a game returning more than 95.23% | Agreed; part of the chain |
| F02 | EV3-002, TS3-002 | Play-through can be pre-paid | Sweepstakes play-through | casino/coins.py:72-78 (state, add_required); casino/coins.py:122 (debit); casino/sweeps.py:265-283 (overview); casino/sweeps.py:587-590 (_redeem_request) | H | H | C | executed. E e03_sweeps.log E6a. T test_t4 banked_playthrough | Surplus SC wagering | Agreed; part of the chain |
| F03 | EV3-003 | Ledger forged without the key, accepted after a start | Ledger integrity | casino/wallet.py:200-204 (Wallet.__init__); casino/wallet.py:126-170 (_verify_snapshot) | H | H | C | executed. E e01_ledger.log E1a. T test_v1 test_val_003_* | Database write access; a later app or tool start | Agreed |
| F04 | EV3-004 | Audit log erased and re-chained | Staff audit log | casino/staff.py:111-115 (StaffService.__init__); casino/staff.py:239-257 (verify_audit) | H | H | C | executed. E e01_ledger.log E1b, E1e. T test_v1 test_val_004 | Database write access; a start before the next audit row | Agreed |
| F05 | EV3-005, TS3-003 | Restore replays seen random numbers | RNG / disaster recovery | casino/games.py:267-284 (_load_seed); casino/games.py:353-361 (_next_nonce, _bump_nonce); tools/backup_db.py:1-45 | H | H | C | executed. E e05_games.log E46. T test_t1 restored_backup_repeats_rng | Restore with the seed still active | Agreed |
| F06 | EV3-006, TS3-015 | Payout grace period measured from the request | Stuck-payment resolvers | casino/payments.py:316-319 (assert_old_enough); casino/payments.py:326-363 (resolve_stuck); casino/payments.py:105-108 (MockPSP.cancel); casino/sweeps.py:690-718 (resolve_stuck) | H → M | M | C | executed, PSP simulated. E e02_payments.log E3a/E3b; r1_misc.log A. T test_t1 grace_period, test_v1 test_val_006 | PSP timeout, late execution, cancel wrongly reported as done | Agreed |
| F07 | EV3-007, TS3-018 | Excluded or blocked players cannot redeem | Responsible gaming / redemption | casino/sweeps.py:580 (_redeem_request); casino/sweeps.py:207-210 (_gate); casino/compliance.py:129-143 (assert_can_play); compare casino/payments.py:217-220 | H | M → H | C | executed. E e03_sweeps.log E7. T test_t4 self_excluded_or_state_blocked_cannot_redeem | Player holds redeemable SC | Agreed |
| F08 | EV3-008, TS3-006 | New account bypasses exclusion and per-person limits | Onboarding / responsible gaming | casino/compliance.py:84-106 (register); casino/platform.py:173-195 (register); casino/api.py:383-402 (signup); casino/web/index.html:1011 | H | H | C | executed. E e03_sweeps.log E7, E7b, E27. T test_t4 self_excluded_person_reregisters, ui3.log | None | Agreed; part of the chain |
| F09 | EV3-009 | Compliance notes returned to the player | API / AML confidentiality | casino/api.py:444-456 (get_me); casino/api.py:466; casino/api.py:532; casino/api.py:538; casino/api.py:402 (signup); casino/web/index.html:1353; casino/web/index.html:1429 | H → M | H → M | C | executed. E e04_api.log E10. T test_v1 test_val_009 | Suspended or rejected player; AML text needs an existing case | Agreed |
| F10 | EV3-010 | Repeated valid logins stall the site | Authentication / availability | casino/api.py:231-284 (serialize); casino/api.py:404-421 (login); casino/auth.py:74-90 (AuthService.login) | H | H | C | executed. E e08_live.log E11d. T v_login.log, test_v1 test_val_010 | One valid account | Agreed |
| F11 | EV3-011, TS3-005 | No refund, chargeback or webhook | Payments | casino/payments.py (whole); casino/sweeps.py (whole); casino/api.py:459-740 (routes, none present); casino/platform.py:207 (admin_credit); etl/jobs/recon_psp_settlement.py (whole) | H | H | C | read, executed. E e10_misc.log, e07b_etl.log E19d. T test_t1 no_refund_chargeback, test_v3 028d | Real PSP (refunds, disputes); none for the missing staff debit | Agreed; part of the chain |
| F12 | EV3-012 | Paytable unchanged when the return is lowered | Game integrity / disclosure | casino/slots.py:728-743 (slot_specs); casino/games.py:456-472 (play_game); casino/api.py:359-376 (config); casino/web/index.html:2156-2163; casino/web/index.html:1658; casino/web/index.html:2789 | H | H | C (not a blind check) | executed. E e05_games.log E9. T test_v1 test_val_012 | Two admins lower the setting; no effect at 96% | Agreed |
| F13 | EV3-013, TS3-007 | State is self-declared | Geolocation / eligibility | casino/sweeps.py:207-218 (_gate, check_state); casino/api.py:310-319 (where); config/jurisdictions.json; TS3-007 also casino/api.py:384-402 (signup), casino/api.py:519-522 (ui_claim), casino/api.py:529-530 (ui_amoe_new) | H | TS3-007 H | C | executed. E e10_misc.log. T test_t3 state_is_self_declared, geo_not_applied | None | Agreed |
| F14 | EV3-014 | Prod starts with a placeholder free-entry address | Sweepstakes free entry | casino/platform.py:65-85 (startup_problems); casino/sweeps.py:59-60 (DEFAULTS amoe) | H → M | H → M | C | executed. E e03_sweeps.log E13, E14. T test_v1 test_val_014 | Operator skips the documented step | Agreed; also a launch condition |
| F15 | EV3-015, TS3-008, TS3-011 | AML rules inert in sweepstakes mode | AML (live rules and batch job) | casino/sweeps.py:352-353 (_complete_purchase); config/jurisdictions.json:191; etl/jobs/gold_aml_features.py:13-14; etl/jobs/gold_aml_features.py:47-66. TS3-011 cites gold_aml_features.py 68-72, 86-87 (WRONG, see REF-1) | EV3-015 H; TS3-011 M | TS3-008 H, TS3-011 M | C | executed. E e03_sweeps.log E6c, E21; e07_etl.log E19a. T test_t4 no_realtime_aml_rule, test_t7 low_wagering, test_v3 test_val_015 | Default packages; TS3-011: sweepstakes mode | Agreed; part of the chain |
| F16 | EV3-016 | PSP, KYC, sanctions and geo are mocks (launch condition) | Integrations (launch condition) | casino/payments.py:69-138 (MockPSP); casino/compliance.py:108-115 (_kyc_check); casino/compliance.py:43 (SANCTIONS_LIST) | H | H | C, as a launch condition | read, executed. E e04_api.log. T test_v1 041_042, test_t8 prod_fail_closed | Known and acknowledged at start-up | Agreed; launch condition |
| F17 | EV3-017, TS3-004 | 'approved' payout stranded by a crash | Payout state machine | casino/payments.py:266-270 (review_withdrawal); casino/payments.py:288-294 (_payout); casino/payments.py:321-324 (stuck); casino/payments.py:333 (resolve_stuck); casino/sweeps.py:630-635 (review_redemption); casino/sweeps.py:685-688 (stuck_redemptions); casino/monitor.py:170-172 | M | H → M | C | executed. E e02_payments.log E2a/E2b. T test_t1 kill_between_approved_and_paying (SIGKILL), crash_sweep.log | Crash in a millisecond window | Agreed |
| F18 | EV3-018 | Mismatched idempotency keys accepted | Payments API | casino/payments.py:155-157 (deposit); casino/payments.py:212-214 (request_withdrawal); casino/payments.py:408-410 (_by_key); casino/sweeps.py:290-293 (purchase); casino/sweeps.py:573-576 (_redeem_request); casino/games.py:536-555 (_stored_round) | M | M | C | executed. E e02_payments.log E4, e05_games.log. T test_v1 test_val_018 | Client reuses a key | Agreed |
| F19 | EV3-019, TS3-016 | Redemption fee read at payout | Redemptions | casino/sweeps.py:659-660 (_pay); casino/sweeps.py:696-702 (resolve_stuck); casino/sweeps.py:737 (summary) | M | M | C | executed. E e02_payments.log E5. T test_t1 fee_change (two tests) | Fee changed while a request is open | Agreed |
| F20 | EV3-020 | Rejecting one withdrawal clears another's AML case | AML holds (cash) | casino/payments.py:281-285 (review_withdrawal); casino/payments.py:224-250 (request_withdrawal) | M | M | C | executed. E e02_payments.log E15. T test_v1 test_val_020 | Cash account, two held withdrawals ["cash account" = cash mode, or a leftover account with location checking off] | Agreed |
| F21 | EV3-021 | 'Reported' case releases funds; one person can do both steps | AML case management | casino/compliance.py:216-220 (open_cases); casino/compliance.py:228-237 (resolve_case); casino/platform.py:386-393 (bo_resolve_aml_case) | M | M | C | executed. E e03_sweeps.log, e13_twoproc.log, e10_misc.log. T test_v1 test_val_021 | An AML case exists | Agreed |
| F22 | EV3-022, TS3-017 | Excluded player can double | Responsible gaming | casino/games.py:615-634 (act); casino/compliance.py:129-139 (assert_can_play) | M | M | C | executed. E e03_sweeps.log E8. T test_t4 self_excluded_can_place_new_wager_by_doubling | Open round at exclusion | Agreed |
| F23 | EV3-023, TS3-019 | Winning open rounds forfeited after 24 h | Game rules | casino/games.py:309-322 (expire_open_rounds); casino/games.py:594 (_start_multi); casino/games.py:618 (act) | M | M | C | executed. E e05_games.log E16. T test_t4 expiry_forfeits | Round left open or player suspended | Agreed |
| F24 | EV3-024, TS3-009 | Oversized game options fill the disk | API validation / storage | casino/api.py:165 (PlayIn.params); casino/api.py:228 (MAX_BODY_BYTES); casino/games.py:486-508 (play_game, _record_round); casino/table_games.py:72-90 (play_roulette) | M → H | H | C | executed on a 60 MB volume. E e04_api.log E12; r1_disk.log. T test_t3 oversized_params | One free account | Agreed |
| F25 | EV3-025 | Staff and proxy login lock-outs | Authentication (rate limits) | casino/api.py:555-568 (staff_login); casino/api.py:404-421 (login); casino/api.py:216-226 (client_ip); casino/platform.py:65-85 (startup_problems) | M | M | C | executed. E e04_api.log E11a/E11b, e03_sweeps.log E14. T test_v1 test_val_025 | Shared address, or proxy header not trusted; or five password-only attempts by staff with two-factor on | Agreed |
| F26 | EV3-026, TS3-025 | Free-entry approvals uncapped, one person | Segregation of duties | casino/platform.py:429-436 (bo_review_amoe); casino/platform.py:261-270 (_unapproved_credit_total); casino/api.py:678-680 | M | M | C | executed. E e10_misc.log. T test_t8 finance_alone_mints | Finance role; a second person pays out | Agreed |
| F27 | EV3-027, TS3-036 | VIP grants escape the ceiling; bad settings accepted | Settings validation | casino/sweeps.py:143-150 (vip); casino/sweeps.py:168-179 (tasks); casino/sweeps.py:180-187 (caps); casino/sweeps.py:436 (rewards) | M | L → M | C | executed. E e03_sweeps.log E13. T test_t4 vip_and_package_grants, test_v1 test_val_027 | Two admins approve | Agreed |
| F28 | EV3-028 | Pipeline stops before the regulator report | ETL | etl/run_pipeline.py:17-41 (run_all); etl/jobs/recon_psp_settlement.py:42-45 (run); etl/common.py:70-79 (write_table); casino/api.py:742-761 (bo_pipeline) | M | M | PARTIALLY CONFIRMED; C as corrected after the debate | executed. E e07b_etl.log E19b, E19e; r1_etl.log. T test_v3 028a-d, v_etl.log | Open PSP break, chargeback row, or no round ever | Agreed |
| F29 | EV3-029, TS3-028 | Event ids reused after a restore | Event outbox / ETL | casino/wallet.py:241-252 (flush_outbox); etl/common.py:117-121 (bronze_topic) | M | M | C | executed. E e07b_etl.log E19c, e05_games.log. T test_t1 reuses_event_ids, test_v3 test_val_029 | Restore with the lake kept | Agreed |
| F30 | EV3-030, TS3-026, TS3-029 | Back office blind in sweepstakes mode | Back office reporting | casino/platform.py:443-463 (player_profile); casino/monitor.py:290-304 (_money); casino/monitor.py:258-288 (_games); casino/web/backoffice.html:127-160; casino/api.py:692-700 (stuck API exists) | M | TS3-026 M, TS3-029 M | C | executed. E e04_api.log E32. T test_t4 profile_hides_coin_ledger, ui3.log | Sweepstakes mode | Agreed |
| F31 | EV3-031 | Rewards, free entry and sign-up skip geo | Geolocation | casino/api.py:383-402 (signup); casino/api.py:518; casino/api.py:528; casino/sweeps.py:386-388 (_claim); casino/sweeps.py:516-519 (amoe_request) | M | M | C | executed. E e10_misc.log. T test_t3 geo_not_applied | Geo header configured | Agreed |
| F32 | EV3-032 | Mail-in codes expire on review date | Free entry | casino/sweeps.py:545-547 (amoe_review) | M | M | C | executed. E e03_sweeps.log E57. T test_v1 test_val_032 | Review later than 14 days | Agreed |
| F33 | EV3-033, TS3-024 | Staff tools can fork the audit chain | Operations / audit log | tools/create_staff.py:37; tools/create_staff.py:49; casino/staff.py:223-237 (audit); casino/platform.py:129-146 (_acquire_writer_lock). TS3-024 cites create_staff.py 51 (two lines off, see REF-4) | M | M | C | executed, race forced. E e08_live.log E17. T test_t2 audit_chain_forks | Tool and server write together | Agreed |
| F34 | EV3-034 | Cash payouts automatic with no ceiling | Cash withdrawals | casino/payments.py:224-253 (request_withdrawal) | M | M | C | executed, balance seeded. E e02_payments.log E36. T test_v1 test_val_034 | Cash account, 1x wagered ["cash account" = cash mode, or a leftover account with location checking off] | Agreed |
| F35 | EV3-035, TS3-020 | Win cap undisclosed; takes jackpot money | Game rules / accounting | casino/games.py:557-565 (_cap_payout); casino/games.py:668-698 (_JackpotCtx); casino/slots.py:248-264 (TitanGold.extra); casino/api.py:365-368 (config) | M | M | C | executed, pool set by hand. E e05_games.log E20. T test_t5 win_cap, capped_jackpot | Win above 100,000.00 | Agreed |
| F36 | EV3-036 | RG, tax, privacy and recovery functions missing | Compliance scope | casino/compliance.py (whole); casino/auth.py (whole); casino/api.py (whole); casino/web/index.html:3463; casino/web/index.html:862 | M | M | C | read; executed by Tester (schema, route list). E e10_misc.log (schema dump). T test_v1 test_val_036 | None | Agreed |
| F37 | EV3-037, TS3-027 | Integrity scans block play | Performance | casino/api.py:737-740 (ledger_health); casino/api.py:598-604 (bo_health); casino/api.py:586; casino/wallet.py:109-170 (verify_chains, _verify_snapshot) | M | M | C | executed. E e09_scale.log. T perf.log | Viewer role; long history | Agreed |
| F38 | EV3-038, TS3-022 | Dates and jurisdiction unsigned; approvals rewritable | Ledger / approvals integrity | casino/wallet.py:94-98 (chain_digest); casino/wallet.py:343-344 (post); casino/wallet.py:81-84 (triggers); casino/staff.py:82-92 (AUDIT_TRIGGERS) | L → M | M | C | executed. E e01_ledger.log E1c; r1_misc.log B. T test_t6 replace_bypasses, decided_approval_rewritten; r2_etl.log | Database write access | Agreed |
| F39 | EV3-039 | Broken audit chain raises no alert | Monitoring | casino/monitor.py:158-201 (run_once); casino/api.py:603 (bo_health) | L | L | C | executed. E e01_ledger.log E1d. T test_v1 test_val_039 | Tampering or a fork | Agreed |
| F40 | EV3-040 | Only 9 of 73 games have a two-sided check | Monitoring | casino/monitor.py:25-27 (EXPECTED_RTP); casino/monitor.py:258-288 (_games) | L | L | C | executed. E e12_act.log. T test_v1 test_val_040 | None | Agreed |
| F41 | EV3-041 | Malformed Unicode gives 500 | API | casino/auth.py:36-37 (_hash); casino/api.py:404-421 (login) | L | L | C | executed. E e04_api.log. T test_v1 test_val_041_042 | None | Agreed |
| F42 | EV3-042 | Empty name and year-1 birth dates accepted | Onboarding | casino/api.py:112-119 (SignupIn); casino/platform.py:190-194 (register) | L | L | C | executed. E e04_api.log, e03_sweeps.log. T test_v1 041_042, 009 | None | Agreed |
| F43 | EV3-043, TS3-033 | Double offered, then refused | Game rules / UI | casino/games.py:630-632 (act); casino/table_games.py:227-233 (Blackjack.view); casino/table_games.py:421 (BlackjackPro.view) | L | L | C | executed. E e05_games.log E17b. T test_t5 double_offered, ui3.log | Stake above half the maximum | Agreed |
| F44 | EV3-044, TS3-034 | Round actions not idempotent; page sends no key | Game API | casino/api.py:484-488 (ui_act); casino/games.py:536-555 (_stored_round); casino/web/index.html:3168; casino/web/index.html:2878; casino/web/index.html:3237 | L | L | C | executed, read. E e12_act.log. T test_t5 retry_after_double, idempotency_ignores_coin; test_t8 ui_never_sends; test_v1 044 | Lost reply | Agreed |
| F45 | EV3-045 | Stated returns wrong for some games | Game maths / docs | casino/table_games.py:15-16; casino/games.py:16-21; README.md:136; README.md:238; casino/web/index.html:2693 | L | L | PARTIALLY CONFIRMED; C as corrected after the debate | calculated, simulated. E e05_games.log, e06_rtp_2400k.log. T test_v1 test_val_045, rtp.log | None | Agreed |
| F46 | EV3-046, TS3-042 | Page text contradicts the server | UI / docs | casino/web/index.html:892; casino/web/index.html:1338; casino/web/index.html:1518; casino/web/index.html:3463; casino/web/backoffice.html:214; casino/web/backoffice.html:221; run.bat, run_trial.bat, reset.bat, Makefile (TS3-042 e, f) | L | L | C | read; part in a browser. E reading. T ui1.log, ui4.log | None | Agreed |
| F47 | EV3-047 | Docs and test tools drifted | Docs / tests | README.md:67; README.md:212; README.md:335; README.md:373; tools/stress_test.py:45; tools/browser_smoke.py:139-140; tools/e2e_audit.py:202; tools/e2e_audit.py:238; tools/e2e_audit.py:339; tools/e2e_audit.py:516 | L | L | C | executed, read. E e10_misc.log. T test_v1 test_val_047 | None | Agreed |
| F48 | EV3-048 | Search text unescaped (self-inflicted only) | Web security | casino/web/index.html:3088-3096; casino/web/index.html:1267; casino/api.py:276-279 | L | L | C | executed by Tester, read by me. E reading. T ui4.log | User types the markup | Agreed |
| F49 | EV3-049 | Grand jackpot share depends on stake | Game maths | casino/slots.py:233-264 (TitanGold) | I | I | C | calculated. E e14_grand.log. T rtp.log | Stake above 10.00 | Agreed |
| F50 | EV3-050, TS3-037 | Stale approvals; suspended player credited | Back office | casino/platform.py:345-373 (bo_decide); casino/sweeps.py:539-555 (amoe_review) | I → L | L | C | executed. E e02_payments.log E39. T test_t8 approved_credit, test_t4 amoe_can_be_credited, test_v1 test_val_050 | Old or outdated request | Agreed |
| F51 | EV3-051 | Nobody can open an AML case | AML case management | casino/compliance.py:204-214 (open_case); casino/payments.py:208 (_complete_deposit); casino/payments.py:250 (request_withdrawal); casino/sweeps.py:353 (_complete_purchase) | M | M | C in R2 | read, executed. E r1_misc.log H; r3.log. T r2_misc.log C, D | Default packages and only sweepstakes accounts | Agreed |
| F52 | EV3-052 | Double-click sends two deposits or withdrawals | Player UI (cash) | casino/web/index.html:1487-1505 | L | L | C in R2 | executed in a browser. E r1 ui.log. T r2 ui5.log | Cash account ["cash account" = cash mode, or a leftover account with location checking off] | Agreed |
| F53 | EV3-053 | Payout reported on the request date | ETL regulatory | etl/jobs/gold_regulatory_report.py:29-34 (run) | L | L | C in R2 | executed. E r1_etl.log. T r2_etl.log | Cash withdrawal held, then paid ["cash account" = cash mode, or a leftover account with location checking off] | Agreed |
| F54 | EV3-054 | Free-entry queue hides newer codes after 200 | Free entry / back office | casino/sweeps.py:557-560 (amoe_queue); casino/web/backoffice.html:200-203 | M | M | C in R4 | executed. E r3.log sweep 2. T r4.log | 200 older codes still issued | Agreed |
| F55 | EV3-055 | Tiny redemptions hide later requests by other players | Redemption queue / approvals | casino/sweeps.py:724-729 (redemption_queue); casino/staff.py:277-282 (list_approvals) | M | M | C in R4 | executed. E r3.log sweeps 3, 4. T r4.log | 2.00 redeemable SC | Agreed |
| F56 | EV3-056 | No payout destination exists | Payments integration | casino/payments.py:81 (payout); casino/web/index.html:3437; casino/web/index.html:3457 | M | M | C in R4 | read, executed. E r3.log sweep 5. T r4.log | Real PSP | Agreed; also a launch condition |
| F57 | EV3-057 | Partial settings change resets other fields | Settings validation | casino/sweeps.py:157 (_validate) | L | L | C in R4 | executed. E r3.log sweep 1. T r4.log | Field missing, through the API or deleted in the page's JSON editor | Agreed |
| F58 | EV3-058 | Prod starts with two-person control off or one admin | Start-up checks | casino/platform.py:65-85 (startup_problems) | L | L | C in R4 | executed. E r3.log sweep 6. T r4.log | Operator setting for two-person mode; none for the missing-admin case | Agreed |
| F59 | EV3-059 | Play replies expose the hidden return setting | API disclosure | casino/games.py:462; casino/games.py:468; casino/games.py:472 | I | I | C in R4 | executed. E r3.log sweep 7. T r4.log | None | Agreed |
| F60 | TS3-010 | Unconfirmed purchase shown as approved | Store checkout | casino/web/index.html:3386-3389; casino/sweeps.py:291-293 (purchase); casino/api.py:508-512 (ui_purchase) | M | M | Author. Evaluator: agreed in R1 | executed (API by me, browser by Tester). T ui2.log, screens/false_payment_approved.png, test_t1 retry_after_unconfirmed. E r1_misc.log I | PSP timeout, then retry | Agreed |
| F61 | TS3-012 | Regulator report overstates active players | ETL regulatory | etl/jobs/gold_regulatory_report.py:32 and etl/jobs/gold_ggr.py:22-23 (both WRONG as cited, see REF-3) | M | M | Author. Evaluator: agreed in R1 | executed. T test_t7 multiplies_active_players. E r1_etl.log | Player uses more than one game | Agreed |
| F62 | TS3-013 | Sign-up bonus farming | Bonus abuse | casino/platform.py:173-195 (register); casino/coins.py:124-144 (credit); casino/platform.py:39 (signups_per_hour) | M | M | Author. Evaluator: agreed in R1, not re-run | executed by Tester. T test_t4 signup_bonus_farm. E none (accepted from EV3-008) | Many accounts; staff approve payouts | Agreed |
| F63 | TS3-014 | AML case lost in a crash | Payments / AML | casino/payments.py:194-208 (_complete_deposit); casino/sweeps.py:352-354 (_complete_purchase) | L | M → L | Author. Evaluator: mechanism confirmed and rating challenged in R1; Tester accepted in R2 | executed. T test_t1 kill_after_ledger_commit, r2_misc.log G. E r1_etl.log | Crash in a millisecond window; cash account ["cash account" = cash mode, or a leftover account with location checking off] | Agreed |
| F64 | TS3-021 | Wrong ledger key accepted at start | Configuration / ledger | casino/platform.py:148-171 (_ledger_key); casino/wallet.py:200-204 (Wallet.__init__); casino/games.py:283-284 (_load_seed) | M | M | Author. Evaluator: agreed in R1 | executed. T test_t6 wrong_ledger_key, r2_misc.log E. E r1_misc.log D | Mistyped key or trailing whitespace | Agreed |
| F65 | TS3-023 | Rollback with old signed heads undetected | Ledger / audit integrity | casino/wallet.py:160-167 (_verify_snapshot); casino/staff.py:239-257 (verify_audit) | M | M | Author. Evaluator: agreed in R1 | executed. T test_t6 rollback_with_old_signed_heads. E r1_misc.log C | Write access and an older copy | Agreed |
| F66 | TS3-030 | Double-click credits twice | Back office UI | casino/web/backoffice.html:168-173 (credit) | M | M | Author. Evaluator: agreed in R1 | executed in a browser. T ui3.log. E r1 ui.log | Finance user double-clicks | Agreed |
| F67 | TS3-031 | RG markers mix coins; limit hits unseen | ETL responsible gaming | etl/jobs/gold_rg_features.py 30-35, 57-60 (WRONG in part, see REF-2); casino/sweeps.py:308-309 (purchase) | M | M | Author. Evaluator: agreed in R1 | executed. T test_t7 rg_markers. E r1_etl.log, r1_misc.log J | Sweepstakes mode | Agreed |
| F68 | TS3-032 | False tamper alarm after an upgrade | Upgrade | casino/wallet.py:166-167 (_verify_snapshot); casino/wallet.py:266-273 (_ensure_balance_row) | L | L | Author. Evaluator: agreed in R1 | executed. T test_t8 upgrade_without_balance_cache. E r1_misc.log E | Database older than the balance cache | Agreed |
| F69 | TS3-035 | GC balance labelled SC | Player UI | casino/web/index.html (actRound, setBalance, coinSeg; no lines cited) | L | L | Author. Evaluator: agreed in R1, by reading | read; browser by Tester. T ui3.log, screens/coin_switch.png. E reading only | Coin switched with a round open | Agreed |
| F70 | TS3-038 | Operational security gaps (part a: MEDIUM) | Security operations | casino/api.py:555-568 (staff_login); casino/api.py:340-342 (healthz); casino/api.py:652-655 (bo_sweeps_set); casino/platform.py:65-85 (startup_problems); casino/sweeps.py:145 (_validate) | L; part a M | L; part a M | Author. Evaluator: agreed in R1, partly by reading | executed in part, read. T test_t3, test_t8. E r1_disk.log (healthz), reading; parts a, c, e under EV3-025/027 | Varies by part | Agreed |
| F71 | TS3-039 | Open round blocks seed rotation | Fairness / recovery | casino/games.py:324-338 (rotate_seed) | M | L → M | Author. Evaluator: mechanism confirmed and rating challenged in R1; Tester accepted in R2 | executed, modelled. T test_t4 one_open_round, rotation_model.log, r2_misc.log F. E r1_misc.log F, G | Any open table round | Agreed |
| F72 | TS3-040 | Recorded return differs from actual | Game maths | casino/games.py:128 (RTP_MAX_BP); casino/games.py:462 (play_game); casino/slots.py (paytables) | L | L | Author. Evaluator: agreed in R1, by reading | calculated. T rtp.log. E reading; e11_exact.log | None | Agreed |
| F73 | TS3-041 | No constraints or tamper evidence on other tables | Database | casino/payments.py:21-58 (SCHEMA); casino/sweeps.py:85-104 (__init__); casino/games.py:45-102 (SCHEMA); casino/compliance.py:14-40 (SCHEMA) | L | L | Author. Evaluator: agreed in R1, by reading | read; executed by Tester. T test_t6 missing_constraints, eligibility_state; test_t5 jackpot_pool. E reading only | Database write access | Agreed |
| F74 | TS3-043 | Jackpot gives players an edge above a pool of about 10,318 | Jackpot economics | casino/slots.py:233-264 (TitanGold) | I | I | Author. Evaluator: agreed in R1 | calculated. T rtp.log. E own calculation (10,315) | Pool above the threshold | Agreed |
| F75 | TS3-044 | Deleted newest rows forgotten after a write | Ledger / audit integrity | casino/wallet.py:337-351 (post); casino/staff.py:225-237 (audit) | M | M | Author. Evaluator: confirmed in R3 | executed. T r2_misc.log A, B; r4.log. E r3.log | Write access; row still newest on every account it touched | Agreed |
| F76 | TS3-045 | Staff action and audit row saved separately | Back office / audit | casino/platform.py:380-383 (bo_review_withdrawal); casino/platform.py:424-426 (bo_review_redemption); casino/platform.py:430-435 (bo_review_amoe); casino/platform.py:399-400 (bo_suspend); casino/platform.py:390-392 (bo_resolve_aml_case) | L | L | Author. Evaluator: confirmed in R3 | executed. T crash_sweep.log, r4.log. E r3.log | Crash or audit write error | Agreed |
| F77 | TS3-046 | Cash model live for old accounts in sweepstakes-only prod | Configuration (cash mode) | casino/platform.py:177 (register); casino/api.py:458-464 (ui_deposit); casino/api.py:466-472 (ui_withdraw); casino/platform.py:40 | L | M → L | Author. Evaluator: confirmed in R3 only with location checking off; Tester accepted in R4 | executed. T r2_misc.log C, r4.log. E r3.log | Leftover cash accounts AND location checking off | Agreed (closed in R4) |
| F78 | TS3-047 | Stale approval overwrites a newer setting | Back office settings | casino/platform.py:365-369 (bo_decide); casino/platform.py:407-415 (bo_set_sweeps_setting) | L | L | Author. Evaluator: confirmed in R3 | executed. T r2_misc.log H. E r3.log | Two overlapping requests | Agreed |

## 4. The combined chain (not counted above)

**What it is:** many accounts of one person buy the $99.99 package, play it through once and cash out the same day (EV3-001/002, 008, 015/051, 030). If the cards are then disputed, nothing can be recorded or recovered (EV3-011).

- **Executed twice, on mock payments:** 20 accounts, about $100,000 bought in one simulated day, gains of $2,536 (Evaluator) and $1,944 (Tester), no AML case, hold or alert. Pointers: `r1_chain.log`, `chain_http.log`.
- **Not executed:** any card dispute. The six-figure loss is arithmetic.
- **Agreed:** HIGH today, absolute launch blocker; no real PSP may be connected while any of EV3-001, 002, 008, 011 or 015 is open.

> **UNRESOLVED - TECH LEAD DECISION REQUIRED: when does it become CRITICAL?**
>
> | Side | Condition, once a real PSP is connected |
> |---|---|
> | Evaluator (R3) | **any one of EV3-001/002/008/011/015 open** |
> | Tester (R4) | **EV3-011 open together with EV3-008 or 015** |
>
> The Tester notes that both give the same result for the code as it stands. They differ once some of the five are fixed. Round 3 calls the Evaluator's wording "agreed by both sides"; round 4 says it is not.

## 5. Launch conditions and defects

| Item | How the agents mark it |
|---|---|
| EV3-016 (F16) mocks for PSP, KYC, sanctions, location | **Launch condition, not a defect** (both). Still counted under HIGH in the 78 |
| EV3-014 (F14) placeholder free-entry address | Defect at MEDIUM (missing start-up check) **and** a launch condition (both) |
| EV3-056 (F56) no payout destination | Defect at MEDIUM; the Tester would list it with the launch conditions as well |
| EV3-006 / TS3-015 (F06) payout grace period | Defect at MEDIUM; must be fixed before any real PSP adapter (both) |
| EV3-001, 002, 008, 011, 015 | Defects at HIGH; none may be open when a real PSP is connected (both) |
| EV3-036 (F36) missing RG, tax, privacy and recovery functions | Counted as a finding; the Tester calls it "missing scope rather than a fault" |
| TS3-046 (F77), and cash-only items EV3-020, 034, 052, 053, TS3-014 | Defects; TS3-046 becomes MEDIUM once a real cash licence is added to `jurisdictions.json` |
| EV3-009 (F09) | Defect at MEDIUM; the Evaluator would raise it again if cash mode or a working AML rule goes live |

## 6. Rejected or withdrawn claims

**Rejected findings: none. Withdrawn findings: none.** All 106 ids stand. These sub-claims were withdrawn or corrected; the frozen reports still contain them:

| Finding | Withdrawn or corrected sub-claim |
|---|---|
| TS3-022 | The edit shifts a reported tax period: **withdrawn** |
| TS3-001 | "About 28 packages" and "$110 a day": **withdrawn** |
| TS3-014 | Lost "for ever": the batch flags still see it, but no case is created |
| TS3-046 | Live in any sweepstakes-only production start: only with location checking off |
| EV3-001 | "At least 94%" on every game: false. Range now $2.17 to $4.69 per package |
| EV3-003 | A server restart is needed: `create_staff.py --list` is enough |
| EV3-004 | "No restart needed": only until the next audit row |
| EV3-006 | "PSP cancel result is ignored": only a silent failure is |
| EV3-009 | "Nothing there can create a case": two ways exist (EV3-051) |
| EV3-028 | "A day with no rounds" stops the pipeline: only a lake that never had a round |
| EV3-045 | Gold of the Titans' figure is wrong: not at stakes up to 10.00 |
| EV3-047 | Three checks that cannot fail: four |
| Chain | "The reviewer sees nothing": there are clues, no warnings |
| Evaluator report, section 16 | The ledger check "catches truncated tails": not with old signed heads (TS3-023) |

## 7. What only its author checked

**No id is wholly unchecked after round 4.** The depth of the second look varies.

**The other side accepted it without running it**
- TS3-013 (follows from EV3-008), TS3-035 (relied on the Tester's browser run), TS3-041, and parts of TS3-038 and TS3-042: Evaluator read only, or accepted.
- EV3-024 disk-fill test: run by the Evaluator only; the Tester read the log.
- EV3-008 referral and five-mail-code sub-claims, the "page animates the uncapped prize" part of EV3-035, the consent box in EV3-036, and parts of EV3-046 and EV3-047: not run by the Tester.

**Results nobody else has checked**
- All of round 4: the repriced-package run, the 100-bet and withdrawal variants of TS3-044, the start with one viewer and no admin, and the random-number checks.
- Most rows of the round 2 crash sweep (the Evaluator reproduced five of the eight leftovers its own way).
- The Evaluator's dropped-request test (600 aborted plus 600 normal plays, `r3_abort.log`).
- The Tester's corrections to its own findings (its validation report says so).

## 8. Coverage gaps and shared blind spots

| Area | Evaluator | Tester |
|---|---|---|
| Real PSP, KYC, sanctions, location, alert delivery | Not tested | Not tested |
| Windows launchers and writer lock | Read only | Read only |
| Browser | None in Phase 1; short runs in R1 | Desktop Chromium, one Gold Coin round per game |
| Player page | CSS, sound and slot art not read (about 1,300 lines) | Selected parts read |
| Game maths | Simulated bespoke games; blackjack solved in R1; no video poker, mines or hi-lo | Exact for line slots; others 300,000 rounds; video poker and hi-lo not solved |
| ETL | Six small data sets | Three findings plus validation sets; no full rebuild; no Glue or Iceberg |
| Load, long soak, power loss | Not tested | Not tested |
| TLS, real proxy, slow-body attacks | Not tested | Not tested |
| Dependency vulnerabilities | Not checked | Not checked |

**Shared blind spots, as listed by the Tester in round 4 (do not rely on either agent here)**
1. Real integrations: timeouts, partial captures, net settlement, fees, disputes, real KYC and location.
2. Windows, the documented way to start the product.
3. Game mathematics as a certification.
4. Randomness: only a first chi-square check (two low p-values in one run, not repeated in two larger runs).
5. ETL correctness as a whole, including the tax calculation.
6. Scale and time: large database, a month of rewards, backup time.
7. Deployment: TLS, proxy headers, alert e-mail and webhooks, dependencies.
8. Browser coverage: other browsers, mobile, Sweeps Coin play, all decision paths.
9. Law.
10. Method: same threat model, similar scripts, each other's reports. Late rounds kept finding defects (TS3-044 to 047, EV3-051 to 059), so the Tester says more are likely to exist.

## 9. The 17 financial questions

Both sides now give the same answers: 6 PASS, 9 PARTIAL, 2 FAIL. Where a side changed, its first answer is in brackets.

| # | Question | Evaluator | Tester | Main basis |
|---|---|---|---|---|
| 1 | Unique id per monetary transaction | PASS | PASS | UUIDs and unique keys; process races |
| 2 | Idempotent operations | PARTIAL | PARTIAL | EV3-018, 044; TS3-010, 034 |
| 3 | Traceable wallet mutations | PASS | PASS | Every change is a posting; not all shown to staff (EV3-030) |
| 4 | Ledger cannot be silently modified or deleted | FAIL | FAIL (was PARTIAL) | EV3-003; TS3-021, 022, 023, 044 |
| 5 | Reversals are compensating entries | PARTIAL | PARTIAL | Yes for rejections; none for refunds or corrections (EV3-011) |
| 6 | Concurrency cannot create inconsistent balances | PASS | PASS | Thread and process races held; audit log excepted (EV3-033) |
| 7 | Decimal-safe values | PASS | PASS | Integer minor units |
| 8 | Promo separated from redeemable | PARTIAL | PARTIAL | Separate accounts; play-through can be banked (EV3-002) |
| 9 | Cash separated from non-cash | PASS | PASS | In the ledger; mixed in reports (EV3-030, TS3-031) |
| 10 | Pending not treated as available | PASS | PASS | Separate accounts |
| 11 | PSP records reconcilable | PARTIAL | PARTIAL | Manual, mock only (EV3-011, 028, 029) |
| 12 | Failures leave no partial state | PARTIAL | PARTIAL (was FAIL) | Eight leftovers found; EV3-017 strands money |
| 13 | Webhooks authenticated and replay-safe | FAIL | FAIL | None exist |
| 14 | Admin adjustments authorized and auditable | PARTIAL | PARTIAL | EV3-004, 026; TS3-030 |
| 15 | Game outcomes cannot create unauthorized credits | PARTIAL | PARTIAL | Predictable after a restore (EV3-005) |
| 16 | A redemption cannot be processed twice | PARTIAL | PARTIAL (was PASS) | EV3-006 with a real PSP |
| 17 | Complete audit trail | PARTIAL | PARTIAL | EV3-004, 030, 033; TS3-038, 045 |

### Legal questions for counsel

Neither agent is legally qualified, and none of this says the platform is legal or illegal. The Evaluator assumes a US operator offering sweepstakes to US residents, with cash mode only under a licence.

| Question | Findings |
|---|---|
| Is there a working free method of entry, given the placeholder address, codes that expire on the review date and a queue that hides codes? | EV3-014, 032, 054 |
| Does Sweeps Coin value above the package price weaken the "free gift" or "buying Gold Coins" position? | EV3-001, TS3-001 |
| Which states must be blocked, at what age, and is a self-declared state enough? | EV3-013, TS3-007 |
| What follows from sign-up, rewards and free entry being open to visitors from sanctioned countries? | EV3-031 |
| Do AML programme duties apply to the sweepstakes model, and must funds be held after a report? | EV3-015, 021, 051; TS3-008 |
| Do tipping-off or report-confidentiality rules apply to hold reasons and staff notes shown to players? | EV3-009 |
| May excluded or newly blocked players be refused redemption (consumer protection, unclaimed property)? | EV3-007, TS3-018 |
| What does the exclusion promise require when a new account defeats it, or an open bet can be doubled? | EV3-008, 022; TS3-006, 017 |
| What refund and card-dispute duties apply? | EV3-011, TS3-005 |
| Is a paytable that differs from actual pay, or a hidden adjustable return beside "provably fair", deceptive? | EV3-012, 045, 059 |
| Are the undisclosed win cap, 24-hour forfeiture and later fee changes fair terms? | EV3-019, 023, 035; TS3-016, 019, 020 |
| Do the published rules match practice: play-through, sponsor, odds, tax and dispute terms, recorded consent? | EV3-002, 036 |
| What prize-tax reporting, privacy, retention and deletion duties apply, including for rejected applicants? | EV3-036, 042 |
| Do the record-keeping weaknesses matter to a regulator? | EV3-003, 004, 028, 029, 053; TS3-012, 021 to 023 |
| What RNG and maths certification is needed? | EV3-005, 016; TS3-040 |

## 10. Clerk's checks

### 10.1 Grouping and counts

- The script found all 106 ids in the grouping, each exactly once, none missing, none extra, in 78 groups. Totals: 14 + 37 + 24 + 3 = 78.
- These match the agents' own counts.
- Both frozen reports match their recorded sha256.

### 10.2 File and line references

All 242 references written as file:line in the table were checked by script for existence and range, and 168 named functions against their real line spans. More than 60 were also read against the source. **Wrong or misleading:**

| Ref | Finding | Cited | What is there | Where the described code is |
|---|---|---|---|---|
| REF-1 | TS3-011 | `etl/jobs/gold_aml_features.py` 68-72, 86-87 | 68-72 is the alert column and the start of main(); **86-87 do not exist** (78 lines) | 49-50 (wagered), 62-63 (flag_low_wagering) |
| REF-2 | TS3-031 | `etl/jobs/gold_rg_features.py` 30-35, 57-60 | Deposits and limit hits; 57-60 is main() | 25-29 (stakes and net loss), 47-52 (markers). 32-33 is right for limit_hits |
| REF-3 | TS3-012 | `etl/jobs/gold_regulatory_report.py` 32; `etl/jobs/gold_ggr.py` 22-23 | Deposits sum; return and a join | 26 (sum of active_players); 18-19 (distinct players per game) |
| REF-4 | TS3-024 | `tools/create_staff.py` 51 | `try:` | 37 and 49 (Platform opens the folder) |
| - | EV3-056 | `index.html` L3437 and L3457 for "verified payout account" | L3437 says "your verified account" | Only L3457 has the quoted words |
| - | TS3-035 | No line numbers given | - | - |

The behaviour in REF-1 to REF-3 was executed by both agents, so only the pointers are affected.

### 10.3 Inconsistencies between documents

**Document against its own log**
1. **R4, repriced package:** text says $49,100 paid out (98.2%); `r4.log` says $48,600 (97.2%).
2. **EV3-012:** the report says the scratch card showed 0.35x and paid 27.34; `e05_games.log` shows 0.5x and 39.06. The ratio (0.78) is the same.
3. **EV3-010:** the report gives 2.3 to 3.0 s from two runs; the kept `e08_live.log` holds one run, at 2.26 s.
4. **EV3-033:** the report describes two runs with 1 to 2 forked rows; the kept log shows one run with 1.
5. The Tester's full test log records pass or fail only, so figures quoted from those tests (for example $3.81 in TS3-001 and 1.83 to 1.88 SC in TS3-013) cannot be matched to a kept log.

**Between documents**
6. **CRITICAL condition:** R3 says agreed by both; R4 says it is not.
7. **R3's table is out of date** for TS3-046 (UNRESOLVED, Tester MEDIUM) and EV3-054 to 059 (unchecked). R4 closes all seven. The table was not reissued; this file applies R4's 22 changes, which the Evaluator has not acknowledged.
8. **EV3-028 and EV3-045** are CONFIRMED in R3 but PARTIALLY CONFIRMED in the validation report. R4 asks for "CONFIRMED as corrected".
9. **The chain's parts differ:** R1 includes EV3-030 and EV3-051; the five-id conditions in R3 and R4 leave both out; the Evaluator's frozen report names only EV3-001, 008, 011 and 015.
10. **EV3-016** is "not a defect" for both sides, yet counted as a HIGH finding by both.
11. **The independence incident is described in two ways.** The findings file says all 43 findings were already written and none was removed. The validation report says that, because of the incident, the EV3-012 topic was left out of the findings. TESTER_COVERAGE_GAPS.md also says recognised points were left out.
12. **The frozen reports still show old ratings and claims** (section 6, and the severity changes in the debate file). The Evaluator's executive summary still gives 16 HIGH and lists EV3-006, 009 and 014 as launch blockers at that level.
13. **The Evaluator's "strengths" list** says the ledger check catches truncated tails; TS3-023 and TS3-044 show cases where it does not.
14. **"Off by default in production"** is still the stated reason for the ratings of several cash-only findings, although TS3-046 shows an exception. Neither side changed those ratings.
15. **TESTER_COVERAGE_GAPS.md is out of date:** it lists disk filling and random-number output as untested; R1 and R4 did a first test of each.
16. **Package profit:** the validation report's $2.2 to $4.1 per package is replaced by $2.17 to $4.69.
17. **A Tester test has no matching finding.** `test_repro_dice_98_wins_lose_money` passes, showing that a winning 98% dice bet returns 98 on a stake of 100. No report mentions it. The clerk has not added it as a finding.
18. **Links not mirrored in R3's table:** 13 "related" links appear on one side only, for example EV3-003 to TS3-022 and TS3-031 to EV3-015. All duplicate links are mirrored.

**Small numeric differences, not disputed**
19. Jackpot threshold 10,315 (Evaluator) and 10,318 (Tester). Median play during the login attack 2.3 to 3.0 s and 5.7 s; the Tester explains this by different hash times. Highest slot return 97.47% and 97.48%.

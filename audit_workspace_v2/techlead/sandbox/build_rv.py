import collections
R=[
("FM-001","Identical outcomes across accounts (RNG input)","PARTIALLY FIXED","Symptom fixed: entropy = pid|client_seed (games.py:333-335, :425-427) so two accounts no longer share a stream. RNG soundness NOT achieved: floats()/stream() grammars still ambiguous (games.py:111, slots.py:30) -> FM2-001 CRITICAL; ':boost' derivation slots.py:375 also aliasable. TL executed (tl_rng.py, tl_api.py).","FM2-001, FM2-018"),
("FM-002","Fruit Fiesta 100 RTP ~115%","FIXED","Pay scale 0.83 (slots.py:689); tests/test_slot_rtp_exact.py 48 passed in TL run (exact RTP 90-99% for 47 slots).","FM2-030 (bespoke engines still sampled)"),
("FM-003","Stored XSS in back office","FIXED","ja() helper + username regex; TL reviewed backoffice.html: all dynamic sinks use esc()/ja(), tbl() escapes cells, msg() uses textContent; both agents' Playwright probe: no execution. index.html's 75 innerHTML sites not fully reviewed by anyone.","FM2-020 (CSP unsafe-inline)"),
("FM-004","Half-open POST freezes platform","FIXED","TL executed against uvicorn: /api/config 200 in 0.02 s while a half-open POST was pending; body read before lock with 10 s/1 MB limits (api.py:221-251).","-"),
("FM-005","Two-person approval bypass via sweeps settings","PARTIALLY FIXED","All DEFAULTS keys now need a second admin (platform.py:353-359) with old/new in audit; but the approver's UI shows only a one-line summary, no values, no payload hash/expiry; packages have no sc/price ceiling.","FM2-008"),
("FM-006","Finance SoD: sub-threshold credits, same user mints and releases","PARTIALLY FIXED","Cumulative 24 h caps and funder-cannot-release (platform.py:228-236) verified; AMOE approvals are outside the maker/approver table (TL executed same-user AMOE+redemption -> paid); credit key can be random.","FM2-011, FM2-023"),
("FM-007","AML hold control defeated","PARTIALLY FIXED","Cash path fixed (aml_case_open, admin override, resolve_case only closer; payments.py:222-250, compliance.py:195-224). Sweeps redemptions: no re-check of cases opened after request (TL executed: finance released a redemption with an open case).","FM2-012"),
("FM-008","Self-exclusion could be shortened","FIXED","Extend-only max(new, current) (compliance.py:161-175).","FM2-033 (open-round forfeiture policy)"),
("FM-009","Payouts stuck with no recovery path","PARTIALLY FIXED","Resolver for payments and redemptions with maker-checker and same idempotency keys (payments.py:282-318, sweeps.py:611-630). Gaps: purchases not covered; no UI/scheduler; resolver reverses on 'PSP has no record' with no age/in-flight guard (TL executed with late-settling mock); monitor ignores redemptions/purchases.","FM2-009, FM2-010"),
("FM-010","Production integrations absent (PSP/KYC/sanctions/geo; RNG certification)","NOT FIXED (by decision / integration needed)","Mock PSP/KYC/geo remain by design; start-up refuses prod without explicit mock acknowledgements (platform.py:58-75) - only when env is exactly 'prod'. No RNG certification.","FM2-004 (gate), FM2-017, FM2-031"),
("FM-011","No refund/chargeback/webhook handling","NOT FIXED (by decision / integration needed)","No routes or service methods (Tester enumerated 48 routes; TL re-read api.py).","FM2-003 (gate)"),
("FM-012","Location and state self-declared","NOT FIXED (by decision / integration needed)","Geo is a header or nothing; state typed; claims/AMOE use the licence country not request location.","FM2-004 (gate)"),
("FM-013","Redemption payout has no destination binding; UI claims 'verified payout account'","NOT FIXED (no decision recorded in AUDIT_FIXES)","payout(usd,'USD',rid) takes no destination; UI text unchanged (index.html:3442).","(open; not re-raised by agents) see FM2-004"),
("FM-014","Purchase -> 1x play -> cash-out loop without automated AML/velocity/chargeback hold","NOT FIXED (no decision recorded in AUDIT_FIXES)","Only manual_review default and a large_purchase case at the threshold; no velocity rule; amplified by FM2-001/FM2-014/FM2-015.","FM2-014, FM2-015, FM2-019"),
("FM-015","Non-CAS payout approval; double PSP payout beyond one process; limit races","NOT FIXED (by decision; documented only in README)","Reproduced by TL: cash 30/30 double success, 45 PSP payouts for 30; sweeps 20/20 double approval, 40 PSP payouts for 20 with a clean ledger; deposit limit 20/20 doubled.","FM2-002 (HIGH), FM2-016"),
("FM-016","PSP reconciliation circular, warning-only, misses duplicates","PARTIALLY FIXED","New break types and critical DQ for duplicate/direction/currency/amount; Spark tests pass. Still our-events-vs-PSP-file, manual pipeline run, no bank statement recon.","FM2-002 (detective dependence), FM2-029"),
("FM-017","Ledger tamper-evidence weaker than claimed","PARTIALLY FIXED + REGRESSION","Triggers (verified: UPDATE refused), keyed HMAC chain, signed heads, metadata in hash all present. hv=0 downgrade bypass, cache and emptied accounts unverified (TL executed). New false alarms from the head read.","FM2-005, FM2-006, FM2-007 (REGRESSION)"),
("FM-018","Idempotency weaknesses","PARTIALLY FIXED","Ledger binds key to type/currency/player/legs and raises IdempotencyConflict (wallet.py:~235-243, 409 in API). Service-level replays unbound; no key on /api/play; staff keys share global space.","FM2-022"),
("FM-019","Failed payment attempts deleted; PSP-success/ledger-failure leaves pending","PARTIALLY FIXED","payment_attempts table records declines/unconfirmed for deposits and purchase declines (payments.py:~60-70); unconfirmed purchases still stranded and unrecorded.","FM2-009"),
("FM-020","No bank reconciliation; SC liability not recognised; no safeguarding model","NOT FIXED (by decision; accounting/legal)","Not attempted (AUDIT_FIXES). Partial reporting: sc_liability in summary, customer_liability in gold balances.","FM2-036"),
("FM-021","gold.player_balances ignores SC/GC","FIXED","Pivot of six account kinds and customer_liability incl. redeemable + pending SC (gold_player_balances.py:15-27).","FM2-029 (DQ narrow)"),
("FM-022","No max-win; jackpot off-ledger; house can go negative","PARTIALLY FIXED","Per-round max_win cap (default 200 x max stake = 100,000 SC on US-SWEEPS) and house_negative alert; jackpot pool still off-ledger and reduced by uncapped win; house negative not prevented.","FM2-024"),
("FM-023","Server seed plaintext in DB","FIXED","New seeds stored as enc1:<salt>, seed = HMAC(ledger key, salt) (games.py:264-289); legacy plaintext seeds persist until rotation. Residual risk now tracked as key lifecycle.","FM2-006"),
("FM-024","Operator-adjustable undisclosed RTP + 'Provably fair' banner; no certification","NOT FIXED (by decision / legal)","Banner remains and is now demonstrably undermined (FM2-001) and mis-described (FM2-018). No disclosure/certification.","FM2-018"),
("FM-025","Small-stake rounding / no minimum stake","FIXED","min_stake default 100 enforced (games.py:236, :419).","-"),
("FM-026","Open multi-step rounds never expire","FIXED","24 h forfeiture on rotation/new multi-step round (games.py:293-306); no background sweeper; policy side effect on excluded players.","FM2-033"),
("FM-027","Test suite coexists with critical defects","PARTIALLY FIXED","Exact-RTP suite and cross-account test added; still no concurrency tests, no cross-grammar RNG test (314 pass while FM2-001 exists), loose bands remain.","FM2-001, FM2-030"),
("FM-028","Monitoring blind spots","PARTIALLY FIXED","house_negative alert added; no per-player, issuance-velocity, round<->ledger, or sweeps stuck alerts.","FM2-009, FM2-019"),
("FM-029","ETL circular checks, unauthenticated event files, SC mixed with USD","PARTIALLY FIXED","Recon hardened (FM-016); regulatory SC definition left to counsel; event files still unauthenticated JSONL.","FM2-036"),
("FM-030","AML ETL ratio sums GC/SC stakes","FIXED","Wagering counts cash rounds only (gold_aml_features.py:50); side effect: sweepstakes players have no AML wagering feature.","FM2-019"),
("FM-031","In-memory limits; leftmost XFF; lockout DoS","PARTIALLY FIXED","Rightmost-N XFF and username+address lockout verified (api.py:~215-225, :395-412). Still in-process; trust_proxy off by default makes all clients one address behind a proxy; keys never expire unless touched.","FM2-028"),
("FM-032","Authentication weaknesses","PARTIALLY FIXED + REGRESSION","Min 10, PBKDF2 600k, constant-time-ish login (auth.py). No staff or player MFA; username enumeration remains. The min-10 change was not mirrored in the signup pre-check (REGRESSION).","FM2-020, FM2-021"),
("FM-033","Viewer role reads PII; plaintext PII","PARTIALLY FIXED","Viewer masked (api.py:~495-510); PII still plaintext at rest.","-"),
("FM-034","Insecure defaults / destructive tooling","PARTIALLY FIXED","Default env now 'prod'; make demo uses its own folder. Fail-open on any other string ('production').","FM2-017"),
("FM-035","Deployment/DR/migrations/supply chain","PARTIALLY FIXED","requirements.lock.txt added; no CI, migrations or multi-writer DB; no key backup/DR path.","FM2-006, FM2-002"),
("FM-036","Bonus farming / multi-accounting","NOT FIXED (integration needed)","Needs real identity; reproduced (five identical identities verified; 1,500-account sim).","FM2-014"),
("FM-037","Excluded/suspended/blocked players cannot redeem own SC","NOT FIXED (by decision)","redeem() still calls assert_can_play (sweeps.py:~506-510).","(policy; counsel)"),
("FM-038","Thin responsible-gaming tooling","NOT FIXED (by decision)","Only deposit limit and extend-only exclusion exist; no loss/time limits or reality checks.","FM2-033"),
("FM-039","AMOE lacks evidence and independent control","NOT FIXED (by decision/ops)","Placeholder mailing address still in settings (sweeps.py:60); approval outside SoD (TL executed).","FM2-011"),
("FM-040","Approve does not re-check suspension","FIXED","payments.py:~228, sweeps.py:~559 re-check at decision time.","-"),
("FM-041","Hold reason not persisted; queue omits suspension/AML","FIXED","hold_reason column; held-withdrawal queue shows reason, suspension and AML count (api.py:~480). Redemption queue does not show AML count.","FM2-012"),
("FM-042","Package economics SC/$ > 1","NOT FIXED (by decision; counsel)","Packages unchanged (sweeps.py:48-55).","FM2-015"),
("FM-043","No password change/reset/recovery/session revocation","PARTIALLY FIXED","change-password and logout-everywhere present (auth.py:~95-112); no reset/recovery.","-"),
("FM-044","Sweepstakes structure items","NOT FIXED (counsel)","Not code; flagged for qualified counsel; no legal conclusion drawn.","FM2-004, FM2-015, FM2-036"),
("FM-045","Wallet.post no currency validation","FIXED","wallet.py post() refuses currency mismatch (verified in code).","FM2-034"),
("FM-046","Compliance side effects outside the money transaction","PARTIALLY FIXED","Outbox + atomic Platform.register verified; the signup route still creates credentials afterwards.","FM2-021 (REGRESSION path)"),
("FM-047","Player name unescaped; no CSP; token in localStorage","PARTIALLY FIXED","Name escaped, CSP present but unsafe-inline; player token still in storage; staff token in sessionStorage.","FM2-020"),
("FM-048","Unhandled 500s on malformed input","PARTIALLY FIXED","Strict int money fields; remaining 500s (client-log list body TL executed, unknown payment id).","FM2-032"),
("FM-049","SAQ-A claim vs mock checkout with PAN fields","NOT FIXED (integration needed)","Only the docstring changed; demo checkout still collects card data in the DOM (index.html:3338-3345).","FM2-004 (gate)"),
("FM-050","create_staff --reset reactivates/audits as system","FIXED","--reactivate flag, unknown user fails, audit os:<operator> (tools/create_staff.py:29-72).","-"),
("FM-051","fee_pct unvalidated","FIXED","0..50 validated (sweeps.py _validate).","FM2-026 (fee booking)"),
("FM-052","No body-size limit","FIXED","413 above 1,000,000 bytes (api.py:224-246).","-"),
("FM-053","_claim swallows exceptions","FIXED","Only sqlite3.IntegrityError maps to already_claimed (sweeps.py:~330).","-"),
("FM-054","Withdrawal wagering 1x on gross bets (design)","NOT FIXED (by decision; informational)","Unchanged.","FM2-027"),
("FM-055","Boolean accepted as amount","FIXED","Minor strict int type; bool checks in redeem/bo_credit.","-"),
("FM-056","Verified strengths","NOT APPLICABLE (positive observations)","Re-verified: see TECH_LEAD_FINAL_REVIEW.md section Strengths; two of its implied assurances (no client path to alter outcomes) are now false (FM2-001).","FM2-001"),
("FM-057","Front-end money logic: no client-side manipulation","NOT APPLICABLE (observation)","No client-side money logic found by either agent; the exploit is an API-level RNG issue.","FM2-001"),
("FM-058","No throttle on gameplay/financial endpoints","FIXED","Per-player limiters (240 plays/min, 20 money ops/min) verified in api.py; in-process only.","FM2-028"),
]
c=collections.Counter()
def cat(s):
    s=s.upper()
    if s.startswith("FIXED"): return "FIXED"
    if s.startswith("PARTIALLY"): return "PARTIALLY FIXED"
    if s.startswith("NOT FIXED"): return "NOT FIXED"
    if s.startswith("REGRESSED"): return "REGRESSED"
    return "N/A (observation)"
for r in R: c[cat(r[2])]+=1
assert len(R)==58
o=["# REMEDIATION VERIFICATION (Tech Lead, round 2)\n",
"Each round-1 finding FM-001..FM-058 was re-checked against the fixed snapshot by code reading and, where stated, execution. Status values: FIXED / PARTIALLY FIXED / NOT FIXED (by decision or integration needed) / REGRESSED. 'Regression' is recorded where a remediation created a NEW defect; the original finding keeps its own status and the regression is listed in section 2(b).\n",
f"**Summary:** FIXED {c['FIXED']}, PARTIALLY FIXED {c['PARTIALLY FIXED']} (including 2 that also carry a REGRESSION: FM-017 -> FM2-007, FM-032 -> FM2-021), NOT FIXED {c['NOT FIXED']} (14 by recorded decision, policy/counsel or because an external integration is needed; FM-013 and FM-014 are not mentioned anywhere in AUDIT_FIXES.md - not fixed and no decision recorded), NOT APPLICABLE (positive observations FM-056/FM-057) {c['N/A (observation)']}. Total 58. REGRESSED as a stand-alone status: 0 - no original defect became worse; new failure modes were created by two fixes (listed in 2(b)).\n",
"Regressions are recorded as a flag on the item whose fix caused them (FM-017, FM-032) and tracked as FM2-007 and FM2-021; further hazards created by fixes (FM2-006, FM2-010, FM2-018, FM2-033) are listed in 2(b).\n",
"\n## 1. Per-finding verification\n\n| Round-1 id | Title | Status | Evidence | Round-2 findings |\n|---|---|---|---|---|"]
for r in R: o.append(f"| {r[0]} | {r[1]} | **{r[2]}** | {r[3]} | {r[4]} |")
o.append("""
## 2. Classification of round-2 findings against the remediation

**(a) Incomplete fixes of round-1 items:** FM2-002 (FM-015, left by decision), FM2-003 (FM-011), FM2-004 (FM-010/012), FM2-005 (FM-017: hv=0 downgrade, cache), FM2-008 (FM-005: approver blind), FM2-009 (FM-009/019: purchases, monitoring), FM2-011 (FM-006/039: AMOE outside SoD), FM2-012 (FM-007: sweeps path), FM2-014 (FM-036), FM2-015 (FM-042), FM2-016 (FM-015 limit races), FM2-017 (FM-034: fail-closed implemented as exact match), FM2-019 (FM-028/030), FM2-020 (FM-032/047), FM2-022 (FM-018), FM2-023 (FM-006), FM2-024 (FM-022), FM2-030 (FM-027), FM2-032 (FM-048), FM2-036 (FM-029).

**(b) Regressions / hazards introduced by the fixes:**
- FM2-007: false CRITICAL chain alarms - caused by FM-017's new `chain_heads` read (second snapshot); the pre-fix verifier had no head comparison. EXECUTED: 574/3,548 false results at ~41 plays/s.
- FM2-021: signup orphans - FM-032 raised the password minimum to 10 and FM-003 added a username regex in `auth.create_user`, but `api.signup` still pre-checks `len(password) < 8` and runs `P.register` (bonus issued) before `create_user`. Before the fixes the two checks agreed, so there was no deterministic orphan path. EXECUTED through HTTP.
- FM2-006: silent key regeneration and one key rooting chain MACs and the server seed - FM-017/FM-023 made the ledger key load-bearing without a missing-key guard. EXECUTED.
- FM2-010: resolver reverses on 'no PSP record' without in-flight guard - a hazard created by the FM-009 design. EXECUTED with a late-settling mock.
- FM2-018: published fairness method text edited by the FM-001 change documents only the floats() grammar.
- FM2-033: FM-026's 24 h forfeiture turns the long-standing 'excluded player cannot finish a round' into a forfeited stake (policy).

**(c) New / never-seen issues (not caused by a fix):** FM2-001 (pre-existing in the original RNG grammar; never found in round 1; FM-001's fix did not close it), FM2-013 (staff audit log), FM2-025, FM2-026, FM2-027, FM2-028, FM2-029, FM2-031, FM2-034, FM2-035, FM2-037.
""")
open("../REMEDIATION_VERIFICATION.md","w").write("\n".join(o))
print(c)

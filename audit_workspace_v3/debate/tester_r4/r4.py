import sys, tempfile, sqlite3, threading, json, collections, math
from h import *
D = lambda: Path(tempfile.mkdtemp())
def H(t): print("\n=== " + t)
def raw(d): c = sqlite3.connect(Path(d)/"casino.db", isolation_level=None); c.execute("PRAGMA foreign_keys=OFF"); return c
give = lambda P, s, n, key="z": P.coins.issue(s, "SC", n, key=key + s, txn_type="amoe", counts_toward_playthrough=False, jurisdiction="US-SWEEPS")
H("EV3-054 free-entry queue, through the API; attempts to reach the 201st code another way")
P = plat(D()); c = api(P); F = staff(P, "finance"); [P.sweeps.amoe_request(sw(P)) for _ in range(200)]; u, h, pid = signup(c); P.clock.advance(minutes=1); r = c.post("/api/amoe", headers=h).json()
q = c.get("/api/backoffice/amoe", headers=F).json(); print("listed", len(q), "| code visible:", r["code"] in [x["code"] for x in q]); print("total shown to staff on the Prizes tab:", c.get("/api/backoffice/summary", headers=F).json()["sweeps"]["amoe_waiting"])
prof = c.get(f"/api/backoffice/players/{pid}", headers=F).json()["sweeps"]["amoe"]; print("player profile API carries the code:", r["code"] in [x["code"] for x in prof]); print("approve by id from the profile:", c.post(f"/api/backoffice/amoe/{prof[0]['request_id']}/review", headers=F, json={"approve": True}).status_code); src = Path("/home/user/gluejobs/audit_workspace_v3/tester/sandbox/casino/web/backoffice.html").read_text(); print("staff page renders the profile's amoe list:", "sweeps.amoe" in src)
P.clock.advance(days=30); print("30 days later, expired codes still in the list:", (lambda j: (len(j), type(j).__name__))(c.get("/api/backoffice/amoe", headers=staff(P, "finance")).json()))
H("EV3-055 redemption queue flood through the API, default throttle")
P = plat(D(), money_ops_per_minute=20); c = api(P); F = staff(P, "finance"); _, a, ap = signup(c); _, v, vp = signup(c); _, e, ep = signup(c); [give(P, x, 100_00) for x in (ap, vp, ep)]; early = c.post("/api/redeem", headers=e, json={"amount": 50_00, "idempotency_key": "e"}).json(); P.clock.advance(seconds=1); n = 0
for i in range(200):
    r = c.post("/api/redeem", headers=a, json={"amount": 1, "idempotency_key": f"f{i}"})
    if r.status_code == 429: P.money_limiter.reset(ap); n += 1; r = c.post("/api/redeem", headers=a, json={"amount": 1, "idempotency_key": f"f{i}"})
    assert r.status_code == 201
P.clock.advance(seconds=1); mine = c.post("/api/redeem", headers=v, json={"amount": 50_00, "idempotency_key": "v"}).json(); ids = [x["redemption_id"] for x in c.get("/api/backoffice/redemptions", headers=F).json()]; print("throttle windows needed (minutes):", n, "| later honest request visible:", mine["redemption_id"] in ids, "| EARLIER honest request visible:", early["redemption_id"] in ids, "| open count shown:", c.get("/api/backoffice/summary", headers=F).json()["sweeps"]["redemptions_open"])
P.bo_suspend("s", ap, True, "flood"); print("still hidden after suspending the flooder:", mine["redemption_id"] not in [x["redemption_id"] for x in c.get("/api/backoffice/redemptions", headers=F).json()]); print("approve by id anyway:", c.post(f"/api/backoffice/redemptions/{mine['redemption_id']}/review", headers=F, json={"approve": True}).status_code, "| cancel-by-player route:", any("cancel" in getattr(r, "path", "") for r in c.app.routes))
P = plat(D()); x = cash(P); y = P.bo_credit("a1", x, 5_000_00, "one", "k0")["pending_approval"]
for i in range(100): P.clock.advance(seconds=1); P.bo_decide("a2", P.bo_set_rtp("a1", "reef-blaster", 9500)["pending_approval"], False, "")
print("pending approval still listed after 100 newer decided ones:", y in [z["approval_id"] for z in P.staff.list_approvals()])
H("EV3-056 payout destination"); cols = [f"{t[0]}.{r[1]}" for t in P.conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall() for r in P.conn.execute(f"PRAGMA table_info({t[0]})")]; print([x for x in cols if any(w in x.lower() for w in ("iban", "bank", "card", "payout_", "destination", "method", "token", "address"))]); import inspect; print(inspect.signature(P.psp.payout)); print("request models accept one:", [m for m in ("destination", "iban", "account") if m in Path("/home/user/gluejobs/audit_workspace_v3/tester/sandbox/casino/api.py").read_text().split("class AmountIn")[1][:300]])
H("EV3-057 partial setting"); P = plat(D(), two_person=False); P.bo_set_sweeps_setting("a", "redemption", {"daily_base_usd": 1000_00, "fee_pct": 3}); P.bo_set_sweeps_setting("a", "redemption", {"min_sc": 500}); print({k_: P.sweeps.settings()["redemption"][k_] for k_ in ("daily_base_usd", "fee_pct", "min_sc")}, "(a 1,000 limit went back to 3,000)")
H("EV3-058 start-up"); base = dict(env="prod", sweeps_only=True, allow_mock_psp=True, allow_mock_kyc=True, allow_no_geo=True); print("two_person off:", Config(**base, two_person=False).startup_problems(1, 0)); P = Platform(D(), config=Config(**base)); P.staff.create_user("viewonly", SP, "viewer"); create_app(P); print("prod starts with one VIEWER and no admin at all: yes")
H("EV3-059"); P = plat(D()); c = api(P); _, h, pid = signup(c); r = c.post("/api/play", headers=h, json={"game_id": "neon-sevens", "stake": 100}).json(); f = c.post("/api/play", headers=h, json={"game_id": "reef-blaster", "stake": 100, "params": {"target": "kraken"}}).json(); print("reply rtp_bp", r["outcome"]["rtp_bp"], "| history", c.get("/api/history", headers=h).json()[0]["rtp_bp"], "| shooter chance x prize", f["outcome"]["chance"]*100)
H("TS3-046 existing cash account in a sweeps-only production start")
d = D(); P = Platform(d, config=Config(env="dev")); c = api(P); u, h, pid = signup(c, jur="JUR-A", state=None); c.post("/api/deposit", headers=h, json={"amount": 500_00, "idempotency_key": "a"}); P.conn.close()
for name, kw, hd in (("no location check", dict(allow_no_geo=True), {}), ("header, visitor US", dict(geo_header="CF-IPCountry"), {"CF-IPCountry": "US"}), ("header missing", dict(geo_header="CF-IPCountry"), {})):
    Q = Platform(d, config=Config(env="prod", sweeps_only=True, allow_mock_psp=True, allow_mock_kyc=True, require_staff_mfa=False, **kw))
    if not Q.staff.count(): Q.staff.create_user("adm", SP, "admin")
    c = api(Q); h = {"Authorization": "Bearer " + c.post("/api/login", json={"username": u, "password": PW}).json()["token"], **hd}; o = [c.post(p, headers=h, json=b) for p, b in (("/api/deposit", {"amount": 100, "idempotency_key": name}), ("/api/play", {"game_id": "coin-flip", "stake": 100}), ("/api/withdraw", {"amount": 100, "idempotency_key": name + "w"}))]; print(f"{name:20}", [(r.status_code, r.json().get("error")) for r in o]); Q.conn.close()
H("TS3-044 which accounts limit the window?")
def erase(d, txn):
    c = raw(d); [c.execute(f"DROP TRIGGER IF EXISTS {t}") for t in ("postings_no_delete", "transactions_no_delete")]; c.execute("DELETE FROM postings WHERE txn_id=?", (txn,)); c.execute("DELETE FROM transactions WHERE txn_id=?", (txn,)); c.execute("UPDATE account_balances SET balance=(SELECT COALESCE(SUM(amount),0) FROM postings p WHERE p.account_id=account_balances.account_id)"); c.close()
flip = lambda P, x: P.games.play_game(x, "coin-flip", 100, {}, "AA")
d = D(); P = Platform(d, config=Config()); a, b = cash(P, 100_00), cash(P, 100_00); r = flip(P, a); flip(P, b); t = P.conn.execute("SELECT txn_id FROM transactions WHERE ref_id=? ORDER BY rowid DESC", (r["round_id"],)).fetchone()[0]; erase(d, t); flip(P, a); flip(P, b); print("bet, one later bet by another player ->", P.wallet.verify_chain())
d = D(); P = Platform(d, config=Config()); a, others = cash(P, 100_00), [cash(P, 100_00) for _ in range(5)]; P.admin_credit(a, 900_00, "theft", operator="thief"); t = P.conn.execute("SELECT txn_id FROM transactions WHERE txn_type='admin_adjustment' ORDER BY rowid DESC").fetchone()[0]; [flip(P, x) for _ in range(20) for x in others]; erase(d, t); print("staff credit erased after 100 bets by others: right after", len(P.wallet.verify_chain())); flip(P, a); P.admin_credit(others[0], 1_00, "ordinary credit"); print("   after one bet by the player and one ordinary credit ->", P.wallet.verify_chain())
d = D(); P = Platform(d, config=Config()); a, others = cash(P, 100_00), [cash(P, 100_00) for _ in range(5)]; w = P.payments.request_withdrawal(a, 80_00, "AA", "w"); [flip(P, x) for _ in range(20) for x in others]; t = P.conn.execute("SELECT txn_id FROM transactions WHERE txn_type='withdrawal_request'").fetchone()[0]; erase(d, t); flip(P, a); print("withdrawal request erased after 100 bets by others, then one bet by the player ->", P.wallet.verify_chain(), "| playable balance back:", P.wallet.player_balance(a) > 90_00, "| request row still", P.payments._get(w["payment_id"])["status"])
try: P.payments.review_withdrawal(w["payment_id"], True, True)
except Exception as ex: print("  approve:", ex)
P.monitor._last_chain_check = 0; P.monitor.run_once(); print("   after that withdrawal is paid: pending", P.wallet.balance(f"player:{a}:pending_withdrawal"), "alerts", [x["title"] for x in P.monitor.state["alerts"] if x["severity"] == "critical"])
H("TS3-045 an ordinary lock error, real second connection, no crash")
d = D(); P = plat(d); c = api(P); F = staff(P, "finance"); s = sw(P); give(P, s, 100_00); rid = P.sweeps.redeem(s, 50_00, "US", "r")["redemption_id"]; P.conn.execute("PRAGMA busy_timeout=300"); real = P.staff.audit
def locked(*x):
    if x[1] != "redemption_approved": return real(*x)
    k2 = raw(d); k2.execute("BEGIN IMMEDIATE")
    try: return real(*x)
    finally: k2.execute("ROLLBACK"); k2.close()
P.staff.audit = locked; r = c.post(f"/api/backoffice/redemptions/{rid}/review", headers=F, json={"approve": True}); P.staff.audit = real; print("HTTP", r.status_code, "| status", P.sweeps.get_redemption(rid)["status"], "decided_by", P.sweeps.get_redemption(rid)["decided_by"], "| audit rows", P.conn.execute("SELECT COUNT(*) FROM audit_log WHERE action='redemption_approved'").fetchone()[0], "| retry", c.post(f"/api/backoffice/redemptions/{rid}/review", headers=F, json={"approve": True}).status_code)
H("Chain with EV3-001/002 fixed by price (100 SC for $99.99, fresh accounts): does the cash-out path close?")
P = plat(D()); P.sweeps.set_setting("signup_bonus", {"gc": 100, "sc": 0}); pk = P.sweeps.settings()["packages"]; pk[-1]["sc"] = 100_00; P.sweeps.set_setting("packages", pk); inn = out = 0
for i in range(10):
    s = sw(P, name="Same Person")
    for j in range(50): P.sweeps.purchase(s, "p9999", "tok_visa", "US", f"b{j}")
    while not P.sweeps.overview(s)["playthrough"]["met"]: P.games.play_game(s, "roulette", 100_00, {"bets": [{"type": "red", "amount": 50_00}, {"type": "black", "amount": 50_00}]}, "US", coin="SC")
    x = P.sweeps.redeem(s, min(P.coins.balances(s)["sc_redeemable"], P.sweeps.limits(s)["daily"]), "US", "r"); P.sweeps.review_redemption("fin", x["redemption_id"], True); inn += 4999_50; out += x["amount"]
print(f"10 accounts: card spend ${inn/100:,.2f}, paid out the same day ${out/100:,.2f} ({out/inn:.1%}), AML cases {P.conn.execute('SELECT COUNT(*) FROM aml_cases').fetchone()[0]}")

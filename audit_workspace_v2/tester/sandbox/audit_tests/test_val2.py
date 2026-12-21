import re, pytest, subprocess
from fastapi.testclient import TestClient
from casino.platform import Config, Platform
from casino.api import create_app
from casino.compliance import ComplianceError
from audit_tests.test_probe1 import mk, reg
from audit_tests.test_probe2 import staffH

def test_ev003_no_refund_paths(tmp_path):
    P = mk(tmp_path); app = create_app(P)
    paths = sorted(app.openapi()["paths"])
    hits=[p for p in paths if re.search("refund|chargeback|webhook|reverse|debit|clawback|dispute", p, re.I)]
    print("routes matching refund/chargeback/webhook/reverse/debit:", hits, "of", len(paths))
    out = subprocess.run(["grep","-rniE","chargeback|refund|clawback|dispute","casino/","--include=*.py"],capture_output=True,text=True).stdout
    print("grep casino/*.py:", out.strip().splitlines()[:6])

def test_ev004_geo_state(tmp_path):
    cfg = Config(env="dev", two_person=False, geo_header="X-Geo")
    P = Platform(tmp_path, config=cfg); c = TestClient(create_app(P))
    # 1: state self-declared: blocked state NY rejected, but lie 'TX' accepted regardless of real location
    r = c.post("/api/signup", json={"username":"liar1","password":"longenoughpw1","name":"Liar One","dob":"2000-01-01","jurisdiction":"US-SWEEPS","state":"NY"}); print("NY:", r.status_code, r.json().get("error"))
    r = c.post("/api/signup", json={"username":"liar2","password":"longenoughpw1","name":"Liar Two","dob":"2000-01-01","jurisdiction":"US-SWEEPS","state":"TX"}); print("TX (claimed):", r.status_code)
    tok = {"Authorization":"Bearer "+r.json()["token"]}
    # 2: geo header says player is in a non-allowed country: play blocked, but reward claims?
    g = {**tok, "X-Geo":"FR"}
    p = c.post("/api/play", json={"game_id":"coin-flip","stake":100,"params":{"pick":"heads"},"coin":"GC"}, headers=g); print("play from FR:", p.status_code, p.json().get("error"))
    cl = c.post("/api/rewards/claim", json={"kind":"wheel"}, headers=g); print("wheel claim from FR:", cl.status_code, cl.json())
    am = c.post("/api/amoe", headers=g); print("amoe request from FR:", am.status_code)
    rd = c.post("/api/redeem", json={"amount":100,"idempotency_key":"abc"}, headers=g); print("redeem from FR:", rd.status_code, rd.json().get("error"))
    # 3: dob self-declared
    r = c.post("/api/signup", json={"username":"kid1","password":"longenoughpw1","name":"Kid","dob":"1900-01-01","jurisdiction":"US-SWEEPS","state":"TX"}); print("dob 1900:", r.status_code)

def test_ev012_admin_credit(tmp_path):
    P = mk(tmp_path, two=False); c = TestClient(create_app(P))
    pid = reg(P, "Sus Pect", "JUR-A"); P.bo_suspend("x", pid, True, "fraud suspected")
    H = staffH(P, "finance", "fin-z")
    r1 = c.post("/api/backoffice/credit", json={"player": pid, "amount": 500, "reason": "oops one"}, headers=H)
    r2 = c.post("/api/backoffice/credit", json={"player": pid, "amount": 500, "reason": "oops one"}, headers=H)
    print("credit suspended player, no idempotency_key, sent twice:", r1.status_code, r2.status_code, "balance", P.wallet.player_balance(pid))
    bo = [p for p in create_app(P).openapi()["paths"] if "backoffice" in p]
    print("backoffice routes with credit/debit/adjust:", [p for p in bo if re.search("credit|debit|adjust|revers",p)])

def test_ev015_csp_mfa(tmp_path):
    P = mk(tmp_path); c = TestClient(create_app(P))
    r = c.get("/"); print("CSP:", r.headers.get("content-security-policy"))
    P.staff.create_user("staffer1","a-long-staff-password","admin")
    r = c.post("/api/staff/login", json={"username":"staffer1","password":"a-long-staff-password"}); print("staff login single factor ->", r.status_code, list(r.json()))

def test_ev016_get_me_mints_referral(tmp_path):
    P = mk(tmp_path); c = TestClient(create_app(P))
    a = P.register("Ref Erer","1990-01-01","US","US-SWEEPS","TX"); P.auth.create_user("referrer1","longenoughpw1",a["player_id"])
    code = P.conn.execute("SELECT referral_code FROM sweeps_players WHERE player_id=?", (a["player_id"],)).fetchone()[0]
    b = P.register("Friend Ly","1990-01-01","US","US-SWEEPS","TX", code)["player_id"]
    P.sweeps.set_setting("referral", {"min_friend_purchases_usd": 5000}); P.sweeps.purchase(b, "p9999", "tok_visa", "US", "x1")
    before = P.coins.balances(a["player_id"])["sc"]
    # purchase() itself calls check_referral(referee) only after round>=1 condition false; play then GET /api/me as referrer
    P.games.play_game(b, "coin-flip", 100, {}, "US", coin="GC")
    mid = P.coins.balances(a["player_id"])["sc"]
    P.auth.create_user("friend01","longenoughpw1",b)
    tok = {"Authorization":"Bearer "+P.auth.login("friend01","longenoughpw1")}
    c.get("/api/me", headers=tok); after = P.coins.balances(a["player_id"])["sc"]
    print("referrer SC before/after-friend-play/after GET /api/me:", before, mid, after)

def test_ev017_ev023(tmp_path):
    P = mk(tmp_path); pid = reg(P,"Mixed Cur","US-SWEEPS"); P.sweeps.purchase(pid,"p499","tok_visa","US","k")
    rows = P.conn.execute("SELECT currency, SUM(amount) s FROM postings p JOIN transactions t USING(txn_id) GROUP BY 1").fetchall()
    print("per-currency sums:", [tuple(r) for r in rows], "global trial balance:", P.wallet.trial_balance())
    # open-round is unthrottled
    c = TestClient(create_app(P)); tok = {"Authorization":"Bearer "+P.auth.login if False else ""}

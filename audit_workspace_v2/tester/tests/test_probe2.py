import threading, pytest, sqlite3
from casino.platform import Config, Platform
from casino.compliance import ComplianceError
from fastapi.testclient import TestClient
from casino.api import create_app
from audit_tests.test_probe1 import mk, reg

def staffH(P, role, name):
    try: P.staff.create_user(name, "a-long-staff-password", role)
    except Exception: pass
    return {"Authorization": "Bearer " + P.staff.login(name, "a-long-staff-password")["token"]}

def sweeps_player(P, name="Sue Smith"):
    return reg(P, name, "US-SWEEPS")

def test_orphan_bonus(tmp_path):
    P = mk(tmp_path); c = TestClient(create_app(P))
    for i in range(3):
        c.post("/api/signup", json={"username":"orph1","password":"abcdefgh9","name":"A B","dob":"1990-01-01","jurisdiction":"US-SWEEPS","state":"TX"})
    gc = P.conn.execute("SELECT COALESCE(SUM(balance),0) FROM account_balances a JOIN accounts USING(account_id) WHERE kind='gc' AND owner_id!='house'").fetchone()[0]
    print("GC minted to orphan accounts:", gc)
    assert gc > 0

def test_multi_account_bonus(tmp_path):
    P = mk(tmp_path)
    ids = [sweeps_player(P, "Same Person") for _ in range(5)]
    sc = sum(P.coins.balances(i)["sc_locked"] for i in ids)
    print("5 registrations same name/dob -> locked SC", sc)
    assert sc == 5*200

def test_amoe_sod_bypass(tmp_path):
    P = mk(tmp_path, two=True); P.config.two_person = True
    pid = sweeps_player(P)
    P.sweeps.coins.open_accounts(pid)
    # player requests AMOE; a single finance user approves -> redeemable SC, no 2nd person, then same user approves redemption
    r = P.sweeps.amoe_request(pid)
    P.staff.create_user("fin-1","a-long-staff-password","finance")
    P.bo_review_amoe("fin-1", r["request_id"], True, "ok")
    print(P.coins.balances(pid))
    # play through requirement 1x: wager 5.00 SC
    for _ in range(40):
        st = P.coins.state(pid)
        if st["sc_wagered"] >= st["sc_required"]: break
        P.games.play_game(pid, "coin-flip", 100, {}, "US", coin="SC")
    bal = P.coins.balances(pid)["sc_redeemable"]
    print("redeemable", bal)
    if bal:
        red = P.sweeps.redeem(pid, min(bal, 100), "US", "k1")
        out = P.bo_review_redemption("fin-1", red["redemption_id"], True)   # same staff who approved AMOE
        print("redemption", out["status"])
        assert out["status"] == "paid"

def test_redemption_aml_after_request(tmp_path):
    P = mk(tmp_path); pid = sweeps_player(P)
    P.admin_credit(pid, 1000, "bonus sc", coin="SC")
    for _ in range(20):
        st = P.coins.state(pid)
        if st["sc_wagered"] >= st["sc_required"]: break
        P.games.play_game(pid, "coin-flip", 100, {}, "US", coin="SC")
    bal = P.coins.balances(pid)["sc_redeemable"]; assert bal>0
    red = P.sweeps.redeem(pid, 100, "US", "k2"); print(red["status"])
    assert red["status"] == "pending_review"
    P.players.open_case(pid, "structuring", "late case")
    c = TestClient(create_app(P))
    fin = staffH(P, "finance", "fin-x")
    r = c.post(f"/api/backoffice/redemptions/{red['redemption_id']}/review", json={"approve": True}, headers=fin)
    print(r.status_code, r.json().get("status"))
    assert r.status_code == 200 and r.json()["status"] == "paid"   # finance paid out with open AML case

def test_purchase_stuck(tmp_path):
    P = mk(tmp_path); pid = sweeps_player(P)
    class Boom(Exception): pass
    def bad(*a, **k): raise Boom("timeout")
    P.psp.charge = bad
    with pytest.raises(Boom):
        P.sweeps.purchase(pid, "p499", "tok_visa", "US", "key1")
    row = P.conn.execute("SELECT status FROM sweeps_purchases").fetchone()
    print("purchase row", dict(row))
    st = P.bo_stuck_payments(0)
    print("stuck listing", st)
    again = P.sweeps.purchase(pid, "p499", "tok_visa", "US", "key1")
    print("retry returns", again["status"])
    assert row["status"]=="pending" and not st["payments"] and again["status"]=="pending"

def test_env_production_typo(tmp_path):
    cfg = Config(env="production")
    assert cfg.startup_problems(0) == []   # all prod safety checks skipped
    import os
    os.environ["CASINO_ENV"]="production"
    c = Config.from_env(); print("sweeps_only", c.sweeps_only)
    del os.environ["CASINO_ENV"]
    assert c.sweeps_only is False

def test_sanctions_bypass(tmp_path):
    P = mk(tmp_path)
    p = P.register("Ivan  Sanctioned", "1990-01-01", "AA", "JUR-A")
    q = P.register("Ivan Sanctioned", "1990-01-01", "AA", "JUR-A")
    print(p["kyc_status"], q["kyc_status"])
    assert p["kyc_status"]=="verified" and q["kyc_status"]=="rejected"

def test_api_500s(tmp_path):
    P = mk(tmp_path); c = TestClient(create_app(P), raise_server_exceptions=False)
    fin = staffH(P, "finance", "fin-y")
    r = c.post("/api/backoffice/withdrawals/does-not-exist/review", json={"approve": True}, headers=fin)
    print("bo review missing:", r.status_code)
    r2 = c.post("/api/client-log", json=["x"]); print("client-log list:", r2.status_code)
    r3 = c.post("/api/signup", json={"username":"okname1","password":"abcdefghij","name":"A B","dob":"2000-02-30","jurisdiction":"US-SWEEPS","state":"TX"}); print("bad dob", r3.status_code)
    r4 = c.post("/api/signup", json={"username":"Bad Name!","password":"abcdefghij","name":"A B","dob":"1990-01-01","jurisdiction":"US-SWEEPS","state":"TX"}); print("bad username", r4.status_code, r4.text[:100])
    assert r.status_code == 500

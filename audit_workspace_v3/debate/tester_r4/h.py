import sys; sys.path.insert(0, "/home/user/gluejobs/audit_workspace_v3/tester/sandbox")
import uuid
from pathlib import Path
from datetime import datetime, timezone
from fastapi.testclient import TestClient
from casino.api import create_app
from casino.platform import Config, Platform
from casino.compliance import ComplianceError
SP = "a-long-staff-password"; PW = "correct-horse-1"
def plat(d, seed="tester-seed", **kw):
    c = dict(two_person=True, sweeps_only=False, signups_per_hour=100000, plays_per_minute=10**7, money_ops_per_minute=10**6); c.update(kw)
    return Platform(Path(d), server_seed=seed, config=Config(**c))
def cash(P, credit=0, jur="JUR-A", name="Cash Player"):
    pid = P.register(name, "1990-01-01", "AA" if jur == "JUR-A" else "BB", jur)["player_id"]
    if credit: P.admin_credit(pid, credit, "test funds")
    return pid
def sw(P, state="TX", name="Sweeps Player", dob="1990-01-01", ref=None):
    return P.register(name, dob, "US", "US-SWEEPS", state, ref)["player_id"]
def api(P): return TestClient(create_app(P), raise_server_exceptions=False)
def signup(c, u=None, state="TX", jur="US-SWEEPS", **kw):
    u = u or "u" + uuid.uuid4().hex[:10]
    r = c.post("/api/signup", json={"username": u, "password": PW, "name": kw.pop("name", "Test Person"), "dob": kw.pop("dob", "1990-01-01"), "state": state, "jurisdiction": jur, **kw})
    assert r.status_code == 201, r.text
    return u, {"Authorization": "Bearer " + r.json()["token"]}, r.json()["player"]["player_id"]
def staff(P, role="admin", u=None):
    u = u or f"st{role}"
    if not P.conn.execute("SELECT 1 FROM staff_users WHERE username=?", (u,)).fetchone(): P.staff.create_user(u, SP, role)
    return {"Authorization": "Bearer " + P.staff.login(u, SP)["token"]}
def k(): return uuid.uuid4().hex
def invariants(P):
    assert P.wallet.trial_balance() == 0
    assert P.wallet.verify_chain() == []
    neg = P.conn.execute("SELECT * FROM account_balances WHERE balance<0 AND account_id LIKE 'player:%'").fetchall()
    assert not neg
def raises(code, fn, *a, **kw):
    try: fn(*a, **kw)
    except ComplianceError as e:
        assert e.code == code, e.code; return e
    raise AssertionError(f"no {code}")

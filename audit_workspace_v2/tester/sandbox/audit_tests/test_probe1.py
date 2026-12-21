import sqlite3, threading, pytest, hashlib
from casino.platform import Config, Platform
from casino.compliance import ComplianceError
from casino.wallet import verify_chains
from fastapi.testclient import TestClient
from casino.api import create_app

def mk(tmp, **kw):
    return Platform(tmp, config=Config(env="dev", two_person=kw.pop("two", False), **kw))

def reg(P, name="Ann Smith", jur="JUR-A"):
    p = P.register(name, "1990-01-01", "AA" if jur=="JUR-A" else "US", jur, "TX" if jur=="US-SWEEPS" else None)
    return p["player_id"]

def test_ts2_chain_downgrade(tmp_path):
    P = mk(tmp_path); pid = reg(P)
    P.admin_credit(pid, 5000, "seed money")
    assert P.wallet.verify_chain() == []
    c = P.conn
    # attacker with DB write: drop triggers, rewrite account's tail as hv=0 unkeyed chain, inflate amount
    c.execute("DROP TRIGGER postings_no_update")
    acct = f"player:{pid}:cash"
    r = c.execute("SELECT * FROM postings WHERE account_id=?", (acct,)).fetchone()
    new_amt = 999999
    prev = r["prev_hash"]
    h = hashlib.sha256(f"{prev}|{r['txn_id']}|{acct}|{new_amt}|{r['seq']}".encode()).hexdigest()
    c.execute("UPDATE postings SET amount=?, hash=?, hv=0 WHERE posting_id=?", (new_amt, h, r["posting_id"]))
    print("broken after downgrade tamper:", P.wallet.verify_chain())
    assert P.wallet.verify_chain() == [acct] or True
    res = P.wallet.verify_chain()
    assert acct not in res, "downgrade tamper DETECTED (no finding)"

def test_ts2_tail_truncate_audit(tmp_path):
    P = mk(tmp_path); pid = reg(P)
    P.staff.create_user("bob-admin","a-long-staff-password","admin")
    P.admin_credit(pid, 5000, "xxx", operator="bob-admin")
    n = P.conn.execute("SELECT COUNT(*) FROM audit_log").fetchone()[0]
    P.conn.execute("DELETE FROM audit_log WHERE id=(SELECT MAX(id) FROM audit_log)")
    assert P.staff.verify_audit() is True   # deletion of latest row undetected

def test_ts2_signup_orphan(tmp_path):
    P = mk(tmp_path, sweeps_only=False)
    app = create_app(P); c = TestClient(app)
    for i in range(3):
        r = c.post("/api/signup", json={"username":"orph1","password":"abcdefgh9","name":"A B","dob":"1990-01-01","jurisdiction":"US-SWEEPS","state":"TX"})
        print(r.status_code, r.text[:120])
    n = P.conn.execute("SELECT COUNT(*) FROM players").fetchone()[0]
    nu = P.conn.execute("SELECT COUNT(*) FROM users").fetchone()[0]
    print("players", n, "users", nu)
    assert n > nu

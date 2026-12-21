import time, pytest
from audit_tests.test_probe1 import mk, reg
from casino.compliance import ComplianceError
from fastapi.testclient import TestClient
from casino.api import create_app
from audit_tests.test_probe2 import staffH

def test_idem_diff_amount(tmp_path):
    P = mk(tmp_path); pid = reg(P)
    a = P.payments.deposit(pid, 1000, "tok_visa", "AA", "k")
    b = P.payments.deposit(pid, 90000, "tok_visa", "AA", "k")
    print(a["amount"], b["amount"], P.wallet.player_balance(pid))
    assert b["amount"] == 1000   # silently returns first payment for a different request
    w1 = P.payments.request_withdrawal(pid, 500, "AA", "w"); w2 = P.payments.request_withdrawal(pid, 700, "AA", "w")
    print("withdraw replay amounts", w1["amount"], w2["amount"])

def test_verify_perf(tmp_path):
    P = mk(tmp_path); pid = reg(P); P.admin_credit(pid, 100000000, "fund big")
    t=time.time()
    n=0
    with P.wallet.atomic():
        for i in range(8000):
            P.games.play_game(pid, "coin-flip", 100, {}, "AA"); n+=1
    print("played", n, "in", round(time.time()-t,1))
    cnt = P.conn.execute("SELECT COUNT(*) FROM postings").fetchone()[0]
    t=time.time(); P.wallet.verify_chain(); d=time.time()-t
    print("postings", cnt, "verify_chain seconds", round(d,2), "-> per 1M postings ~", round(d/cnt*1e6,1), "s")
    c = TestClient(create_app(P)); H = staffH(P,"viewer","viewer1")
    t=time.time(); r=c.get("/api/backoffice/ledger", headers=H); print("API /ledger", r.status_code, round(time.time()-t,2),"s (runs while holding global request lock)")

def test_selfexcluded_open_round(tmp_path):
    P = mk(tmp_path); pid = reg(P); P.admin_credit(pid, 100000, "fund it")
    r = P.games.play_game(pid, "gem-mines", 1000, {"mines":3}, "AA")
    P.players.self_exclude(pid, 1)
    try:
        P.games.act(pid, r["round_id"], "reveal", {"cell":0}, "AA")
    except ComplianceError as e: print("act after self-exclusion:", e.code)
    P.clock.advance(hours=25)
    n = P.games.expire_open_rounds()
    print("expired", n, "balance", P.wallet.player_balance(pid))

def test_gc_cap_and_stake(tmp_path):
    P = mk(tmp_path); pid = reg(P, "Sue Jones", "US-SWEEPS"); 
    for stake in (99, 100, 50000, 50001):
        try: P.games.play_game(pid, "coin-flip", stake, {"pick":"heads"}, "US", coin="GC"); print(stake,"ok")
        except ComplianceError as e: print(stake, e.code)

import multiprocessing as mp, threading, sys, os
from h import *
CTX = mp.get_context("spawn")

def _threads(n, fn):
    out = []; b = threading.Barrier(n)
    def run(i):
        b.wait()
        try: out.append(("ok", fn(i)))
        except Exception as e: out.append(("err", type(e).__name__ + ":" + str(e)[:60]))
    ts = [threading.Thread(target=run, args=(i,)) for i in range(n)]; [t.start() for t in ts]; [t.join() for t in ts]; return out

def test_control_threads_play_no_overdraft(tmp_path):
    P = plat(tmp_path); pid = cash(P, 10_00)
    r = _threads(24, lambda i: P.games.play_game(pid, "reef-blaster", 100, {"target": "kraken"}, "AA"))
    stakes = P.conn.execute("SELECT COUNT(*) FROM game_rounds").fetchone()[0]; print(stakes, {x[1][:20] for x in r if x[0]=="err"}); invariants(P)
    assert P.wallet.player_balance(pid) >= 0

def _w(d, pid, q, kind, i):
    P = plat(d)
    try:
        if kind == "withdraw": r = P.payments.request_withdrawal(pid, 60_00, "AA", f"w{i}")["status"]
        if kind == "redeem": r = P.sweeps.redeem(pid, 60_00, "US", f"r{i}")["status"]
        if kind == "samekey": r = P.payments.deposit(pid, 60_00, "tok_visa", "AA", "same")["payment_id"]
        if kind == "limit": r = P.payments.deposit(pid, 60_000, "tok_visa", "AA", f"d{i}")["status"]
        if kind == "claim": r = P.sweeps.claim(pid, "wheel")["kind"]
        if kind == "play":
            r = 0
            for j in range(40):
                try: P.games.play_game(pid, "reef-blaster", 100, {"target": "clownfish"}, "AA"); r += 1
                except Exception as e: r = r
        if kind == "audit":
            for j in range(150): P.staff.audit(f"p{i}", "x", {"j": j})
            r = "done"
        if kind == "amoe": r = P.sweeps.amoe_request(pid)["code"]
        if kind == "approve": r = P.sweeps.review_redemption(f"s{i}", pid, True)["status"]
        q.put(("ok", r))
    except BaseException as e: q.put(("err", type(e).__name__ + ":" + str(e)[:80]))

def procs(d, pid, kind, n=4):
    q = CTX.Queue(); ps = [CTX.Process(target=_w, args=(str(d), pid, q, kind, i)) for i in range(n)]
    [p.start() for p in ps]; out = [q.get(timeout=120) for _ in ps]; [p.join() for p in ps]; print(kind, out); return out

def test_control_process_races_money(tmp_path):
    P = plat(tmp_path); pid = cash(P, 100_00)
    assert sum(o[0]=="ok" for o in procs(tmp_path, pid, "withdraw")) == 1
    s = sw(P); P.coins.issue(s, "SC", 100_00, key=k(), txn_type="amoe", counts_toward_playthrough=False)
    assert sum(o[0]=="ok" for o in procs(tmp_path, s, "redeem")) == 1
    procs(tmp_path, s, "claim"); assert P.conn.execute("SELECT COUNT(*) FROM sweeps_claims WHERE kind='wheel'").fetchone()[0] == 1
    c2 = cash(P); out = procs(tmp_path, c2, "samekey"); ok = [o[1] for o in out if o[0]=="ok"]; assert len(set(ok)) == 1 and P.wallet.player_balance(c2) == 60_00
    c3 = cash(P); procs(tmp_path, c3, "limit"); assert P.wallet.player_balance(c3) == 60_000
    rid = P.sweeps.redemptions_for(s)[0]["redemption_id"]; assert sum(o[0]=="ok" for o in procs(tmp_path, rid, "approve")) == 1
    assert P.conn.execute("SELECT COUNT(*) FROM psp_ledger WHERE merchant_ref=?", (rid,)).fetchone()[0] == 1
    invariants(P)

def test_control_process_races_play(tmp_path):
    P = plat(tmp_path); pid = cash(P, 100_00); procs(tmp_path, pid, "play"); invariants(P)
    n = [r[0] for r in P.conn.execute("SELECT nonce FROM game_rounds ORDER BY nonce")]; assert n == list(range(len(n)))

def test_repro_audit_chain_forks_with_second_process(tmp_path):
    """create_staff.py is documented to run on the server while the casino runs; two writers fork the append-only audit chain forever."""
    P = plat(tmp_path); assert P.staff.verify_audit(); procs(tmp_path, "", "audit", 3)
    ok = P.staff.verify_audit(); print("audit chain verifies:", ok, "rows", P.conn.execute("SELECT COUNT(*) FROM audit_log").fetchone()[0]); assert not ok

def test_repro_amoe_limit_race_processes(tmp_path):
    P = plat(tmp_path); s = sw(P); out = procs(tmp_path, s, "amoe", 4)
    n = P.conn.execute("SELECT COUNT(*) FROM sweeps_amoe").fetchone()[0]; print("codes issued in one day:", n)
    if n == 1: import pytest; pytest.skip("race not hit this run")
    assert n > 1

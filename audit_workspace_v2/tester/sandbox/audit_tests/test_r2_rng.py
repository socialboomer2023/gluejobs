import math
from audit_tests.test_probe1 import mk, reg

def u_interval(crash):
    if crash <= 1.0: return (0.0, 0.03)
    return (1-0.97/crash, 1-0.97/(crash+0.01))

def test_cross_game_stream_collision(tmp_path):
    P = mk(tmp_path); P.config.two_person=False
    hits=tries=amb=0; stake=100
    for i in range(150):
        pid = reg(P, f"Rng {i}", "JUR-A"); P.admin_credit(pid, 100000, "fund it")
        # round 0 (nonce 0): rocket-crash preview, client_seed crafted "k:1"  -> HMAC message "pid|k:1:0"
        r0 = P.games.play_game(pid, "rocket-crash", stake, {"cashout": 100}, "AA", client_seed="k:1")
        assert r0["nonce"]==0
        lo,hi = u_interval(r0["outcome"]["crash_point"])
        cands = {int(lo*37), int(min(hi,0.9999999)*37)}
        if len(cands)>1: amb+=1; continue
        n = cands.pop(); tries+=1
        # round 1 (nonce 1): roulette via stream(): message "pid|k:1:0" (block 0) == the same digest
        r1 = P.games.play_game(pid, "roulette", stake, {"bets":[{"type":"straight","value":n,"amount":stake}]}, "AA", client_seed="k")
        assert r1["nonce"]==1
        hits += r1["outcome"]["number"]==n
    print(f"unambiguous previews {tries}, ambiguous skipped {amb}; roulette straight-up predicted correctly {hits}/{tries} (chance level 1/37 = {tries/37:.1f})")
    print("stake per straight bet 1.00, pays 36x -> net if all predicted:", hits*36*stake - tries*stake, "on stakes", tries*stake)

def test_gem_mines_one_mine_guaranteed(tmp_path):
    P = mk(tmp_path); P.config.two_person=False
    wins=0; net=0; tried=0
    for i in range(60):
        pid = reg(P, f"Mine {i}", "JUR-A"); P.admin_credit(pid, 100000, "fund it")
        r0 = P.games.play_game(pid, "rocket-crash", 100, {"cashout": 100}, "AA", client_seed="k:1")
        lo,hi = u_interval(r0["outcome"]["crash_point"])
        cands={int(lo*25), int(min(hi,0.9999999)*25)}
        if len(cands)>1: continue
        mine = cands.pop(); tried+=1
        r1 = P.games.play_game(pid, "gem-mines", 100, {"mines":1}, "AA", client_seed="k")
        bal0 = P.wallet.player_balance(pid)
        rid = r1["round_id"]; out=None
        for cell in range(25):
            if cell==mine: continue
            out = P.games.act(pid, rid, "reveal", {"cell":cell}, "AA")
            if out["status"]!="open": break
        if out["status"]=="open": out = P.games.act(pid, rid, "cashout", {}, "AA")
        wins += out["payout"]>100; net += out["payout"]-100
    print(f"gem-mines 1 mine: previews usable {tried}, rounds won with predicted mine cell {wins}/{tried}, net {net} on stakes {tried*100}")

def test_sweeps_api_end_to_end(tmp_path):
    from fastapi.testclient import TestClient
    from casino.api import create_app
    P = mk(tmp_path); c = TestClient(create_app(P)); done=0; red_total=0; tried=0
    for i in range(12):
        r = c.post("/api/signup", json={"username":f"rngp{i}x","password":"longenoughpw1","name":f"Rng P{i}","dob":"1990-01-01","jurisdiction":"US-SWEEPS","state":"TX"})
        H={"Authorization":"Bearer "+r.json()["token"]}
        p0=c.post("/api/play", json={"game_id":"rocket-crash","stake":100,"params":{"cashout":100},"client_seed":"k:1","coin":"GC"}, headers=H).json()
        lo,hi=u_interval(p0["outcome"]["crash_point"]); cands={int(lo*37), int(min(hi,0.9999999)*37)}
        if len(cands)>1: continue
        n=cands.pop(); tried+=1
        p1=c.post("/api/play", json={"game_id":"roulette","stake":200,"params":{"bets":[{"type":"straight","value":n,"amount":200}]},"client_seed":"k","coin":"SC"}, headers=H).json()
        ov=c.get("/api/me",headers=H).json()["sweeps"]["balances"]
        red_total+=ov["sc_redeemable"]; done+= p1["outcome"]["number"]==n
    print(f"API/sweeps: {tried} usable accounts, roulette hit {done}/{tried}; total redeemable SC across them {red_total/100:.2f} (from 2.00 locked bonus each)")

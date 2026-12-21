import time, threading, sqlite3, math
from audit_tests.test_probe1 import mk, reg
from audit_tests.test_r2_rng import u_interval

def run_one(P, pack, ctl=False):
    pid = reg(P, f"Pk {time.time_ns()}", "US-SWEEPS")
    if pack: P.sweeps.purchase(pid, pack, "tok_visa", "US", "k")
    r0 = P.games.play_game(pid, "rocket-crash", 100, {"cashout": 100}, "US", client_seed="k:1", coin="GC")
    lo,hi = u_interval(r0["outcome"]["crash_point"]); c={int(lo*37), int(min(hi,0.9999999)*37)}
    if len(c)>1: return None
    n=c.pop()
    b=P.coins.balances(pid); stake=b["sc"]
    r1 = P.games.play_game(pid, "roulette", stake, {"bets":[{"type":"straight","value":n,"amount":stake}]}, "US", client_seed=("z" if ctl else "k"), coin="SC")
    after=P.coins.balances(pid)
    return stake, r1["outcome"]["number"]==n, after["sc_redeemable"], pid

def test_pack_yield(tmp_path):
    P = mk(tmp_path)
    for pack in ("p4999","p9999"):
        res=[x for x in (run_one(P,pack) for _ in range(8)) if x]
        print(pack, "usable", len(res), "hits", sum(1 for r in res if r[1]), "staked SC", res[0][0]/100, "redeemable per account (SC):", [r[2]/100 for r in res][:4])
        # redemption attempt for one winner
        w=[r for r in res if r[1]][0]; red=P.sweeps.redeem(w[3], min(w[2],300000), "US", "r1"); print("  redeem", red["amount"]/100, red["status"])
    ctl=[x for x in (run_one(P,None,True) for _ in range(120)) if x]
    print("CONTROL (different client_seed on round 1): usable", len(ctl), "hits", sum(1 for r in ctl if r[1]), "expected ~", round(len(ctl)/37,1))

def test_ev010_frequency(tmp_path):
    from casino.wallet import verify_chains
    for delay in (0.5, 0.1, 0.02):
        d=tmp_path/f"d{delay}"; P = mk(d); pid = reg(P,"Freq Test","JUR-A"); P.admin_credit(pid, 100000000, "fund it")
        stop=False; n=[0]
        def w():
            while not stop:
                P.games.play_game(pid,"coin-flip",100,{},"AA"); n[0]+=1; time.sleep(delay)
        t=threading.Thread(target=w); t.start(); bad=runs=0; t0=time.time()
        while time.time()-t0<15:
            c=sqlite3.connect(f"file:{d/'casino.db'}?mode=ro", uri=True, timeout=10); c.row_factory=sqlite3.Row
            try: runs+=1; bad+= bool(verify_chains(c,P.wallet._key))
            finally: c.close()
            time.sleep(0.05)
        stop=True; t.join()
        print(f"writer ~{1/delay:.0f} plays/s (actual {n[0]/15:.1f}/s): verify runs {runs}, false-broken {bad} ({100*bad/runs:.0f}%)")

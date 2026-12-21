import math
from casino.slots import SLOT_GAMES
from casino.games import _JackpotCtx
from casino.platform import Platform, Config
class Ctx:
    def __init__(s, pool): s.pool=pool; s.won=0
    def jackpot_add(s, gid, amt, seed): return s.pool + amt
    def jackpot_reset(s, gid, seed, won): s.won=won
def test_ev(tmp_path):
    g = SLOT_GAMES["olympus-gold"]
    N=400000; stake=1000
    tot=0; grand=0; ng=0; tiers={}
    for i in range(N):
        c=Ctx(g.GRAND_SEED)
        pay,out=g.play(stake,{}, ("seed","u|c",i), c)
        tot+=pay
        for sp in out["spins"]:
            b=sp.get("bonus")
            if b: tiers[b["jackpot"]]=tiers.get(b["jackpot"],0)+1
        if c.won: grand+=c.won; ng+=1
    print("N",N,"RTP total at seed pool", tot/(N*stake), "grand part", grand/(N*stake), "grand hits", ng, "tiers", tiers)
    p = ng/N
    rest = (tot-grand)/(N*stake)
    print("p_grand/spin", p, "RTP excl grand", rest)
    # break-even pool for stake 10.00 (full pool)
    if p: print("pool for EV=1 at stake 1000:", (1-rest)*stake/p/100, "SC/currency units; seed", g.GRAND_SEED/100)

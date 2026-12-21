import math, random
from casino import games as G
from casino.table_games import *
import casino.table_games as T

def sim(fn, n, stake=1000, params=None, seed="s"):
    tot=0; sq=0
    for i in range(n):
        p,_ = fn(stake, params or {}, (seed, f"u|c", i))
        r=p/stake; tot+=r; sq+=r*r
    m=tot/n; sd=math.sqrt(max(sq/n-m*m,0)/n); return m, sd

def test_rtp_report():
    out=[]
    for name,fn,params,exp in [("dice50",G.play_dice,{"target":50},.97),("dice98",G.play_dice,{"target":98},.97),("dice2",G.play_dice,{"target":2},.97),
                          ("coin",G.play_coin,{"pick":"heads"},.97),("wheel",G.play_wheel,{},.96),("fruit",G.play_slots,{},.9583),
                          ("crash2",G.play_crash,{"cashout":2},.97),("crash100",G.play_crash,{"cashout":100},.97),("crash1.01",G.play_crash,{"cashout":1.01},.97),
                          ("scratch",G.play_scratch,{},.958),("roulette_red",T.play_roulette,{"bets":[{"type":"red","amount":1000}]},None),
                          ("peg",T.play_peg_drop,{},.97),("baccarat",T.play_baccarat,{},None)]:
        try:
            m,sd=sim(fn,60000 if name!="crash100" else 200000,params=params)
            out.append((name,round(m,4),round(sd,4),exp, None if exp is None else round((m-exp)/sd,1)))
        except Exception as e:
            out.append((name,"ERR",repr(e)[:100]))
    for o in out: print(o)

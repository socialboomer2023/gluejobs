import sys, math, time
sys.path.insert(0,'.')
from casino.games import SLOT_GAMES
from casino.slots import ClassicBlitz
stake=1000; n=int(sys.argv[1]) if len(sys.argv)>1 else 50000
print(f"{'game':24s} {'n':>7s} {'RTP':>7s} {'95%CI':>7s}  flag")
for gid,g in SLOT_GAMES.items():
    tot=tot2=0
    for i in range(n):
        if isinstance(g,ClassicBlitz): p,_=g.play(stake,{},("ALL-1",f"k{i}",i),None,1.0)
        else: p,_=g.play(stake,{},("ALL-1",f"k{i}",i),None)
        r=p/stake; tot+=r; tot2+=r*r
    m=tot/n; ci=1.96*math.sqrt(max(tot2/n-m*m,0)/n)
    flag = "OVER100" if m-ci>1.0 else ("ABOVE_STATED" if m-ci>0.975 else ("below94" if m+ci<0.94 else ""))
    print(f"{gid:24s} {n:7d} {m:7.4f} {ci:7.4f}  {flag}",flush=True)

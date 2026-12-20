import sys, math, time
sys.path.insert(0,'.')
from casino.games import SLOT_GAMES
def run(gid,n,seed,stake=1000):
    g=SLOT_GAMES[gid]; tot=tot2=0
    for i in range(n):
        p,_=g.play(stake,{},(seed,f"c{i}",i),None,1.0)
        r=p/stake; tot+=r; tot2+=r*r
    m=tot/n; sd=math.sqrt(max(tot2/n-m*m,0)/n); return m,1.96*sd
for gid,n in [("fruit-fiesta-100",250000),("cherry-spark-5",150000),("sunny-orchard-20",150000),("harvest-moon-30",150000),("inferno-orchard-40",150000)]:
    for seed in ("A1","B2"):
        m,ci=run(gid,n if seed=="A1" else n//2,seed)
        print(f"{gid:20s} seed={seed} n={n if seed=='A1' else n//2:7d} RTP={m:.4f} ±{ci:.4f}",flush=True)

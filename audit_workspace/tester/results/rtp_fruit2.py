import sys, math
sys.path.insert(0,'.')
from casino.games import SLOT_GAMES
g=SLOT_GAMES["fruit-fiesta-100"]
for stake in (100, 10000, 50000):
    n=60000; tot=tot2=0
    for i in range(n):
        p,_=g.play(stake,{},("C3",f"c{i}",i),None,1.0); r=p/stake; tot+=r; tot2+=r*r
    m=tot/n; sd=math.sqrt(max(tot2/n-m*m,0)/n)
    print(f"fruit-fiesta-100 stake={stake} n={n} RTP={m:.4f} ±{1.96*sd:.4f}",flush=True)

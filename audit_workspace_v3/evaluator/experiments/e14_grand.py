from common import *
from casino.slots import SLOT_GAMES
g=SLOT_GAMES["olympus-gold"]; dist={0:1.0}
for s in g.strips:
    n=len(s); new={}
    for k,p in dist.items():
        for i in range(n):
            c=sum(s[(i+r)%n]=="S" for r in range(3)); new[k+c]=new.get(k+c,0)+p/n
    dist=new
p3=sum(p for k,p in dist.items() if k>=3); print("P(3+ orbs)",p3)
for st in (1000,10_000,50_000): print(f"stake {st/100:.2f}: Grand at the 5,000.00 seed adds {p3*.03*500_000*min(1,st/1000)/st*100:.2f} points of return")

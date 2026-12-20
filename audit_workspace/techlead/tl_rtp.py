import sys, time
sys.path.insert(0,'.')
from casino.slots import SLOT_GAMES, stream
import random
def mc(gid, n, stake=100000):
    g=SLOT_GAMES[gid]; tot=0; mx=0
    for i in range(n):
        p,_=g.play(stake,{},("tl-seed-%s"%gid,"c",i)) if True else None
        tot+=p; mx=max(mx,p)
    return tot/(n*stake), mx/stake
for gid,n in (("fruit-fiesta-100",60000),("sunny-orchard-20",30000),("harvest-moon-30",30000),("inferno-orchard-40",30000)):
    t=time.time(); r=mc(gid,n); print(gid,n,r,round(time.time()-t,1),flush=True)

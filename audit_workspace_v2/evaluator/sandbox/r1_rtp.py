import sys,random,math
sys.path.insert(0,'.')
from casino.slots import SLOT_GAMES
rnd=random.Random(11)
for gid in ["vault-breaker","solar-scarab","bingo-reels","bingo-boost","dragon-throne","abyss-treasure"]:
    g=SLOT_GAMES[gid]; N=100000; s=0; s2=0
    for i in range(N):
        p,_=g.play(100,{},("seed%d"%rnd.randrange(10**9),"c",i),None) if gid not in("olympus-gold",) else (0,0)
        s+=p; s2+=p*p
    m=s/N/100; sd=math.sqrt(s2/N-(s/N)**2)/100/math.sqrt(N)
    print(gid,round(m,4),"+-",round(sd,4))

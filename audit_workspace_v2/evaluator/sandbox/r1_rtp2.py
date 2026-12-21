import sys,random,math
sys.path.insert(0,'.')
from casino.slots import SLOT_GAMES
rnd=random.Random(99)
for gid,N in [("bingo-reels",400000)]:
    g=SLOT_GAMES[gid]; s=0; s2=0
    for i in range(N):
        p,_=g.play(100,{},("x%d"%rnd.randrange(10**9),"c",i),None); s+=p; s2+=p*p
    print(gid,s/N/100,"+-",math.sqrt(s2/N-(s/N)**2)/100/math.sqrt(N))

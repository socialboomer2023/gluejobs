from common import *
import random, sys, multiprocessing as mp, math
import casino.slots as S, casino.table_games as T, casino.games as G
def fast(*a,purpose="stream"):
    r=RNG.random
    while True: yield r()
RNG=random.Random()
S.stream=fast; T.stream=fast; G.stream=fast
def run(a):
    gid,n,seed=a; RNG.seed(seed); s=s2=0.0; st=10_000; mx=0
    g=S.SLOT_GAMES.get(gid)
    class Ctx:
        def jackpot_add(self,i,amt,seed): return seed
        def jackpot_reset(self,*a): pass
    for _ in range(n):
        if g is not None: p,_o=g.play(st,{},("a","b",0),Ctx())
        elif gid=="scratch": p,_o=G.play_scratch(st,{},("a","b",0))
        elif gid.startswith("bac-"): p,_o=T.play_baccarat(st,{"bet":gid[4:]},("a","b",0))
        elif gid.startswith("pairs"):
            gm=T.MULTI_GAMES["pairs-blackjack"]; _s,v,done,pay,_e=gm.start(st,{"hands":1,"side":100},("a","b",0)); p=sum(h.get("side_win",0) for h in _s["hands"])*st/100
        x=p/st; s+=x; s2+=x*x; mx=max(mx,x)
    return gid,n,s,s2,mx
if __name__=="__main__":
    N=int(sys.argv[1]); games=[g for g in S.SLOT_GAMES]+["scratch","bac-player","bac-banker","bac-tie","pairs"]
    if len(sys.argv)>2: games=sys.argv[2].split(",")
    agg={}
    with mp.Pool(4) as pool:
        for gid,n,s,s2,mx in pool.imap_unordered(run,[(g,N//8,hash((g,k))&0xffffffff) for g in games for k in range(8)]):
            A=agg.setdefault(gid,[0,0,0,0]); A[0]+=n; A[1]+=s; A[2]+=s2; A[3]=max(A[3],mx)
    for g in games:
        n,s,s2,mx=agg[g]; m=s/n; se=math.sqrt((s2/n-m*m)/n); print(f"{g:24} RTP {m*100:6.2f}% +-{1.96*se*100:.2f}  max {mx:.0f}x  n={n}")

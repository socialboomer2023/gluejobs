from common import *
import random, multiprocessing as mp, math
import casino.table_games as T
src=open("r1_bj.py").read().split("E=W=0")[0].replace("sys.argv[1]","'1'").replace("len(sys.argv)>1","True")
RNG=random.Random()
def fast(*a,**k):
    r=RNG.random
    while True: yield r()
T.stream=fast
def job(seed):
    ns={}; s=src.replace("    ev=0; wag=0; n=sum(base)","    return best,dbl,stand,hit\n    ev=0; wag=0; n=sum(base)"); exec(s,ns)
    pol={u:ns["run"](u) for u in range(10)}; RNG.seed(seed); g=T.Blackjack(); ix=lambda c:0 if c[0]=="A" else 9 if c[0] in "TJQK" else int(c[0])-1
    N=500_000; S=S2=W=0
    for _ in range(N):
        s,v,done,pay,_x=g.start(100,{},("a","b",0)); st=100
        while not done:
            h=[0]*10
            for c in v["player"]: h[ix(c)]+=1
            h=tuple(h); best,dbl,stand,hit=pol[ix(v["dealer"][0])]; o=[(stand(h),"stand"),(hit(h),"hit")]
            if len(v["player"])==2: o.append((dbl(h),"double"))
            s,v,done,pay,ex=g.act(s,max(o)[1],{}); st+=ex
        x=(pay-st)/100; S+=x; S2+=x*x; W+=st/100
    return N,S,S2,W
if __name__=="__main__":
    with mp.Pool(4) as p: R=p.map(job,range(1,13))
    n=sum(r[0] for r in R); S=sum(r[1] for r in R); m=S/n; sd=math.sqrt(sum(r[2] for r in R)/n-m*m)
    print(f"real engine, exact-optimal policy, {n} hands: edge {m*100:+.3f}% +-{196*sd/math.sqrt(n):.3f} per initial stake; average wagered {sum(r[3] for r in R)/n:.4f}")

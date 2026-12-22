"""Exact best return of 'blackjack' (single deck, dealer stands on all 17s, 3:2, double any first two, no split, dealer blackjack ends the hand).
Composition-dependent optimum, conditional on no dealer blackjack after the deal, exactly as casino/table_games.Blackjack plays."""
import sys; from functools import lru_cache
sys.setrecursionlimit(10000); D=int(sys.argv[1]) if len(sys.argv)>1 else 1
full=tuple([4*D]*9+[16*D])          # index 0=A,1..8 = 2..9, 9 = T
def val(cs):
    t=sum((i+1 if i<9 else 10)*n for i,n in enumerate(cs)); soft=cs[0]>0 and t+10<=21; return (t+10 if soft else t),soft
def rm(c,i): l=list(c); l[i]-=1; return tuple(l)
@lru_cache(None)
def draw(c,t,ace):       # dealer final distribution from hard total t (aces as 1), ace flag; returns tuple 17..21,bust
    s=t+10 if ace and t+10<=21 else t
    if s>=17: r=[0]*6; r[5 if s>21 else s-17]=1.0; return tuple(r)
    n=sum(c); r=[0.0]*6
    for i in range(10):
        if c[i]:
            q=draw(rm(c,i),t+(i+1 if i<9 else 10),ace or i==0); p=c[i]/n
            for k in range(6): r[k]+=p*q[k]
    return tuple(r)
def dealer(c,up):        # hole card conditional on no blackjack
    bad=9 if up==0 else 0 if up==9 else None; n=sum(c)-(c[bad] if bad is not None else 0); r=[0.0]*6
    for i in range(10):
        if c[i] and i!=bad:
            q=draw(rm(c,i),(up+1 if up<9 else 10)+(i+1 if i<9 else 10),up==0 or i==0)
            for k in range(6): r[k]+=c[i]/n*q[k]
    return r
def drawp(c,up,i):       # chance the player's next card is i, given no dealer blackjack
    bad=9 if up==0 else 0 if up==9 else None; n=sum(c)
    if bad is None: return c[i]/n
    # P(next=i, hole!=bad)/P(hole!=bad)
    nb=n-c[bad]; 
    return (c[i]*(nb-(i!=bad)))/(n-1)/nb if i!=bad else c[i]*nb/(n-1)/nb
def run(up):
    base=rm(full,up)
    @lru_cache(None)
    def stand(h):
        c=tuple(a-b for a,b in zip(base,h)); t,_=val(h); q=dealer(c,up); return q[5]+sum(q[k] for k in range(5) if 17+k<t)-sum(q[k] for k in range(5) if 17+k>t)
    @lru_cache(None)
    def best(h):
        t,_=val(h)
        if t>21: return -1.0
        if t==21: return stand(h)
        return max(stand(h),hit(h))
    def nxt(h):
        c=tuple(a-b for a,b in zip(base,h))
        for i in range(10):
            if c[i]: l=list(h); l[i]+=1; yield drawp(c,up,i),tuple(l)
    @lru_cache(None)
    def hit(h): return sum(p*best(x) for p,x in nxt(h))
    def dbl(h): return 2*sum(p*(-1.0 if val(x)[0]>21 else stand(x)) for p,x in nxt(h))
    ev=0; wag=0; n=sum(base)
    for i in range(10):
        for j in range(10):
            c1=rm(base,i)
            if c1[j]<=0: continue
            pr=base[i]/n*c1[j]/(n-1); c=rm(c1,j); m=sum(c); pbj=(c[9]/m if up==0 else c[0]/m if up==9 else 0); h=[0]*10; h[i]+=1; h[j]+=1; h=tuple(h); bj=val(h)[0]==21
            if bj: ev+=pr*(1-pbj)*1.5; wag+=pr
            else:
                a,b=best(h),dbl(h); ev+=pr*(-pbj+(1-pbj)*max(a,b)); wag+=pr*(1+(1-pbj)*(b>a))
    return ev,wag
E=W=0
for up in range(10): e,w=run(up); E+=full[up]/sum(full)*e; W+=full[up]/sum(full)*w
print(f"decks {D}: edge per initial stake {E*100:+.4f}%  average wagered {W:.4f}  cost per unit wagered {E/W*100:+.4f}%")
print(f"105 SC staked once: expected redeemable {105*(1+E/W):.2f}, profit on p9999 {105*(1+E/W)-99.99:+.2f}, per 50 packages {50*(105*(1+E/W)-99.99):+.2f}")

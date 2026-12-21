import math, itertools
from casino.slots import SLOT_GAMES, ROWS
def test_exact():
    g = SLOT_GAMES["olympus-gold"]
    # exact distribution of orbs (S) visible per reel: window of 3 consecutive cells (cyclic), position uniform
    dists=[]
    for strip in g.strips:
        L=len(strip); d={}
        for p in range(L):
            k=sum(1 for r in range(ROWS) if strip[(p+r)%L]=="S"); d[k]=d.get(k,0)+1/L
        dists.append(d)
    tot={0:1.0}
    for d in dists:
        new={}
        for a,pa in tot.items():
            for k,pk in d.items(): new[a+k]=new.get(a+k,0)+pa*pk
        tot=new
    p3=sum(p for k,p in tot.items() if k>=3); pg=p3*0.03
    jp_ev = p3*(0.72*20+0.25*75)    # mini/major in multiples of stake
    print("strip lengths", [len(s) for s in g.strips], "P(>=3 orbs)=", p3, "P(grand/round)=", pg, "mini+major EV (x stake)=", jp_ev)
    import json; json.dump({"p3":p3,"pg":pg,"jp_ev":jp_ev}, open("/tmp/claude-0/s/476878722965/scratchpad/jp.json","w"))

def test_line_rtp_mc():
    import json, math
    from casino.slots import SLOT_GAMES
    g = SLOT_GAMES["olympus-gold"]
    class C:
        def jackpot_add(s,*a): return 500000
        def jackpot_reset(s,*a): pass
    N=1500000; stake=1000; tot=0.0; sq=0.0
    for i in range(N):
        pay,out=g.play(stake,{}, ("seedZ","u|c",i), C())
        sp=out["spins"][0]; w=sp["win"]-(sp["bonus"]["amount"] if sp.get("bonus") else 0)
        w/=stake; tot+=w; sq+=w*w
    m=tot/N; sd=math.sqrt((sq/N-m*m)/N)
    j=json.load(open("/tmp/claude-0/s/476878722965/scratchpad/jp.json"))
    pg, jp = j["pg"], j["jp_ev"]; seed=500000
    pool_be=(1-m-jp)*stake/pg
    lo=(1-(m+2*sd)-jp)*stake/pg; hi=(1-(m-2*sd)-jp)*stake/pg
    print(f"line-win RTP {m:.4f} +- {sd:.4f}  (N={N}); mini+major EV {jp:.4f}; base RTP excl grand {m+jp:.4f}")
    print(f"break-even Grand pool at stake>=10.00: {pool_be/100:,.0f} (95% CI {lo/100:,.0f} .. {hi/100:,.0f}); seed {seed/100:,.0f}")
    for X in (pool_be, lo, hi):
        k0=(X-seed)/(0.01*stake)
        print(f"  pool {X/100:,.0f}: reached after {k0:,.0f} rounds at stake 10.00; share of rounds played above it = (1-pg)^k0 = {(1-pg)**k0:.3f}")
    # EV at seed and at 2x seed
    for pool in (seed, 2*seed):
        print(f"  EV at pool {pool/100:,.0f}: RTP = {m+jp+pg*pool/stake:.4f}")

from lib import *
import collections, math
from casino.slots import stream
from casino.table_games import shuffled_deck
from casino.games import roll
H("whole-account accounting: banked play-through vs ordinary play-through (same purchases)")
for mode in ("ordinary","banked"):
    P=plat(); P.sweeps.set_setting("signup_bonus",{"sc":0}); p=sw(P); spent=0
    buy=lambda n:sum(P.sweeps.purchase(p,"p9999","t","US",k())["price"] for _ in range(n))
    if mode=="ordinary":
        spent=buy(20)
        while P.sweeps.overview(p)["playthrough"]["remaining"]: spin_all(P,p,1000)
    else:
        spent=buy(10)
        while P.coins.state(p)["sc_wagered"]<210000: spin_all(P,p,1000)
        spent+=buy(10)
    b=P.coins.balances(p)["sc_redeemable"]; print(mode,"spent",spent/100,"wagered",P.coins.state(p)["sc_wagered"]/100,"redeemable",b/100,"net gain",(b-spent)/100)
H("rng")
pv=lambda x,df:round(.5*math.erfc((((x/df)**(1/3)-(1-2/(9*df)))/math.sqrt(2/(9*df)))/2**.5),3)
for sd in ("tl-a","tl-b","tl-c","tl-d"):
    N=100000; c=collections.Counter(int(next(stream(sd,"36:x|demo",n))*37) for n in range(N)); x=sum((c[i]-N/37)**2/(N/37) for i in range(37)); print(sd,"roulette chi2",round(x,1),"df 36 p",pv(x,36),flush=True)
N=100000; c=collections.Counter(int(roll("tl-f","36:x|demo",n)) for n in range(N)); x=sum((c[i]-N/100)**2/(N/100) for i in range(100)); print("dice chi2",round(x,1),"df 99 p",pv(x,99),flush=True)
c=collections.Counter(); N=15000
for n in range(N): c[shuffled_deck(stream("tl-e","36:x|demo",n))[0]]+=1
x=sum((c[i]-N/52)**2/(N/52) for i in c); print("first deck card chi2",round(x,1),"df 51 p",pv(x,51))

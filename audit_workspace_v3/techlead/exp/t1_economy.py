from lib import *
from fractions import Fraction as F
H("exact: all-37-numbers roulette bet returns 36/37 on EVERY spin (zero variance)")
r=F(36,37)
for price,sc in ((9999,10500),(4999,5100),(1999,2000)):
    print(price/100,"USD ->",sc/100,"SC  guaranteed value",round(float(sc*r)/100,4),"profit",round(float(sc*r-price)/100,4),"break-even return",round(price/sc,4))
P=plat(); H("executed: one account, one simulated day, default settings, sign-up bonus left locked and unspent where possible")
pid=sw(P); paid=0
P.conn.execute("SELECT 1")
for i in range(50): paid+=P.sweeps.purchase(pid,"p9999","tok_visa","US",k())["price"]
need=P.coins.state(pid)["sc_required"]; print("spent",paid/100,"51st:",T(P.sweeps.purchase,pid,"p9999","tok_visa","US",k()))
res=set()
while P.coins.state(pid)["sc_wagered"]<need:
    rem=need-P.coins.state(pid)["sc_wagered"]; each=min(1350,-(-rem//37)); x=spin_all(P,pid,each); res.add(round(x["payout"]/x["stake"],5))
print("distinct return per spin:",res,"rounds",P.coins.state(pid)["rounds"]); b=P.coins.balances(pid); print("balances",b,"tier",P.sweeps.vip(pid)["name"])
lim=P.sweeps.limits(pid); print("daily limit",lim["daily"]/100)
rd=P.sweeps.redeem(pid,b["sc_redeemable"],"US",k()); print("redeem",rd["status"],rd["amount"]/100,"-> riskless gain", (rd["amount"]-paid)/100,"AML",P.players.open_cases(pid),"alerts",[a["title"] for a in P.monitor.run_once()["alerts"]])
H("EV3-002 banked play-through: wager first, buy later, redeem with no play")
p2=sw(P,"Banker"); P.sweeps.purchase(p2,"p9999","tok_visa","US",k())
for _ in range(60):
    if P.coins.balances(p2)["sc"]>=3700: spin_all(P,p2,100)
s=P.coins.state(p2); print("surplus wagering",(s["sc_wagered"]-s["sc_required"])/100)
before=P.coins.balances(p2)["sc_redeemable"]; rounds=s["rounds"]; n=(s["sc_wagered"]-s["sc_required"])//10500
sp=0
for _ in range(n): sp+=P.sweeps.purchase(p2,"p9999","tok_visa","US",k())["price"]
print("bought",n,"packages for",sp/100,"no play since:",P.coins.state(p2)["rounds"]==rounds)
print("redeem all:",T(lambda:P.sweeps.redeem(p2,n*10500,"US",k())["status"]),n*105.0, "gain",(n*10500-sp)/100)
H("ledger after"); print(P.wallet.trial_balance(),P.wallet.verify_chain())

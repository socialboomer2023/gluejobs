from lib import *
P=plat(); p=sw(P); P.players.set_deposit_limit(p,10**9); P.clock.advance(hours=25); n=0
while n<120 and not isinstance(T(P.sweeps.purchase,p,"p9999","t","US",k()),str): n+=1
print("purchases in one day after the player raised the limit:",n,"=",n*99.99,"USD; AML cases",len(P.players.open_cases(p)))
P=plat(); p=sw(P); a=P.sweeps.purchase(p,"p9999","t","US","1")
while P.sweeps.overview(p)["playthrough"]["remaining"]: spin_all(P,p,100)
r=P.sweeps.redeem(p,10000,"US","r"); P.sweeps.review_redemption("s",r["redemption_id"],True); b=P.conn.execute("select settled_at,direction from psp_ledger order by rowid").fetchall(); print("charge -> payout timestamps:",[tuple(x) for x in b]); print("fields a reviewer's queue shows:",list(P.sweeps.redemption_queue("paid")[0])); print("purchase age / card / source used anywhere in redeem code:",any(w in open(SB/"casino/sweeps.py").read().split("def _redeem_request")[1].split("def redemptions_for")[0] for w in("sweeps_purchases","card","token")))

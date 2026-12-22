from common import *
H("E6a play-through is lifetime SC wagered: surplus pre-pays later purchases")
P=plat(); pid=sw(P)
P.sweeps.purchase(pid,"p9999","tok_visa","US","b1")
import itertools
n=0
while P.coins.balance(pid,"SC")>=100 and P.coins.state(pid)["sc_wagered"]<600_00:
    P.games.play_game(pid,"roulette",min(20_00,P.coins.balance(pid,"SC")//200*200),{"bets":[{"type":"red","amount":min(20_00,P.coins.balance(pid,"SC")//200*200)//2},{"type":"black","amount":min(20_00,P.coins.balance(pid,"SC")//200*200)//2}]},"US",coin="SC"); n+=1
st=P.coins.state(pid); print("wagered",st["sc_wagered"],"required",st["sc_required"],"rounds",n)
before=P.coins.balances(pid)["sc_redeemable"]; P.clock.advance(days=1)
P.sweeps.purchase(pid,"p9999","tok_visa","US","b2"); r=tryit(P.sweeps.redeem,pid,105_00,"US","r1"); print("bought p9999 (99.99) and redeemed 105.00 SC at once, 0 SC of it played ->",r if isinstance(r,str) else (r["status"],r["amount"]))
H("E6b expected value of buy p9999 -> play 1x -> redeem")
from casino.sweeps import DEFAULTS
for pk in DEFAULTS["packages"]:
    if pk["sc"]:
        print(pk["id"],"price",pk["price"]/100,"SC",pk["sc"]/100,{g:round(pk["sc"]/100*r-pk["price"]/100,2) for g,r in {"roulette red+black 97.3%":36/37,"baccarat banker 98.94%":.98942,"baccarat player 98.76%":.98765}.items()})
H("E6c simulated: one account, one day, hedged roulette, server API code path")
P=plat(); pid=sw(P); spent=0; k=0
b0=P.coins.balances(pid)
while True:
    r=tryit(P.sweeps.purchase,pid,"p9999","tok_visa","US",f"b{k}")
    if isinstance(r,str): print("stop:",r); break
    k+=1; spent+=r["price"]
need=P.sweeps.overview(pid)["playthrough"]["remaining"]; played=0
while P.sweeps.overview(pid)["playthrough"]["remaining"]>0:
    s=min(500_00,P.coins.balance(pid,"SC"))//200*200
    P.games.play_game(pid,"roulette",s,{"bets":[{"type":"red","amount":s//2},{"type":"black","amount":s//2}]},"US",coin="SC")
b=P.coins.balances(pid); print(f"{k} purchases, spent ${spent/100:.2f}; redeemable after 1x: {b['sc_redeemable']/100:.2f} SC = ${b['sc_redeemable']/100:.2f}; profit ${(b['sc_redeemable']-spent)/100:.2f}")
day=0; paid=0; P.staff.create_user
while P.coins.balances(pid)["sc_redeemable"]>0 and day<10:
    L=P.sweeps.limits(pid); a=min(L["daily"]-L["used_daily"],L["weekly"]-L["used_weekly"],P.coins.balances(pid)["sc_redeemable"])
    if a>0: x=P.sweeps.redeem(pid,a,"US",f"r{day}"); P.sweeps.review_redemption("fin",x["redemption_id"],True); paid+=a
    P.clock.advance(days=1); day+=1
print("PSP in",P.conn.execute("SELECT SUM(amount) FROM psp_ledger WHERE direction='deposit'").fetchone()[0],"PSP out",P.conn.execute("SELECT SUM(amount) FROM psp_ledger WHERE direction='withdrawal'").fetchone()[0],"days",day,"AML cases",len(P.players.open_cases(pid)),"alerts",[a["key"] for a in P.monitor.run_once()["alerts"]])
H("E21 real-time AML threshold can never be met by a coin purchase")
print("largest package",max(x["price"] for x in DEFAULTS["packages"]),"threshold",P.jurisdictions["US-SWEEPS"]["aml_large_deposit_threshold"])
H("E7 duplicate identity / self-exclusion evasion / redemption while excluded")
P=plat(); a=sw(P,"John Q Smith",dob="1980-02-03")
with P.wallet.atomic(): P.coins.issue(a,"SC",50_00,key="g",txn_type="reward",counts_toward_playthrough=False)
P.players.self_exclude(a,3650); print("excluded player redeems own 50 SC:",tryit(P.sweeps.redeem,a,50_00,"US","r")); b=sw(P,"John Q Smith",dob="1980-02-03"); print("same name+dob registers again:",P.players.get(b)["kyc_status"],"bonus",P.coins.balances(b)["sc"],"plays:",P.games.play_game(b,"coin-flip",100,{"pick":"heads"},"US",coin="SC")["status"])
P2=plat(); c=cash(P2); P2.payments.deposit(c,1_000,"tok_visa","AA","k"); P2.players.self_exclude(c,30); print("cash model, excluded player withdraws:",tryit(P2.payments.request_withdrawal,c,1_000,"AA","w")["status"])
P=plat(); a=sw(P)
with P.wallet.atomic(): P.coins.issue(a,"SC",50_00,key="g",txn_type="reward",counts_toward_playthrough=False)
P.sweeps.set_setting("blocked_states",["TX"]); print("state newly blocked, redeem:",tryit(P.sweeps.redeem,a,50_00,"US","r"))
H("E7b AMOE per-person cap by duplicate accounts"); P=plat(); print([P.sweeps.amoe_request(sw(P,"Same Person"))["status"] for _ in range(5)])
H("E8 self-excluded player adds new stake by doubling")
P=plat()
for i in range(60):
    pid=sw(P,f"S{i}"); r=P.games.play_game(pid,"blackjack",500,{},"US",coin="SC") if P.coins.balance(pid,"SC")>=1000 else None
    P.players
    if r is None:
        with P.wallet.atomic(): P.coins.issue(pid,"SC",20_00,key=f"g{i}",txn_type="reward")
        r=P.games.play_game(pid,"blackjack",500,{},"US",coin="SC")
    if r["status"]=="open": break
P.players.self_exclude(pid,3650); w0=P.coins.state(pid)["sc_wagered"]; r2=P.games.act(pid,r["round_id"],"double",{},"US"); print("double while excluded:",r2["status"],"stake",r2["stake"],"extra wagered",P.coins.state(pid)["sc_wagered"]-w0)
H("E13 settings validation gaps")
P=plat(); pid=sw(P); from casino.sweeps import KEYS
v=[dict(zip(KEYS,("Iron",0,0,0,0,1_000_000_00,0,0,0,0)))]; print("vip weekly_sc = 1,000,000 SC accepted:",isinstance(tryit(P.sweeps.set_setting,"vip",v),dict)); print("claim weekly ->",tryit(P.sweeps.claim,pid,"weekly"))
P=plat(); pid=sw(P); print("tasks without title:",isinstance(tryit(P.sweeps.set_setting,"tasks",[{"id":"x","metric":"rounds","target":1,"gc":1,"sc":0}]),dict),"-> /rewards:",tryit(P.sweeps.rewards,pid))
print("vip=[1]:",tryit(P.sweeps.set_setting,"vip",[1])); print("playthrough 0:",tryit(P.sweeps.set_setting,"playthrough_x",0)); print("amoe off:",tryit(P.sweeps.set_setting,"amoe",{"per_day":0})); print("packages sc 1e9:",isinstance(tryit(P.sweeps.set_setting,"packages",[{"id":"z","price":1,"gc":1,"sc":10**9}]),dict))
H("E14 production start-up with placeholder AMOE address")
cfg=Config(env="prod",allow_mock_psp=True,allow_mock_kyc=True,allow_no_geo=True,require_staff_mfa=True,sweeps_only=True); print("startup_problems:",cfg.startup_problems(2,0)); P=plat(); pid=sw(P); print("player sees:",P.sweeps.amoe_request(pid)["instructions"]["address"])
print("geo header set but trust_proxy off:",Config(env="prod",allow_mock_psp=True,allow_mock_kyc=True,geo_header="CF-IPCountry").startup_problems(2,0))
H("E57 AMOE code expiry is judged on review date"); P=plat(); pid=sw(P); r=P.sweeps.amoe_request(pid); P.clock.advance(days=15); print("card mailed on day 1, reviewed on day 15:",tryit(P.bo_review_amoe,"f",r["request_id"],True,"received"))
H("E27 self-referral with a second account"); P=plat(); a=sw(P,"Same Person"); code=P.sweeps.overview(a)["referral"]["code"]; b=sw(P,"Same Person",ref=code)
for i in range(11): P.sweeps.purchase(b,"p9999","tok_visa","US",f"k{i}")
P.games.play_game(b,"coin-flip",100,{"pick":"heads"},"US",coin="GC"); P.sweeps.check_referral(b); print("referrer SC redeemable:",P.coins.balances(a)["sc_redeemable"])
H("rejected KYC still gets bonus"); P=plat(); a=sw(P,"Ivan Sanctioned"); print(P.players.get(a)["kyc_status"],P.coins.balances(a))
H("reported AML case releases funds"); P=plat(); a=cash(P); P.payments.deposit(a,10_000,"tok_visa","AA","k"); cid=P.players.open_case(a,"large_deposit","x"); P.bo_resolve_aml_case("adm",cid,"reported","SAR filed"); print("open cases",P.players.open_cases(a)); [P.games.play_game(a,"coin-flip",1_000,{"pick":"heads"},"AA") for _ in range(10)]; print("withdraw:",P.payments.request_withdrawal(a,1000,"AA","w")["status"])
